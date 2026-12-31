/**
 * Shared timestamp formatting for the dsh-memory suite.
 *
 * Vault timestamps use one explicit local offset so the audit log stays
 * readable and never mixes UTC `Z` with wall-clock dates. The default is
 * Asia/Shanghai (`+08:00`); `DSH_MEMORY_TIMEZONE` can select another IANA
 * time zone, including one with daylight-saving transitions.
 * @module @jacklika/dsh-memory-time
 */

/** Default zone used when `DSH_MEMORY_TIMEZONE` is unset. */
const DEFAULT_TIME_ZONE = 'Asia/Shanghai'

/** Validate and read the configured time zone. */
function configuredTimeZone(): string {
  const value = process.env.DSH_MEMORY_TIMEZONE?.trim()
  const timeZone = value === undefined || value === '' ? DEFAULT_TIME_ZONE : value
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch {
    throw new RangeError(`memory-time: DSH_MEMORY_TIMEZONE is not a valid IANA time zone: ${JSON.stringify(timeZone)}`)
  }
  return timeZone
}

/** Return the UTC offset for `date` in the selected zone, e.g. `+08:00`. */
function offsetFor(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'longOffset',
  }).formatToParts(date)
  const zone = parts.find(part => part.type === 'timeZoneName')?.value ?? 'GMT'
  const match = /^GMT([+-]\d{1,2}(?::?\d{2})?)?$/.exec(zone)
  if (match === null) {
    throw new RangeError(`memory-time: could not resolve the UTC offset for ${JSON.stringify(timeZone)}`)
  }
  const raw = match[1]
  if (raw === undefined) return '+00:00'
  const sign = raw.slice(0, 1)
  const body = raw.slice(1)
  const [hours, minutes] = body.includes(':')
    ? body.split(':')
    : body.length <= 2
      ? [body, '00']
      : [body.slice(0, -2), body.slice(-2)]
  return `${sign}${(hours ?? '00').padStart(2, '0')}:${(minutes ?? '00').padStart(2, '0')}`
}

/**
 * Format a Date as an ISO-like local timestamp with an explicit offset.
 * @param date - instant to render.
 * @returns `YYYY-MM-DDTHH:mm:ss±HH:MM` in the configured IANA zone.
 */
export function formatBeijingTime(date: Date): string {
  const timeZone = configuredTimeZone()
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  const yyyy = get('year')
  const MM = get('month')
  const dd = get('day')
  const HH = get('hour')
  const mm = get('minute')
  const ss = get('second')
  return `${yyyy}-${MM}-${dd}T${HH}:${mm}:${ss}${offsetFor(date, timeZone)}`
}
