import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatBeijingTime } from '../src/index.ts'

let savedTimeZone: string | undefined

beforeEach(() => {
  savedTimeZone = process.env.DSH_MEMORY_TIMEZONE
  delete process.env.DSH_MEMORY_TIMEZONE
})

afterEach(() => {
  if (savedTimeZone === undefined) delete process.env.DSH_MEMORY_TIMEZONE
  else process.env.DSH_MEMORY_TIMEZONE = savedTimeZone
})

describe('formatBeijingTime', () => {
  it('converts a UTC instant into Asia/Shanghai wall-clock time with an explicit +08:00 offset', () => {
    expect(formatBeijingTime(new Date('2026-06-15T12:34:56Z'))).toBe('2026-06-15T20:34:56+08:00')
  })

  it('uses an existing +08:00 instant unchanged', () => {
    expect(formatBeijingTime(new Date('2026-10-08T02:32:47+08:00'))).toBe('2026-10-08T02:32:47+08:00')
  })

  it('zero-pads every component', () => {
    expect(formatBeijingTime(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02T08:00:00+08:00')
  })

  it('renders Beijing midnight as 00, never as hour 24', () => {
    expect(formatBeijingTime(new Date('2026-10-07T16:00:00Z'))).toBe('2026-10-08T00:00:00+08:00')
  })

  it('rolls the wall-clock date across the year boundary', () => {
    expect(formatBeijingTime(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01T00:00:00+08:00')
  })

  it('rolls a short month into the next one', () => {
    expect(formatBeijingTime(new Date('2026-02-28T16:00:00Z'))).toBe('2026-03-01T00:00:00+08:00')
  })

  it('drops sub-second precision so labels stay at the documented second resolution', () => {
    expect(formatBeijingTime(new Date('2026-10-08T02:32:47.987+08:00'))).toBe('2026-10-08T02:32:47+08:00')
  })

  it('keeps the instant unchanged: the output parses back to the input epoch second', () => {
    for (const iso of [
      '2026-06-15T12:34:56Z',
      '2026-01-01T00:00:00Z',
      '2026-12-31T23:59:59Z',
      '2026-10-08T02:32:47Z',
    ]) {
      const date = new Date(iso)
      const parsed = new Date(formatBeijingTime(date))
      expect(parsed.getTime()).toBe(Math.floor(date.getTime() / 1000) * 1000)
    }
  })
})

describe('DSH_MEMORY_TIMEZONE', () => {
  it('renders a winter offset for a configured IANA zone', () => {
    process.env.DSH_MEMORY_TIMEZONE = 'America/New_York'
    expect(formatBeijingTime(new Date('2026-01-15T12:00:00Z'))).toBe('2026-01-15T07:00:00-05:00')
  })

  it('follows daylight-saving transitions for the configured zone', () => {
    process.env.DSH_MEMORY_TIMEZONE = 'America/New_York'
    expect(formatBeijingTime(new Date('2026-07-15T12:00:00Z'))).toBe('2026-07-15T08:00:00-04:00')
  })

  it('renders UTC with a zero offset', () => {
    process.env.DSH_MEMORY_TIMEZONE = 'UTC'
    expect(formatBeijingTime(new Date('2026-07-15T12:00:00Z'))).toBe('2026-07-15T12:00:00+00:00')
  })

  it('rejects an invalid IANA zone with a clear error', () => {
    process.env.DSH_MEMORY_TIMEZONE = 'Not/AZone'
    expect(() => formatBeijingTime(new Date())).toThrow(/DSH_MEMORY_TIMEZONE is not a valid IANA time zone/)
  })
})
