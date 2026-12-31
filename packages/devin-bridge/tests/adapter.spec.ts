import { describe, expect, it, vi } from 'vitest'
import {
  DevinAdapter,
  type DevinCatalogModel,
  type DevinConnectionOptions,
} from '../src/adapter/devin.ts'

function connection(overrides: Partial<DevinConnectionOptions> = {}): DevinConnectionOptions {
  return {
    baseUrl: 'https://devin.example.test',
    token: 'devin-session-token$test',
    forceHttp1: true,
    models: [{
      id: 'glm-5-2',
      name: 'GLM-5.2 High',
      description: 'reasoning model',
      contextWindow: 200_000,
      maxTokens: 16_000,
      supportsImages: true,
    }],
    defaultContextWindow: 128_000,
    defaultMaxTokens: 16_384,
    ...overrides,
  }
}

function adapter(options: DevinConnectionOptions = connection()): DevinAdapter {
  return new DevinAdapter({ options: () => options })
}

describe('DevinAdapter catalog-facing behavior', () => {
  it('advertises the Devin provider with its display name', () => {
    expect(adapter().providerInfo('devin')).toEqual({ id: 'devin', name: 'Devin' })
  })

  it('lists configured models with their declared capabilities', async () => {
    const models = await adapter(connection({
      models: [
        { id: 'vision', name: 'Vision', description: 'sees images', supportsImages: true },
        { id: 'text', supportsImages: false },
      ],
    })).listModels('devin')

    expect(models).toEqual([
      {
        provider: 'devin', id: 'vision', name: 'Vision', description: 'sees images',
        inputModalities: ['text', 'image'],
      },
      { provider: 'devin', id: 'text', name: 'text', inputModalities: ['text'] },
    ])
  })

  it('resolves a catalog model with its context, output ceiling, and effort slider', async () => {
    const info = await adapter().resolveModel('devin', 'glm-5-2')

    expect(info.id).toBe('glm-5-2')
    expect(info.name).toBe('GLM-5.2 High')
    expect(info.context).toEqual({ contextWindow: 200_000 })
    expect(info.defaultMaxTokens).toBe(16_000)
    expect(info.inputModalities).toEqual(['text', 'image'])
    expect(info.reasoning?.efforts.map(effort => effort.id)).toEqual(['high', 'medium', 'max', 'none'])
    expect(info.reasoning?.defaultEffort).toBe('high')
  })

  it('falls back to configured defaults for a model outside the catalog', async () => {
    const info = await adapter(connection({
      defaultContextWindow: 4_242,
      defaultMaxTokens: 99,
    })).resolveModel('devin', 'unknown-model')

    expect(info).toMatchObject({
      id: 'unknown-model',
      name: 'unknown-model',
      context: { contextWindow: 4_242 },
      defaultMaxTokens: 99,
      inputModalities: ['text'],
    })
  })

  it('fetches connection options on each operation instead of caching them', async () => {
    let current = connection()
    const dynamic = new DevinAdapter({ options: () => current })
    expect(await dynamic.resolveModel('devin', 'glm-5-2').then(info => info.context?.contextWindow))
      .toBe(200_000)

    current = connection({ models: [{ id: 'glm-5-2', contextWindow: 300_000 }] })
    expect(await dynamic.resolveModel('devin', 'glm-5-2').then(info => info.context?.contextWindow))
      .toBe(300_000)
  })
})

describe('DevinAdapter model discovery', () => {
  it('merges family variants, prefers a promo variant, and strips effort suffixes', async () => {
    const demo = adapter()
    const catalog: DevinCatalogModel[] = [
      { id: 'glm-5-2', name: 'GLM-5.2 High', family: 'GLM-5.2', contextWindow: 200_000, maxTokens: 16_000 },
      { id: 'glm-5-2-max', name: 'GLM-5.2 Max', family: 'GLM-5.2' },
      { id: 'swe-1-7-medium', name: 'SWE 1.7 Medium', family: 'SWE-1.7', isPremium: true, creditMultiplier: 2 },
      { id: 'solo-1m', name: 'Solo', family: 'Solo', isPromo: true },
    ]
    vi.spyOn(demo as unknown as {
      fetchModelCatalog(signal?: AbortSignal): Promise<DevinCatalogModel[]>
    }, 'fetchModelCatalog').mockResolvedValue(catalog)

    await expect(demo.discoverModels()).resolves.toEqual([
      { id: 'glm-5-2', name: 'GLM-5.2 High', contextWindow: 200_000, maxTokens: 16_000 },
      { id: 'swe-1-7', name: 'SWE 1.7 Medium [Premium] (2x)' },
      { id: 'solo', name: 'Solo [Promo]' },
    ])
  })

  it('falls back to the model id as the family for entries without a family label', async () => {
    const demo = adapter()
    vi.spyOn(demo as unknown as {
      fetchModelCatalog(signal?: AbortSignal): Promise<DevinCatalogModel[]>
    }, 'fetchModelCatalog').mockResolvedValue([
      { id: 'plain-1m', name: 'Plain', contextWindow: 1_000 },
    ])

    await expect(demo.discoverModels()).resolves.toEqual([
      { id: 'plain', name: 'Plain', contextWindow: 1_000 },
    ])
  })
})
