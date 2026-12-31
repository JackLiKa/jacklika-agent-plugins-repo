import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import * as MemoryScope from '@jacklika/dsh-memory-scope'
import * as ToolMemoryFilesystem from '@jacklika/dsh-tool-memory-filesystem'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

/**
 * Boot a cordis.yml carrying the memory-scope plugin in front of the real
 * memory filesystem tools.
 * @param vaultRoot - absolute vault directory the tools resolve per call.
 * @param extraConfig - extra YAML lines appended under the plugin's `config:`.
 * @returns the booted context.
 */
async function boot(vaultRoot: string, extraConfig: string[] = []): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-scope-loader-'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-executor-native'",
    "- name: '@jacklika/dsh-memory-scope'",
    ...extraConfig.length > 0 ? ['  config:', ...extraConfig] : [],
    "- name: '@jacklika/dsh-tool-memory-filesystem'",
    '  config:',
    `    vaultRoot: ${vaultRoot}`,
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
    ['@jacklika/dsh-memory-scope', MemoryScope],
    ['@jacklika/dsh-tool-memory-filesystem', ToolMemoryFilesystem],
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

function agent(id: string, cwd: string) {
  return { id, session: { header: { cwd } } } as never
}

async function write(ctx: Context, callId: string, id: string, agentId: string, cwd: string) {
  return ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(callId),
    name: 'wiki_write',
    arguments: { id, content: `from ${agentId}` },
    agent: agent(agentId, cwd),
  })
}

describe('memory-scope real Loader composition through cordis.yml', () => {
  it('refuses to start acceptance mode without the tools service', () => {
    const ctx = new Context()
    expect(() => MemoryScope.apply(ctx, { acceptanceMode: 'read-only' })).toThrow('tools.execute unavailable')
  })

  it('enforces a read-only tool boundary even when an agent requests a valid shared id', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault, ['    acceptanceMode: read-only'])
    const rejected = await write(ctx, 'worker-write', 'shared/notes/unapproved.md', 'worker', vault)
    expect(rejected.isError).toBe(true)
    if (rejected.isError) expect(rejected.error.info?.code).toBe('POLICY_DENIED')
    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('worker-search'),
      name: 'wiki_search',
      arguments: { query: 'anything' },
      agent: agent('worker', vault),
    })
    expect(read.isError).toBe(false)
  })

  it('allows only explicitly addressed run files in a bound workspace', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault, [
      '    acceptanceMode: bounded-write',
      `    acceptanceCwd: ${vault}`,
      '    acceptanceWritePrefixes:',
      '      - shared/notes/dsh-run-123/',
    ])
    const allowed = await write(ctx, 'allowed', 'shared/notes/dsh-run-123/ok.md', 'driver', vault)
    expect(allowed.isError).toBe(false)
    for (const id of [
      'shared/notes/elsewhere.md',
      'shared/notes/dsh-run-123-evil/x.md',
      'shared/notes/dsh-run-123/../elsewhere.md',
      'shared/notes/dsh-run-123/x\u0000.md',
    ]) {
      const result = await write(ctx, `denied-${id}`, id, 'driver', vault)
      expect(result.isError, id).toBe(true)
    }
    const wrongCwd = await write(ctx, 'wrong-workspace', 'shared/notes/dsh-run-123/ok.md', 'driver', '/tmp/another-workspace')
    expect(wrongCwd.isError).toBe(true)
    const noAgent = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('no-agent'),
      name: 'wiki_write',
      arguments: { id: 'shared/notes/dsh-run-123/ok.md', content: 'bad' },
    })
    expect(noAgent.isError).toBe(true)
  })

  it('rejects lifecycle mutations outside the allowed run prefix', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault, [
      '    acceptanceMode: bounded-write',
      `    acceptanceCwd: ${vault}`,
      '    acceptanceWritePrefixes:',
      '      - shared/notes/dsh-run-123/',
    ])
    for (const [name, args] of [
      ['memory_forget', { id: 'shared/notes/elsewhere.md', baseVersion: 'x' }],
      ['wiki_restore', { id: 'shared/notes/elsewhere.md', baseVersion: 'x', hash: 'deadbeef' }],
    ] as const) {
      const result = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId(`guard-${name}`),
        name,
        arguments: args,
        agent: agent('driver', vault),
      })
      expect(result.isError).toBe(true)
      if (result.isError) expect(result.error.info?.code).toBe('POLICY_DENIED')
    }
  })

  it('namespaces writes per calling agent and reports the real on-disk id', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault)

    const r1 = await write(ctx, 'w1', 'notes/x.md', 'agent-1', vault)
    expect(r1.isError).toBe(false)
    if (r1.isError) throw new Error('expected scoped wiki_write success')
    const out = JSON.parse(resultText(r1)) as { id: string }
    expect(out.id).toBe('agents/agent-1/notes/x.md')
    expect(await readFile(join(vault, 'agents', 'agent-1', 'notes', 'x.md'), 'utf8')).toContain('from agent-1')

    // A second agent writing the same id lands in its own namespace.
    const r2 = await write(ctx, 'w2', 'notes/x.md', 'agent-2', vault)
    expect(r2.isError).toBe(false)
    expect(await readFile(join(vault, 'agents', 'agent-2', 'notes', 'x.md'), 'utf8')).toContain('from agent-2')

    // An id already inside the caller's namespace is not double-prefixed.
    const r3 = await write(ctx, 'w3', 'agents/agent-1/notes/y.md', 'agent-1', vault)
    expect(r3.isError).toBe(false)
    if (r3.isError) throw new Error('expected already-scoped wiki_write success')
    expect((JSON.parse(resultText(r3)) as { id: string }).id).toBe('agents/agent-1/notes/y.md')
  })

  it('keeps distinct Unicode agent ids in distinct namespaces', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    try {
      const ctx = await boot(vault)
      const written: Array<{ agent: string, id: string }> = []
      for (const [index, agentId] of ['Ägent', 'ägent'].entries()) {
        const result = await write(ctx, `unicode-${index}`, 'notes/collision.md', agentId, vault)
        if (result.isError) throw new Error(`expected Unicode agent write success: ${result.error.message}`)
        const out = JSON.parse(resultText(result)) as { id: string }
        expect(out.id.startsWith('agents/~')).toBe(true)
        written.push({ agent: agentId, id: out.id })
      }
      expect(written[0]!.id).not.toBe(written[1]!.id)
      for (const entry of written) {
        expect(await readFile(join(vault, entry.id), 'utf8')).toContain(`from ${entry.agent}`)
      }
    } finally {
      await rm(vault, { recursive: true, force: true })
    }
  })

  it('withdraws its tools/execute wrapper when the Loader fiber unloads', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault)
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@jacklika/dsh-memory-scope')
    if (entry?.fiber === undefined) throw new Error('active scope entry missing')
    await entry.fiber.dispose()
    const result = await write(ctx, 'unscoped', 'notes/x.md', 'agent-1', vault)
    if (result.isError) throw new Error('expected unscoped write success')
    expect((JSON.parse(resultText(result)) as { id: string }).id).toBe('notes/x.md')
  })

  it('leaves shared zone ids untouched for queue or curator arbitration', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault)

    const result = await write(ctx, 'shared-1', 'shared/summary.md', 'agent-1', vault)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected shared wiki_write success')
    expect((JSON.parse(resultText(result)) as { id: string }).id).toBe('shared/summary.md')
    expect(await readFile(join(vault, 'shared', 'summary.md'), 'utf8')).toContain('from agent-1')
  })

  it('shares one namespace across sessions when agentKey is configured', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault, ["    agentKey: 'main'"])

    const r1 = await write(ctx, 'k1', 'notes/x.md', 'session-a', vault)
    if (r1.isError) throw new Error('expected scoped wiki_write success')
    expect((JSON.parse(resultText(r1)) as { id: string }).id).toBe('agents/main/notes/x.md')

    const r2 = await write(ctx, 'k2', 'notes/x.md', 'session-b', vault)
    if (r2.isError) throw new Error('expected second session write success')
    const text = await readFile(join(vault, 'agents', 'main', 'notes', 'x.md'), 'utf8')
    expect(text).toContain('from session-a')
    expect(text).toContain('from session-b')
  })

  it('passes every id through under the curator role', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault, ['    role: curator'])

    const result = await write(ctx, 'cur-1', 'shared/summary.md', 'curator', vault)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected curator wiki_write success')
    expect((JSON.parse(resultText(result)) as { id: string }).id).toBe('shared/summary.md')
  })

  it('rejects traversal and absolute ids instead of silently remapping them', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-scope-vault-'))
    const ctx = await boot(vault)

    // Each of these previously passed a prefix check and landed somewhere the
    // caller never named — outside the agent namespace, or after downstream
    // normalization, outside the matched directory entirely.
    for (const bad of ['../escape.md', '/tmp/escape.md', 'shared/../evil.md', 'agents/agent-1/../evil.md', 'C:/x.md', '..\\..\\x.md']) {
      const result = await write(ctx, `bad-${bad}`, bad, 'agent-1', vault)
      expect(result.isError, `id ${bad} must be rejected`).toBe(true)
      if (result.isError) expect(result.error.info?.code).toBe('INVALID_ARGS')
    }

    // Legitimate relative ids keep working unchanged.
    for (const good of ['shared/notes/ok.md', 'sub/dir.md']) {
      const result = await write(ctx, `ok-${good}`, good, 'agent-1', vault)
      expect(result.isError, `id ${good} must succeed`).toBe(false)
      if (!result.isError) {
        const out = JSON.parse(resultText(result)) as { id: string }
        const expected = good.startsWith('shared/') ? good : `agents/agent-1/${good}`
        expect(out.id).toBe(expected)
      }
    }
  })
})
