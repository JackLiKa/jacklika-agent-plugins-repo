import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as ToolMemory from '@jacklika/dsh-tool-memory-filesystem'

let root: string | undefined
let context: Context | undefined
const vaults: string[] = []
const packageRoot = fileURLToPath(new URL('..', import.meta.url))

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  await Promise.all(vaults.splice(0).map(vault => rm(vault, { recursive: true, force: true })))
})

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

/** Parse a `wiki_search` result into its `{ hits, total, truncated }` envelope. */
function searchPage<T>(result: { content: { type: string; text?: string }[] }): { hits: T[]; total: number; truncated: boolean } {
  return JSON.parse(resultText(result)) as { hits: T[]; total: number; truncated: boolean }
}

/**
 * Boot a cordis.yml carrying the memory-filesystem tool and an optional vault
 * directory. When `vaultRoot` is omitted the plugin resolves the memory root
 * per tool call from the session workspace.
 * @param vaultRoot - absolute path to the vault root, or undefined for
 *   session-workspace defaulting.
 * @param maxSearchResults - optional `wiki_search` result cap override.
 * @param extraConfig - extra raw config lines appended under `config:`.
 * @returns the booted context.
 */
async function boot(vaultRoot?: string, indexHiddenDirs = false, maxSearchResults?: number, extraConfig: string[] = [], advancedTools = true): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'dsh-memory-loader-'))
  const configPath = join(root, 'cordis.yml')
  const configLines = [
    "- name: '@deepseek-ai/dsh-system-prompt'",
    "- name: '@deepseek-ai/dsh-tools'",
    "- name: '@deepseek-ai/dsh-tool-executor-native'",
    "- name: '@jacklika/dsh-tool-memory-filesystem'",
    ...vaultRoot !== undefined || indexHiddenDirs || maxSearchResults !== undefined || extraConfig.length > 0 || advancedTools
      ? [
        '  config:',
        ...vaultRoot !== undefined ? [`    vaultRoot: ${vaultRoot}`] : [],
        ...indexHiddenDirs ? ['    indexHiddenDirs: true'] : [],
        ...maxSearchResults !== undefined ? [`    maxSearchResults: ${maxSearchResults}`] : [],
        ...advancedTools ? ['    advancedTools: true'] : [],
        ...extraConfig,
      ]
      : [],
    '',
  ]
  await writeFile(configPath, configLines.join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', ToolRuntime],
    ['@deepseek-ai/dsh-tool-executor-native', ToolExecutor],
    ['@jacklika/dsh-tool-memory-filesystem', ToolMemory],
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

/**
 * A vault laid out like the real `.plugins/memory/`: notes nested under
 * `shared/notes/` referencing each other by bare filename, the way Obsidian
 * users actually write links.
 */
async function makeNestedVault(): Promise<string> {
  const vaultRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-vault-nested-'))
  vaults.push(vaultRoot)
  const dir = join(vaultRoot, 'shared', 'notes')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'a.md'), '# Alpha\n\nAlpha body mentions zephyr-token. See [[b]].\n')
  await writeFile(join(dir, 'b.md'), '# Beta\n\nBeta body has no shared keywords.\n')
  return vaultRoot
}

async function makeVault(): Promise<string> {
  const vaultRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-vault-'))
  vaults.push(vaultRoot)
  const concepts = join(vaultRoot, 'concepts')
  await mkdir(concepts)
  await writeFile(join(concepts, 'RAG.md'), '---\ntags: [llm, architecture]\n---\n\n# Retrieval-Augmented Generation\n\nRAG combines [[embedding]] retrieval with LLM generation.\n')
  await writeFile(join(vaultRoot, 'embedding.md'), '---\ntags: [llm]\n---\n\n# Embedding\n\nAn embedding is a dense vector. See also [[concepts/RAG]].\n')
  return vaultRoot
}

/**
 * A vault whose notes all match one term but rank differently, so which notes
 * survive a `maxSearchResults` cap is observable in `hits`, `total`, and
 * `truncated` without depending on directory-listing order.
 * @param noteCount - how many matching notes to write.
 */
async function makeWideVault(noteCount: number): Promise<string> {
  const vaultRoot = await mkdtemp(join(tmpdir(), 'dsh-memory-vault-wide-'))
  vaults.push(vaultRoot)
  for (let i = 0; i < noteCount; i += 1) {
    const name = `note-${String(i).padStart(2, '0')}.md`
    await writeFile(join(vaultRoot, name), `# Note ${i}\n\nBody carries ${'zephyr-token '.repeat(i + 1).trim()}.\n`)
  }
  return vaultRoot
}

describe('tool-memory-filesystem real Loader composition through cordis.yml', () => {
  it('exposes wiki_read, wiki_search, and wiki_write tools with expected schemas', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const names = ctx.tools.schemas().map(s => s.name).sort()
    expect(names).toContain('memory_runtime_info')
    expect(names).toContain('wiki_read')
    expect(names).toContain('wiki_search')
    expect(names).toContain('wiki_index')
    expect(names).toContain('wiki_write')
  })

  it('hides wiki_index from the default tool surface', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, false, undefined, [], false)
    expect(ctx.tools.schemas().some(schema => schema.name === 'wiki_index')).toBe(false)
  })

  it('attests the calling session workspace and resolved vault before writes', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-memory-runtime-'))
    vaults.push(workspace)
    const vault = join(workspace, '.plugins', 'memory')
    await mkdir(vault, { recursive: true })
    const ctx = await boot(undefined, false, undefined, [
      "    vaultRoot: '.plugins/memory'",
      "    bundleName: '@jacklika/dsh-memory'",
      "    bundleVersion: '0.1.7-rc.33'",
    ])
    const savedProfile = process.env.DSH_PROFILE
    delete process.env.DSH_PROFILE
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('runtime-info'),
      name: 'memory_runtime_info',
      arguments: {
        expectedCwd: workspace,
        expectedVaultRoot: vault,
        expectedModuleRoot: packageRoot,
        expectedProfile: 'desktop',
      },
      agent: { id: 'agent-1', session: { header: { cwd: workspace } } } as never,
    }).finally(() => {
      if (savedProfile === undefined) delete process.env.DSH_PROFILE
      else process.env.DSH_PROFILE = savedProfile
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected memory_runtime_info success')
    const info = JSON.parse(resultText(result)) as {
      schemaVersion: number
      component: { name: string; version: string; modulePath: string; moduleFingerprint: string }
      bundle: { name: string; version: string } | null
      session: { cwd: string; cwdSource: string }
      vault: { resolvedRoot: string; exists: boolean }
      profile: { name: string | null; source: string }
      preflight: { safeToWrite: boolean; mismatches: string[]; warnings: string[]; moduleWithinExpectedRoot: boolean }
      fingerprint: string
    }
    expect(info).toMatchObject({
      schemaVersion: 2,
      component: { name: '@jacklika/dsh-tool-memory-filesystem' },
      bundle: { name: '@jacklika/dsh-memory', version: '0.1.7-rc.33' },
      profile: { name: null, source: 'unavailable' },
      session: { cwd: workspace, cwdSource: 'session' },
      vault: { resolvedRoot: vault, exists: true },
      preflight: {
        safeToWrite: true,
        mismatches: [],
        warnings: ['host profile hint is unavailable'],
        moduleWithinExpectedRoot: true,
      },
    })
    expect(info.component.version).toMatch(/^0\.1\.3-alpha\./)
    expect(info.component.modulePath).toMatch(/tool-memory-filesystem[\\/]lib[\\/]index\.js$/)
    expect(info.component.moduleFingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(info.fingerprint).toMatch(/^[a-f0-9]{64}$/)
  })

  it('fails write preflight when expectations are absent or target another workspace', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-memory-runtime-mismatch-'))
    vaults.push(workspace)
    const ctx = await boot(undefined, false, undefined, ["    vaultRoot: '.plugins/memory'"])
    const execute = (arguments_: Record<string, unknown>) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(`runtime-info-${Object.keys(arguments_).length}`),
      name: 'memory_runtime_info',
      arguments: arguments_,
      agent: { id: 'agent-1', session: { header: { cwd: workspace } } } as never,
    })
    const absent = await execute({})
    if (absent.isError) throw new Error('expected memory_runtime_info success')
    expect(JSON.parse(resultText(absent))).toMatchObject({
      preflight: {
        safeToWrite: false,
        mismatches: ['expectedCwd is required', 'expectedVaultRoot is required'],
      },
    })
    const relative = await execute({ expectedCwd: '.', expectedVaultRoot: '.plugins/memory', expectedModuleRoot: 'node_modules/package' })
    if (relative.isError) throw new Error('expected memory_runtime_info success')
    expect(JSON.parse(resultText(relative))).toMatchObject({
      preflight: {
        safeToWrite: false,
        mismatches: ['expectedCwd must be absolute', 'expectedVaultRoot must be absolute', 'expectedModuleRoot must be absolute'],
      },
    })
    const mismatched = await execute({
      expectedCwd: join(workspace, 'other'),
      expectedVaultRoot: join(workspace, 'other', '.plugins', 'memory'),
    })
    if (mismatched.isError) throw new Error('expected memory_runtime_info success')
    expect(JSON.parse(resultText(mismatched))).toMatchObject({
      preflight: {
        safeToWrite: false,
        mismatches: ['session cwd does not match expectedCwd', 'resolved vault root does not match expectedVaultRoot'],
      },
    })
  })

  it('fails module provenance and contradictory profile hints without treating an unavailable hint as a mismatch', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-memory-runtime-profile-'))
    vaults.push(workspace)
    const vault = join(workspace, '.plugins', 'memory')
    const ctx = await boot(undefined, false, undefined, ["    vaultRoot: '.plugins/memory'"])
    const execute = (arguments_: Record<string, unknown>) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(`runtime-profile-${JSON.stringify(arguments_).length}`),
      name: 'memory_runtime_info',
      arguments: { expectedCwd: workspace, expectedVaultRoot: vault, ...arguments_ },
      agent: { id: 'agent-1', session: { header: { cwd: workspace } } } as never,
    })

    const outside = await execute({ expectedModuleRoot: join(workspace, 'other-package') })
    if (outside.isError) throw new Error('expected memory_runtime_info success')
    expect(JSON.parse(resultText(outside))).toMatchObject({
      preflight: {
        safeToWrite: false,
        moduleWithinExpectedRoot: false,
        mismatches: ['loaded module is outside expectedModuleRoot'],
      },
    })

    const savedProfile = process.env.DSH_PROFILE
    process.env.DSH_PROFILE = 'other'
    const contradictory = await execute({ expectedModuleRoot: packageRoot, expectedProfile: 'desktop' }).finally(() => {
      if (savedProfile === undefined) delete process.env.DSH_PROFILE
      else process.env.DSH_PROFILE = savedProfile
    })
    if (contradictory.isError) throw new Error('expected memory_runtime_info success')
    expect(JSON.parse(resultText(contradictory))).toMatchObject({
      profile: { name: 'other', source: 'environment' },
      preflight: {
        safeToWrite: false,
        moduleWithinExpectedRoot: true,
        warnings: [],
        mismatches: ['host profile contradicts expectedProfile'],
      },
    })
  })

  it('indexes notes by directory and tag while excluding the archive', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-index-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes', 'audit'), { recursive: true })
    await mkdir(join(vault, 'shared', 'notes', 'design'), { recursive: true })
    await mkdir(join(vault, 'archive', 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'audit', 'a.md'), '---\ntitle: Audit A\ntags: [audit, security]\n---\n\n# Audit A\n')
    await writeFile(join(vault, 'shared', 'notes', 'audit', 'b.md'), '---\ntitle: Audit B\ntags: [audit]\n---\n\n# Audit B\n')
    await writeFile(join(vault, 'shared', 'notes', 'design', 'd.md'), '---\ntitle: Design D\ntags: [design]\n---\n\n# Design D\n')
    await writeFile(join(vault, 'shared', 'notes', 'flat.md'), '---\ntitle: Flat\ntags: audit\n---\n\n# Flat\n')
    await writeFile(join(vault, 'archive', 'shared', 'notes', 'gone.md'), '# Gone\n')

    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('index-vault'),
      name: 'wiki_index',
      arguments: {},
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_index success')
    const index = JSON.parse(resultText(result)) as {
      under: string | null
      total: number
      shown: number
      truncated: boolean
      directories: { dir: string; count: number; notes: { id: string; title: string }[] }[]
      tags: { tag: string; count: number; notes: string[] }[]
    }
    expect(index.under).toBeNull()
    expect(index.total).toBe(4)
    expect(index.shown).toBe(4)
    expect(index.truncated).toBe(false)
    expect(index.directories.map(group => group.dir)).toEqual([
      'shared/notes',
      'shared/notes/audit',
      'shared/notes/design',
    ])
    expect(index.directories[1].notes.map(note => note.id)).toEqual([
      'shared/notes/audit/a.md',
      'shared/notes/audit/b.md',
    ])
    // A single-string `tags` field counts as one tag, not a broken list.
    expect(index.tags.find(tag => tag.tag === 'audit')?.notes).toEqual([
      'shared/notes/audit/a.md',
      'shared/notes/audit/b.md',
      'shared/notes/flat.md',
    ])
    expect(JSON.stringify(index)).not.toContain('gone.md')
  })

  it('scopes wiki_index with under and reports truncation', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-index-scoped-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes', 'audit'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'audit', 'a.md'), '# Audit A\n')
    await writeFile(join(vault, 'shared', 'notes', 'audit', 'b.md'), '# Audit B\n')
    await writeFile(join(vault, 'shared', 'notes', 'flat.md'), '# Flat\n')

    const ctx = await boot(vault)
    const execute = (arguments_: Record<string, unknown>, callId: string) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(callId),
      name: 'wiki_index',
      arguments: arguments_,
    })

    const scoped = await execute({ under: 'shared/notes/audit' }, 'index-scoped')
    expect(scoped.isError).toBe(false)
    if (scoped.isError) throw new Error('expected wiki_index success')
    const scopedIndex = JSON.parse(resultText(scoped)) as { under: string; total: number; directories: { dir: string }[] }
    expect(scopedIndex.under).toBe('shared/notes/audit')
    expect(scopedIndex.total).toBe(2)
    expect(scopedIndex.directories.map(group => group.dir)).toEqual(['shared/notes/audit'])

    const capped = await execute({ maxNotes: 1 }, 'index-capped')
    expect(capped.isError).toBe(false)
    if (capped.isError) throw new Error('expected wiki_index success')
    expect(JSON.parse(resultText(capped))).toMatchObject({ total: 3, shown: 1, truncated: true })

    const noTags = await execute({ includeTags: false }, 'index-no-tags')
    expect(noTags.isError).toBe(false)
    if (noTags.isError) throw new Error('expected wiki_index success')
    expect(JSON.parse(resultText(noTags))).not.toHaveProperty('tags')

    for (const [under, callId] of [['../escape', 'index-escape'], ['shared/notes/../etc', 'index-dotdot'], ['/abs', 'index-absolute'], ['/', 'index-root-slash']] as const) {
      const rejected = await execute({ under }, callId)
      expect(rejected.isError).toBe(true)
      if (!rejected.isError) throw new Error('expected wiki_index under rejection')
      expect(rejected.error.message).toContain('invalid under')
      expect(rejected.error.message).not.toContain(vault)
    }
  })

  it('withdraws registered tools when the Loader entry unloads', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const tools = ctx.tools
    expect(tools.schemas().some(schema => schema.name === 'wiki_write')).toBe(true)
    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@jacklika/dsh-tool-memory-filesystem')
    if (entry?.fiber === undefined) throw new Error('active memory tool entry missing')
    await entry.fiber.dispose()
    expect(tools.schemas().some(schema => schema.name === 'wiki_write')).toBe(false)
  })

  it('reads a note and follows Obsidian-style links', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-rag'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(result)) as { id: string; links: string[]; linkedNotes: unknown[] }
    expect(note.id).toBe('concepts/RAG.md')
    expect(note.links).toContain('embedding')
    expect(note.linkedNotes).toHaveLength(1)
  })

  it('searches notes by keyword', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-rag'),
      name: 'wiki_search',
      arguments: { query: 'RAG' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string }>(result).hits
    expect(hits.some(h => h.id === 'concepts/RAG.md')).toBe(true)
    expect(hits.some(h => h.id === 'embedding.md')).toBe(true)
  })

  it('serves identical wiki_search results with indexCacheSize enabled and invalidates on external edits', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, false, undefined, ['    indexCacheSize: 4'])
    const first = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-cached-1'),
      name: 'wiki_search',
      arguments: { query: 'RAG' },
    })
    expect(first.isError).toBe(false)
    if (first.isError) throw new Error('expected wiki_search success')
    const firstHits = searchPage<{ id: string }>(first).hits.map(h => h.id).sort()
    expect(firstHits).toEqual(['concepts/RAG.md', 'embedding.md'].sort())

    // An external edit bypasses every tool — the signature check must catch
    // the mtime/size change rather than serve the stale index.
    await writeFile(join(vault, 'embedding.md'), '# Embedding\n\nAn embedding carries quixotic-marker.\n')
    const second = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-cached-2'),
      name: 'wiki_search',
      arguments: { query: 'quixotic-marker' },
    })
    expect(second.isError).toBe(false)
    if (second.isError) throw new Error('expected wiki_search success')
    expect(searchPage<{ id: string }>(second).hits.map(h => h.id)).toEqual(['embedding.md'])
  })

  it('invalidates the cached index when only mtime changes', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, false, undefined, ['    indexCacheSize: 4'])
    const prime = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-touch-1'),
      name: 'wiki_search',
      arguments: { query: 'RAG' },
    })
    expect(prime.isError).toBe(false)
    // A newly added note changes the vault signature; a stale cache would
    // still answer the primed query but miss the newcomer.
    await writeFile(join(vault, 'newcomer.md'), '# Newcomer\n\nFresh arrival.\n')
    const second = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-touch-2'),
      name: 'wiki_search',
      arguments: { query: 'Newcomer' },
    })
    expect(second.isError).toBe(false)
    if (second.isError) throw new Error('expected wiki_search success')
    expect(searchPage<{ id: string }>(second).hits.map(h => h.id)).toEqual(['newcomer.md'])
  })

  it('rebuilds the search index per call when indexCacheSize stays disabled', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const first = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-nocache-1'),
      name: 'wiki_search',
      arguments: { query: 'RAG' },
    })
    expect(first.isError).toBe(false)
    await writeFile(join(vault, 'embedding.md'), '# Embedding\n\nAn embedding carries quixotic-marker.\n')
    const second = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-nocache-2'),
      name: 'wiki_search',
      arguments: { query: 'quixotic-marker' },
    })
    expect(second.isError).toBe(false)
    if (second.isError) throw new Error('expected wiki_search success')
    expect(searchPage<{ id: string }>(second).hits.map(h => h.id)).toEqual(['embedding.md'])
  })

  it('matches keywords that appear only in the note body', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-body-only'),
      name: 'wiki_search',
      arguments: { query: 'dense vector' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string; title: string }>(result).hits
    expect(hits.some(h => h.id === 'embedding.md')).toBe(true)
    expect(hits.every(h => !Object.hasOwn(h, 'body'))).toBe(true)
  })

  it('OR-matches long queries and ranks by field-weighted score', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    // A term absent from the whole vault must not void the note that matched
    // the rest — under AND semantics this query returned nothing.
    const partial = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-partial'),
      name: 'wiki_search',
      arguments: { query: 'retrieval absent-xyzzy' },
    })
    if (partial.isError) throw new Error('expected wiki_search success')
    const partialHits = searchPage<{ id: string; score: number }>(partial).hits
    // RAG.md matches 'retrieval' lexically; embedding.md matches nothing but
    // is linked from RAG.md, so the graph boost surfaces it second.
    expect(partialHits.map(h => h.id)).toEqual(['concepts/RAG.md', 'embedding.md'])
    expect(partialHits[0].score).toBeGreaterThan(partialHits[1].score)

    // 'rag' hits the embedding note's body AND backlink field plus its own
    // title/id; 'vector' only appears in embedding.md's body. The note that
    // matches both terms in heavier fields ranks first.
    const ranked = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-ranked'),
      name: 'wiki_search',
      arguments: { query: 'rag vector' },
    })
    if (ranked.isError) throw new Error('expected wiki_search success')
    const rankedHits = searchPage<{ id: string; score: number }>(ranked).hits
    expect(rankedHits[0].id).toBe('embedding.md')
    expect(rankedHits.map(h => h.id)).toContain('concepts/RAG.md')
    expect(rankedHits.every(h => typeof h.score === 'number' && h.score > 0)).toBe(true)

    // Field weighting: 'embedding' appears in embedding.md's id+title (×3)
    // and body, but only as a body link inside RAG.md — the title hit wins.
    const fielded = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-fielded'),
      name: 'wiki_search',
      arguments: { query: 'embedding' },
    })
    if (fielded.isError) throw new Error('expected wiki_search success')
    const fieldedHits = searchPage<{ id: string }>(fielded).hits
    expect(fieldedHits[0].id).toBe('embedding.md')
  })

  it('reports the pre-cap match count and whether the cap cut the list', async () => {
    const vault = await makeWideVault(3)
    const ctx = await boot(vault, false, 2)

    const capped = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-capped'),
      name: 'wiki_search',
      arguments: { query: 'zephyr-token' },
    })
    if (capped.isError) throw new Error('expected wiki_search success')
    const page = searchPage<{ id: string; score: number }>(capped)
    // All three notes match, but only the two best-ranked come back. `total`
    // has to say three, or a caller cannot tell a capped list from a complete
    // one and will stop reading too early.
    expect(page.hits.map(hit => hit.id)).toEqual(['note-02.md', 'note-01.md'])
    expect(page.total).toBe(3)
    expect(page.truncated).toBe(true)
    expect(page.hits[0].score).toBeGreaterThan(page.hits[1].score)

    const complete = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-complete'),
      name: 'wiki_search',
      arguments: { query: 'note-00' },
    })
    if (complete.isError) throw new Error('expected wiki_search success')
    const single = searchPage<{ id: string }>(complete)
    expect(single.hits.map(hit => hit.id)).toEqual(['note-00.md'])
    expect(single.total).toBe(1)
    expect(single.truncated).toBe(false)
  })

  it('finds an exact title across the full vault independently of broad search caps', async () => {
    const vault = await makeWideVault(25)
    await writeFile(join(vault, 'zz-current.md'), '---\ntitle: 用户偏好\n---\n\nzephyr-token.\n')
    const ctx = await boot(vault, false, 2)
    const broad = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('broad-title'), name: 'wiki_search', arguments: { query: 'zephyr-token' } })
    expect(searchPage(broad).truncated).toBe(true)
    const exact = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('exact-title'), name: 'wiki_search', arguments: { query: 'zephyr-token', exactTitle: '用户偏好' } })
    expect(exact.isError).toBe(false)
    expect(searchPage<{ id: string }>(exact)).toMatchObject({ hits: [{ id: 'zz-current.md' }], total: 1, truncated: false })
    const empty = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('exact-empty'), name: 'wiki_search', arguments: { query: 'zephyr-token', exactTitle: '不存在的标题' } })
    expect(searchPage(empty)).toMatchObject({ hits: [], total: 0, truncated: false })
  })

  it('degrades to lexical hits when the semantic layer returns malformed output', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    ctx.tools.register(defineTool({
      name: 'wiki_semantic_search',
      description: 'stub',
      parameters: { query: { type: 'string', required: true } },
      output: {
        schema: { type: 'json' },
        // Deliberately malformed JSON: the lexical index still returns valid
        // results and the caller is told semantic fusion failed.
        render: () => [{ type: 'text', text: '{not json' }],
      },
      async execute() {
        return []
      },
    }))
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-malformed-semantic'),
      name: 'wiki_search',
      arguments: { query: 'rag' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_search success')
    const page = searchPage<{ id: string }>(result)
    expect(page.hits.map(h => h.id)).toContain('concepts/RAG.md')
    expect(page.fused).toBe(false)
    expect(page.semantic).toBe('error')
  })

  it('degrades to lexical hits when the semantic layer errors', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    ctx.tools.register(defineTool({
      name: 'wiki_semantic_search',
      description: 'stub',
      parameters: { query: { type: 'string', required: true } },
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        throw new Error('embeddings endpoint down')
      },
    }))
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-semantic-down'),
      name: 'wiki_search',
      arguments: { query: 'rag' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string }>(result).hits
    expect(hits.map(h => h.id)).toContain('concepts/RAG.md')
  })

  it('lifts a semantic-only note into wiki_search via fusion', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-fusion-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'a.md'), '# Alpha\n\nzephyr-token appears here.\n')
    await writeFile(join(vault, 'shared', 'notes', 'b.md'), '# Beta\n\nNo shared keywords here.\n')
    const ctx = await boot(vault)
    ctx.tools.register(defineTool({
      name: 'wiki_semantic_search',
      description: 'stub semantic search',
      parameters: { query: { type: 'string', required: true } },
      output: {
        schema: { type: 'json' },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return [{ id: 'shared/notes/b.md', score: 0.9 }]
      },
    }))

    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-fusion-lift'),
      name: 'wiki_search',
      arguments: { query: 'zephyr-token' },
    })
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected wiki_search success')
    const page = searchPage<{ id: string }>(result)
    expect(page.hits.map(h => h.id)).toContain('shared/notes/a.md')
    expect(page.hits.map(h => h.id)).toContain('shared/notes/b.md')
  })

  it('resolves bare-filename links across nested directories', async () => {
    const vault = await makeNestedVault()
    const ctx = await boot(vault)

    // wiki_read must follow [[b]] to shared/notes/b.md.
    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-nested-a'),
      name: 'wiki_read',
      arguments: { id: 'shared/notes/a.md' },
    })
    if (read.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(read)) as { links: string[]; linkedNotes: { id: string }[] }
    expect(note.links).toContain('b')
    expect(note.linkedNotes.map(n => n.id)).toContain('shared/notes/b.md')

    // buildIndex must record the backlink: searching b's id surfaces a.
    const search = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-nested-beta'),
      name: 'wiki_search',
      arguments: { query: 'beta' },
    })
    if (search.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string; backlinks: string[] }>(search).hits
    const beta = hits.find(h => h.id === 'shared/notes/b.md')
    expect(beta?.backlinks).toContain('shared/notes/a.md')

    // Graph boost: 'zephyr-token' appears only in a.md, but b.md is linked
    // from it, so it must surface in the results.
    const boosted = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-nested-boost'),
      name: 'wiki_search',
      arguments: { query: 'zephyr-token' },
    })
    if (boosted.isError) throw new Error('expected wiki_search success')
    const boostedHits = searchPage<{ id: string }>(boosted).hits
    expect(boostedHits.map(h => h.id)).toEqual(['shared/notes/a.md', 'shared/notes/b.md'])
  })

  it('appends to a note while preserving frontmatter', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const writeResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-rag'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'New insight.' },
    })
    expect(writeResult.isError).toBe(false)
    if (writeResult.isError) throw new Error('expected wiki_write success')

    const readResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-rag-after-write'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    expect(readResult.isError).toBe(false)
    if (readResult.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(readResult)) as { body: string; frontmatter: Record<string, unknown> }
    expect(note.body).toContain('New insight.')
    expect(note.body).toMatch(/## \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    expect(note.frontmatter.tags).toEqual(['llm', 'architecture'])
  })

  it('stamps created on a new note, updated on append, and skips the time header for headed content', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    // New note whose content opens with its own heading: frontmatter gains
    // `created`, and no bare `## <time>` header is inserted above it.
    const create = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('create-headed'),
      name: 'wiki_write',
      arguments: { id: 'concepts/headed.md', content: '# Headed\n\nFirst body.' },
    })
    expect(create.isError).toBe(false)
    let raw = await readFile(join(vault, 'concepts', 'headed.md'), 'utf8')
    expect(raw).toMatch(/^---\n[\s\S]*created: '?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    expect(raw).not.toMatch(/## \d{4}-\d{2}-\d{2}T/)
    expect(raw).toContain('# Headed\n\nFirst body.')

    // A later append refreshes `updated` while `created` stays put, and plain
    // text still earns the timestamped section header curators rely on.
    const append = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('append-plain'),
      name: 'wiki_write',
      arguments: { id: 'concepts/headed.md', content: 'Plain tail.' },
    })
    expect(append.isError).toBe(false)
    raw = await readFile(join(vault, 'concepts', 'headed.md'), 'utf8')
    expect(raw).toMatch(/created: '?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    expect(raw).toMatch(/updated: '?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    expect(raw).toMatch(/## \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00\n\nPlain tail\./)
  })

  it('keeps overwrite author-owned: created is only stamped on append', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    // Overwrite replaces the whole file, so its frontmatter is the caller's to
    // compose — `memory_capture` supplies its own `created`. A bare overwrite
    // must not gain lifetime fields the author never wrote, and the result
    // reports none.
    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('overwrite-authored'),
      name: 'wiki_write',
      arguments: {
        id: 'concepts/authored.md',
        mode: 'overwrite',
        content: '---\ntitle: Authored\n---\n\n# Authored\n\nBody text.\n',
      },
    })
    if (write.isError) throw new Error('expected wiki_write success')
    const result = JSON.parse(resultText(write)) as { created?: string; updated?: string }
    expect(result.created).toBeUndefined()
    expect(result.updated).toBeUndefined()

    const raw = await readFile(join(vault, 'concepts', 'authored.md'), 'utf8')
    expect(raw).toContain('title: Authored')
    expect(raw).not.toContain('created:')
    expect(raw).not.toContain('updated:')
  })

  it('keeps existing frontmatter fields on overwrite and stamps updated', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const seed = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('overwrite-seed'),
      name: 'wiki_write',
      arguments: {
        id: 'concepts/merged.md',
        mode: 'overwrite',
        content: '---\ntitle: Merged\ncreated: 2026-01-02T03:04:05+08:00\ntags:\n  - alpha\n---\n\n# Merged\n\nSeed body.\n',
      },
    })
    if (seed.isError) throw new Error('expected seed wiki_write success')

    const overwrite = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('overwrite-merge'),
      name: 'wiki_write',
      arguments: { id: 'concepts/merged.md', mode: 'overwrite', content: '# Merged\n\nReplacement body.\n' },
    })
    if (overwrite.isError) throw new Error('expected overwrite wiki_write success')

    const raw = await readFile(join(vault, 'concepts', 'merged.md'), 'utf8')
    expect(raw).toContain('title: Merged')
    expect(raw).toContain("created: '2026-01-02T03:04:05+08:00'")
    expect(raw).toContain('- alpha')
    expect(raw).toMatch(/updated: '\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00'/)
    expect(raw).toContain('Replacement body.')
  })

  it('lets overwrite-supplied frontmatter keys win over existing ones', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const seed = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('overwrite-seed-override'),
      name: 'wiki_write',
      arguments: {
        id: 'concepts/override.md',
        mode: 'overwrite',
        content: '---\ntitle: Old\ntags:\n  - alpha\n---\n\n# Old\n\nSeed body.\n',
      },
    })
    if (seed.isError) throw new Error('expected seed wiki_write success')

    const overwrite = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('overwrite-override'),
      name: 'wiki_write',
      arguments: {
        id: 'concepts/override.md',
        mode: 'overwrite',
        content: '---\ntitle: New\n---\n\n# New\n\nBody.\n',
      },
    })
    if (overwrite.isError) throw new Error('expected overwrite wiki_write success')

    const raw = await readFile(join(vault, 'concepts', 'override.md'), 'utf8')
    expect(raw).toContain('title: New')
    expect(raw).not.toContain('title: Old')
    expect(raw).toContain('- alpha')
  })

  it('emits exactly one blank line between merged frontmatter and body', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const seed = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('spacing-seed'),
      name: 'wiki_write',
      arguments: {
        id: 'concepts/spacing.md',
        mode: 'overwrite',
        content: '---\ntitle: Spacing\n---\n\n# Spacing\n\nSeed.\n',
      },
    })
    if (seed.isError) throw new Error('expected seed wiki_write success')

    // Caller omits the blank line after its own frontmatter; the merged write
    // must still land exactly one blank line between `---` and the body.
    const overwrite = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('spacing-overwrite'),
      name: 'wiki_write',
      arguments: { id: 'concepts/spacing.md', mode: 'overwrite', content: '---\nx-key: 1\n---\n# Spacing\n\nNew body.\n' },
    })
    if (overwrite.isError) throw new Error('expected overwrite wiki_write success')

    const raw = await readFile(join(vault, 'concepts', 'spacing.md'), 'utf8')
    expect(raw).toMatch(/---\n[^-][\s\S]*?\n---\n\n# Spacing\n\nNew body\./)
    expect(raw).not.toMatch(/---\n\n\n/)
  })

  it('shares one timestamp section between same-second appends', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const first = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('same-second-1'),
      name: 'wiki_write',
      arguments: { id: 'concepts/journal.md', content: 'First entry.' },
    })
    if (first.isError) throw new Error('expected first wiki_write success')
    const second = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('same-second-2'),
      name: 'wiki_write',
      arguments: { id: 'concepts/journal.md', content: 'Second entry.' },
    })
    if (second.isError) throw new Error('expected second wiki_write success')

    const raw = await readFile(join(vault, 'concepts', 'journal.md'), 'utf8')
    const headings = raw.match(/^## .+$/gm) ?? []
    expect(new Set(headings).size).toBe(headings.length)
    expect(raw).toContain('First entry.')
    expect(raw).toContain('Second entry.')
  })

  it('refuses an update-only write to a missing note without creating it or its directory', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-require-existing-missing'),
      name: 'wiki_write',
      arguments: { id: 'concepts/missing.md', content: 'must not create', requireExisting: true },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_write failure')
    expect(result.error.message).toContain('note "concepts/missing.md" does not exist')
    expect(result.error.message).not.toContain(vault)

    // No note and no half-created parent directory survive the refusal.
    await expect(stat(join(vault, 'concepts', 'missing.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    const created = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-require-existing-missing-nested'),
      name: 'wiki_write',
      arguments: { id: 'fresh/nested.md', content: 'must not create', requireExisting: true },
    })
    expect(created.isError).toBe(true)
    if (!created.isError) throw new Error('expected wiki_write failure')
    expect(await readdir(vault)).toEqual(['concepts', 'embedding.md'])
  })

  it('appends through an update-only write to an existing note and preserves its frontmatter', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-require-existing'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'Update-only addition.', requireExisting: true },
    })
    expect(write.isError).toBe(false)
    if (write.isError) throw new Error('expected wiki_write success')

    const raw = await readFile(join(vault, 'concepts', 'RAG.md'), 'utf8')
    expect(raw).toContain('Update-only addition.')
    expect(raw).toContain('RAG combines [[embedding]] retrieval with LLM generation.')

    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-require-existing'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    expect(read.isError).toBe(false)
    if (read.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(read)) as { frontmatter: Record<string, unknown> }
    expect(note.frontmatter.tags).toEqual(['llm', 'architecture'])
  })

  it('rejects a note id that uses backslashes as separators', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    for (const [callId, name, id] of [
      ['read-backslash-id', 'wiki_read', 'concepts\\RAG.md'],
      ['write-backslash-id', 'wiki_write', 'concepts\\new.md'],
    ] as const) {
      const result = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId(callId),
        name,
        arguments: { id, content: 'must not write' },
      })
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error(`expected ${name} failure`)
      expect(result.error.message).toContain('must not contain a backslash')
      expect(result.error.message).not.toContain(vault)
    }
    // The refused write never landed anywhere in the vault.
    expect(await readdir(vault)).toEqual(['concepts', 'embedding.md'])
  })

  it('resolves a link target that uses Windows-style separators', async () => {
    const vault = await makeVault()
    await writeFile(join(vault, 'concepts', 'windows-links.md'), '# Windows links\n\nSee [[concepts\\RAG]] for details.\n')
    const ctx = await boot(vault)

    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-windows-link'),
      name: 'wiki_read',
      arguments: { id: 'concepts/windows-links.md' },
    })
    expect(read.isError).toBe(false)
    if (read.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(read)) as { links: string[]; linkedNotes: { id: string }[] }
    expect(note.links).toContain('concepts\\RAG')
    expect(note.linkedNotes.map(linked => linked.id)).toEqual(['concepts/RAG.md'])
  })

  it('fails wiki_write with a stale baseVersion instead of silently overwriting', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const readResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-for-version'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    expect(readResult.isError).toBe(false)
    if (readResult.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(readResult)) as { version: string }
    expect(note.version).toMatch(/^[0-9a-f]{40}$/)

    // An uncoordinated writer changes the note between read and write.
    await writeFile(join(vault, 'concepts', 'RAG.md'), 'changed externally\n')

    const conflict = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-stale-version'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'x', baseVersion: note.version },
    })
    expect(conflict.isError).toBe(true)

    // Re-reading yields the new version; a write against it succeeds.
    const reread = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('reread-after-conflict'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    expect(reread.isError).toBe(false)
    if (reread.isError) throw new Error('expected wiki_read success')
    const current = JSON.parse(resultText(reread)) as { version: string }

    const matching = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-matching-version'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'after external change', baseVersion: current.version },
    })
    expect(matching.isError).toBe(false)
  })

  it('returns the written version so a caller can chain writes without re-reading', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)

    const first = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-version-first'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'First insight.' },
    })
    if (first.isError) throw new Error('expected wiki_write success')
    const written = JSON.parse(resultText(first)) as { id: string; mode: string; bytes: number; version: string }
    expect(written.id).toBe('concepts/RAG.md')
    expect(written.mode).toBe('append')
    expect(written.version).toMatch(/^[0-9a-f]{40}$/)

    // The fingerprint is the one `wiki_read` reports for the same bytes, so it
    // is replayable as `baseVersion` — that equivalence is the whole point of
    // returning it here instead of forcing a read round-trip.
    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-after-versioned-write'),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    if (read.isError) throw new Error('expected wiki_read success')
    expect((JSON.parse(resultText(read)) as { version: string }).version).toBe(written.version)

    const chained = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-version-chained'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'Overwritten body.', mode: 'overwrite', baseVersion: written.version },
    })
    expect(chained.isError).toBe(false)
    if (chained.isError) throw new Error('expected chained wiki_write success')
    const next = JSON.parse(resultText(chained)) as { mode: string; bytes: number; version: string }
    expect(next.mode).toBe('overwrite')
    expect(next.bytes).toBe(Buffer.byteLength(await readFile(join(vault, 'concepts', 'RAG.md'), 'utf8'), 'utf8'))
    expect(next.version).not.toBe(written.version)

    const stale = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-version-stale'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'Lost update.', baseVersion: written.version },
    })
    expect(stale.isError).toBe(true)
    if (!stale.isError) throw new Error('expected stale wiki_write failure')
    expect(stale.error.message).toContain('changed since it was read')
  })

  it('rejects paths outside the vault root', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('escape-attempt'),
      name: 'wiki_read',
      arguments: { id: '../embedding.md' },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_read failure')
    expect(result.error.message).toContain('path "../embedding.md" is outside the vault root')
    expect(result.error.message).not.toContain(vault)
  })

  it('reports a vault root that does not exist yet as a missing note', async () => {
    const vault = join(await mkdtemp(join(tmpdir(), 'dsh-memory-vault-absent-')), 'never-created')
    vaults.push(vault)
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-absent-vault'),
      name: 'wiki_read',
      arguments: { id: 'shared/notes/x.md' },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_read failure')
    // The raw ENOENT from realpath(VAULT) carries the absolute host path and
    // the syscall name; a caller that reads before the first write must see
    // the same "no such note" it would get for a missing file in a vault that
    // already exists.
    expect(result.error.message).toContain('no such note')
    expect(result.error.message).not.toContain(vault)
  })

  it('rejects reads and writes through a symlink or junction that leaves the vault', async () => {
    const vault = await makeVault()
    const outside = await mkdtemp(join(tmpdir(), 'dsh-memory-outside-'))
    await writeFile(join(outside, 'secret.md'), 'outside\n')
    await symlink(outside, join(vault, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const ctx = await boot(vault)

    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('symlink-read'),
      name: 'wiki_read',
      arguments: { id: 'escape/secret.md' },
    })
    expect(read.isError).toBe(true)
    if (!read.isError) throw new Error('expected symlink wiki_read failure')
    expect(read.error.message).toContain('path "escape/secret.md" resolves outside the vault root')
    expect(read.error.message).not.toContain(vault)
    expect(read.error.message).not.toContain(outside)

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('symlink-write'),
      name: 'wiki_write',
      arguments: { id: 'escape/new.md', content: 'must not escape' },
    })
    expect(write.isError).toBe(true)
    if (!write.isError) throw new Error('expected symlink wiki_write failure')
    expect(write.error.message).toContain('path "escape/new.md" resolves outside the vault root')
    expect(write.error.message).not.toContain(vault)
    expect(write.error.message).not.toContain(outside)
    await expect(readFile(join(outside, 'new.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(outside, { recursive: true, force: true })
  })

  it.skipIf(process.platform === 'win32')('rejects writing through a file symlink whose target leaves the vault', async () => {
    const vault = await makeVault()
    const outside = await mkdtemp(join(tmpdir(), 'dsh-memory-outside-'))
    const outsideNote = join(outside, 'secret.md')
    await writeFile(outsideNote, 'outside\n')
    await symlink(outsideNote, join(vault, 'escape-file.md'))
    const ctx = await boot(vault)

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('symlink-file-write'),
      name: 'wiki_write',
      arguments: { id: 'escape-file.md', content: 'must not escape' },
    })
    expect(write.isError).toBe(true)
    if (!write.isError) throw new Error('expected wiki_write failure')
    expect(write.error.message).toContain('path "escape-file.md" resolves outside the vault root')
    expect(write.error.message).not.toContain(vault)
    expect(write.error.message).not.toContain(outside)
    expect(await readFile(outsideNote, 'utf8')).toBe('outside\n')
    await rm(outside, { recursive: true, force: true })
  })

  it('defaults the vault to the calling session workspace under .dsh/memory', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-memory-workspace-'))
    const ctx = await boot()
    const agent = { session: { header: { cwd: workspace } } } as never

    const writeResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-workspace-note'),
      name: 'wiki_write',
      arguments: { id: 'daily/2026-09-24.md', content: 'Workspace note.' },
      agent,
    })
    expect(writeResult.isError).toBe(false)
    if (writeResult.isError) throw new Error('expected wiki_write success')

    const memoryFile = join(workspace, '.dsh', 'memory', 'daily', '2026-09-24.md')
    const text = await readFile(memoryFile, 'utf8')
    expect(text).toContain('Workspace note.')

    const readResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-workspace-note'),
      name: 'wiki_read',
      arguments: { id: 'daily/2026-09-24.md' },
      agent,
    })
    expect(readResult.isError).toBe(false)
    if (readResult.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(readResult)) as { id: string }
    expect(note.id).toBe('daily/2026-09-24.md')
  })

  it('reports mtime and flags external modification via modifiedExternally', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const notePath = join(vault, 'concepts', 'RAG.md')
    const read = (callId: string) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(callId),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })

    // First observation records the mtime and reports no external change.
    const first = await read('mtime-first')
    if (first.isError) throw new Error('expected wiki_read success')
    const firstNote = JSON.parse(resultText(first)) as { mtime?: string; modifiedExternally?: boolean }
    expect(firstNote.mtime).toMatch(/\+08:00$/)
    expect(firstNote.modifiedExternally).toBe(false)

    // A repeat read with no write stays clean.
    const again = await read('mtime-again')
    if (again.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(again)).modifiedExternally).toBe(false)

    // An uncoordinated writer (Obsidian) bumps mtime; the next read flags it.
    await new Promise(resolve => setTimeout(resolve, 20))
    await writeFile(notePath, `${await readFile(notePath, 'utf8')}\nexternal edit\n`)
    const flagged = await read('mtime-flagged')
    if (flagged.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(flagged)).modifiedExternally).toBe(true)
  })

  it('does not flag the plugin\'s own wiki_write as an external modification', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const read = (callId: string) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(callId),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })

    const first = await read('own-first')
    if (first.isError) throw new Error('expected wiki_read success')

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('own-write'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'plugin-authored change' },
    })
    if (write.isError) throw new Error('expected wiki_write success')

    // The write bumped mtime on disk, but the write itself re-recorded it, so
    // the next read must not cry wolf.
    const after = await read('own-after')
    if (after.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(after)).modifiedExternally).toBe(false)
  })

  it('scopes modifiedExternally per note, not per vault', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const ragRead = (callId: string) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(callId),
      name: 'wiki_read',
      arguments: { id: 'concepts/RAG.md' },
    })
    const embeddingRead = (callId: string) => ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId(callId),
      name: 'wiki_read',
      arguments: { id: 'embedding.md' },
    })

    await ragRead('scope-rag-1')
    await embeddingRead('scope-emb-1')

    // A write to one note must not flag its neighbour.
    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('scope-write'),
      name: 'wiki_write',
      arguments: { id: 'concepts/RAG.md', content: 'unrelated update' },
    })
    if (write.isError) throw new Error('expected wiki_write success')

    const neighbour = await embeddingRead('scope-emb-2')
    if (neighbour.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(neighbour)).modifiedExternally).toBe(false)
  })

  it('normalizes created/updated to +08:00 on overwrite writes', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('norm-overwrite'),
      name: 'wiki_write',
      arguments: {
        id: 'norm-target.md',
        mode: 'overwrite',
        content: '---\ncreated: \'2026-10-06T08:18:03.391Z\'\nupdated: \'2026-10-06T08:00:00+00:00\'\n---\n\n# Norm\n\nBody.\n',
      },
    })
    if (result.isError) throw new Error('expected wiki_write success')
    const text = await readFile(join(vault, 'norm-target.md'), 'utf8')
    expect(text).toContain('2026-10-06T16:18:03+08:00')
    expect(text).toContain('2026-10-06T16:00:00+08:00')
    expect(text).not.toContain('Z\'')
    expect(text).not.toContain('+00:00')

    // Already-normalized second-precision +08:00 input passes through untouched.
    const stable = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('norm-stable'),
      name: 'wiki_write',
      arguments: {
        id: 'norm-stable.md',
        mode: 'overwrite',
        content: '---\ncreated: \'2026-10-06T16:18:03+08:00\'\n---\n\n# Stable\n',
      },
    })
    if (stable.isError) throw new Error('expected wiki_write success')
    const stableText = await readFile(join(vault, 'norm-stable.md'), 'utf8')
    expect(stableText).toContain('created: \'2026-10-06T16:18:03+08:00\'')
  })

  it('normalizes timestamps on append and leaves unparseable values alone', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-vault-norm-'))
    await writeFile(
      join(vault, 'a.md'),
      '---\ncreated: \'2026-10-06T08:18:03.391Z\'\ncustom: not-a-date\n---\n\n# A\n',
    )
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('norm-append'),
      name: 'wiki_write',
      arguments: { id: 'a.md', content: 'appended.' },
    })
    if (result.isError) throw new Error('expected wiki_write success')
    const text = await readFile(join(vault, 'a.md'), 'utf8')
    expect(text).toContain('2026-10-06T16:18:03+08:00')
    // `updated` is managed: every append stamps the current +08:00 time.
    expect(text).toMatch(/updated: '?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00/)
    expect(text).toContain('not-a-date')
    expect(text).toContain('appended.')
  })

  it('indexes .dsh notes only when indexHiddenDirs is enabled', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-memory-hidden-'))
    const hidden = join(workspace, '.dsh', 'memory')
    await mkdir(hidden, { recursive: true })
    await writeFile(join(hidden, 'secret.md'), '# Hidden note\n\nUnder the workspace dot directory.\n')

    const offCtx = await boot(workspace)
    const missResult = await offCtx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-hidden-off'),
      name: 'wiki_search',
      arguments: { query: 'Hidden' },
    })
    expect(missResult.isError).toBe(false)
    if (missResult.isError) throw new Error('expected wiki_search success')
    expect(JSON.parse(resultText(missResult))).toEqual({ hits: [], total: 0, truncated: false, fused: false, semantic: 'unavailable' })

    await offCtx.fiber.dispose()
    context = undefined

    const onCtx = await boot(workspace, true)
    const hitResult = await onCtx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('search-hidden-on'),
      name: 'wiki_search',
      arguments: { query: 'Hidden' },
    })
    expect(hitResult.isError).toBe(false)
    if (hitResult.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string }>(hitResult).hits
    expect(hits.some(h => h.id === '.dsh/memory/secret.md')).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('skips an unreadable note in search and reports it as a structured read error', async () => {
    const vault = await makeVault()
    await writeFile(join(vault, 'open.md'), '# Open\n\nzephyr-token here.\n')
    const locked = join(vault, 'locked.md')
    await writeFile(locked, '# Locked\n\nzephyr-token here too.\n')
    await chmod(locked, 0o000)
    try {
      const ctx = await boot(vault)

      // Search indexes what it can read instead of failing the whole call.
      const search = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('search-skip-unreadable'),
        name: 'wiki_search',
        arguments: { query: 'zephyr-token' },
      })
      expect(search.isError).toBe(false)
      if (search.isError) throw new Error('expected wiki_search success')
      const page = searchPage<{ id: string }>(search)
      expect(page.hits.map(hit => hit.id)).toEqual(['open.md'])
      expect(page.total).toBe(1)

      // Reading the unreadable note itself still fails, with a vault-relative
      // message that does not leak the host path.
      const read = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('read-skip-unreadable'),
        name: 'wiki_read',
        arguments: { id: 'locked.md' },
      })
      expect(read.isError).toBe(true)
      if (!read.isError) throw new Error('expected wiki_read failure')
      expect(read.error.message).toContain('cannot read note "locked.md"')
      expect(read.error.message).not.toContain(vault)
    } finally {
      await chmod(locked, 0o644)
    }
  })

  it.skipIf(process.platform === 'win32')('skips an unreadable directory subtree instead of failing search', async () => {
    const vault = await makeVault()
    const lockedDir = join(vault, 'locked-dir')
    await mkdir(lockedDir)
    await writeFile(join(lockedDir, 'inside.md'), '# Inside\n\nzephyr-token buried.\n')
    await chmod(lockedDir, 0o000)
    try {
      const ctx = await boot(vault)
      const search = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('search-skip-unreadable-dir'),
        name: 'wiki_search',
        arguments: { query: 'zephyr-token' },
      })
      expect(search.isError).toBe(false)
      if (search.isError) throw new Error('expected wiki_search success')
      expect(searchPage<{ id: string }>(search)).toEqual({ hits: [], total: 0, truncated: false, fused: false, semantic: 'unavailable' })
    } finally {
      await chmod(lockedDir, 0o755)
    }
  })

  it.skipIf(process.platform === 'win32')('reports a directory target as a structured read error', async () => {
    const vault = await makeVault()
    await mkdir(join(vault, 'folder.md'))
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-directory'),
      name: 'wiki_read',
      arguments: { id: 'folder.md' },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_read failure')
    expect(result.error.message).toContain('cannot read note "folder.md"')
    expect(result.error.message).toContain('path is a directory')
    expect(result.error.message).not.toContain(vault)
  })

  it('rejects a note id containing a NUL byte with a structured error', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-nul-id'),
      name: 'wiki_read',
      arguments: { id: 'bad\u0000.md' },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_read failure')
    expect(result.error.message).toContain('must not contain a NUL byte')
  })

  it.skipIf(process.platform === 'win32')('writes through an in-vault symlink and keeps the link intact', async () => {
    const vault = await makeVault()
    const target = join(vault, 'alias-target.md')
    await writeFile(target, '# Target\n\nOriginal body.\n')
    await symlink('alias-target.md', join(vault, 'alias.md'))
    const ctx = await boot(vault)

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-symlink'),
      name: 'wiki_write',
      arguments: { id: 'alias.md', content: 'Appended through the link.' },
    })
    expect(write.isError).toBe(false)
    if (write.isError) throw new Error('expected wiki_write success')

    // The alias stays a symlink and the bytes land in the linked note.
    expect((await lstat(join(vault, 'alias.md'))).isSymbolicLink()).toBe(true)
    const text = await readFile(target, 'utf8')
    expect(text).toContain('Original body.')
    expect(text).toContain('Appended through the link.')
  })

  it.skipIf(process.platform === 'win32')('refuses to write through a broken symlink', async () => {
    const vault = await makeVault()
    await symlink('missing.md', join(vault, 'broken.md'))
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-broken-symlink'),
      name: 'wiki_write',
      arguments: { id: 'broken.md', content: 'must not create the target' },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected wiki_write failure')
    expect(result.error.message).toContain('broken symbolic link')
    await expect(stat(join(vault, 'missing.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')('preserves the note permission mode across an append write', async () => {
    const vault = await makeVault()
    const notePath = join(vault, 'readonly.md')
    await writeFile(notePath, '# Readonly\n\nOriginal.\n')
    await chmod(notePath, 0o444)
    const ctx = await boot(vault)

    const write = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('write-readonly'),
      name: 'wiki_write',
      arguments: { id: 'readonly.md', content: 'Appended despite read-only bits.' },
    })
    expect(write.isError).toBe(false)
    if (write.isError) throw new Error('expected wiki_write success')

    // rename replaces the inode, so the staged file must carry the old mode.
    expect((await stat(notePath)).mode & 0o777).toBe(0o444)
    expect(await readFile(notePath, 'utf8')).toContain('Appended despite read-only bits.')
  })

  it.skipIf(process.platform === 'win32')('reports an unwritable vault directory without leaking a temp file', async () => {
    const vault = await makeVault()
    const readOnlyDir = join(vault, 'read-only')
    await mkdir(readOnlyDir)
    await chmod(readOnlyDir, 0o555)
    try {
      const ctx = await boot(vault)
      const result = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('write-unwritable-dir'),
        name: 'wiki_write',
        arguments: { id: 'read-only/new.md', content: 'must not be staged' },
      })
      expect(result.isError).toBe(true)
      if (!result.isError) throw new Error('expected wiki_write failure')
      expect(result.error.message).toContain('cannot write note "read-only/new.md"')
      expect(result.error.message).toContain('permission denied')
      expect(result.error.message).not.toContain(vault)
      expect(await readdir(readOnlyDir)).toEqual([])
    } finally {
      await chmod(readOnlyDir, 0o755)
    }
  })

  it('accepts a valid extensions list passed through extra config lines', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, false, undefined, ['    extensions: [".md"]'])
    expect(ctx.tools.schemas().some(schema => schema.name === 'wiki_read')).toBe(true)
  })

  it('refuses to register the wiki tools when extensions is an empty list', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault, false, undefined, ['    extensions: []'])
    const names = ctx.tools.schemas().map(schema => schema.name)
    expect(names).not.toContain('wiki_read')
    expect(names).not.toContain('wiki_search')
    expect(names).not.toContain('wiki_write')
  })

  it('exposes memory_forget alongside the wiki tools', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const names = ctx.tools.schemas().map(s => s.name)
    expect(names).toContain('memory_forget')
  })

  it('archives a note to archive/<id> and preserves created/updated timestamps', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-forget-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'to-forget.md'), '---\ncreated: \'2026-10-01T10:00:00+08:00\'\nupdated: \'2026-10-02T10:00:00+08:00\'\n---\n\n# To Forget\n\nOriginal body.\n')
    const ctx = await boot(vault)

    const readResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('forget-read'),
      name: 'wiki_read',
      arguments: { id: 'shared/notes/to-forget.md' },
    })
    expect(readResult.isError).toBe(false)
    if (readResult.isError) throw new Error('expected wiki_read success')
    const note = JSON.parse(resultText(readResult)) as { version: string }

    const forgetResult = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('forget-execute'),
      name: 'memory_forget',
      arguments: { id: 'shared/notes/to-forget.md', baseVersion: note.version },
    })
    expect(forgetResult.isError).toBe(false)
    if (forgetResult.isError) throw new Error('expected memory_forget success')
    const archived = JSON.parse(resultText(forgetResult)) as { forgotten: boolean; id: string; archivedTo: string; version: string; created: string; updated: string }
    expect(archived.forgotten).toBe(true)
    expect(archived.id).toBe('shared/notes/to-forget.md')
    expect(archived.archivedTo).toBe('archive/shared/notes/to-forget.md')
    expect(archived.created).toBe('2026-10-01T10:00:00+08:00')
    expect(archived.updated).toBe('2026-10-02T10:00:00+08:00')

    await expect(stat(join(vault, 'shared', 'notes', 'to-forget.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    const archivedText = await readFile(join(vault, 'archive', 'shared', 'notes', 'to-forget.md'), 'utf8')
    expect(archivedText).toContain('archivedFrom: shared/notes/to-forget.md')
    expect(archivedText).toContain('Original body.')

    const archivedRead = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('forget-read-archived'),
      name: 'wiki_read',
      arguments: { id: 'archive/shared/notes/to-forget.md' },
    })
    expect(archivedRead.isError).toBe(false)
    if (archivedRead.isError) throw new Error('expected wiki_read success')
    const archivedNote = JSON.parse(resultText(archivedRead)) as { id: string; frontmatter: Record<string, unknown> }
    expect(archivedNote.id).toBe('archive/shared/notes/to-forget.md')
    expect(archivedNote.frontmatter.archivedFrom).toBe('shared/notes/to-forget.md')
  })

  it('refuses memory_forget with a stale baseVersion', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-forget-stale-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'stale.md'), '# Stale\n\nbody.\n')
    const ctx = await boot(vault)

    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('forget-stale'),
      name: 'memory_forget',
      arguments: { id: 'shared/notes/stale.md', baseVersion: '0'.repeat(40) },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected memory_forget failure')
    expect(result.error.message).toContain('changed since it was read')
    expect(await readFile(join(vault, 'shared', 'notes', 'stale.md'), 'utf8')).toContain('body.')
    await expect(stat(join(vault, 'archive', 'shared', 'notes', 'stale.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to forget a missing note', async () => {
    const vault = await makeVault()
    const ctx = await boot(vault)
    const result = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('forget-missing'),
      name: 'memory_forget',
      arguments: { id: 'shared/notes/missing.md', baseVersion: '0'.repeat(40) },
    })
    expect(result.isError).toBe(true)
    if (!result.isError) throw new Error('expected memory_forget failure')
    expect(result.error.message).toContain('no such note')
  })

  it('returns empty history and refuses restore when the vault has no git repo', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-history-nogit-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'x.md'), '# X\n\nbody.\n')
    const ctx = await boot(vault)

    const history = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('history-nogit'), name: 'wiki_history', arguments: { id: 'shared/notes/x.md' } })
    expect(history.isError).toBe(true)
    if (!history.isError) throw new Error('expected wiki_history failure')
    expect(history.error.message).toContain('no git repository')

    const restore = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('restore-nogit'), name: 'wiki_restore', arguments: { id: 'shared/notes/x.md', hash: '0'.repeat(40), baseVersion: '0'.repeat(40) } })
    expect(restore.isError).toBe(true)
    if (!restore.isError) throw new Error('expected wiki_restore failure')
    expect(restore.error.message).toContain('no git repository')
  })

  it('reports expired notes in wiki_read and wiki_search without changing unexpired notes', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-memory-ttl-'))
    vaults.push(vault)
    await mkdir(join(vault, 'shared', 'notes'), { recursive: true })
    await writeFile(join(vault, 'shared', 'notes', 'fresh.md'), '---\nexpires: 2099-12-31T23:59:59+08:00\n---\n\n# Fresh\n\nStill valid with ttl-marker.\n')
    await writeFile(join(vault, 'shared', 'notes', 'stale.md'), `---\nexpires: 2000-01-01T00:00:00+08:00\n---\n\n# Stale\n\nOld content with ttl-marker.\n`)
    await writeFile(join(vault, 'shared', 'notes', 'no-ttl.md'), '# No TTL\n\nNo expires field but has ttl-marker.\n')
    const ctx = await boot(vault)

    const freshRead = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('ttl-read-fresh'), name: 'wiki_read', arguments: { id: 'shared/notes/fresh.md' } })
    expect(freshRead.isError).toBe(false)
    if (freshRead.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(freshRead)).expired).toBe(false)

    const staleRead = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('ttl-read-stale'), name: 'wiki_read', arguments: { id: 'shared/notes/stale.md' } })
    expect(staleRead.isError).toBe(false)
    if (staleRead.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(staleRead)).expired).toBe(true)

    const noTtlRead = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('ttl-read-none'), name: 'wiki_read', arguments: { id: 'shared/notes/no-ttl.md' } })
    expect(noTtlRead.isError).toBe(false)
    if (noTtlRead.isError) throw new Error('expected wiki_read success')
    expect(JSON.parse(resultText(noTtlRead)).expired).toBe(false)

    const search = await ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('ttl-search'), name: 'wiki_search', arguments: { query: 'ttl-marker' } })
    expect(search.isError).toBe(false)
    if (search.isError) throw new Error('expected wiki_search success')
    const hits = searchPage<{ id: string; expired?: boolean }>(search).hits
    expect(hits).toHaveLength(3)
    const freshHit = hits.find(h => h.id === 'shared/notes/fresh.md')
    const staleHit = hits.find(h => h.id === 'shared/notes/stale.md')
    const noTtlHit = hits.find(h => h.id === 'shared/notes/no-ttl.md')
    expect(freshHit?.expired).toBe(false)
    expect(staleHit?.expired).toBe(true)
    expect(noTtlHit?.expired).toBe(false)
  })
})
