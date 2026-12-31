/**
 * Serializes selected model-facing tool calls through the `tools/execute`
 * waterfall. Mounting this plugin next to `@jacklika/dsh-tool-memory-filesystem`
 * prevents overlapping `wiki_write` executions from racing the same vault
 * without changing the memory tools themselves. With `crossProcessLock`
 * enabled, each serialized dispatch additionally acquires an `mkdir`-based
 * lock directory inside the vault root, so separate dsh processes cannot
 * interleave writes.
 * @module @jacklika/dsh-memory-queue
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { resolveMemoryVaultRoot } from '@jacklika/dsh-tool-memory-filesystem'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'memory-queue'

/** Services required so the listener registers after the tool registry exists. */
export const inject = ['tools']

/** Lock directory name placed inside the vault root. */
const LOCK_DIR = '.memory-queue.lock'

/** Plugin configuration. */
export interface Config {
  /** Tool names whose dispatches run one-at-a-time in registration order. */
  toolNames?: string[]
  /**
   * Vault root that hosts the lock directory. Resolved per call with the same
   * rules as the memory tools: empty selects `<session cwd>/.dsh/memory/`, a
   * relative path anchors at the session workspace.
   */
  vaultRoot?: string
  /**
   * Acquire a lock directory in the vault root around each serialized
   * dispatch so separate processes cannot interleave matching tool calls.
   */
  crossProcessLock?: boolean
  /**
   * Name of a string tool argument whose value scopes a private serialization
   * lane and lock directory (for example `id` on `wiki_write` so writes to
   * different notes run in parallel). Empty string keeps one global lane.
   */
  laneArgument?: string
  /** A lock directory unrefreshed for this long becomes eligible for stale-lock reclaim. */
  lockStaleMs?: number
  /** Interval at which the holder refreshes the lock directory mtime. */
  lockHeartbeatMs?: number
  /** Give up waiting for a held lock after this many milliseconds. */
  lockTimeoutMs?: number
  /** Delay between lock acquisition attempts. */
  lockRetryMs?: number
  /**
   * Reclaim a stale lock whose owner record names another host. That owner's
   * PID cannot be checked locally, so the default refuses automatic reclaim
   * and lets the wait time out; operators who accept the risk can opt in.
   */
  reclaimForeignLocks?: boolean
}

/** Schemastery configuration for the memory queue consumer. */
export const Config: z<Config> = z.object({
  toolNames: z.array(z.string()).default(['wiki_write']),
  vaultRoot: z.string().default(''),
  crossProcessLock: z.boolean().default(false),
  laneArgument: z.string().default(''),
  lockStaleMs: z.number().default(15000),
  lockHeartbeatMs: z.number().default(2000),
  lockTimeoutMs: z.number().default(30000),
  lockRetryMs: z.number().default(100),
  reclaimForeignLocks: z.boolean().default(false),
})

/** The shape after schemastery applied the defaults. */
type ResolvedConfig = Required<Config>

function assertPositiveInteger(field: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`memory-queue: ${field} must be a positive integer`)
  }
}

function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
    void work.then(
      value => { signal.removeEventListener('abort', aborted); resolve(value) },
      error => { signal.removeEventListener('abort', aborted); reject(error) },
    )
  })
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  return waitFor(new Promise<void>(resolve => { timer = setTimeout(resolve, ms) }), signal).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

interface LockOwner {
  token: string
  hostname: string
  pid: number
  startedAt: string
}

async function readOwner(path: string): Promise<LockOwner | undefined> {
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as Partial<LockOwner>
    if (typeof value.token !== 'string' || typeof value.hostname !== 'string' || typeof value.pid !== 'number') return undefined
    return { token: value.token, hostname: value.hostname, pid: value.pid, startedAt: String(value.startedAt ?? '') }
  } catch {
    return undefined
  }
}

type OwnerLiveness = 'alive' | 'dead' | 'unverifiable'

/**
 * Classify a lock owner. A PID from another host cannot be probed from this
 * process, so it is neither alive nor dead: the safe answer is "unverifiable".
 */
function ownerLiveness(owner: LockOwner | undefined): OwnerLiveness {
  if (owner === undefined) return 'dead'
  if (owner.hostname !== hostname()) return 'unverifiable'
  try {
    process.kill(owner.pid, 0)
    return 'alive'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'dead'
  }
}

/**
 * Acquire the vault's lock directory, waiting for holders and reclaiming
 * locks whose owner is verifiably dead or has no owner record. The holder
 * writes an incrementing counter to `<lock>/heartbeat` every `lockHeartbeatMs`; a waiter declares a
 * lock stale only when the observed liveness token fails to change across
 * `lockStaleMs` of its own local clock, so cross-machine clock skew and mtime
 * coherence never affect liveness. Locks without a heartbeat file (legacy or
 * hand-made) are observed through directory mtime changes under the same
 * local-clock rule. A same-host owner is reclaimed only after its PID is proven
 * dead; a foreign-host owner is left for the timeout unless
 * `reclaimForeignLocks` explicitly accepts that its PID cannot be checked here.
 * @param lockPath - absolute path of the lock directory.
 * @param resolved - applied plugin configuration.
 * @param signal - caller signal; an aborted caller fails instead of waiting.
 * @returns release callback that stops the heartbeat and removes the lock directory.
 */
async function acquireLock(
  lockPath: string,
  resolved: ResolvedConfig,
  signal: AbortSignal,
  logger?: Context['logger'],
): Promise<() => Promise<void>> {
  const heartbeatPath = join(lockPath, 'heartbeat')
  const ownerPath = join(lockPath, 'owner.json')
  const deadline = Date.now() + resolved.lockTimeoutMs
  let lastObserved: string | undefined
  let lastChangeAt = Date.now()
  let warnedUnverifiable = false
  for (;;) {
    signal.throwIfAborted()
    try {
      await mkdir(lockPath)
      const owner: LockOwner = {
        token: randomUUID(),
        hostname: hostname(),
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }
      await writeFile(ownerPath, JSON.stringify(owner), 'utf8')
      let counter = 0
      await writeFile(heartbeatPath, String(counter), 'utf8').catch(() => undefined)
      logger?.debug(`memory-queue: lock acquired ${lockPath} token=${owner.token} pid=${owner.pid} hostname=${owner.hostname}`)
      const heartbeat = setInterval(() => {
        counter += 1
        writeFile(heartbeatPath, String(counter), 'utf8').catch(() => undefined)
      }, resolved.lockHeartbeatMs)
      heartbeat.unref()
      return async () => {
        clearInterval(heartbeat)
        const current = await readOwner(ownerPath)
        if (current?.token !== owner.token) return
        const tombstone = `${lockPath}.release-${owner.token}`
        try {
          await rename(lockPath, tombstone)
          logger?.debug(`memory-queue: lock released ${lockPath} token=${owner.token}`)
        } catch (error) {
          // Windows file indexers/antivirus can hold a handle on the lock
          // directory; tolerate the same transient codes as stale-lock reclaim.
          if (!['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          return
        }
        await rm(tombstone, { recursive: true, force: true })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      // Clock-free liveness: only this process's elapsed time is compared.
      // Heartbeat content proves a live holder; mtime covers legacy locks.
      const beat = await readFile(heartbeatPath, 'utf8').catch(() => undefined)
      const info = beat === undefined
        ? await stat(lockPath).catch(() => undefined)
        : undefined
      const observed = `${beat ?? ''}|${info?.mtimeMs ?? ''}`
      if (observed !== lastObserved) {
        lastObserved = observed
        lastChangeAt = Date.now()
      } else if (Date.now() - lastChangeAt > resolved.lockStaleMs) {
        const owner = await readOwner(ownerPath)
        const liveness = ownerLiveness(owner)
        const reclaim = liveness === 'dead'
          || (liveness === 'unverifiable' && resolved.reclaimForeignLocks)
        if (reclaim) {
          logger?.warn(`memory-queue: reclaiming stale lock ${lockPath} (no heartbeat for ${Date.now() - lastChangeAt}ms, owner=${owner?.pid ?? 'unknown'}@${owner?.hostname ?? 'unknown'})`)
          const tombstone = `${lockPath}.stale-${randomUUID()}`
          try {
            await rename(lockPath, tombstone)
            await rm(tombstone, { recursive: true, force: true })
          } catch (error) {
            if (!['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          }
          continue
        }
        if (!warnedUnverifiable && liveness === 'unverifiable') {
          warnedUnverifiable = true
          logger?.warn(
            `memory-queue: refusing to reclaim lock ${lockPath}: owner `
            + `${owner?.pid ?? 'unknown'}@${owner?.hostname ?? 'unknown'} is on another host; `
            + 'set reclaimForeignLocks: true to allow stale-lock reclaim without PID liveness',
          )
        }
        lastChangeAt = Date.now()
      }
      if (Date.now() >= deadline) {
        logger?.warn(`memory-queue: timeout waiting for lock ${lockPath} after ${resolved.lockTimeoutMs}ms`)
        throw new Error(`memory-queue: timed out waiting for vault lock ${lockPath}`)
      }
      await sleep(resolved.lockRetryMs, signal)
    }
  }
}

/**
 * Register a `tools/execute` waterfall listener that serializes every call
 * whose name appears in `toolNames`. Non-matching calls pass straight through.
 * Queued calls respect the caller signal while waiting: an aborted caller
 * never dispatches. With `crossProcessLock`, the serialized section also
 * holds a vault lock directory so other processes cannot interleave. When
 * `laneArgument` names a string argument, calls carrying different values get
 * independent lanes and lock directories (`<vault>/.memory-queue.lanes/<hash>`)
 * while calls sharing a value still serialize.
 * @param ctx - registrant context carrying the tool registry events.
 * @param config - deployment's explicit queue configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  if (resolved.toolNames.length === 0) {
    throw new Error('memory-queue: toolNames must not be empty')
  }
  assertPositiveInteger('lockStaleMs', resolved.lockStaleMs)
  assertPositiveInteger('lockHeartbeatMs', resolved.lockHeartbeatMs)
  assertPositiveInteger('lockTimeoutMs', resolved.lockTimeoutMs)
  assertPositiveInteger('lockRetryMs', resolved.lockRetryMs)
  if (resolved.lockStaleMs <= resolved.lockHeartbeatMs * 2) {
    throw new Error('memory-queue: lockStaleMs must exceed twice lockHeartbeatMs so one missed heartbeat is not fatal')
  }
  const names = new Set(resolved.toolNames)
  const lanes = new Map<string, Promise<void>>()

  const laneKey = (exec: { arguments: unknown }): string => {
    if (resolved.laneArgument === '' || exec.arguments === null || typeof exec.arguments !== 'object') {
      return ''
    }
    const value = (exec.arguments as Record<string, unknown>)[resolved.laneArgument]
    if (typeof value !== 'string') return ''
    // Note ids frequently arrive with redundant or case-varying forms. Normalize
    // them so the same logical note uses one lane across agents and platforms.
    if (resolved.laneArgument === 'id') {
      return value.normalize('NFC').toLowerCase().replace(/\/+/g, '/').replace(/^\//, '').replace(/\/$/, '')
    }
    return value
  }
  const lockPathFor = (vault: string, key: string): string => key === ''
    ? join(vault, LOCK_DIR)
    : join(vault, `${LOCK_DIR}.lanes`, `${createHash('sha1').update(key).digest('hex')}.lock`)

  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    if (!names.has(exec.name)) return next()
    const key = laneKey(exec)
    const previous = lanes.get(key) ?? Promise.resolve()
    let release = (): void => undefined
    const current = new Promise<void>((resolve) => { release = resolve })
    const chained = previous.then(() => current)
    lanes.set(key, chained)
    try {
      await waitFor(previous, exec.signal)
      exec.signal.throwIfAborted()
      if (!resolved.crossProcessLock) return await next()
      const lockPath = lockPathFor(resolveMemoryVaultRoot(resolved.vaultRoot, exec), key)
      ctx.logger?.debug(`memory-queue: dispatch ${exec.name} lane=${key || '(global)'} lock=${lockPath}`)
      await mkdir(dirname(lockPath), { recursive: true })
      const unlock = await acquireLock(lockPath, resolved, exec.signal, ctx.logger)
      try {
        return await next()
      } finally {
        await unlock()
      }
    } finally {
      release()
      if (lanes.get(key) === chained) lanes.delete(key)
    }
  })
}
