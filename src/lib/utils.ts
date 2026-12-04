import type { PostgrestError } from '@supabase/supabase-js'

/** Join class names, skipping falsy values. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

const priceFormatters = new Map<string, Intl.NumberFormat>()
export function formatPrice(value: number | null | undefined, currency = 'THB'): string | null {
  if (value === null || value === undefined) return null
  let f = priceFormatters.get(currency)
  if (!f) {
    try {
      f = new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2, minimumFractionDigits: 0 })
    } catch {
      f = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
    }
    priceFormatters.set(currency, f)
  }
  return f.format(value)
}

export function formatDate(value: string | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }) {
  if (!value) return null
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat(undefined, opts).format(d)
}

export function formatVolume(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null
  return Number.isInteger(Number(v)) ? String(Number(v)) : String(Number(v).toFixed(1))
}

export function pluralize(n: number, one: string, many = `${one}s`) {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

/** Human-friendly message for Supabase / network errors. */
export function errorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (!err) return fallback
  const e = err as Partial<PostgrestError> & { message?: string; status?: number; name?: string }
  const msg = e.message ?? (typeof err === 'string' ? err : '')
  if (/failed to fetch|networkerror|load failed/i.test(msg)) return 'Network error — check your connection and try again.'
  if (e.code === '23505') return 'That value already exists.'
  if (e.code === '23503') return 'This item references something that no longer exists.'
  if (e.code === '23514') return 'Some values are invalid. Please check the form.'
  if (e.code === '42501' || /row-level security|permission denied/i.test(msg)) return 'You do not have permission to do that.'
  if (e.code === 'PGRST301' || /jwt expired/i.test(msg)) return 'Your session has expired. Please sign in again.'
  return msg || fallback
}

/** Throw Supabase errors so React Query can surface them. */
export function unwrap<T>(res: { data: T; error: PostgrestError | null }): T {
  if (res.error) throw res.error
  return res.data
}

export function initials(name: string | null | undefined) {
  if (!name) return '?'
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '?'
}

/** Stable hue from a string, for decorative variety on generated covers. */
export function hashString(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Caption for a regular volume shown inside its own series: "Vol. 25" instead of repeating the
 * series title on every card. Anything after the number (a subtitle) becomes the second line.
 */
export function volumeCaption(
  title: string,
  seriesTitle: string | null | undefined,
  volume: number | null | undefined,
): { primary: string; secondary: string | null } {
  const vol = formatVolume(volume)
  if (!vol) return { primary: title, secondary: null }
  const lead = /^[\s:：~–—-]+/
  let rest = title.trim()
  const s = (seriesTitle ?? '').trim()
  if (s && rest.toLowerCase().startsWith(s.toLowerCase())) rest = rest.slice(s.length).replace(lead, '').trim()
  rest = rest
    .replace(/^[([](?:นิยาย|มังงะ|novel|manga)[)\]]\s*/i, '')
    .replace(new RegExp('^(?:เล่มที่|เล่ม|vol\\.?|volume)?\\s*0*' + escapeRegExp(vol) + '(?![\\d.])', 'i'), '')
    .replace(lead, '')
    .trim()
  return { primary: 'Vol. ' + vol, secondary: rest || null }
}

/**
 * Heading size for a detail page by title length: a 210-character title at the normal size is a full
 * screen of heading on a phone. Smaller, never truncated.
 */
export function titleSizeClass(title: string, scale: 'book' | 'series'): string {
  const n = [...title].length
  if (scale === 'book') return n <= 60 ? 'text-[1.9rem] sm:text-4xl' : n <= 110 ? 'text-2xl sm:text-3xl' : 'text-xl sm:text-2xl'
  return n <= 60 ? 'text-[2rem] sm:text-[2.6rem]' : n <= 110 ? 'text-[1.6rem] sm:text-[2rem]' : 'text-xl sm:text-2xl'
}

export function splitParagraphs(text: string | null | undefined): string[] {
  if (!text) return []
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

/**
 * Round-robin over publishers: one row from each (the publisher whose newest row is newest goes first),
 * then another round, at most `perPublisher` rows per publisher, `limit` rows in all. Rows must already be
 * newest first; their order within a publisher is kept.
 */
export function interleaveByPublisher<T extends { publisher_name: string | null; created_at: string }>(
  rows: T[],
  limit: number,
  perPublisher: number,
): T[] {
  const groups = new Map<string, T[]>()
  for (const r of rows) {
    const key = r.publisher_name ?? ''
    const g = groups.get(key)
    if (g) g.push(r)
    else groups.set(key, [r])
  }
  const ordered = [...groups.values()].sort((a, b) => +new Date(b[0].created_at) - +new Date(a[0].created_at))
  const out: T[] = []
  for (let round = 0; round < perPublisher && out.length < limit; round++) {
    for (const g of ordered) {
      if (out.length >= limit) break
      if (round < g.length) out.push(g[round])
    }
  }
  return out
}

export function isValidHttpUrl(value: string) {
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}
