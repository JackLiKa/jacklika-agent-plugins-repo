import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as MemoryCurator from '@jacklika/dsh-memory-curator'
import * as ToolMemoryFilesystem from '@jacklika/dsh-tool-memory-filesystem'
import * as ToolMemoryGraph from '@jacklika/dsh-tool-memory-graph'

const server = fileURLToPath(new URL('../../memory-mcp/src/server.mjs', import.meta.url))

interface McpClient {
  call(method: string, params?: unknown): Promise<any>
  close(): Promise<void>
}

function startMcp(vault?: string, env: Record<string, string> = {}): McpClient {
  const child = spawn(process.execPath, vault === undefined ? [server] : [server, '--vault', vault], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...env },
  })
  let buffer = ''
  let nextId = 0
  const pending = new Map<number, { resolve: (value: any) => void, reject: (reason: Error) => void }>()
  child.stdout.on('data', chunk => {
    buffer += chunk.toString()
    for (;;) {
      const newline = buffer.indexOf('\n')
      if (newline < 0) break
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line === '') continue
      const message = JSON.parse(line) as { id?: number, result?: unknown, error?: { message?: string } }
      if (message.id === undefined) continue
      const waiter = pending.get(message.id)
      if (waiter === undefined) continue
      pending.delete(message.id)
      if (message.error !== undefined) waiter.reject(new Error(message.error.message ?? 'MCP error'))
      else waiter.resolve(message.result)
    }
  })
  child.once('exit', (code, signal) => {
    for (const waiter of pending.values()) {
      waiter.reject(new Error(`MCP server exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`))
    }
    pending.clear()
  })
  const call = (method: string, params?: unknown): Promise<any> => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
  return {
    call,
    close: async () => {
      child.stdin.end()
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { child.kill(); resolve() }, 1000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    },
  }
}

async function dshCall(ctx: Context, name: string, args: Record<string, unknown>): Promise<any> {
  const result = await ctx.tools.execute({
    signal: new AbortController().signal,
    callId: ToolCallId(`contract-${name}-${Math.random().toString(36).slice(2)}`),
    name,
    arguments: args,
  })
  if (result.isError) throw new Error(result.error.message)
  const text = result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
  return JSON.parse(text) as unknown
}

describe('dsh and MCP shared memory contract', () => {
  it('uses DSH_MEMORY_VAULT as the MCP default vault', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-mcp-env-vault-'))
    const client = startMcp(undefined, { DSH_MEMORY_VAULT: vault })
    try {
      await client.call('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'contract-env', version: '0' },
      })
      const written = await client.call('tools/call', {
        name: 'wiki_write',
        arguments: { id: 'shared/notes/env-contract.md', content: '# Env Contract\n\nenv-token' },
      })
      expect(JSON.parse(written.content[0].text).version).toHaveLength(40)
      expect(await readFile(join(vault, 'shared', 'notes', 'env-contract.md'), 'utf8')).toContain('env-token')
    } finally {
      await client.close()
      await rm(vault, { recursive: true, force: true })
    }
  })

  it('keeps tool names, write/read versions, search envelopes, and conflicts aligned', async () => {
    const vault = await mkdtemp(join(tmpdir(), 'dsh-mcp-contract-vault-'))
    const ctx = new Context()
    let client: McpClient | undefined
    try {
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(ToolExecutor)
      await ctx.plugin(ToolMemoryFilesystem, { vaultRoot: vault })
      await ctx.plugin(MemoryCurator)
      await ctx.plugin(ToolMemoryGraph, { vaultRoot: vault })
      client = startMcp(vault)
      await client.call('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'contract', version: '0' },
      })

      const listed = await client.call('tools/list')
      const mcpNames = listed.tools.map((tool: { name: string }) => tool.name).sort()
      const dshNames = ctx.tools.schemas().map(schema => schema.name).sort()
      for (const name of mcpNames) expect(dshNames).toContain(name)
      expect(mcpNames).toEqual([
        'memory_capture', 'memory_correct', 'memory_forget',
        'wiki_graph', 'wiki_read', 'wiki_search', 'wiki_write',
      ])

      const noteId = 'shared/notes/cross-entry-contract.md'
      const written = await dshCall(ctx, 'wiki_write', {
        id: noteId,
        content: '# Cross Entry Contract\n\ncross-entry-token',
      })
      const mcpRead = await client.call('tools/call', { name: 'wiki_read', arguments: { id: noteId } })
      const readNote = JSON.parse(mcpRead.content[0].text)
      expect(readNote.id).toBe(noteId)
      expect(readNote.version).toBe(written.version)
      expect(readNote.body).toContain('cross-entry-token')

      const dshSearch = await dshCall(ctx, 'wiki_search', { query: 'cross-entry-token' })
      const mcpSearch = JSON.parse((await client.call('tools/call', {
        name: 'wiki_search', arguments: { query: 'cross-entry-token' },
      })).content[0].text)
      expect(mcpSearch.hits.map((hit: { id: string }) => hit.id)).toContain(noteId)
      expect(dshSearch.hits.map((hit: { id: string }) => hit.id)).toContain(noteId)
      expect(mcpSearch.total).toBeGreaterThanOrEqual(1)
      expect(mcpSearch).toMatchObject({ fused: false, semantic: 'unavailable' })

      const appended = JSON.parse((await client.call('tools/call', {
        name: 'wiki_write',
        arguments: {
          id: noteId,
          content: '\n\nmcp-appended-token',
          mode: 'append',
          baseVersion: readNote.version,
        },
      })).content[0].text)
      const reread = await dshCall(ctx, 'wiki_read', { id: noteId })
      expect(reread.body).toContain('mcp-appended-token')
      expect(reread.version).toBe(appended.version)

      const stale = await ctx.tools.execute({
        signal: new AbortController().signal,
        callId: ToolCallId('contract-stale-write'),
        name: 'wiki_write',
        arguments: { id: noteId, content: '\n\nmust-not-land', mode: 'append', baseVersion: written.version },
      })
      expect(stale.isError).toBe(true)

      const captured = await dshCall(ctx, 'memory_capture', {
        title: 'Cross Entry Capture',
        summary: 'first conclusion',
        tags: ['contract'],
      })
      expect(captured.written).toBe(true)
      const conflict = JSON.parse((await client.call('tools/call', {
        name: 'memory_capture',
        arguments: {
          title: 'Cross Entry Capture',
          summary: 'second conclusion',
          conflictPolicy: 'skip',
        },
      })).content[0].text)
      expect(conflict).toMatchObject({ written: false, conflict: true })
      expect(await readFile(join(vault, 'shared', 'notes', 'cross-entry-capture.md'), 'utf8'))
        .toContain('first conclusion')
    } finally {
      await client?.close()
      await ctx.fiber.dispose()
      await rm(vault, { recursive: true, force: true })
    }
  })
})
