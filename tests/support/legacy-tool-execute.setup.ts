/**
 * Test-only adapter for the Harness 0.2.2 `ctx.tools.execute` contract change.
 *
 * 0.2.0 accepted one call (`{ callId, name, arguments, signal }`) and resolved
 * with that call's `ToolExecutionResult`. 0.2.2 accepts a batch
 * (`{ calls, signal, agent?, toolSet?, log? }`) and resolves with a
 * `ToolBatchResult` whose `results` carry `{ callId, result }`. The package
 * tests exercise the legacy shape at ~170 call sites, and the production code
 * carries its own dual-line dispatcher; this setup file keeps the tests reading
 * the same shape on both lines so a spec does not need per-call migration.
 *
 * A batch input is passed through untouched, so production code under test
 * keeps using the real contract.
 */
import ToolsService from '@deepseek-ai/dsh-tools'

interface LegacyInput {
  callId: unknown
  name: string
  arguments?: unknown
  signal?: AbortSignal
  agent?: unknown
  toolSet?: unknown
  log?: unknown
}

interface BatchShape {
  results: { callId: unknown; result: unknown }[]
}

const prototype = ToolsService.prototype as unknown as {
  execute: (input: unknown) => Promise<unknown>
}

const original = prototype.execute

prototype.execute = async function execute(input: unknown): Promise<unknown> {
  if (input !== null && typeof input === 'object' && Array.isArray((input as { calls?: unknown }).calls)) {
    return original.call(this, input)
  }
  const legacy = input as LegacyInput
  if (typeof legacy.name !== 'string' || legacy.callId === undefined) {
    throw new Error('legacy tool execute shim: expected a batch input or a single call with callId and name')
  }
  const callId = legacy.callId
  const batch = await original.call(this, {
    calls: [{ type: 'tool-call', id: callId, name: legacy.name, arguments: JSON.stringify(legacy.arguments ?? {}) }],
    signal: legacy.signal ?? new AbortController().signal,
    ...(legacy.agent !== undefined ? { agent: legacy.agent } : {}),
    ...(legacy.toolSet !== undefined ? { toolSet: legacy.toolSet } : {}),
    ...(legacy.log !== undefined ? { log: legacy.log } : {}),
  }) as BatchShape
  const settled = batch.results.find(entry => entry.callId === callId) ?? batch.results[0]
  if (settled === undefined) throw new Error('legacy tool execute shim: batch returned no result')
  return settled.result
}
