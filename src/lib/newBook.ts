// Pure helpers for the "New this week" side book. No React and no value imports from `@/` (scripts/test-releases.mjs
// runs this file in plain Node).
import type { ReleaseItem } from './releases'

export const PER_PAGE = 6
/** At most 60 series (10 pages) go into the book; the rest is "in the full list". */
export const MAX_SERIES = 60
const DASH = '–'

export type BookItem = ReleaseItem & { publisher: string }
export interface BookPage {
  items: BookItem[]
  runningHead: string
}
/** `page` is 1-based. */
export interface TocEntry {
  publisher: string
  books: number
  page: number
}
export type WeekBookModel =
  | { kind: 'loading'; weekStart: string }
  | { kind: 'error'; weekStart: string; message: string }
  | { kind: 'empty'; weekStart: string; lastWeekBooks: number | null }
  | { kind: 'week'; weekStart: string; books: number; publishers: number; pages: BookPage[]; toc: TocEntry[]; overflow: number }
  | { kind: 'recent'; pages: BookPage[]; toc: TocEntry[] }

/** Chunks of `per` (default 6), after cutting the list to `cap` items. */
export function paginate<T>(items: T[], per = PER_PAGE, cap = MAX_SERIES): T[][] {
  const kept = items.slice(0, cap)
  const pages: T[][] = []
  for (let i = 0; i < kept.length; i += per) pages.push(kept.slice(i, i + per))
  return pages
}

/** Spreads of an open book whose content pages (books, then the end page) number `contentPages`. */
export const spreadCount = (contentPages: number) => Math.floor(contentPages / 2) + 1
/** The spread that shows 1-based content page `page`: page 1 sits beside the contents, then two to a spread. */
export const spreadOfPage = (page: number) => (page <= 1 ? 0 : Math.floor(page / 2))

/**
 * "Page 1 of 4", "Pages 2–3 of 4". On phones `index` is the page shown (0 = the contents), on desktop it is the spread.
 */
export function pageStatus(total: number, index: number, mobile: boolean): string {
  if (mobile) return index === 0 ? 'Contents' : `Page ${index} of ${total}`
  if (index === 0) return `Page 1 of ${total}`
  const a = 2 * index
  const b = Math.min(a + 1, total)
  return a >= b ? `Page ${b} of ${total}` : `Pages ${a}${DASH}${b} of ${total}`
}

/** "Luckpim", "Luckpim & Zenshu", "Luckpim, Zenshu and more". */
export function runningHead(publishers: string[]): string {
  const names = [...new Set(publishers)]
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} & ${names[1]}`
  return `${names[0]}, ${names[1]} and more`
}

/** One entry per publisher: the first page it appears on, and its book count (`counts` by name, else its cards). */
export function tocFor(pages: { items: { publisher: string }[] }[], counts?: Map<string, number>): TocEntry[] {
  const toc: TocEntry[] = []
  const at = new Map<string, TocEntry>()
  const cards = new Map<string, number>()
  pages.forEach((p, i) => {
    for (const { publisher } of p.items) {
      cards.set(publisher, (cards.get(publisher) ?? 0) + 1)
      if (!at.has(publisher)) {
        const entry = { publisher, books: 0, page: i + 1 }
        at.set(publisher, entry)
        toc.push(entry)
      }
    }
  })
  for (const e of toc) e.books = counts?.get(e.publisher) ?? cards.get(e.publisher) ?? 0
  return toc
}

interface GroupLike {
  name: string
  bookCount: number
  items: ReleaseItem[]
}

/** Pages, contents and the number of series that did not fit, from publisher groups (database order kept). */
export function bookPages(groups: GroupLike[], counts = true) {
  const all: BookItem[] = groups.flatMap((g) => g.items.map((it) => ({ ...it, publisher: g.name })))
  const pages: BookPage[] = paginate(all).map((items) => ({ items, runningHead: runningHead(items.map((i) => i.publisher)) }))
  const toc = tocFor(pages, counts ? new Map(groups.map((g) => [g.name, g.bookCount])) : undefined)
  return { pages, toc, overflow: Math.max(0, all.length - MAX_SERIES) }
}

export type SideBookState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'empty'; range: string }
  | { kind: 'week'; books: number; range: string; unseen: boolean }
  | { kind: 'recent'; count: number }

/** The accessible name of the trigger. */
export function sideBookLabel(s: SideBookState): string {
  switch (s.kind) {
    case 'loading':
      return 'New this week, loading'
    case 'error':
      return 'New this week'
    case 'empty':
      return `New this week: no new books yet, ${s.range}`
    case 'recent':
      return `Recently added: ${s.count} series`
    case 'week':
      return `New this week: ${s.books} new ${s.books === 1 ? 'book' : 'books'}, ${s.range}${s.unseen ? ', including books you have not seen' : ''}`
  }
}

/** The once-a-week open (first visit of the week, only when the week has books). */
export function shouldAutoOpen(a: {
  weekStart: string
  stored: string | null
  rowsCount: number
  state: 'ready' | 'loading' | 'error' | 'fallback'
  alreadyThisLoad: boolean
}): boolean {
  return a.state === 'ready' && a.rowsCount > 0 && a.stored !== a.weekStart && !a.alreadyThisLoad
}

const HIDDEN_ROUTES = ['/new', '/admin', '/__admin-preview', '/auth/callback', '/reset-password']

/** Routes without the side book: /new already shows everything; admin and auth pages are not for browsing. */
export const isHiddenRoute = (pathname: string) => HIDDEN_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`))
