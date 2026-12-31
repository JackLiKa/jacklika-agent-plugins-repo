/**
 * Partitions memory-tool write ids into per-agent namespaces. Mounting this
 * plugin rewrites the configured id argument of matching tool calls to
 * `<scopePrefix>/<agent key>/<id>` and re-dispatches the call as a nested
 * execution, so distinct agents physically cannot write the same note. Ids
 * under `sharedPrefixes` pass through untouched for the shared zone, where
 * `@jacklika/dsh-memory-queue` or a curator agent arbitrates. Read tools
 * are untouched: every agent still searches and reads the whole vault.
 * @module @jacklika/dsh-memory-scope
 */

import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDispatchExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'memory-scope'

/** Services required so the listener registers after the tool registry exists. */
export const inject = ['tools']

/** How the mounted deployment treats write ids. */
export type ScopeRole = 'scoped' | 'curator'

/** Plugin configuration. */
export interface Config {
  /** Optional process-wide acceptance boundary. Never inferred from an agent-supplied role. */
  acceptanceMode?: 'off' | 'read-only' | 'bounded-write'
  /** Real workspace path required for bounded writes. */
  acceptanceCwd?: string
  /** Vault-relative directory prefixes allowed to receive bounded writes. */
  acceptanceWritePrefixes?: string[]
  /** Tool names whose id argument is namespaced per calling agent. */
  toolNames?: string[]
  /** Argument carrying the vault-relative note id. */
  idArgument?: string
  /**
   * Top-level vault directory holding every agent namespace. Must be a single
   * path segment of letters, digits, `.`, `_`, or `-`.
   */
  scopePrefix?: string
  /**
   * Id prefixes that form the shared zone: matching ids are NOT rewritten, so
   * they stay arbitrated by the queue lock or a curator agent.
   */
  sharedPrefixes?: string[]
  /**
   * `scoped` rewrites matching ids per calling agent; `curator` disables all
   * rewriting for deployments meant to write the shared zone directly.
   */
  role?: ScopeRole
  /**
   * Stable namespace key used instead of the per-session id when set. Every
   * session mounting this config shares `agents/<agentKey>/`, so notes stay
   * appendable across sessions. Must be a single path segment of letters,
   * digits, `.`, `_`, or `-`; empty keeps the per-session default.
   */
  agentKey?: string
}

/** Schemastery configuration for the memory scope consumer. */
export const Config: z<Config> = z.object({
  acceptanceMode: z.union(['off', 'read-only', 'bounded-write']).default('off'),
  acceptanceCwd: z.string().default(''),
  acceptanceWritePrefixes: z.array(z.string()).default([]),
  toolNames: z.array(z.string()).default(['wiki_write']),
  idArgument: z.string().default('id'),
  scopePrefix: z.string().default('agents'),
  sharedPrefixes: z.array(z.string()).default(['shared/']),
  role: z.union(['scoped', 'curator']).default('scoped'),
  agentKey: z.string().default(''),
})

/** The shape after schemastery applied the defaults. */
type ResolvedConfig = Required<Config>

const writeTools = new Set(['wiki_write', 'wiki_restore', 'memory_forget', 'memory_capture', 'memory_correct', 'memory_compact'])

function policyDenied(reason: string): ToolExecutionResult {
  const message = `memory-scope: acceptance policy denied: ${reason}`
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${message}` }],
    error: { message, info: { name: 'ToolPermissionError', code: 'POLICY_DENIED' } },
  }
}

/**
 * Derive a path-safe namespace segment: the configured `agentKey` wins, else
 * the calling agent's session id.
 * @param exec - the pending call carrying the optional agent.
 * @param configured - deployment's explicit stable key (`''` selects per-session).
 * @returns a path-safe key, or `''` when the call has no agent and no configured key;
 *   ids that need cleaning get a `~<readable>-<hash>` segment to avoid collisions.
 */
function agentKey(exec: ToolDispatchExecution, configured: string): string {
  const raw = configured !== '' ? configured : exec.agent?.id
  if (raw === undefined) return ''
  // Keep ordinary ids stable. A raw id that needs cleaning gets a readable
  // prefix plus a hash of the original: two Unicode ids that sanitize to the
  // same ASCII skeleton must never share a namespace. The leading `~` marks
  // the derived form and cannot collide with a valid raw id.
  if (/^[A-Za-z0-9._-]+$/.test(raw) && raw !== '.' && raw !== '..') return raw
  const prefix = raw
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 32)
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 16)
  return `~${prefix === '' ? 'agent' : prefix}-${hash}`
}

/**
 * Decide whether an id is a clean vault-relative path. Anything else — leading
 * `/` or `\`, a Windows drive letter, a `..` or `.` segment, or any backslash —
 * is rejected outright: prefix tests like `shared/../evil.md` or
 * `agents/<key>/../evil.md` would otherwise pass the passthrough checks and
 * escape the namespace after downstream normalization.
 * @param id - the raw id argument.
 * @returns `true` when the id is safe to route.
 */
function isSafeNoteId(id: string): boolean {
  if (id === '' || id.startsWith('/') || id.startsWith('\\') || /^[A-Za-z]:/.test(id)) return false
  if (id.includes('\\') || id.includes('\0')) return false
  return !id.split('/').some(segment => segment === '..' || segment === '.' || segment === '')
}

/**
 * A rejected-id execution result, shaped like the registry's own failures
 * (`Error:`-prefixed text content plus structured `error.info`).
 * @param message - human-readable failure message.
 * @returns the ToolExecutionResult to return in place of dispatch.
 */
function invalidIdResult(message: string): ToolExecutionResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${message}` }],
    error: {
      message,
      info: { name: 'ToolInputError', code: 'INVALID_ARGS' },
    },
  }
}

/**
 * Register a `tools/execute` waterfall listener that re-dispatches matching
 * calls with a namespaced id. Re-dispatch is required because parsed arguments
 * are deep-frozen before wrappers run; the nested execution keeps `rootCallId`
 * and marks `parent` so the durable log records the real on-disk id. An id
 * already inside the caller's own namespace passes through, which also makes
 * the re-dispatched call idempotent.
 * @param ctx - registrant context carrying the tool registry events.
 * @param config - deployment's explicit scope configuration.
 */
/**
 * Re-dispatch one rewritten call on the loaded Harness line. Harness 0.2.2
 * replaced the single-call `execute({ callId, name, arguments })` contract with
 * a batch input (`{ calls }`), while 0.2.0 and earlier only accept the single
 * call. The batch service is detected by `setExecutor`, which the batch API
 * introduced.
 */
async function dispatchScopedCall(
  ctx: Context,
  exec: ToolDispatchExecution,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolExecutionResult> {
  const tools = ctx.tools as unknown as {
    execute: (input: unknown) => Promise<unknown>
    setExecutor?: unknown
  }
  const callId = ToolCallId(`${exec.callId}:scoped-${randomUUID()}`)
  const agent = exec.agent !== undefined ? { agent: exec.agent } : {}
  const toolSet = exec.toolSet !== undefined ? { toolSet: exec.toolSet } : {}
  if (typeof tools.setExecutor === 'function') {
    const batch = await tools.execute({
      calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }],
      signal: exec.signal,
      ...agent,
      ...toolSet,
    }) as { results: { callId: ToolCallId; result: ToolExecutionResult }[] }
    const settled = batch.results.find(entry => entry.callId === callId) ?? batch.results[0]
    if (settled === undefined) throw new Error(`memory-scope: nested ${name} returned no result`)
    return settled.result
  }
  return await tools.execute({
    callId,
    rootCallId: exec.rootCallId,
    name,
    arguments: args,
    parent: exec.token,
    signal: exec.signal,
    ...agent,
    ...toolSet,
  }) as ToolExecutionResult
}

export function apply(ctx: Context, config: Config): void {
  const resolved = config as ResolvedConfig
  const tools = ctx.get('tools') as { execute?: unknown } | undefined
  if (typeof tools?.execute !== 'function') {
    if (resolved.acceptanceMode !== undefined && resolved.acceptanceMode !== 'off') {
      throw new Error('memory-scope: tools.execute unavailable; acceptance policy cannot start')
    }
    ctx.logger?.warn('memory-scope: ctx.tools.execute unavailable; id namespacing disabled.')
    return
  }

  const mode = resolved.acceptanceMode ?? 'off'
  const prefixes = resolved.acceptanceWritePrefixes ?? []
  if (mode === 'bounded-write') {
    if (!isAbsolute(resolved.acceptanceCwd) || prefixes.length === 0) {
      throw new Error('memory-scope: bounded-write requires an absolute acceptanceCwd and nonempty acceptanceWritePrefixes')
    }
    if (prefixes.some(prefix => !prefix.endsWith('/') || !isSafeNoteId(`${prefix}note.md`) || prefix.startsWith('archive/'))) {
      throw new Error('memory-scope: acceptanceWritePrefixes must be safe vault-relative directories outside archive/')
    }
  }
  const expectedCwd = mode === 'bounded-write' ? realpathSync(resolved.acceptanceCwd) : ''
  if (resolved.toolNames.length === 0) {
    throw new Error('memory-scope: toolNames must not be empty')
  }
  if (!/^[A-Za-z0-9._-]+$/.test(resolved.scopePrefix)) {
    throw new Error('memory-scope: scopePrefix must be a single path segment of letters, digits, dot, underscore, or dash')
  }
  if (resolved.sharedPrefixes.some(prefix => !prefix.endsWith('/'))) {
    throw new Error('memory-scope: every sharedPrefixes entry must end with "/"')
  }
  if (resolved.agentKey !== ''
    && (resolved.agentKey === '.' || resolved.agentKey === '..' || !/^[A-Za-z0-9._-]+$/.test(resolved.agentKey))) {
    throw new Error('memory-scope: agentKey must be a single path segment of letters, digits, dot, underscore, or dash')
  }
  const names = new Set(resolved.toolNames)
  const shared = resolved.sharedPrefixes
  const deny = (exec: ToolDispatchExecution, reason: string): ToolExecutionResult => {
    ctx.logger?.warn(JSON.stringify({
      event: 'memory_acceptance_policy_denied',
      tool: exec.name,
      agentId: exec.agent?.id ?? null,
      callId: exec.callId,
      rootCallId: exec.rootCallId ?? null,
      reason,
    }))
    return policyDenied(reason)
  }

  ctx.on('tools/execute', async (exec, next): Promise<ToolExecutionResult> => {
    if (mode !== 'off' && writeTools.has(exec.name)) {
      if (mode === 'read-only') return deny(exec, `${exec.name} is not available in a read-only worker`)
      const cwd = exec.agent?.session?.header?.cwd
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) return deny(exec, 'session cwd is unavailable')
      let actualCwd: string
      try {
        actualCwd = realpathSync(cwd)
      } catch {
        return deny(exec, 'session cwd cannot be resolved')
      }
      if (resolve(actualCwd) !== resolve(expectedCwd)) return deny(exec, 'session cwd does not match acceptanceCwd')
      if (exec.name === 'memory_compact') return deny(exec, 'memory_compact has no bounded target')
      const args = exec.arguments
      const id = args !== null && typeof args === 'object' ? (args as Record<string, unknown>).id : undefined
      if (typeof id !== 'string' || !isSafeNoteId(id) || !prefixes.some(prefix => id.startsWith(prefix))) {
        return deny(exec, 'explicit id is required inside acceptanceWritePrefixes')
      }
    }
    if (!names.has(exec.name) || resolved.role === 'curator') return next()
    const args = exec.arguments
    if (args === null || typeof args !== 'object') return next()
    const id = (args as Record<string, unknown>)[resolved.idArgument]
    if (typeof id !== 'string') return next()
    if (!isSafeNoteId(id)) {
      ctx.logger?.debug(`memory-scope: rejecting unsafe id ${JSON.stringify(id)}`)
      return invalidIdResult(`memory-scope: invalid note id ${JSON.stringify(id)}: ids must be vault-relative paths without '..', '.', backslashes, leading slashes, or drive letters`)
    }
    if (shared.some(prefix => id.startsWith(prefix))) {
      ctx.logger?.debug(`memory-scope: id ${id} passes through shared prefix`)
      return next()
    }
    const key = agentKey(exec, resolved.agentKey)
    ctx.logger?.debug(`memory-scope: agentKey=${key} for agent=${exec.agent?.id ?? '(none)'}`)
    if (key === '') return next()
    const ownPrefix = `${resolved.scopePrefix}/${key}/`
    if (id.startsWith(ownPrefix)) {
      ctx.logger?.debug(`memory-scope: id ${id} already in own namespace`)
      return next()
    }
    const scopedId = `${ownPrefix}${id}`
    ctx.logger?.debug(`memory-scope: rewrite ${id} -> ${scopedId}`)
    const scopedArgs = { ...(args as Record<string, unknown>), [resolved.idArgument]: scopedId }
    return dispatchScopedCall(ctx, exec, exec.name, scopedArgs)
  })
}
