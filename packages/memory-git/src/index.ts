/**
 * Commits successful memory-tool writes to a git repository inside the vault.
 * Mounting this plugin after `@jacklika/dsh-memory-queue` records every
 * matching write — `wiki_write` by default — as one `git add` + `git commit`
 * inside the queue's lock section, giving the vault version history, rollback,
 * and per-write audit without changing the memory tools. When
 * `@jacklika/dsh-memory-scope` rewrites an id first, the commit records the
 * rewritten on-disk path.
 * @module @jacklika/dsh-memory-git
 */

import { execFile } from 'node:child_process'
import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { containedPath, resolveMemoryVaultRoot } from '@jacklika/dsh-tool-memory-filesystem'

declare module '@deepseek-ai/dsh-tools' {
  interface ToolErrorInfo {
    /** Whether the underlying write already reached disk before the commit failed. */
    written?: boolean
    /** Whether the git commit step completed. */
    committed?: boolean
  }
}

/** Cordis plugin name used by loader diagnostics. */
export const name = 'memory-git'

/** Services required so the listener registers after the tool registry exists. */
export const inject = ['tools']

const execFileAsync = promisify(execFile)

/** Plugin configuration. */
export interface Config {
  /** Tool names whose successful dispatches are committed. */
  toolNames?: string[]
  /** Argument carrying the vault-relative note id. */
  idArgument?: string
  /**
   * Vault root hosting the git repository. Resolved per call with the same
   * rules as the memory tools: empty selects `<session cwd>/.dsh/memory/`.
   */
  vaultRoot?: string
  /**
   * Only ids under these prefixes are committed. An empty array commits every
   * matching write.
   */
  prefixes?: string[]
  /**
   * How the vault relates to git repositories: `init` gives the vault its own
   * `.git` (created under `autoInit`), never joining an enclosing repo;
   * `inherit` joins the nearest enclosing repo (initializing the vault only
   * when none exists and `autoInit` allows); `own` requires `<vault>/.git`
   * to exist already and fails otherwise.
   */
  nestedRepo?: 'init' | 'inherit' | 'own'
  /** Run `git init` in the vault when the selected `nestedRepo` mode allows it. */
  autoInit?: boolean
  /** Commit author name written into `git -c user.name`. */
  authorName?: string
  /** Commit author email written into `git -c user.email`. */
  authorEmail?: string
  /** Prefix of each generated commit subject; line breaks are folded out. */
  commitPrefix?: string
  /** Retries when `.git/index.lock` is held by another git process. */
  indexLockRetries?: number
  /** Delay between `index.lock` retries. */
  indexLockRetryMs?: number
}

/** Schemastery configuration for the memory git consumer. */
export const Config: z<Config> = z.object({
  toolNames: z.array(z.string()).default(['wiki_write']),
  idArgument: z.string().default('id'),
  vaultRoot: z.string().default(''),
  prefixes: z.array(z.string()).default(['shared/', 'agents/']),
  nestedRepo: z.union(['init', 'inherit', 'own']).default('init'),
  autoInit: z.boolean().default(true),
  authorName: z.string().default('dsh-memory-git'),
  authorEmail: z.string().default('dsh-memory-git@localhost'),
  commitPrefix: z.string().default('wiki_write'),
  indexLockRetries: z.number().default(30),
  indexLockRetryMs: z.number().default(100),
})

/** The shape after schemastery applied the defaults. */
type ResolvedConfig = Required<Config>

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, ms)
    const aborted = () => done(signal.reason)
    function done(error?: unknown): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      if (error === undefined) resolve()
      else reject(error)
    }
    signal.addEventListener('abort', aborted, { once: true })
  })
}

/**
 * Run a git command inside `vault`, retrying only on a held `index.lock` —
 * the one failure mode another process can trigger without cooperation.
 * @param vault - absolute repository working tree.
 * @param args - git arguments after `-C <vault>`.
 * @param resolved - applied plugin configuration.
 */
async function git(vault: string, args: string[], resolved: ResolvedConfig, signal: AbortSignal, logger?: Context['logger']): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      signal.throwIfAborted()
      logger?.debug(`memory-git: git -C ${vault} ${args.join(' ')}`)
      const { stdout } = await execFileAsync('git', ['-C', vault, ...args], { signal })
      return stdout
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('memory-git: git executable was not found on PATH', { cause: error })
      }
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes('index.lock') || attempt >= resolved.indexLockRetries) {
        logger?.warn(`memory-git: git -C ${vault} ${args.join(' ')} failed: ${message}`)
        throw error
      }
      logger?.debug(`memory-git: retrying after index.lock contention (attempt ${attempt})`)
      await sleep(resolved.indexLockRetryMs, signal)
    }
  }
}

/**
 * Ensure the selected git repository exists in the vault, initializing it when
 * the configuration allows.
 */
async function ensureRepo(vault: string, resolved: ResolvedConfig, signal: AbortSignal, logger?: Context['logger']): Promise<void> {
  await mkdir(vault, { recursive: true })
  const hasOwnRepo = await stat(join(vault, '.git')).then(() => true, () => false)
  if (resolved.nestedRepo === 'own' && !hasOwnRepo) {
    throw new Error(`memory-git: ${vault} has no .git and nestedRepo 'own' forbids creating one`)
  }
  if (resolved.nestedRepo === 'init' && !hasOwnRepo) {
    if (!resolved.autoInit) throw new Error(`memory-git: ${vault} has no .git and autoInit is off`)
    await git(vault, ['init'], resolved, signal, logger)
  }
  if (resolved.nestedRepo === 'inherit') {
    await git(vault, ['rev-parse', '--git-dir'], resolved, signal, logger).catch(async (error: unknown) => {
      if (!resolved.autoInit) throw error
      await git(vault, ['init'], resolved, signal, logger)
    })
  }
}

/**
 * Fold every commit subject to one line. Git treats a blank line as the
 * subject/body separator, so a newline in a configured prefix or a note id
 * would otherwise inject headers or arbitrary body text.
 * @param subject - raw subject built from the prefix and note id.
 * @returns a single-line subject with control characters collapsed to spaces.
 */
function commitSubject(subject: string): string {
  let folded = ''
  let pendingSpace = false
  for (const char of subject) {
    const code = char.codePointAt(0) ?? 0
    const whitespace = code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 || /\s/u.test(char)
    if (whitespace) {
      if (folded !== '') pendingSpace = true
      continue
    }
    if (pendingSpace) {
      folded += ' '
      pendingSpace = false
    }
    folded += char
  }
  return folded === '' ? 'memory update' : folded
}

/**
 * Stage and commit one written note when it differs from `HEAD`. `status`
 * keeps no-op writes from producing empty commits; the subject is folded to one
 * line before git sees it; the commit pathspec limits
 * the record to the written note so concurrent unrelated changes are untouched.
 * @param vault - absolute repository working tree.
 * @param id - vault-relative note id as reported by the tool call.
 * @param resolved - applied plugin configuration.
 */
async function commitWrite(vault: string, id: string, resolved: ResolvedConfig, signal: AbortSignal, logger?: Context['logger'], prefix = resolved.commitPrefix): Promise<void> {
  containedPath(vault, id)
  await ensureRepo(vault, resolved, signal, logger)
  const status = await git(vault, ['status', '--porcelain', '--', id], resolved, signal, logger)
  if (status.trim() === '') return
  await git(vault, ['add', '--', id], resolved, signal, logger)
  await git(vault, [
    '-c', `user.name=${resolved.authorName}`,
    '-c', `user.email=${resolved.authorEmail}`,
    'commit', '-m', commitSubject(`${prefix}: ${id}`), '--', id,
  ], resolved, signal, logger)
  logger?.debug(`memory-git: committed ${id}`)
}

/**
 * Stage and commit a forget/archive operation that removes one id and adds
 * another under `archive/`. Both pathspecs are committed together so the move
 * is atomic in git history.
 * @param vault - absolute repository working tree.
 * @param id - original vault-relative note id.
 * @param archivedTo - archived vault-relative note id.
 * @param resolved - applied plugin configuration.
 */
async function commitForget(vault: string, id: string, archivedTo: string, resolved: ResolvedConfig, signal: AbortSignal, logger?: Context['logger']): Promise<void> {
  containedPath(vault, id)
  containedPath(vault, archivedTo)
  await ensureRepo(vault, resolved, signal, logger)
  // The archive move already happened, so the source path may be gone. git
  // rejects a pathspec that matches no file, and an untracked source has no
  // index entry to stage a deletion from — keep only paths that exist now or
  // are tracked in the index. Passing the never-tracked source made the add
  // fail with "pathspec did not match", leaving the archive copy uncommitted.
  const tracked = async (path: string): Promise<boolean> => {
    try {
      // A missing pathspec is the expected answer here, not a repository
      // problem, so the probe runs without the failure warning.
      await git(vault, ['ls-files', '--error-unmatch', '--', path], resolved, signal, undefined)
      return true
    } catch {
      return false
    }
  }
  const paths: string[] = []
  for (const path of [id, archivedTo]) {
    if (await stat(join(vault, path)).then(() => true, () => false) || await tracked(path)) paths.push(path)
  }
  if (paths.length === 0) return
  const status = await git(vault, ['status', '--porcelain', '--', ...paths], resolved, signal, logger)
  if (status.trim() === '') return
  await git(vault, ['add', '-A', '--', ...paths], resolved, signal, logger)
  await git(vault, [
    '-c', `user.name=${resolved.authorName}`,
    '-c', `user.email=${resolved.authorEmail}`,
    'commit', '-m', commitSubject(`memory_forget: ${id} -> ${archivedTo}`), '--', ...paths,
  ], resolved, signal, logger)
  logger?.debug(`memory-git: committed forget ${id} -> ${archivedTo}`)
}

/**
 * Register a `tools/execute` waterfall listener that commits each successful
 * matching dispatch. Mounting order matters: mounted after
 * `dsh-memory-queue`, the commit runs inside the vault lock so `index.lock`
 * contention is serialized away; mounted without it, git calls serialize on an
 * in-process chain and `index.lock` errors retry briefly. A failed commit
 * fails the dispatch result even though the note was written — the divergence
 * is surfaced, not hidden, and the reported error states that the note is on
 * disk uncommitted plus how to retry without duplicating an append.
 * @param ctx - registrant context carrying the tool registry events.
 * @param config - deployment's explicit git configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  if (resolved.toolNames.length === 0) {
    throw new Error('memory-git: toolNames must not be empty')
  }
  if (!Number.isInteger(resolved.indexLockRetries) || resolved.indexLockRetries < 0) {
    throw new Error('memory-git: indexLockRetries must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.indexLockRetryMs) || resolved.indexLockRetryMs < 1) {
    throw new Error('memory-git: indexLockRetryMs must be a positive integer')
  }
  const names = new Set(resolved.toolNames)
  let tail: Promise<void> = Promise.resolve()

  const enqueue = (work: () => Promise<void>): Promise<void> => {
    const run = tail.then(work)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    if (!names.has(exec.name)) return next()
    const result = await next()
    if (result.isError) return result
    const args = exec.arguments
    if (args === null || typeof args !== 'object') return result
    const id = (args as Record<string, unknown>)[resolved.idArgument]
    if (typeof id !== 'string') return result
    if (resolved.prefixes.length > 0 && !resolved.prefixes.some(prefix => id.startsWith(prefix))) {
      return result
    }
    const vault = resolveMemoryVaultRoot(resolved.vaultRoot, exec)
    exec.signal.throwIfAborted()
    ctx.logger?.debug(`memory-git: dispatch ${exec.name} id=${id}`)
    try {
      if (exec.name === 'memory_forget') {
        const value = !Array.isArray(result.value) && typeof result.value === 'object' && result.value !== null
          ? result.value as Record<string, JsonValue>
          : {}
        const archivedTo = value.archivedTo
        if (typeof archivedTo !== 'string') {
          throw new Error(`memory-git: memory_forget result missing archivedTo for ${id}`)
        }
        await enqueue(() => commitForget(vault, id, archivedTo, resolved, exec.signal, ctx.logger))
      } else {
        await enqueue(() => commitWrite(vault, id, resolved, exec.signal, ctx.logger, exec.name === 'wiki_restore' ? 'wiki_restore' : resolved.commitPrefix))
      }
    } catch (error) {
      // `next()` already put the note on disk, so a commit failure leaves the
      // vault and its history diverged. Surface the divergence as a structured
      // error so callers know the note exists on disk uncommitted and can retry
      // safely: a blind repeat of the same append duplicates it.
      const reason = error instanceof Error ? error.message : String(error)
      ctx.logger?.warn(`memory-git: commit failed for ${id}: ${reason}`)
      const message =
        `memory-git: note ${id} was written to the vault but not committed, so it is on disk outside git history. `
        + 'Re-read it with wiki_read and pass the returned version as baseVersion before writing again; '
        + `repeating the same append without that read duplicates the appended section. Commit failure: ${reason}`
      return {
        isError: true,
        content: [{ type: 'text', text: `Error: ${message}` }],
        error: {
          message,
          info: { name: 'ToolExecutionError', code: 'COMMIT_FAILED', written: true, committed: false, reason },
        },
      }
    }
    // `committed` is filled in so callers can distinguish a fully-persisted
    // write from one that only reached disk.
    const baseValue = !Array.isArray(result.value) && typeof result.value === 'object' && result.value !== null
      ? { ...(result.value as Record<string, JsonValue>) }
      : { value: result.value }
    const enriched: Record<string, JsonValue> = { ...baseValue, committed: true }
    return {
      ...result,
      value: enriched as JsonValue,
      content: [{ type: 'text', text: JSON.stringify(enriched, null, 2) }],
    }
  })
}
