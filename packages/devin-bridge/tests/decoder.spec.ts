import { create } from '@bufbuild/protobuf'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import {
  ExaCodeiumCommonPb_StopReason,
  ExaCodeiumCommonPb_ModelUsageStatsSchema,
  GetChatMessageResponseSchema,
} from '../src/proto/gen/devin_pb.ts'
import {
  connectErrorCode,
  DevinStreamDecoder,
  wrapConnectError,
} from '../src/adapter/decoder.ts'

function response(init: Parameters<typeof create<typeof GetChatMessageResponseSchema>>[1] = {}) {
  return create(GetChatMessageResponseSchema, init)
}

describe('DevinStreamDecoder text and reasoning', () => {
  it('emits ordered reasoning and text blocks and closes both at finish', () => {
    const decoder = new DevinStreamDecoder()
    const chunks = decoder.decode(response({
      deltaThinking: 'think',
      deltaText: 'answer',
      stopReason: ExaCodeiumCommonPb_StopReason.ExaCodeiumCommonPb_StopReason_STOP_REASON_UNSPECIFIED,
    }))

    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'think' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'think' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'answer' },
    ])
    expect(decoder.finish(null)).toEqual([
      { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('accumulates text across frames into one block', () => {
    const decoder = new DevinStreamDecoder()
    const first = decoder.decode(response({ deltaText: 'a' }))
    const second = decoder.decode(response({ deltaText: 'b' }))
    expect(first).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'a' },
    ])
    expect(second).toEqual([{ type: 'text-delta', index: 0, text: 'b' }])
    expect(decoder.finish(null)[0]).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'text', text: 'ab' },
    })
  })

  it('does not decode anything after finish', () => {
    const decoder = new DevinStreamDecoder()
    decoder.finish(null)
    expect(decoder.decode(response({ deltaText: 'late' }))).toEqual([])
    expect(decoder.finish(null)).toEqual([])
  })
})

describe('DevinStreamDecoder tool calls', () => {
  it('assembles one tool call from id, name, and argument deltas', () => {
    const decoder = new DevinStreamDecoder()
    const chunks = decoder.decode(response({
      stopReason: ExaCodeiumCommonPb_StopReason.ExaCodeiumCommonPb_StopReason_STOP_REASON_FUNCTION_CALL,
      deltaToolCalls: [
        { id: 'call-1', name: 'wiki_read', argumentsJson: '{"id":' },
        { id: 'call-1', argumentsJson: '"shared/a.md"}' },
      ],
    }))

    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'wiki_read', argumentsDelta: '' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: '{"id":' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', argumentsDelta: '"shared/a.md"}' },
    ])
    expect(decoder.finish(null)).toEqual([
      {
        type: 'block-end',
        index: 0,
        block: { type: 'tool-call', id: 'call-1', name: 'wiki_read', arguments: '{"id":"shared/a.md"}' },
      },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ])
  })

  it('closes a text block before a tool-call block starts', () => {
    const decoder = new DevinStreamDecoder()
    decoder.decode(response({ deltaText: 'checking' }))
    const chunks = decoder.decode(response({
      deltaToolCalls: [{ id: 'call-1', name: 'wiki_read', argumentsJson: '{}' }],
    }))

    expect(chunks.slice(0, 2)).toEqual([
      { type: 'block-end', index: 0, block: { type: 'text', text: 'checking' } },
      { type: 'block-start', index: 1, blockType: 'tool-call' },
    ])
  })

  it('replaces invalid argument JSON with an empty object at finish', () => {
    const decoder = new DevinStreamDecoder()
    decoder.decode(response({
      deltaToolCalls: [{ id: 'call-1', name: 'wiki_read', argumentsJson: 'not json' }],
    }))

    expect(decoder.finish(null)[0]).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: 'call-1', name: 'wiki_read', arguments: '{}' },
    })
  })
})

describe('DevinStreamDecoder finish reasons and usage', () => {
  it('maps max-token stops and emits the reported usage', () => {
    const decoder = new DevinStreamDecoder()
    decoder.decode(response({
      stopReason: ExaCodeiumCommonPb_StopReason.ExaCodeiumCommonPb_StopReason_STOP_REASON_MAX_TOKENS,
      usage: create(ExaCodeiumCommonPb_ModelUsageStatsSchema, {
        inputTokens: 10n,
        outputTokens: 2n,
        cacheReadTokens: 3n,
        cacheWriteTokens: 4n,
      }),
      deltaText: 'cut',
    }))

    expect(decoder.finish(null)).toEqual([
      { type: 'block-end', index: 0, block: { type: 'text', text: 'cut' } },
      {
        type: 'usage',
        usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
      },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ])
  })

  it('omits zero cache buckets from the usage chunk', () => {
    const decoder = new DevinStreamDecoder()
    decoder.decode(response({
      usage: create(ExaCodeiumCommonPb_ModelUsageStatsSchema, {
        inputTokens: 5n,
        outputTokens: 1n,
      }),
    }))
    expect(decoder.finish(null)).toContainEqual({
      type: 'usage',
      usage: { inputTokens: 5, outputTokens: 1 },
    })
  })

  it('maps an error stop reason to a server failure and reports transport errors', () => {
    const decoder = new DevinStreamDecoder()
    decoder.decode(response({
      stopReason: ExaCodeiumCommonPb_StopReason.ExaCodeiumCommonPb_StopReason_STOP_REASON_ERROR,
    }))
    expect(decoder.finish(null)).toEqual([
      {
        type: 'finish',
        reason: { kind: 'error', failure: { message: 'Devin stopped with an error', code: 'SERVER' } },
      },
    ])

    const transport = new DevinStreamDecoder()
    expect(transport.finish(new Error('socket closed'))).toEqual([
      {
        type: 'finish',
        reason: { kind: 'error', failure: { message: 'socket closed', code: 'TRANSPORT' } },
      },
    ])
  })
})

describe('Devin Connect error mapping', () => {
  it.each([
    ['invalid_argument: bad request', 'INVALID_REQUEST'],
    ['unauthenticated: bad token', 'AUTH'],
    ['permission_denied: no access', 'AUTH'],
    ['resource_exhausted: slow down', 'RATE_LIMIT'],
    ['deadline_exceeded: late', 'TIMEOUT'],
    ['unavailable: down', 'SERVER'],
  ])('maps %s to %s', (message, code) => {
    expect(connectErrorCode(message)).toBe(code)
  })

  it('falls back to TRANSPORT for an unknown prefix', () => {
    expect(connectErrorCode('something_else: nope')).toBe('TRANSPORT')
    expect(connectErrorCode('no colon')).toBe('TRANSPORT')
  })

  it('wraps failures as an LlmError and leaves an existing LlmError untouched', () => {
    const wrapped = wrapConnectError(new Error('unavailable: down'))
    expect(wrapped.message).toBe('Devin API: unavailable: down')
    expect(wrapped.code).toBe('SERVER')

    const existing = new LlmError('same object', 'INVALID_REQUEST')
    expect(wrapConnectError(existing)).toBe(existing)
  })
})
