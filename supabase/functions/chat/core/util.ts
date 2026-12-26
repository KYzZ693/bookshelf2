// Small host-neutral helpers for the Librarian core. No Deno or Node globals.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

const THAI = /[฀-๿]/
const LATIN = /[A-Za-z]/

export type Lang = 'th' | 'en'

/** The language to answer fixed strings in: the language of the text; Thai when it cannot be told. */
export function detectLang(text: string, locale?: string): Lang {
  if (THAI.test(text)) return 'th'
  if (LATIN.test(text)) return 'en'
  return locale && /^en\b/i.test(locale) ? 'en' : 'th'
}

/** Collapses whitespace and cuts at `max` characters (adds an ellipsis when cut). */
export function clip(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null
  const s = String(value).replace(/\s+/g, ' ').trim()
  if (!s) return null
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Plain text from catalog text that may still carry HTML (publisher synopses). */
export function stripHtml(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const s = String(value)
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      const k = e.toLowerCase()
      if (k in ENTITIES) return ENTITIES[k]
      if (k[0] === '#') {
        const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
        return Number.isFinite(code) && code > 31 && code < 0x10ffff ? String.fromCodePoint(code) : ' '
      }
      return m
    })
    .replace(/[<>]/g, ' ')
  return s.replace(/\s+/g, ' ').trim() || null
}

/** Catalog prose for a tool result: no HTML, at most `max` characters (300 for a synopsis). */
export const prose = (value: unknown, max = 300) => clip(stripHtml(value), max)

export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Lower-case with punctuation folded: for matching a publisher or genre name the model wrote. */
export const fold = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_/.,:;'"!?()[\]&+]+/g, ' ')
    .trim()

/** "1-3, 5, 7-9" from a list of volume numbers. */
export function ranges(values: number[]): string {
  const v = [...new Set(values)].sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < v.length; ) {
    let j = i
    while (j + 1 < v.length && Number.isInteger(v[j]) && v[j + 1] === v[j] + 1) j++
    out.push(j > i ? `${v[i]}-${v[j]}` : String(v[i]))
    i = j + 1
  }
  return out.join(', ')
}

// ---- Calendar dates in Asia/Bangkok (no daylight saving: a fixed +7 h offset is exact) ----
const DAY_MS = 86_400_000
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

export function bangkokToday(now: Date): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10)
}

export function parseIsoDate(iso: unknown): Date | null {
  if (typeof iso !== 'string') return null
  const m = ISO_DATE.exec(iso)
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null
}

/** The Monday on or before `iso` (weeks run Monday to Sunday, as on the /new page). */
export function mondayOf(iso: string): string {
  const d = parseIsoDate(iso)
  if (!d) return iso
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS).toISOString().slice(0, 10)
}

export function addDays(iso: string, n: number): string {
  const d = parseIsoDate(iso)
  return d ? new Date(d.getTime() + n * DAY_MS).toISOString().slice(0, 10) : iso
}

/** First 10 characters of a date or timestamp when they form a real date. */
export const isoDay = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  const d = v.slice(0, 10)
  return parseIsoDate(d) ? d : null
}

/** Removes null, undefined, empty strings and empty arrays so a tool result carries no padding. */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined || v === '') continue
    if (Array.isArray(v) && v.length === 0) continue
    out[k] = v
  }
  return out as Partial<T>
}
