// Neutral shapes and text helpers for "new releases" lists. Shared by the weekly pop-up, the /new page, the home row
// and the search page, so "Vol. 3–5 · 2 Dec" reads the same everywhere. Pure functions, no React, no `@/` value imports
// (scripts/test-releases.mjs runs this file in plain Node).
import type { ItemCategory } from '@/types/db'

export type DateKind = 'added' | 'released' | 'released_month'

export interface ReleaseItem {
  /** One card per series: the series id. */
  key: string
  /** `/book/${id}` when one new book, else `/series/${id}`. */
  href: string
  seriesId: string
  /** Set when href is a book (for prefetch). */
  bookId: string | null
  title: string
  coverUrl: string | null
  /** For CoverImage's generated cover. */
  category: ItemCategory
  /** "Vol. 15", "Vol. 3–5", "Vol. 1–3, 7", "Vol. 2 + 1 special", "Special edition", "2 books". */
  volumeText: string
  /** Short visible date: "2 Dec", "Dec", "30 Nov". */
  dateText: string | null
  /** For the accessible name / title: "out 2 December", "out in December", "added 30 November". */
  dateLong: string | null
  newSeries: boolean
}

export interface PublisherGroup {
  /** null = books without a publisher. */
  publisherId: string | null
  name: string
  bookCount: number
  seriesCount: number
  items: ReleaseItem[]
}

export const OTHER_PUBLISHERS = 'Other publishers'

const DASH = '–'
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))))

/**
 * "Vol. 15", "Vol. 3–5", "Vol. 3, 5", "Vol. 1–3, 7". More than 3 segments: "Vol. 1–9 · 5 vols". Regular books without
 * numbers: "2 books". Specials only: "Special edition". Both: "Vol. 2 + 1 special".
 */
export function volumeText(volumes: number[], regularCount: number, specialCount: number): string {
  const nums = [...new Set(volumes.filter((v) => Number.isFinite(v)))].sort((a, b) => a - b)
  let regular = ''
  if (nums.length > 0) {
    const segments: string[] = []
    let i = 0
    while (i < nums.length) {
      if (!Number.isInteger(nums[i])) {
        segments.push(num(nums[i]))
        i++
        continue
      }
      let j = i
      while (j + 1 < nums.length && Number.isInteger(nums[j + 1]) && nums[j + 1] === nums[j] + 1) j++
      segments.push(j > i ? `${nums[i]}${DASH}${nums[j]}` : String(nums[i]))
      i = j + 1
    }
    regular =
      segments.length > 3
        ? `Vol. ${num(nums[0])}${DASH}${num(nums[nums.length - 1])} · ${nums.length} vols`
        : `Vol. ${segments.join(', ')}`
  } else if (regularCount > 0) {
    regular = `${regularCount} ${regularCount === 1 ? 'book' : 'books'}`
  }
  if (specialCount > 0) {
    if (regular) return `${regular} + ${specialCount} special`
    return specialCount === 1 ? 'Special edition' : `${specialCount} special editions`
  }
  return regular
}

const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function parts(on: string): { d: number; m: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(on)
  return m ? { d: +m[3], m: +m[2] - 1 } : null
}

/** "2 Dec" (a day), "Dec" (month precision). */
export function shortDate(on: string, kind: DateKind): string {
  const p = parts(on)
  if (!p) return ''
  return kind === 'released_month' ? MONTHS_SHORT[p.m] : `${p.d} ${MONTHS_SHORT[p.m]}`
}

/** "added 30 November", "out 2 December", "out in December". */
export function longDate(on: string, kind: DateKind): string {
  const p = parts(on)
  if (!p) return ''
  if (kind === 'released_month') return `out in ${MONTHS_LONG[p.m]}`
  return `${kind === 'added' ? 'added' : 'out'} ${p.d} ${MONTHS_LONG[p.m]}`
}

/** The accessible name of a card: "Goblin Slayer!, Vol. 15, out 2 December, new series". */
export function releaseLabel(item: ReleaseItem): string {
  return [item.title, item.volumeText, item.dateLong, item.newSeries ? 'new series' : null].filter(Boolean).join(', ')
}

/** "8 books · 5 series" / "8 books" (narrow). */
export function groupCounts(group: Pick<PublisherGroup, 'bookCount' | 'seriesCount'>, withSeries = true): string {
  const books = `${group.bookCount.toLocaleString('en-GB')} ${group.bookCount === 1 ? 'book' : 'books'}`
  if (!withSeries) return books
  return `${books} · ${group.seriesCount.toLocaleString('en-GB')} series`
}

/**
 * One mixed list for a teaser row: round-robin over the publishers (in the order given), at most `perPublisher` cards
 * each and `limit` in all, the order inside a publisher kept.
 */
export function roundRobin(groups: PublisherGroup[], perPublisher: number, limit: number): ReleaseItem[] {
  const out: ReleaseItem[] = []
  for (let round = 0; round < perPublisher && out.length < limit; round++) {
    for (const g of groups) {
      if (out.length >= limit) break
      if (round < g.items.length) out.push(g.items[round])
    }
  }
  return out
}
