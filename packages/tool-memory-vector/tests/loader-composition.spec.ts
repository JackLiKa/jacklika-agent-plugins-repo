import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as ToolMemoryVector from '@jacklika/dsh-tool-memory-vector'

let context: Context | undefined
const roots: string[] = []
const vaults: string[] = []
const servers: Server[] = []
let requestCount = 0
let authorization: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => { resolve() }))))
  await Promise.all([...roots.splice(0), ...vaults.splice(0)].map(dir => rm(dir, { recursive: true, force: true })))
  requestCount = 0
  authorization = undefined
})

const VOCAB = ['rag', 'cook'] as const

/** Deterministic embedding: count occurrences of each vocabulary term. */
function embeddingOf(text: string): number[] {
  const lower = text.toLowerCase()
  return VOCAB.map(term => lower.split(term).length - 1)
}

/** Start a fake OpenAI-compatible embeddings endpoint on an ephemeral port. */
async function fakeEmbeddingsEndpoint(): Promise<string> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
    req.on('end', () => {
      requestCount += 1
      authorization = req.headers.authorization
      const parsed = JSON.parse(body) as { input: string[] }
      const inputs = Array.isArray(parsed.input) ? parsed.input : [parsed.input]
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: inputs.map(text => ({ embedding: embeddingOf(text) })) }))
    })
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return `http://127.0.0.1:${address.port}/v1/embeddings`
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

/** The persisted cache envelope, as `.vector-index.json` holds it. */
interface IndexEnvelope {
  schemaVersion: number
  spaces: Record<string, { updatedAt: number; notes: Record<string, { mtimeMs: number; embedding: number[] }> }>
}

async function readIndex(vaultRoot: string): Promise<IndexEnvelope> {
  return JSON.parse(await readFile(join(vaultRoot, '.vector-index.json'), 'utf8')) as IndexEnvelope
}

async function search(ctx: Context, callId: string, query: string): Promise<{ id: string; score: number }[]> {
  const result = await ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(callId),
    name: 'wiki_semantic_search',
    arguments: { query },
  })
  if (result.isError) throw new Error(`expected wiki_semantic_search success: ${result.error.message}`)
  return JSON.parse(resultText(result)) as { id: string; score: number }[]
}

/**
 * Boot a cordis.yml carrying the vector memory tool and a fake endpoint.
 * @param vaultRoot - absolute path to the vault root.
 * @param endpoint - fake embeddings endpoint URL.
 * @param model - embedding model name the deployment configures.
 * @returns the booted context.
 */
async function boot(vaultRoot: string, endpoint: string, extraConfig: string[] = [], model = 'fake-embed'): Promise<Context> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-vector-loader-'))
  roots.push(root)
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-executor-native'",
    "- name: '@jacklika/dsh-tool-memory-vector'",
    '  config:',
    `    vaultRoot: ${vaultRoot}`,
    `    endpoint: ${endpoint}`,
    `    model: ${model}`,
    ...extraConfig,
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', ToolExecutor],
    ['@jacklika/dsh-tool-memory-vector', ToolMemoryVector],
  ])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return ctx
}

async function makeVault(): Promise<string> {
  const vaultRoot = await mkdtemp(join(tmpdir(), 'dsh-vector-vault-'))
  vaults.push(vaultRoot)
  const concepts = join(vaultRoot, 'concepts')
  await mkdir(concepts)
  await writeFile(join(concepts, 'RAG.md'), '# Retrieval-Augmented Generation\n\nRAG combines retrieval with LLM generation.\n')
  await writeFile(join(vaultRoot, 'island.md'), '# Cooking notes\n\nHow to cook rice.\n')
  return vaultRoot
}

describe('tool-memory-vector real Loader composition through cordis.yml', () => {
  it('exposes the wiki_semantic_search tool', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const ctx = await boot(vault, endpoint)
    const names = ctx.tools.schemas().map(s => s.name)
    expect(names).toContain('wiki_semantic_search')
  })

  it('withdraws wiki_semantic_search when its Loader fiber unloads', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const ctx = await boot(vault, endpoint)
    const tools = ctx.tools
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@jacklika/dsh-tool-memory-vector')
    if (entry?.fiber === undefined) throw new Error('active vector entry missing')
    await entry.fiber.dispose()
    expect(tools.schemas().some(schema => schema.name === 'wiki_semantic_search')).toBe(false)
  })

  it('refuses a non-http embeddings endpoint at activation', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, 'file:///tmp/embeddings')
    expect(ctx.tools.schemas().some(schema => schema.name === 'wiki_semantic_search')).toBe(false)
  })

  it('reads the bearer token from the configured environment variable without persisting it', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const original = process.env.MEMORY_VECTOR_TEST_KEY
    process.env.MEMORY_VECTOR_TEST_KEY = 'test-secret-value'
    try {
      const ctx = await boot(vault, endpoint, ["    apiKeyEnv: MEMORY_VECTOR_TEST_KEY"])
      const result = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('semantic-auth'),
        name: 'wiki_semantic_search',
        arguments: { query: 'rag' },
      })
      expect(result.isError).toBe(false)
      expect(authorization).toBe('Bearer test-secret-value')
      const indexText = await readFile(join(vault, '.vector-index.json'), 'utf8')
      expect(indexText).not.toContain('test-secret-value')
    } finally {
      if (original === undefined) delete process.env.MEMORY_VECTOR_TEST_KEY
      else process.env.MEMORY_VECTOR_TEST_KEY = original
    }
  })

  it('ranks notes by embedding similarity and caches embeddings across calls', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const ctx = await boot(vault, endpoint)

    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('semantic-rag'),
      name: 'wiki_semantic_search',
      arguments: { query: 'rag retrieval augmented' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_semantic_search success')
    const hits = JSON.parse(resultText(result)) as { id: string; score: number }[]
    expect(hits[0]?.id).toBe('concepts/RAG.md')
    expect(hits[0]!.score).toBeGreaterThan(hits[1]?.score ?? 0)

    const envelope = await readIndex(vault)
    expect(envelope.schemaVersion).toBe(2)
    const [fingerprint, slot] = Object.entries(envelope.spaces)[0]!
    expect(fingerprint).toMatch(/^[0-9a-f]{40}$/)
    expect(Object.keys(slot.notes)).toContain('concepts/RAG.md')

    const callsBefore = requestCount
    const second = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('semantic-rag-2'),
      name: 'wiki_semantic_search',
      arguments: { query: 'rag retrieval augmented' },
    })
    expect(second.isError).toBe(false)
    // Only the query embedding is requested; note embeddings are cached by mtime.
    expect(requestCount).toBe(callsBefore + 1)
  })

  it('rebuilds into a separate slot when the embedding model changes, keeping the old space', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const first = await boot(vault, endpoint)

    await search(first, 'semantic-model-a', 'rag retrieval')
    const before = await readIndex(vault)
    const beforeFp = Object.keys(before.spaces)[0]!
    const callsBefore = requestCount

    // Same vault, same files, same endpoint — only the model name differs.
    // Cached vectors are meaningless across models, so the new space embeds
    // afresh — but the old slot is retained, not discarded.
    await first.fiber.dispose()
    const second = await boot(vault, endpoint, ['    batchSize: 1'], 'fake-embed-v2')
    await search(second, 'semantic-model-b', 'rag retrieval')

    const after = await readIndex(vault)
    expect(Object.keys(after.spaces)).toHaveLength(2)
    expect(Object.keys(after.spaces)).toContain(beforeFp)
    // batchSize 1 makes each note its own call: 2 notes + 1 query is a full
    // re-embed, not an mtime-satisfied cache read.
    expect(requestCount).toBe(callsBefore + 3)
  })

  it('reuses the retained slot when the model switches back', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const first = await boot(vault, endpoint)
    await search(first, 'semantic-ab-a', 'rag retrieval')

    await first.fiber.dispose()
    const second = await boot(vault, endpoint, [], 'fake-embed-v2')
    await search(second, 'semantic-ab-b', 'rag retrieval')

    await second.fiber.dispose()
    const callsBefore = requestCount
    const third = await boot(vault, endpoint)
    await search(third, 'semantic-ab-a2', 'rag retrieval')

    // Switching back to the original model hits its retained slot: only the
    // query is embedded, no note is re-embedded.
    expect(requestCount).toBe(callsBefore + 1)
    expect(Object.keys(await readIndex(vault).then(e => e.spaces))).toHaveLength(2)
  })

  it('evicts the least recently written slot beyond maxEmbeddingSpaces', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    let ctx = await boot(vault, endpoint, ['    maxEmbeddingSpaces: 2'], 'model-a')
    await search(ctx, 'space-a', 'rag retrieval')
    for (const model of ['model-b', 'model-c']) {
      await ctx.fiber.dispose()
      ctx = await boot(vault, endpoint, ['    maxEmbeddingSpaces: 2'], model)
      await search(ctx, `space-${model}`, 'rag retrieval')
    }
    const envelope = await readIndex(vault)
    expect(Object.keys(envelope.spaces)).toHaveLength(2)
    // model-a's slot is the least recently written: booting it again must
    // re-embed both notes, proving it was evicted rather than retained.
    await ctx.fiber.dispose()
    const callsBefore = requestCount
    const again = await boot(vault, endpoint, ['    batchSize: 1'], 'model-a')
    await search(again, 'space-a-again', 'rag retrieval')
    expect(requestCount).toBe(callsBefore + 3)
  })

  it('keeps the cached index when the same model and endpoint boot again', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    const first = await boot(vault, endpoint)
    await search(first, 'semantic-reuse-1', 'rag retrieval')
    const before = await readIndex(vault)
    const callsBefore = requestCount

    await first.fiber.dispose()
    const second = await boot(vault, endpoint)
    await search(second, 'semantic-reuse-2', 'rag retrieval')

    const after = await readIndex(vault)
    expect(Object.keys(after.spaces)).toEqual(Object.keys(before.spaces))
    expect(requestCount).toBe(callsBefore + 1)
  })

  it('rebuilds a legacy index file written before the fingerprint envelope', async () => {
    const endpoint = await fakeEmbeddingsEndpoint()
    const vault = await makeVault()
    // Pre-envelope caches were a bare note map; nothing in them identifies the
    // model, so they must be treated as unusable rather than silently trusted.
    await writeFile(join(vault, '.vector-index.json'), JSON.stringify({
      'concepts/RAG.md': { mtimeMs: (await stat(join(vault, 'concepts', 'RAG.md'))).mtimeMs, embedding: embeddingOf('rag') },
      'island.md': { mtimeMs: (await stat(join(vault, 'island.md'))).mtimeMs, embedding: embeddingOf('cook rice') },
    }))

    const ctx = await boot(vault, endpoint, ['    batchSize: 1'])
    const hits = await search(ctx, 'semantic-legacy', 'rag retrieval')
    expect(hits[0]?.id).toBe('concepts/RAG.md')

    const after = await readIndex(vault)
    expect(after.schemaVersion).toBe(2)
    // batchSize 1: 2 notes re-embedded + 1 query, so the legacy entries were
    // not reused.
    expect(requestCount).toBe(3)
  })
})
