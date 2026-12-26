import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { useRecentSeries } from '@/api/catalog'
import { markWeekSeen, toPublisherGroups, useNewBooksWeek, useUnseenNewBooks } from '@/api/updates'
import { useAuth } from '@/contexts/AuthContext'
import { useCurrentWeek } from '@/hooks/useCurrentWeek'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useOverlayHistory } from '@/hooks/useOverlayHistory'
import { bookPages, isHiddenRoute, sideBookLabel, type SideBookState, type WeekBookModel } from '@/lib/newBook'
import { OTHER_PUBLISHERS, type PublisherGroup, type ReleaseItem } from '@/lib/releases'
import { addWeeks, weekRangeShort } from '@/lib/week'
import { errorMessage } from '@/lib/utils'
import { chatUi } from '@/lib/chatStore'
import { useStore } from '@/lib/store'
import type { ItemCategory } from '@/types/db'
import { BookCoverArt, type CoverState } from './BookCoverArt'
import { loadedNewWeekBook, loadNewWeekBook } from './newBookChunk'
import { noteWeekOpened, useWeeklyAutoOpen } from './useWeeklyAutoOpen'
import type { BookFrom } from './NewWeekBook'

export const DIALOG_ID = 'new-week-book'
const RECENT_COUNT = 16

type Recent = NonNullable<ReturnType<typeof useRecentSeries>['data']>[number]

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The "Recently added" fallback (get_new_books not deployed): the newest series as cards, grouped by publisher. */
function recentGroups(series: Recent[]): PublisherGroup[] {
  const byName = new Map<string, PublisherGroup>()
  for (const s of series) {
    const name = s.publisher_name || OTHER_PUBLISHERS
    let g = byName.get(name)
    if (!g) {
      g = { publisherId: name, name, bookCount: 0, seriesCount: 0, items: [] }
      byName.set(name, g)
    }
    const regular = s.regular_volume_count ?? 0
    const special = s.special_volume_count ?? 0
    const item: ReleaseItem = {
      key: s.id,
      href: `/series/${s.id}`,
      seriesId: s.id,
      bookId: null,
      title: s.title,
      coverUrl: s.cover_url,
      category: s.series_type as ItemCategory,
      volumeText: regular > 0 ? plural(regular, 'volume', 'volumes') : special > 0 ? plural(special, 'special edition', 'special editions') : '',
      dateText: null,
      dateLong: null,
      newSeries: false,
    }
    g.items.push(item)
    g.seriesCount++
    g.bookCount++
  }
  return [...byName.values()]
}

/**
 * The book's stylesheet (lean, peek, cover art) is not in the initial CSS, which has no room left under its budget: it
 * loads right after first paint and the book is drawn once it is in, so it never shows unstyled.
 */
function useBookStyles() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    import('./sideBook.css').then(
      () => live && setReady(true),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [])
  return ready
}

/**
 * "New this week" as a book at the right edge of the screen. One button; the open book is a lazy chunk, mounted in a
 * portal. The trigger animates with CSS only (no framer-motion): lean and peek, press, the phone tuck while scrolling,
 * and the weekly swap. Hidden routes render no book.
 */
export function SideNewBook() {
  const { pathname } = useLocation()
  const hidden = isHiddenRoute(pathname)
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const reduce = useMediaQuery('(prefers-reduced-motion: reduce)')
  // The Librarian panel takes the right edge while it is open.
  const chatOpen = useStore(chatUi).mode !== 'closed'

  const week = useCurrentWeek()
  const [shownWeek, setShownWeek] = useState(week)
  const [swap, setSwap] = useState<'out' | 'in' | null>(null)
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<BookFrom | null>(null)
  const [closing, setClosing] = useState<null | 'back' | 'navigate'>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const styled = useBookStyles()
  const busyRef = useRef(false)
  const openRef = useRef(false)
  openRef.current = open
  const openPath = useRef(pathname)
  // The router's pathname (without the /bookshelf2 basename), for comparing with useLocation() later.
  const pathRef = useRef(pathname)
  pathRef.current = pathname
  const refocus = useRef(false)

  // ---- data: the same query as the /new page (one request) -------------------------------------------------------
  const q = useNewBooksWeek(shownWeek, { enabled: !hidden })
  const rows = q.data
  const fallback = rows === null
  const recent = useRecentSeries(RECENT_COUNT, fallback && !hidden)
  const unseen = useUnseenNewBooks()
  const status = rows === null ? 'fallback' : rows ? 'ready' : q.isError ? 'error' : 'loading'

  const live = useMemo<WeekBookModel>(() => {
    if (rows === null) {
      if (!recent.data?.length) return { kind: 'loading', weekStart: shownWeek }
      const { pages, toc } = bookPages(recentGroups(recent.data.slice(0, RECENT_COUNT)), false)
      return { kind: 'recent', pages, toc }
    }
    if (!rows) return q.isError ? { kind: 'error', weekStart: shownWeek, message: errorMessage(q.error) } : { kind: 'loading', weekStart: shownWeek }
    if (!rows.length) return { kind: 'empty', weekStart: shownWeek, lastWeekBooks: null }
    const groups = toPublisherGroups(rows, { withDate: true })
    const { pages, toc, overflow } = bookPages(groups)
    return {
      kind: 'week',
      weekStart: shownWeek,
      books: groups.reduce((n, g) => n + g.bookCount, 0),
      publishers: groups.length,
      pages,
      toc,
      overflow,
    }
  }, [rows, recent.data, shownWeek, q.isError, q.error])

  // While the book is open its model is frozen at the first value that is not "loading": a refetch or the weekly
  // change never reshuffles it.
  const frozen = useRef<WeekBookModel | null>(null)
  if (!open) frozen.current = null
  else if (!frozen.current && live.kind !== 'loading') frozen.current = live
  const base = open ? (frozen.current ?? live) : live

  // Empty week: the "See last week" link may show its book count (a query only while that state is open).
  const lastWeek = useNewBooksWeek(addWeeks(shownWeek, -1), { enabled: open && base.kind === 'empty' })
  const lastWeekBooks = useMemo(
    () => (lastWeek.data ? toPublisherGroups(lastWeek.data, { withDate: false }).reduce((n, g) => n + g.bookCount, 0) : null),
    [lastWeek.data],
  )
  const model: WeekBookModel = base.kind === 'empty' ? { ...base, lastWeekBooks } : base

  const range = weekRangeShort(shownWeek)
  const ribbon = unseen && live.kind === 'week' && shownWeek === week
  const label = sideBookLabel(
    live.kind === 'week'
      ? { kind: 'week', books: live.books, range, unseen: ribbon }
      : live.kind === 'empty'
        ? { kind: 'empty', range }
        : live.kind === 'recent'
          ? { kind: 'recent', count: live.pages.reduce((n, p) => n + p.items.length, 0) }
          : ({ kind: live.kind } as SideBookState),
  )
  const cover: CoverState =
    live.kind === 'week'
      ? { kind: 'week', books: live.books, range }
      : live.kind === 'empty'
        ? { kind: 'empty' }
        : live.kind === 'recent'
          ? { kind: 'recent', count: live.pages.reduce((n, p) => n + p.items.length, 0) }
          : { kind: live.kind, range }

  // ---- open / close ------------------------------------------------------------------------------------------------
  const measure = useCallback((): BookFrom | null => {
    const el = btnRef.current
    if (!el) return null
    const r = el.getBoundingClientRect()
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches
    const peek = window.innerWidth >= 768 && (el.matches(':focus-visible') || (fine && el.matches(':hover')))
    return { left: r.left, top: r.top, width: el.offsetWidth, height: el.offsetHeight, peek }
  }, [])

  const openBook = useCallback(
    async (opts: { auto?: boolean } = {}) => {
      void opts.auto // an automatic open is the same flight as a click
      const el = btnRef.current
      if (!el || openRef.current || busyRef.current) return
      if (document.querySelector('[aria-modal="true"]')) return
      busyRef.current = true
      let ok = true
      if (!loadedNewWeekBook()) {
        el.setAttribute('aria-busy', 'true')
        ok = await loadNewWeekBook().then(
          () => true,
          () => false,
        )
        el.removeAttribute('aria-busy')
      }
      busyRef.current = false
      if (!ok || openRef.current || document.querySelector('[aria-modal="true"]')) return
      const rect = measure()
      if (!rect) return
      setFrom(rect)
      setClosing(null)
      openPath.current = pathRef.current
      setOpen(true)
    },
    [measure],
  )

  const warm = useCallback(() => void loadNewWeekBook().catch(() => undefined), [])

  const closeViaHistory = useOverlayHistory(open, () => setClosing((c) => c ?? 'back'), 'newBook')

  const onClosed = useCallback(() => {
    refocus.current = true
    setOpen(false)
    setFrom(null)
    setClosing(null)
  }, [])
  const onNavigate = useCallback(() => {
    setOpen(false)
    setFrom(null)
    setClosing(null)
  }, [])

  useEffect(() => {
    if (!open && refocus.current) {
      refocus.current = false
      btnRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  // A page change while the book is open (a link inside, or any other navigation): leave at once.
  useEffect(() => {
    if (open && pathname !== openPath.current) setClosing('navigate')
  }, [open, pathname])

  // Opening counts as seeing the week: signed-in users have the books marked as seen, once per open.
  const marked = useRef(false)
  useEffect(() => {
    if (!open) {
      marked.current = false
      return
    }
    if (marked.current || !user || !rows?.length || shownWeek !== week) return
    marked.current = true
    markWeekSeen(queryClient, user.id, rows)
  }, [open, user, rows, shownWeek, week, queryClient])

  // Any open of a week that has books (by hand or by itself) uses up this week's automatic open.
  useEffect(() => {
    if (open && status === 'ready' && rows?.length && shownWeek === week) noteWeekOpened(shownWeek)
  }, [open, status, rows, shownWeek, week])

  useWeeklyAutoOpen({ weekStart: shownWeek, state: status, hasRows: !!rows?.length, hidden, open, openBook })

  // ---- the weekly change: last week's book slides out, this week's slides in (deferred while the book is open) -----
  useEffect(() => {
    if (week === shownWeek || open) return
    const el = btnRef.current
    if (reduce || !el) {
      setShownWeek(week)
      return
    }
    let done = false
    let back = 0
    const finish = () => {
      if (done) return
      done = true
      setShownWeek(week)
      setSwap('in')
      back = window.setTimeout(() => setSwap(null), 400)
    }
    const onEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === 'transform') finish()
    }
    setSwap('out')
    el.addEventListener('transitionend', onEnd)
    const fallbackTimer = window.setTimeout(finish, 260)
    return () => {
      el.removeEventListener('transitionend', onEnd)
      window.clearTimeout(fallbackTimer)
      window.clearTimeout(back)
    }
  }, [week, shownWeek, open, reduce])

  // ---- phones: tuck further in while the page scrolls (one passive listener, an attribute, no React state) ----------
  useEffect(() => {
    if (reduce) return
    let timer = 0
    const onScroll = () => {
      const el = btnRef.current
      if (!el || window.innerWidth >= 768) return
      el.setAttribute('data-tuck', '')
      window.clearTimeout(timer)
      timer = window.setTimeout(() => btnRef.current?.removeAttribute('data-tuck'), 450)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.clearTimeout(timer)
    }
  }, [reduce])

  const Book = open ? loadedNewWeekBook() : undefined

  return (
    <>
      {!hidden && !chatOpen && styled && (
        <button
          ref={btnRef}
          type="button"
          className="side-book print:hidden"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? DIALOG_ID : undefined}
          aria-label={label}
          data-open={open ? '' : undefined}
          data-unseen={ribbon ? '' : undefined}
          data-swap={swap ?? undefined}
          onPointerEnter={warm}
          onPointerDown={warm}
          onFocus={warm}
          onClick={() => void openBook()}
        >
          <span className="side-book-tilt">
            <span className="side-book-press">
              <span className="side-book-3d">
                <BookCoverArt state={cover} />
                <span className="book-face book-spine" />
                <span className="book-face book-top" />
              </span>
            </span>
            <span className="side-book-ribbon" aria-hidden />
            <span className="side-book-ring" aria-hidden />
          </span>
        </button>
      )}
      {Book &&
        from &&
        createPortal(
          <Book
            from={from}
            model={model}
            reduce={reduce}
            closing={closing}
            id={DIALOG_ID}
            measureTrigger={measure}
            onRequestClose={closeViaHistory}
            onNavigate={onNavigate}
            onRetry={() => void q.refetch()}
            onClosed={onClosed}
          />,
          document.body,
        )}
    </>
  )
}
