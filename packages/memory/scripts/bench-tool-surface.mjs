#!/usr/bin/env node
/**
 * Measure the model-facing tool surface of the shipped memory bundle.
 *
 * The default bundle is measured exactly as published. The advanced variant
 * turns on the management tools for comparison, so a tool-surface decision has
 * a reproducible before/after baseline instead of a guessed token count.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import process from 'node:process'
import * as yaml from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include, { entryListSchema } from '@deepseek-ai/cordis-plugin-include'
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

const bundleRoot = resolve(import.meta.dirname, '..')
const patchPath = join(bundleRoot, 'cordis.patch.yml')
const modules = new Map([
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

const rows = yaml.load(await readFile(patchPath, 'utf8'), { schema: entryListSchema })
  .flatMap(patch => patch.insert ?? [])

/** Boot one Loader tree with the supplied bundle rows. */
async function boot(label, configuredRows) {
  const scratch = await mkdtemp(join(tmpdir(), `dsh-tool-surface-${label}-`))
  const configPath = join(scratch, 'cordis.yml')
  await writeFile(configPath, yaml.dump([
    { name: '@deepseek-ai/dsh-system-prompt' },
    { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-tool-executor-native' },
    ...configuredRows,
  ]))
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(scratch).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  }
  try {
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    const schemas = ctx.tools.schemas()
      .map(schema => ({ name: schema.name, bytes: Buffer.byteLength(JSON.stringify(schema), 'utf8') }))
      .sort((a, b) => b.bytes - a.bytes)
    return {
      tools: schemas.length,
      schemaBytes: schemas.reduce((total, schema) => total + schema.bytes, 0),
      byTool: schemas,
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(scratch, { recursive: true, force: true })
  }
}

const advancedRows = rows.map(row => {
  if (row.id === 'tool-memory-filesystem' || row.id === 'tool-memory-graph') {
    return {
      ...row,
      config: { ...row.config, advancedTools: true },
    }
  }
  return row
})

const result = {
  default: await boot('default', rows),
  advanced: await boot('advanced', advancedRows),
}
process.stdout.write(JSON.stringify(result, null, 2) + '\n')
