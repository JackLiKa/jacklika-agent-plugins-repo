/**
 * Whole-chain composition: the shipped bundle patch mounted for real.
 *
 * Every member package already has its own `loader-composition.spec.ts`, but
 * each of those mounts only two rows — the plugin under test plus the memory
 * filesystem it decorates. This spec instead mounts the bundle's real
 * `cordis.patch.yml`: all six rows, in patch order, with the shipped config and
 * no overrides, driving the vault the way a user gets it by default
 * (`<session cwd>/.plugins/memory/`).
 *
 * That is the only place the cross-layer contracts of the assembled ladder can
 * show themselves:
 *
 *   - queue keys its cross-process lock by the id scope already rewrote, so two
 *     agents writing the same private id never contend for one lock,
 *   - queue releases its lock when the filesystem write finishes,
 *   - git commits both the `shared/` write that survived scope and the
 *     `agents/<key>/` namespace write scope created,
 *   - curator's `memory_capture` reaches the vault through a nested dispatch,
 *     so a captured note is queued, written, and committed like any other,
 *   - every row resolves the same default vault from one session workspace.
 *
 * The lane test fails if scope stops namespacing private writes (or if queue
 * ever started keying on the raw id), which is the regression it guards.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import * as yaml from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import Include, { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as MemoryCurator from '@jacklika/dsh-memory-curator'
import * as MemoryGit from '@jacklika/dsh-memory-git'
import * as MemoryQueue from '@jacklika/dsh-memory-queue'
import * as MemoryScope from '@jacklika/dsh-memory-scope'
import * as ToolMemoryFilesystem from '@jacklika/dsh-tool-memory-filesystem'
import * as ToolMemoryGraph from '@jacklika/dsh-tool-memory-graph'
import * as ToolMemoryVector from '@jacklika/dsh-tool-memory-vector'

const execFileAsync = promisify(execFile)
const bundleRoot = fileURLToPath(new URL('..', import.meta.url))

interface ShippedRow {
  id?: string
  name?: string
  disabled?: boolean
  config?: Record<string, unknown>
}

/** The insert rows the shipped bundle patch declares, in patch order. */
function shippedRows(): ShippedRow[] {
  const text = readFileSync(join(bundleRoot, 'cordis.patch.yml'), 'utf8')
  const patches = yaml.load(text, { schema: entryListSchema }) as { insert?: ShippedRow[] }[]
  return patches.flatMap(patch => patch.insert ?? [])
}

let root: string | undefined
let context: Context | undefined
const temps: string[] = []

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/**
 * Boot the shipped patch as a real Loader tree.
 * @param queueTiming - shorten the queue's lock timings so a planted foreign
 *   lock fails fast. The row's identity, order, and remaining config stay
 *   exactly as shipped; only the timing knobs change.
 * @returns the booted context.
 */
async function boot(queueTiming = false, acceptance?: { mode: string; cwd: string; prefixes?: string[] }): Promise<Context> {
  const rows = shippedRows().map(row => acceptance && row.id === 'memory-scope'
    ? { ...row, config: {
      ...row.config,
      acceptanceMode: acceptance.mode,
      acceptanceCwd: acceptance.cwd,
      acceptanceWritePrefixes: acceptance.prefixes ?? [],
    } }
    : queueTiming && row.id === 'memory-queue'
    ? {
      ...row,
      config: {
        ...row.config,
        lockHeartbeatMs: 100,
        lockStaleMs: 5000,
        lockTimeoutMs: 800,
        lockRetryMs: 50,
      },
    }
    : row)

  root = await mkdtemp(join(tmpdir(), 'dsh-chain-loader-'))
  const configPath = join(root, 'cordis.yml')
  // The bundle must follow dsh-base, which supplies the tool runtime and the
  // system-prompt row; replicate those two ancestors the way a profile would.
  const entryList = [
    { name: '@deepseek-ai/dsh-system-prompt' },
    { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-tool-executor-native' },
    ...rows,
  ]
  await writeFile(configPath, yaml.dump(entryList))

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
    ['@jacklika/dsh-memory-queue', MemoryQueue],
    ['@jacklika/dsh-memory-git', MemoryGit],
    ['@jacklika/dsh-tool-memory-filesystem', ToolMemoryFilesystem],
    ['@jacklika/dsh-memory-curator', MemoryCurator],
    ['@jacklika/dsh-tool-memory-graph', ToolMemoryGraph],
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
  await expectRowsActive(ctx, rows)
  return ctx
}

/**
 * Fail when a shipped row never activated.
 *
 * `Entry._init()` catches an import failure, reports it through
 * `ctx.logger.error`, and leaves `fiber` undefined, so a resolved
 * `loader.await()` on its own says nothing about whether every enabled row is
 * actually running. Without this check a row can drop out of the bundle —
 * package renamed, module missing from the map, `apply` throwing — and the
 * whole-chain spec still reports green.
 */
async function expectRowsActive(ctx: Context, rows: ShippedRow[]): Promise<void> {
  const entries = [...ctx.loader.entries()]
  for (const row of rows) {
    if (row.disabled === true) continue
    const key = row.id ?? row.name
    const entry = entries.find(candidate => candidate.options.id === key)
    expect(entry, `shipped row ${key} is missing from the Loader tree`).toBeDefined()
    expect(entry?.fiber, `shipped row ${key} never activated`).toBeDefined()
    // Rethrows the config-validation or plugin-startup error, if any.
    await entry?.fiber?.await()
  }
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('')
}

/** The calling agent a tool dispatch carries; scope derives its key from `id`. */
function agent(id: string, cwd: string) {
  return { id, session: { header: { cwd } } } as never
}

/** The vault every row resolves when the session workspace is `cwd`. */
function vaultOf(cwd: string): string {
  return join(cwd, '.plugins', 'memory')
}

function write(
  ctx: Context,
  callId: string,
  id: string,
  workspace: string,
  content = `content of ${id}`,
  agentId = 'agent-1',
) {
  return ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(callId),
    name: 'wiki_write',
    arguments: { id, content },
    agent: agent(agentId, workspace),
  })
}

function capture(
  ctx: Context,
  callId: string,
  workspace: string,
  title: string,
  summary: string,
  agentId = 'agent-1',
) {
  return ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(callId),
    name: 'memory_capture',
    arguments: { title, summary },
    agent: agent(agentId, workspace),
  })
}

describe('acceptance capability boundary in the full bundle', () => {
  it('denies a pagination worker write and an indirect capture in read-only mode', async () => {
    const workspace = await temp('dsh-chain-acceptance-')
    const ctx = await boot(false, { mode: 'read-only', cwd: workspace })
    const direct = await write(ctx, 'worker-write', 'shared/notes/unauthorized.md', workspace)
    expect(direct.isError).toBe(true)
    if (direct.isError) expect(direct.error.info?.code).toBe('POLICY_DENIED')
    const indirect = await capture(ctx, 'worker-capture', workspace, 'unauthorized', 'must not write')
    expect(indirect.isError).toBe(true)
    if (indirect.isError) expect(indirect.error.info?.code).toBe('POLICY_DENIED')
    expect(existsSync(join(vaultOf(workspace), 'shared', 'notes', 'unauthorized.md'))).toBe(false)
  })

  it('denies implicit capture targets and compact even when bounded writes are enabled', async () => {
    const workspace = await temp('dsh-chain-acceptance-')
    const ctx = await boot(false, {
      mode: 'bounded-write', cwd: workspace, prefixes: ['shared/notes/dsh-run-123/'],
    })
    const ok = await write(ctx, 'run-ok', 'shared/notes/dsh-run-123/ok.md', workspace)
    expect(ok.isError).toBe(false)
    const unexpected = await capture(ctx, 'capture-implicit', workspace, 'unbounded', 'should fail')
    expect(unexpected.isError).toBe(true)
    if (unexpected.isError) expect(unexpected.error.info?.code).toBe('POLICY_DENIED')
    const compact = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('compact-implicit'),
      name: 'memory_compact',
      arguments: {},
      agent: agent('agent-1', workspace),
    })
    expect(compact.isError).toBe(true)
    if (compact.isError) expect(compact.error.info?.code).toBe('POLICY_DENIED')
  })
})

function recall(ctx: Context, callId: string, workspace: string, query: string, agentId = 'agent-1') {
  return ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(callId),
    name: 'memory_recall',
    arguments: { query },
    agent: agent(agentId, workspace),
  })
}

async function gitLog(vault: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', vault, 'log', '--format=%s', '--name-only'])
  return stdout
}

/** Lane lock files still present under the vault, i.e. locks never released. */
async function heldLocks(vault: string): Promise<string[]> {
  const lanes = join(vault, '.memory-queue.lock.lanes')
  if (!existsSync(lanes)) return []
  return (await readdir(lanes)).filter(name => name.endsWith('.lock'))
}

function laneOf(key: string): string {
  return createHash('sha1').update(key).digest('hex')
}

describe('dsh-memory whole-chain composition through the shipped cordis.patch.yml', () => {
  it('mounts every shipped row and serves the ladder from the session workspace', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()

    const names = ctx.tools.schemas().map(schema => schema.name)
    expect(names).toContain('memory_runtime_info')
    expect(names).toContain('wiki_read')
    expect(names).toContain('wiki_search')
    expect(names).toContain('wiki_write')
    expect(names).toContain('wiki_graph')
    expect(names).toContain('memory_capture')
    expect(names).toContain('memory_recall')
    // The shipped patch keeps management tools behind advancedTools.
    expect(names).not.toContain('wiki_index')
    expect(names).not.toContain('wiki_graph_audit')
    expect(names).not.toContain('wiki_graph_page')
    expect(names).toHaveLength(12)
    // The shipped patch disables the vector row, so its tool never registers.
    expect(names).not.toContain('wiki_semantic_search')

    const runtime = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('runtime-info'),
      name: 'memory_runtime_info',
      arguments: { expectedCwd: workspace, expectedVaultRoot: vaultOf(workspace) },
      agent: agent('agent-1', workspace),
    })
    expect(runtime.isError).toBe(false)
    if (runtime.isError) throw new Error('expected memory_runtime_info success')
    const bundleManifest = JSON.parse(await readFile(join(bundleRoot, 'package.json'), 'utf8')) as { name: string; version: string }
    expect(JSON.parse(resultText(runtime))).toMatchObject({
      bundle: { name: bundleManifest.name, version: bundleManifest.version },
      session: { cwd: workspace, cwdSource: 'session' },
      vault: { resolvedRoot: vaultOf(workspace), exists: false },
      preflight: { safeToWrite: true, mismatches: [] },
    })

    const result = await write(ctx, 'shared-write', 'shared/summary.md', workspace)
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected chain wiki_write success')
    // scope leaves `shared/` untouched, so the reported id is the requested one.
    expect((JSON.parse(resultText(result)) as { id: string }).id).toBe('shared/summary.md')

    // All three write-ladder rows agreed on `<workspace>/.plugins/memory` by default.
    const vault = vaultOf(workspace)
    expect(await readFile(join(vault, 'shared', 'summary.md'), 'utf8'))
      .toContain('content of shared/summary.md')
    expect(await gitLog(vault)).toContain('wiki_write: shared/summary.md')
    expect(await heldLocks(vault)).toEqual([])
  })

  it('scopes private ids per agent while git commits both prefixes', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()
    const vault = vaultOf(workspace)

    const privateWrite = await write(ctx, 'private-write', 'notes/private.md', workspace)
    expect(privateWrite.isError).toBe(false)
    if (privateWrite.isError) throw new Error('expected scoped wiki_write success')
    expect((JSON.parse(resultText(privateWrite)) as { id: string }).id)
      .toBe('agents/agent-1/notes/private.md')
    expect(await readFile(join(vault, 'agents', 'agent-1', 'notes', 'private.md'), 'utf8'))
      .toContain('content of notes/private.md')

    const sharedWrite = await write(ctx, 'shared-write', 'shared/team.md', workspace)
    expect(sharedWrite.isError).toBe(false)
    if (sharedWrite.isError) throw new Error('expected shared wiki_write success')
    expect((JSON.parse(resultText(sharedWrite)) as { id: string }).id).toBe('shared/team.md')

    const log = await gitLog(vault)
    expect(log).toContain('wiki_write: shared/team.md')
    // agents/ is write-isolated for collision avoidance, not privacy — every
    // agent still reads the whole vault — so the namespace write is versioned
    // for history and rollback exactly like a shared write.
    expect(log).toContain('wiki_write: agents/agent-1/notes/private.md')
  })

  it('keys the cross-process lock lane by the scoped id, so two agents never contend', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot(true)
    const vault = vaultOf(workspace)

    const privateId = 'notes/order.md'
    const scopedA = 'agents/agent-1/notes/order.md'

    // A fresh foreign lock in agent-1's lane. queue keys the lock by the id
    // scope already rewrote, so agent-1 blocks here while agent-2 sails past.
    const lanesDir = join(vault, '.memory-queue.lock.lanes')
    const planted = join(lanesDir, `${laneOf(scopedA)}.lock`)
    await mkdir(planted, { recursive: true })

    const blockedA = await write(ctx, 'blocked-a', privateId, workspace, `content of ${privateId}`, 'agent-1')
    expect(blockedA.isError).toBe(true)
    if (!blockedA.isError) throw new Error('expected agent-1 to block on its own scoped lane')
    expect(resultText(blockedA)).toContain(`${laneOf(scopedA)}.lock`)
    expect(resultText(blockedA)).not.toContain(`${laneOf(privateId)}.lock`)

    // A second agent writing the same raw id lives on a different lane.
    const passedB = await write(ctx, 'passed-b', privateId, workspace, `content of ${privateId}`, 'agent-2')
    expect(passedB.isError).toBe(false)

    // Control: agent-1 proceeds once the foreign lock is gone.
    await rm(planted, { recursive: true, force: true })
    const releasedA = await write(ctx, 'released-a', privateId, workspace, `content of ${privateId}`, 'agent-1')
    expect(releasedA.isError).toBe(false)
    expect(await heldLocks(vault)).toEqual([])
  })

  it('reads a shared note back with resolved links and exposes the graph', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()

    const first = await write(ctx, 'write-a', 'shared/a.md', workspace, '# A\n\nLinks to [[shared/b]].\n')
    const second = await write(ctx, 'write-b', 'shared/b.md', workspace, '# B\n\nLeaf note.\n')
    expect(first.isError).toBe(false)
    expect(second.isError).toBe(false)

    const read = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('read-a'),
      name: 'wiki_read',
      arguments: { id: 'shared/a.md' },
      agent: agent('agent-1', workspace),
    })
    expect(read.isError).toBe(false)
    if (read.isError) throw new Error('expected chain wiki_read success')
    const note = JSON.parse(resultText(read)) as { id: string; linkedNotes: unknown[] }
    expect(note.id).toBe('shared/a.md')
    expect(note.linkedNotes).toHaveLength(1)

    const graph = await ctx.tools.execute({
      signal: new AbortController().signal,
      callId: ToolCallId('graph-all'),
      name: 'wiki_graph',
      arguments: {},
      agent: agent('agent-1', workspace),
    })
    expect(graph.isError).toBe(false)
    if (graph.isError) throw new Error('expected chain wiki_graph success')
    const parsed = JSON.parse(resultText(graph)) as {
      nodes: { id: string }[]
      edges: { from: string; to: string }[]
    }
    expect(parsed.nodes.map(node => node.id).sort()).toEqual(['shared/a.md', 'shared/b.md'])
    expect(parsed.edges).toContainEqual({ from: 'shared/a.md', to: 'shared/b.md' })
  })

  it('commits restores and excludes forgotten notes from search and graph in the shipped patch', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()
    const vault = vaultOf(workspace)
    const id = 'shared/notes/restore-target.md'
    const forgottenId = 'shared/notes/forget-target.md'
    const read = async (callId: string, noteId: string) => {
      const result = await ctx.tools.execute({
        signal: new AbortController().signal, callId: ToolCallId(callId), name: 'wiki_read',
        arguments: { id: noteId }, agent: agent('agent-1', workspace),
      })
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error(resultText(result))
      return JSON.parse(resultText(result)) as { version: string; body: string; modifiedExternally: boolean }
    }
    const first = await write(ctx, 'restore-first', id, workspace, '# Versioned\n\nfirst\n')
    expect(first.isError).toBe(false)
    expect((await write(ctx, 'restore-second', id, workspace, '# Versioned\n\nsecond\n')).isError).toBe(false)
    const before = await read('restore-before', id)
    const history = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('restore-history-before'), name: 'wiki_history',
      arguments: { id }, agent: agent('agent-1', workspace),
    })
    expect(history.isError).toBe(false)
    if (history.isError) throw new Error(resultText(history))
    const commits = (JSON.parse(resultText(history)) as { commits: { hash: string }[] }).commits
    expect(commits).toHaveLength(2)
    const restored = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('restore-run'), name: 'wiki_restore',
      arguments: { id, hash: commits[1]!.hash, baseVersion: before.version }, agent: agent('agent-1', workspace),
    })
    expect(restored.isError).toBe(false)
    if (restored.isError) throw new Error(resultText(restored))
    expect(JSON.parse(resultText(restored))).toMatchObject({ id, committed: true })
    const after = await read('restore-after', id)
    expect(after.body).toContain('first')
    expect(after.modifiedExternally).toBe(false)
    const { stdout: historyAfter } = await execFileAsync('git', ['-C', vault, 'log', '--format=%s', '--', id])
    expect(historyAfter.trim().split('\n')).toHaveLength(3)
    expect(historyAfter).toContain(`wiki_restore: ${id}`)
    const historyResult = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('restore-history-after'), name: 'wiki_history',
      arguments: { id }, agent: agent('agent-1', workspace),
    })
    expect(historyResult.isError).toBe(false)
    if (historyResult.isError) throw new Error(resultText(historyResult))
    expect((JSON.parse(resultText(historyResult)) as { commits: { message: string }[] }).commits[0]?.message)
      .toBe(`wiki_restore: ${id}`)
    const { stdout: status } = await execFileAsync('git', ['-C', vault, 'status', '--short', '--', id])
    expect(status).toBe('')

    expect((await write(ctx, 'forget-target', forgottenId, workspace, '# Forgotten\n\narchive-only-token\n')).isError).toBe(false)
    expect((await write(ctx, 'forget-link', 'shared/notes/link.md', workspace, `# Link\n\n[[${forgottenId}]]\n`)).isError).toBe(false)
    const target = await read('forget-read', forgottenId)
    const forget = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('forget-run'), name: 'memory_forget',
      arguments: { id: forgottenId, baseVersion: target.version }, agent: agent('agent-1', workspace),
    })
    expect(forget.isError).toBe(false)
    const archived = await read('archive-read', `archive/${forgottenId}`)
    expect(archived.body).toContain('archive-only-token')
    const search = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('archive-search'), name: 'wiki_search',
      arguments: { query: 'archive-only-token' }, agent: agent('agent-1', workspace),
    })
    expect(search.isError).toBe(false)
    if (search.isError) throw new Error(resultText(search))
    expect((JSON.parse(resultText(search)) as { hits: { id: string }[] }).hits.map(hit => hit.id))
      .not.toContain(`archive/${forgottenId}`)
    const graph = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('graph-after-forget'), name: 'wiki_graph',
      arguments: { id: 'shared/notes/link.md', depth: 1 }, agent: agent('agent-1', workspace),
    })
    expect(graph.isError).toBe(false)
    if (graph.isError) throw new Error(resultText(graph))
    const parsed = JSON.parse(resultText(graph)) as {
      nodes: { id: string }[]; edges: { from: string; to: string }[];
      edgesTotal: number; edgesReturned: number; edgesDropped: number;
      truncated: boolean; edgesTruncated: boolean; excludedDirs: string[]
    }
    expect(parsed.nodes.map(node => node.id)).not.toContain(`archive/${forgottenId}`)
    expect(parsed.edges.some(edge => edge.to.startsWith('archive/'))).toBe(false)
    expect(parsed).toMatchObject({ truncated: false, edgesTruncated: false, excludedDirs: ['archive'] })
    expect(parsed.edgesReturned + parsed.edgesDropped).toBe(parsed.edgesTotal)
  })

  it('keeps distinct non-Latin titles in distinct notes across the whole ladder', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()
    const vault = vaultOf(workspace)

    // An ASCII-only slug used to fold both of these to "", so every pure-CJK
    // capture shared the single id `shared/notes/.md` and the second one landed
    // on the first as a "conflict".
    const migration = await capture(ctx, 'capture-cjk-1', workspace, '数据库迁移方案', 'Use pg_dump before the cutover.')
    const preferences = await capture(ctx, 'capture-cjk-2', workspace, '用户偏好', 'Dark theme, Beijing timestamps.')
    expect(migration.isError).toBe(false)
    expect(preferences.isError).toBe(false)
    if (migration.isError || preferences.isError) throw new Error('expected chain memory_capture success')

    const first = JSON.parse(resultText(migration)) as { written: boolean; id: string; conflict: boolean }
    const second = JSON.parse(resultText(preferences)) as { written: boolean; id: string; conflict: boolean }
    expect(first).toMatchObject({ written: true, id: 'shared/notes/数据库迁移方案.md', conflict: false })
    expect(second).toMatchObject({ written: true, id: 'shared/notes/用户偏好.md', conflict: false })

    expect(await readFile(join(vault, 'shared', 'notes', '数据库迁移方案.md'), 'utf8'))
      .toContain('Use pg_dump before the cutover.')
    expect(await readFile(join(vault, 'shared', 'notes', '用户偏好.md'), 'utf8'))
      .toContain('Dark theme, Beijing timestamps.')
    expect(await readFile(join(vault, 'shared', 'notes', '数据库迁移方案.md'), 'utf8'))
      .not.toContain('Dark theme, Beijing timestamps.')

    const log = await gitLog(vault)
    expect(log).toContain('wiki_write: shared/notes/数据库迁移方案.md')
    expect(log).toContain('wiki_write: shared/notes/用户偏好.md')
    expect(await heldLocks(vault)).toEqual([])
  })

  it('recalls a note that memory_capture wrote through the ladder', async () => {
    const workspace = await temp('dsh-chain-ws-')
    const ctx = await boot()

    const captured = await capture(ctx, 'capture-en', workspace, 'Project conventions', 'Use pnpm 11.7.0 and Node ^22.19.0.')
    expect(captured.isError).toBe(false)
    if (captured.isError) throw new Error('expected chain memory_capture success')
    expect((JSON.parse(resultText(captured)) as { id: string }).id).toBe('shared/notes/project-conventions.md')

    const recalled = await recall(ctx, 'recall-en', workspace, 'pnpm Node project conventions')
    expect(recalled.isError).toBe(false)
    if (recalled.isError) throw new Error('expected chain memory_recall success')
    const hits = (JSON.parse(resultText(recalled)) as { hits: { id: string }[] }).hits
    expect(hits.map(hit => hit.id)).toContain('shared/notes/project-conventions.md')
  })
})
