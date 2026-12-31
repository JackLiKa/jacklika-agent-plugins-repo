import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveMemoryVaultRoot } from '../src/index.ts'

let savedVault: string | undefined

beforeEach(() => {
  savedVault = process.env.DSH_MEMORY_VAULT
  delete process.env.DSH_MEMORY_VAULT
})

afterEach(() => {
  if (savedVault === undefined) delete process.env.DSH_MEMORY_VAULT
  else process.env.DSH_MEMORY_VAULT = savedVault
})

function exec(cwd: string) {
  return { agent: { session: { header: { cwd } } } } as never
}

describe('resolveMemoryVaultRoot', () => {
  it('keeps the per-workspace default when no environment override exists', () => {
    const cwd = join(tmpdir(), 'dsh-memory-workspace-')
    expect(resolveMemoryVaultRoot(undefined, exec(cwd))).toBe(join(cwd, '.dsh', 'memory'))
  })

  it('lets DSH_MEMORY_VAULT override the bundled .plugins/memory default', () => {
    const cwd = join(tmpdir(), 'dsh-memory-workspace-')
    const shared = join(tmpdir(), 'dsh-memory-shared-')
    process.env.DSH_MEMORY_VAULT = shared
    expect(resolveMemoryVaultRoot('.plugins/memory', exec(cwd))).toBe(shared)
  })

  it('resolves a relative environment vault against the calling workspace', () => {
    const cwd = join(tmpdir(), 'dsh-memory-workspace-')
    process.env.DSH_MEMORY_VAULT = 'shared-memory'
    expect(resolveMemoryVaultRoot('.plugins/memory', exec(cwd))).toBe(join(cwd, 'shared-memory'))
  })

  it('keeps an explicit custom vault ahead of the environment override', () => {
    const cwd = join(tmpdir(), 'dsh-memory-workspace-')
    process.env.DSH_MEMORY_VAULT = join(tmpdir(), 'dsh-memory-shared-')
    expect(resolveMemoryVaultRoot('custom-memory', exec(cwd))).toBe(join(cwd, 'custom-memory'))
  })

  it('ignores an empty override', () => {
    const cwd = join(tmpdir(), 'dsh-memory-workspace-')
    process.env.DSH_MEMORY_VAULT = '   '
    expect(resolveMemoryVaultRoot('', exec(cwd))).toBe(join(cwd, '.dsh', 'memory'))
  })
})
