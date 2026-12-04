// Calendar weeks in Asia/Bangkok (Monday to Sunday). Pure helpers, no React.
// Bangkok has no daylight saving: a fixed +7 h offset is exact. Dates are 'YYYY-MM-DD' strings and are formatted
// through UTC dates with timeZone 'UTC', so the browser's own zone can never shift a day.

const DAY_MS = 86_400_000
const BANGKOK_OFFSET_MS = 7 * 3_600_000

/** The first week the catalog has data for (its first import week). */
export const FIRST_WEEK = '2026-11-16'

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/

function toUtc(iso: string): Date | null {
  const m = ISO.exec(iso)
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  // reject 2026-02-31 and the like
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null
}

function toIso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** Today's calendar date in Bangkok. */
export function bangkokToday(now: Date = new Date()): string {
  return toIso(new Date(now.getTime() + BANGKOK_OFFSET_MS))
}

/** The Monday on or before `iso`. */
export function mondayOf(iso: string): string {
  const d = toUtc(iso)
  if (!d) return iso
  return toIso(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS))
}

export function currentWeekStart(now?: Date): string {
  return mondayOf(bangkokToday(now))
}

export function addWeeks(ws: string, n: number): string {
  const d = toUtc(ws)
  return d ? toIso(new Date(d.getTime() + n * 7 * DAY_MS)) : ws
}

/** A valid `?week=` value, normalised to its Monday and kept inside [FIRST_WEEK, this week]; anything else is this week. */
export function parseWeekParam(raw: string | null | undefined, now?: Date): string {
  const current = currentWeekStart(now)
  if (!raw || !toUtc(raw)) return current
  const ws = mondayOf(raw)
  if (ws > current) return current
  if (ws < FIRST_WEEK) return FIRST_WEEK
  return ws
}

const dayMonth = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const weekday = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' })

export function formatDayMonth(iso: string): string {
  const d = toUtc(iso)
  return d ? dayMonth.format(d) : iso
}

/** "This week" / "Last week" / "Week of 16 Nov". */
export function weekLabel(ws: string, now?: Date): string {
  const current = currentWeekStart(now)
  if (ws === current) return 'This week'
  if (ws === addWeeks(current, -1)) return 'Last week'
  return `Week of ${formatDayMonth(ws)}`
}

/** The Sunday of the week starting on `ws`. */
function sundayOf(ws: string): string {
  return toIso(new Date((toUtc(ws)?.getTime() ?? 0) + 6 * DAY_MS))
}

/** "Mon 30 Nov – Sun 6 Dec". */
export function weekRange(ws: string): string {
  if (!toUtc(ws)) return ws
  const label = (iso: string) => `${weekday.format(toUtc(iso)!)} ${formatDayMonth(iso)}`
  return `${label(ws)} – ${label(sundayOf(ws))}`
}

/** "30 Nov – 6 Dec" (no weekdays: the pop-up and narrow headers). */
export function weekRangeShort(ws: string): string {
  return toUtc(ws) ? `${formatDayMonth(ws)} – ${formatDayMonth(sundayOf(ws))}` : ws
}

/** Milliseconds until the next Monday 00:00 in Bangkok (always between 1 and 7 days). */
export function msUntilNextWeek(now: Date = new Date()): number {
  const nextMonday = toUtc(addWeeks(currentWeekStart(now), 1))
  return (nextMonday?.getTime() ?? now.getTime() + 7 * DAY_MS) - BANGKOK_OFFSET_MS - now.getTime()
}
