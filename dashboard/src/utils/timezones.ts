// Every commit timestamp carries the author's UTC offset, so the 24-hour charts
// can be read either in each author's own clock or normalised to one zone.
// Normalising matters because the team is spread across Abu Dhabi, Spain, LatAm
// and UTC bots, and because a traveller's own clock shifts mid-history.
export interface TimezoneOption {
  id: string
  label: string
  detail: string
  zone: string | null
}

export const AUTHOR_LOCAL = 'author'

export const TIMEZONE_OPTIONS: TimezoneOption[] = [
  { id: AUTHOR_LOCAL, label: 'Author local', detail: 'each commit in its own recorded clock', zone: null },
  { id: 'Asia/Dubai', label: 'Abu Dhabi', detail: 'Gulf Standard Time', zone: 'Asia/Dubai' },
  { id: 'Europe/Madrid', label: 'Spain', detail: 'Central European Time', zone: 'Europe/Madrid' },
  { id: 'America/Argentina/Buenos_Aires', label: 'LatAm', detail: 'Argentina Time', zone: 'America/Argentina/Buenos_Aires' },
  { id: 'Asia/Makassar', label: 'Bali', detail: 'Central Indonesia Time', zone: 'Asia/Makassar' },
  { id: 'UTC', label: 'UTC', detail: 'Coordinated Universal Time', zone: 'UTC' },
]

const offsetFormatters = new Map<string, Intl.DateTimeFormat>()
// Daylight saving means the offset depends on the instant, but it is stable
// within a UTC day, so one lookup per zone per day covers a whole history.
const offsetCache = new Map<string, number>()

function offsetFormatter(zone: string): Intl.DateTimeFormat {
  const cached = offsetFormatters.get(zone)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
  offsetFormatters.set(zone, formatter)
  return formatter
}

export function zoneOffsetMinutes(zone: string, instant: Date): number {
  const key = `${zone}|${instant.toISOString().slice(0, 10)}`
  const cached = offsetCache.get(key)
  if (cached !== undefined) return cached
  const name = offsetFormatter(zone).formatToParts(instant).find(part => part.type === 'timeZoneName')?.value ?? 'GMT+00:00'
  const match = name.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/)
  const minutes = match
    ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0))
    : 0
  offsetCache.set(key, minutes)
  return minutes
}

// The commit's absolute instant, re-read on the target zone's clock.
export function hourInZone(timestamp: string, zone: string): number {
  const instant = new Date(timestamp)
  if (Number.isNaN(instant.getTime())) return 0
  const shifted = new Date(instant.getTime() + zoneOffsetMinutes(zone, instant) * 60_000)
  return shifted.getUTCHours()
}

export function getTimezoneOption(id: string): TimezoneOption {
  return TIMEZONE_OPTIONS.find(option => option.id === id) ?? TIMEZONE_OPTIONS[0]
}

// "Abu Dhabi · GMT+4" — the current offset, so a reader can place the zone.
export function formatZoneLabel(option: TimezoneOption, reference: Date = new Date()): string {
  if (!option.zone) return option.label
  const minutes = zoneOffsetMinutes(option.zone, reference)
  const sign = minutes < 0 ? '-' : '+'
  const hours = Math.floor(Math.abs(minutes) / 60)
  const rest = Math.abs(minutes) % 60
  return `${option.label} · GMT${sign}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`
}
