import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_API_SERVER_URL,
  devinCredentialsPath,
  devinSessionEntry,
  readDevinSession,
} from '../src/adapter/credentials.ts'

let root: string | undefined

afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

describe('devinSessionEntry', () => {
  it('reads the session token and endpoint from top-level string keys', () => {
    const session = devinSessionEntry([
      'windsurf_api_key = "devin-session-token$test"',
      'api_server_url = "https://devin.example.test"',
      'devin_api_url = "https://api.example.test"',
    ].join('\n'))

    expect(session).toEqual({
      apiKey: 'devin-session-token$test',
      apiServerUrl: 'https://devin.example.test',
      devinApiUrl: 'https://api.example.test',
    })
  })

  it('defaults the endpoint when the credentials file omits api_server_url', () => {
    expect(devinSessionEntry('windsurf_api_key = "token"')).toEqual({
      apiKey: 'token',
      apiServerUrl: DEFAULT_API_SERVER_URL,
    })
  })

  it('ignores values nested under a TOML table header', () => {
    expect(devinSessionEntry([
      '[auth]',
      'windsurf_api_key = "inside-table"',
    ].join('\n'))).toBeUndefined()
  })

  it('ignores non-string values and comments', () => {
    expect(devinSessionEntry([
      '# windsurf_api_key = "comment"',
      'windsurf_api_key = 123',
    ].join('\n'))).toBeUndefined()
  })

  it('fails closed on duplicate top-level keys', () => {
    expect(() => devinSessionEntry([
      'windsurf_api_key = "one"',
      'windsurf_api_key = "two"',
    ].join('\n'))).toThrow(/duplicate key/)
  })

  it('fails closed on an unterminated quoted value', () => {
    expect(() => devinSessionEntry('windsurf_api_key = "unterminated')).toThrow(/unterminated string/)
  })
})

describe('readDevinSession', () => {
  it('returns undefined for a missing file', () => {
    expect(readDevinSession({ credentialsPath: join(tmpdir(), 'dsh-devin-missing-credentials.toml') })).toBeUndefined()
  })

  it('reads a valid credentials file', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-devin-credentials-'))
    const path = join(root, 'credentials.toml')
    await writeFile(path, 'windsurf_api_key = "token"\napi_server_url = "https://devin.example.test"\n')

    expect(readDevinSession({ credentialsPath: path })).toMatchObject({
      apiKey: 'token',
      apiServerUrl: 'https://devin.example.test',
    })
  })

  it('returns undefined for a malformed credentials file', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-devin-credentials-'))
    const path = join(root, 'credentials.toml')
    await writeFile(path, 'windsurf_api_key = "bad\n')

    expect(readDevinSession({ credentialsPath: path })).toBeUndefined()
  })
})

describe('devinCredentialsPath', () => {
  it('honours the DEVIN_CREDENTIALS_PATH override', () => {
    const previous = process.env.DEVIN_CREDENTIALS_PATH
    process.env.DEVIN_CREDENTIALS_PATH = '/tmp/dsh-devin-override.toml'
    try {
      expect(devinCredentialsPath()).toBe('/tmp/dsh-devin-override.toml')
    } finally {
      if (previous === undefined) delete process.env.DEVIN_CREDENTIALS_PATH
      else process.env.DEVIN_CREDENTIALS_PATH = previous
    }
  })
})
