import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { ReleaseCard } from '@/components/releases/ReleaseCard'
import { pageStatus, spreadCount, spreadOfPage, type BookPage, type TocEntry, type WeekBookModel } from '@/lib/newBook'
import { preloadNewPage } from '@/lib/preload'
import { addWeeks, formatDayMonth, weekRange, weekRangeShort } from '@/lib/week'
import { BookCoverArt, type CoverState } from './BookCoverArt'
import './newWeekBook.css'

export interface BookFrom {
  left: number
  top: number
  width: number
  height: number
  /** The side book was in its peek pose (hover or keyboard focus) when measured. */
  peek: boolean
}

export interface NewWeekBookProps {
  /** The side book, measured at open: where the flight starts. */
  from: BookFrom
  /** Already snapshotted by the caller. */
  model: WeekBookModel
  reduce: boolean
  /** Set by the caller when the book must leave: 'back' = full reverse animation, 'navigate' = a quick fade. */
  closing: null | 'back' | 'navigate'
  id: string
  /** Measures the side book again for the flight back. */
  measureTrigger: () => BookFrom | null
  /** X, Escape, backdrop (closeViaHistory). */
  onRequestClose: () => void
  /** The overlay has faded out after a link was followed: unmount without moving focus. */
  onNavigate: () => void
  onRetry: () => void
  /** The leave animation finished: show the trigger and focus it. */
  onClosed: () => void
}

type Pose = 'start' | 'end' | 'opened' | 'return'
type Content = { kind: 'books'; index: number } | { kind: 'end' } | { kind: 'empty' } | { kind: 'loading' }

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
const CARD_DELAYS = [0, 40, 70, 110, 140, 180]
const CARD_SIZES = '(min-width: 768px) 120px, 104px'
const LEAF_Z = 0.6

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`
const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))
/** Two frames, so the start style is painted before the transition; the timeout covers a backgrounded tab. */
const nextFrame = () =>
  new Promise<void>((resolve) => {
    let done = false
    const go = () => {
      if (!done) {
        done = true
        resolve()
      }
    }
    requestAnimationFrame(() => requestAnimationFrame(go))
    window.setTimeout(go, 60)
  })

function useViewport() {
  const read = () => ({ w: window.innerWidth, h: window.innerHeight })
  const [vp, setVp] = useState(read)
  useEffect(() => {
    const on = () => setVp(read())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return vp
}

/** The same formulas as OpenableBook, leaving 56 px for the page controls. */
function geometry(w: number, h: number) {
  const mobile = w < 768
  let pageW: number
  let pageH: number
  let left: number
  let top: number
  if (mobile) {
    pageW = Math.min(w - 24, 440)
    pageH = Math.max(240, Math.min(h - 140, pageW * 1.55))
    left = (w - pageW) / 2
    top = Math.max(64, (h - 76 - pageH) / 2 + 30)
  } else {
    pageH = Math.max(300, Math.min(h - 150, 660, ((w - 96) / 2) * 1.5))
    pageW = pageH / 1.5
    left = (w - pageW) / 2
    top = (h - 64 - pageH) / 2 + 6
  }
  return { mobile, pageW, pageH, left, top }
}
type Geo = ReturnType<typeof geometry>

/** FLIP start: exactly where the side book sits, on its pose. Both ends use the same function list. */
function startTransform(g: Geo, f: BookFrom) {
  const s = f.width / g.pageW
  const tx = f.left + f.width / 2 - (g.left + g.pageW / 2)
  const ty = f.top + f.height / 2 - (g.top + g.pageH / 2)
  const peek = f.peek && !g.mobile
  return `translate(${tx}px, ${ty}px) scale(${s}) perspective(${640 / s}px) rotate(${peek ? -3 : -7}deg) rotateY(${peek ? 16 : 30}deg) rotateX(${peek ? -5 : -9}deg)`
}
const endTransform = (g: Geo, opened: boolean) =>
  `translate(${opened && !g.mobile ? g.pageW / 2 : 0}px, 0px) scale(1) perspective(2400px) rotate(0deg) rotateY(0deg) rotateX(0deg)`

const contentsOf = (model: WeekBookModel): Content[] => {
  switch (model.kind) {
    case 'loading':
      return [{ kind: 'loading' }]
    case 'error':
      return []
    case 'empty':
      return [{ kind: 'empty' }]
    default:
      return [...model.pages.map((_, index): Content => ({ kind: 'books', index })), { kind: 'end' }]
  }
}

const coverOf = (model: WeekBookModel): CoverState => {
  const range = model.kind === 'recent' ? '' : weekRangeShort(model.weekStart)
  switch (model.kind) {
    case 'week':
      return { kind: 'week', books: model.books, range }
    case 'empty':
      return { kind: 'empty' }
    case 'recent':
      return { kind: 'recent', count: model.pages.reduce((n, p) => n + p.items.length, 0) }
    default:
      return { kind: model.kind, range }
  }
}

const isTextTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)

const visible = (el: HTMLElement) => el.getClientRects().length > 0 && (el.checkVisibility?.({ visibilityProperty: true }) ?? true)

const ICON_EMPTY = (
  <svg viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
    <path d="M10 14h18a6 6 0 0 1 4 1.6A6 6 0 0 1 36 14h18v36H36a6 6 0 0 0-4 1.6A6 6 0 0 0 28 50H10z" />
    <path d="M32 16v34" />
    <path d="M42 14v14l3-2.4 3 2.4V14" />
  </svg>
)

/**
 * The open book: a dialog over a solid paper backdrop. The side book flies to the centre (FLIP, transform only), the
 * cover swings open onto the contents plate, and the pages turn like leaves (desktop) or slide one at a time (phones).
 */
export function NewWeekBook({ from, model, reduce, closing, id, measureTrigger, onRequestClose, onNavigate, onRetry, onClosed }: NewWeekBookProps) {
  const titleId = useId()
  const descId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const { w, h } = useViewport()
  const g = geometry(w, h)
  const { mobile } = g

  const contents = useMemo(() => contentsOf(model), [model])
  const total = contents.length
  const leaves = Math.ceil(total / 2)
  const spreads = mobile ? total + 1 : spreadCount(total)

  // ---- state of the animation ------------------------------------------------------------------------------------
  const [pose, setPose] = useState<Pose>(reduce ? 'opened' : 'start')
  const [instant, setInstant] = useState(true) // the first frame is painted without transitions
  const [show, setShow] = useState(false)
  const [opened, setOpened] = useState(reduce)
  const [pre, setPre] = useState(!reduce)
  const [flatSides, setFlatSides] = useState(reduce)
  const [settled, setSettled] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [hiding, setHiding] = useState(false)
  const [navigating, setNavigating] = useState(false)
  const [fly, setFly] = useState(560)
  const [swing, setSwing] = useState(950)
  const [returnFrom, setReturnFrom] = useState<BookFrom>(from)
  const [closingTurn, setClosingTurn] = useState(false)
  const [spread, setSpread] = useState(0)
  const [mi, setMi] = useState(0) // phones: 0 = contents, then the content pages
  const [turnMs, setTurnMs] = useState(700)
  const [dim, setDim] = useState(false)
  const [slide, setSlide] = useState<null | { phase: 'out' | 'in'; dir: 1 | -1 }>(null)

  const phase = useRef<'enter' | 'open' | 'leave'>('enter')
  const gen = useRef(0)
  const turning = useRef(false)
  const latest = useRef({ spread, mi, spreads, mobile, reduce })
  latest.current = { spread, mi, spreads, mobile, reduce }

  const cur = mobile ? Math.min(mi, spreads - 1) : Math.min(spread, spreads - 1)
  const max = spreads - 1

  // Leaves keep their shell and fill in when they are within one spread of the one in view (and stay filled).
  const reached = useRef(new Set<number>())
  for (let i = Math.max(0, spread - 2); i <= spread + 1; i++) reached.current.add(i)

  // ---- opening ---------------------------------------------------------------------------------------------------
  const focusTitle = useCallback(() => {
    const titles = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-nwb-title]') ?? [])
    titles.find((t) => !t.closest('[inert]'))?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const my = ++gen.current
    focusTitle() // at once: screen readers start reading while the book flies
    void (async () => {
      await nextFrame()
      if (my !== gen.current) return
      setInstant(false)
      setShow(true)
      if (reduce) {
        setSettled(true)
        phase.current = 'open'
        return
      }
      setFly(560)
      setPose('end')
      setFlatSides(true)
      await wait(520)
      if (my !== gen.current) return
      // the cover swings open on its spine; the spread slides so the spine is centred
      setFly(950)
      setOpened(true)
      setPose('opened')
      await wait(450)
      if (my !== gen.current) return
      setPre(false)
      await wait(300)
      if (my !== gen.current) return
      setSettled(true)
      phase.current = 'open'
    })()
    return () => {
      gen.current++
    }
  }, [])

  // ---- closing ---------------------------------------------------------------------------------------------------
  const doClose = useCallback(
    async (mode: 'back' | 'navigate') => {
      if (phase.current === 'leave') return
      phase.current = 'leave'
      const my = ++gen.current
      setSettled(false)
      if (mode === 'navigate') {
        // following a link: no reverse animation, a quick fade (the page underneath changes)
        setNavigating(true)
        await wait(120)
        if (my === gen.current) onNavigate()
        return
      }
      if (latest.current.reduce) {
        setHiding(true)
        setShow(false)
        await wait(150)
        if (my === gen.current) onClosed()
        return
      }
      // all turned pages and the cover close together (staggered), then the book flies back to the edge
      setClosingTurn(true)
      setSpread(0)
      setOpened(false)
      setSwing(600)
      setFly(600)
      setPose('end')
      await wait(560)
      if (my !== gen.current) return
      setReturnFrom(measureTrigger() ?? from)
      setFlatSides(false)
      setFly(450)
      setPose('return')
      setLeaving(true)
      await wait(450)
      if (my !== gen.current) return
      onClosed()
    },
    [from, measureTrigger, onClosed, onNavigate],
  )
  const doCloseRef = useRef(doClose)
  doCloseRef.current = doClose
  useEffect(() => {
    if (closing) void doCloseRef.current(closing)
  }, [closing])

  const requestClose = useCallback(() => {
    if (phase.current !== 'leave') onRequestClose()
  }, [onRequestClose])
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = requestClose
  /** A link inside was followed. */
  const handleNavigate = useCallback(() => void doCloseRef.current('navigate'), [])

  // ---- turning ---------------------------------------------------------------------------------------------------
  const goTo = useCallback(async (target: number, keyboard = false) => {
    const { spread: s, mi: m, spreads: n, mobile: mob, reduce: rm } = latest.current
    if (phase.current !== 'open' || turning.current) return
    const next = Math.max(0, Math.min(n - 1, target))
    if (mob) {
      if (next === m) return
      const dir = next > m ? 1 : -1
      turning.current = true
      if (!rm) {
        setSlide({ phase: 'out', dir })
        await wait(120)
      }
      setMi(next)
      if (!rm) {
        setSlide({ phase: 'in', dir })
        requestAnimationFrame(() => requestAnimationFrame(() => setSlide(null)))
      }
      turning.current = false
      return
    }
    if (next === s) return
    if (rm) {
      // a crossfade instead of a turning leaf
      turning.current = true
      setDim(true)
      await wait(150)
      setSpread(next)
      setDim(false)
      turning.current = false
      return
    }
    setTurnMs(keyboard ? 420 : 700)
    setSpread(next)
  }, [])
  const turn = (dir: 1 | -1, keyboard = false) => {
    const { spread: s, mi: m, mobile: mob } = latest.current
    void goTo((mob ? m : s) + dir, keyboard)
  }
  const goToPage = (page: number) => void goTo(mobile ? page : spreadOfPage(page))
  const turnRef = useRef(turn)
  turnRef.current = turn
  const goToRef = useRef(goTo)
  goToRef.current = goTo

  // ---- keys, scroll lock -----------------------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return
        // Something opened on top of us (login, the reader): Escape belongs to it.
        for (const el of document.querySelectorAll('[aria-modal="true"]')) if (el !== rootRef.current) return
        e.preventDefault()
        requestCloseRef.current()
        return
      }
      if (phase.current !== 'open' || isTextTarget(e.target) || e.altKey || e.ctrlKey || e.metaKey) return
      const { spreads: n } = latest.current
      if (e.key === 'ArrowRight' || e.key === 'PageDown') turnRef.current(1, true)
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') turnRef.current(-1, true)
      else if (e.key === 'Home') void goToRef.current(0, true)
      else if (e.key === 'End') void goToRef.current(n - 1, true)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const body = document.body
    const prevOverflow = body.style.overflow
    const prevPadding = body.style.paddingRight
    // A classic (Windows) scrollbar disappears with the lock: pad by its width so the page does not jump sideways.
    const scrollbar = window.innerWidth - document.documentElement.clientWidth
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`
    body.style.overflow = 'hidden'
    return () => {
      body.style.overflow = prevOverflow
      body.style.paddingRight = prevPadding
    }
  }, [])

  // Tab / Shift+Tab loop over what is on screen (nothing inside an inert page).
  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const root = rootRef.current
    if (!root) return
    const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[inert]') && visible(el))
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    const onTitle = active instanceof HTMLElement && active.hasAttribute('data-nwb-title')
    if (e.shiftKey && (active === first || !root.contains(active) || onTitle)) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !root.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }

  // swipe (phones, and any touch): 48 px, or a quick flick
  const swipe = useRef<{ x: number; t: number } | null>(null)
  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.isPrimary && (mobile || e.pointerType !== 'mouse')) swipe.current = { x: e.clientX, t: performance.now() }
  }
  const onPointerUp = (e: ReactPointerEvent) => {
    const s = swipe.current
    swipe.current = null
    if (!s || phase.current !== 'open') return
    const dx = e.clientX - s.x
    const v = Math.abs(dx) / Math.max(1, performance.now() - s.t)
    if (Math.abs(dx) > 48 || (v > 0.11 && Math.abs(dx) > 12)) turn(dx < 0 ? 1 : -1)
  }

  // ---- pieces ----------------------------------------------------------------------------------------------------
  const linkClick = (e: ReactMouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    handleNavigate()
  }
  const warmNew = { onMouseEnter: preloadNewPage, onFocus: preloadNewPage }
  const prevWeek = model.kind === 'recent' ? '' : addWeeks(model.weekStart, -1)
  const fullList = (
    <>
      <Link className="nwb-lnk" to="/new" onClick={linkClick} {...warmNew}>
        Open the full list
      </Link>
      <Link className="nwb-lnk" to={`/new?week=${prevWeek}`} onClick={linkClick} {...warmNew}>
        Earlier weeks
      </Link>
    </>
  )

  const plate = (ids: boolean) => {
    const recent = model.kind === 'recent'
    let when: ReactNode
    let body: ReactNode = null
    switch (model.kind) {
      case 'loading':
        when = weekRange(model.weekStart)
        body = (
          <>
            <div aria-hidden>
              <div className="skeleton nwb-sk-line" style={{ width: '60%', marginTop: 22 }} />
              <hr />
              <div className="skeleton nwb-sk-line" style={{ width: '85%' }} />
              <div className="skeleton nwb-sk-line" style={{ width: '70%' }} />
              <div className="skeleton nwb-sk-line" style={{ width: '78%' }} />
            </div>
            <p className="nwb-sr">Loading this week's books</p>
          </>
        )
        break
      case 'error':
        when = weekRange(model.weekStart)
        body = (
          <div className="nwb-note" style={{ padding: '18px 0 0', flex: 'none', maxWidth: 'none' }}>
            <h3 style={{ fontSize: 22 }}>Couldn't load this week's books</h3>
            <p>{model.message}</p>
            <button type="button" className="nwb-btn" onClick={onRetry}>
              Try again
            </button>
          </div>
        )
        break
      case 'empty':
        when = weekRange(model.weekStart)
        body = (
          <>
            <hr />
            <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}>No new books yet.</p>
          </>
        )
        break
      default: {
        const toc: TocEntry[] = model.toc
        when = recent ? (
          `${plural(model.pages.reduce((n, p) => n + p.items.length, 0), 'series', 'series')}, newest first`
        ) : (
          <>
            {weekRange(model.weekStart)}
            <br />
            {plural(model.books, 'book', 'books')} from {plural(model.publishers, 'publisher', 'publishers')}
          </>
        )
        body = (
          <>
            <hr />
            <ol className="nwb-toc" aria-label="Contents">
              {toc.map((t) => (
                <li key={t.publisher}>
                  <button type="button" aria-label={`${t.publisher}, ${plural(t.books, recent ? 'series' : 'book', recent ? 'series' : 'books')}, page ${t.page}`} onClick={() => goToPage(t.page)}>
                    <span className="nwb-pub" aria-hidden>
                      {t.publisher}
                    </span>
                    <span className="nwb-cnt" aria-hidden>
                      {t.books}
                    </span>
                    <span className="nwb-dots" aria-hidden />
                    <span className="nwb-pn" aria-hidden>
                      {t.page}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        )
      }
    }
    return (
      <>
        <div className="nwb-ep">
          <div className="nwb-fold" />
        </div>
        <div className="nwb-plate">
          <h2 id={ids ? titleId : undefined} tabIndex={-1} data-nwb-title>
            {recent ? 'Recently added' : 'New this week'}
          </h2>
          <p className="nwb-when" id={ids ? descId : undefined}>
            {when}
          </p>
          {body}
          {!recent && <div className="nwb-links">{fullList}</div>}
        </div>
      </>
    )
  }

  const cards = (page: BookPage, eager: boolean, filled: boolean) => (
    <div className="nwb-grid">
      {filled &&
        page.items.map((item, i) => (
          <div key={item.key} className="nwb-card" style={{ transitionDelay: `${CARD_DELAYS[i % 6]}ms` }}>
            <ReleaseCard item={item} size="md" eager={eager} sizes={CARD_SIZES} onNavigate={handleNavigate} />
          </div>
        ))}
    </div>
  )

  const note = (title: string, children: ReactNode) => (
    <div className="nwb-note">
      {model.kind === 'empty' && ICON_EMPTY}
      <h3>{title}</h3>
      {children}
    </div>
  )

  /** The inside of one content page (running head, body, folio). */
  const pageBody = (c: Content, n: number, eager: boolean, filled: boolean): ReactNode => {
    switch (c.kind) {
      case 'loading':
        return (
          <>
            <div className="nwb-rh" />
            <div className="nwb-grid" aria-hidden>
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i}>
                  <div className="skeleton nwb-sk-tile" />
                  <div className="skeleton nwb-sk-line" style={{ width: '90%' }} />
                  <div className="skeleton nwb-sk-line" style={{ width: '55%', height: 9 }} />
                </div>
              ))}
            </div>
          </>
        )
      case 'empty': {
        if (model.kind !== 'empty') return null
        const range = weekRangeShort(model.weekStart)
        return (
          <>
            <div className="nwb-rh" />
            {note(
              'No new books this week',
              <>
                <p>
                  Nothing has been added for {range} yet. Phoenix Next and Luckpim are checked every Monday morning, and other publishers appear when their release dates fall in the week.
                </p>
                <Link className="nwb-btn" to={`/new?week=${prevWeek}`} onClick={linkClick} {...warmNew}>
                  {model.lastWeekBooks === null ? 'See last week' : `See last week · ${plural(model.lastWeekBooks, 'book', 'books')}`}
                </Link>
              </>,
            )}
          </>
        )
      }
      case 'end': {
        if (model.kind === 'recent') {
          return (
            <>
              <div className="nwb-rh" />
              {note("That's the newest in the catalog", null)}
              <div className="nwb-folio">{n}</div>
            </>
          )
        }
        if (model.kind !== 'week') return null
        return (
          <>
            <div className="nwb-rh" />
            {note(
              "That's everything for this week",
              <>
                <p>
                  {plural(model.books, 'book', 'books')} from {plural(model.publishers, 'publisher', 'publishers')}. On Monday {formatDayMonth(addWeeks(model.weekStart, 1))} this book starts again with the new week.
                </p>
                {model.overflow > 0 && (
                  <p style={{ marginTop: -4 }}>
                    <Link className="nwb-lnk" to="/new" onClick={linkClick} {...warmNew}>
                      and {model.overflow.toLocaleString('en-GB')} more series in the full list
                    </Link>
                  </p>
                )}
                <Link className="nwb-btn" to="/new" onClick={linkClick} {...warmNew}>
                  Open the full list
                </Link>
                <Link className="nwb-lnk" to={`/new?week=${prevWeek}`} onClick={linkClick} {...warmNew}>
                  Earlier weeks
                </Link>
              </>,
            )}
            <div className="nwb-folio">{n}</div>
          </>
        )
      }
      default: {
        if (model.kind !== 'week' && model.kind !== 'recent') return null
        const page = model.pages[c.index]
        return (
          <>
            <div className="nwb-rh">{page.runningHead}</div>
            {cards(page, eager, filled)}
            <div className="nwb-folio">{n}</div>
          </>
        )
      }
    }
  }

  const pg = (side: 'l' | 'r', i: number, eager: boolean, filled: boolean) => (
    <div className={`nwb-pg ${side}`}>
      <div className="nwb-gut" />
      <div className="nwb-pc">{pageBody(contents[i], i + 1, eager, filled)}</div>
    </div>
  )
  const blank = (side: 'l' | 'r') => (
    <div className={`nwb-pg ${side}`}>
      <div className="nwb-ep" />
    </div>
  )

  // ---- geometry-dependent values ---------------------------------------------------------------------------------
  const baseD = mobile ? 13 : 18
  const D = baseD * (g.pageW / from.width)
  const transform =
    pose === 'start' ? startTransform(g, from) : pose === 'return' ? startTransform(g, returnFrom) : endTransform(g, pose === 'opened')
  const flat = mobile && settled && opened
  const coverTransform = opened
    ? `rotateY(${mobile ? -112 : -180}deg) translateZ(-0.3px)`
    : `rotateY(0deg) translateZ(${D / 2 + (leaves + 1) * LEAF_Z}px)`

  const slideClass = slide ? `${slide.phase === 'out' ? 'out' : 'in'}-${(slide.phase === 'out') === (slide.dir > 0) ? 'l' : 'r'}` : ''
  const status = pageStatus(total, cur, mobile)

  const rootClass = [
    'nwb',
    mobile && 'nwb-m',
    reduce && 'nwb-rm',
    show && 'nwb-show',
    hiding && 'nwb-hiding',
    instant && 'nwb-instant',
    settled && 'nwb-settled',
    leaving && 'nwb-leaving',
    pre && 'nwb-pre',
    opened && 'nwb-opened',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={rootRef}
      id={id}
      className={rootClass}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      aria-busy={model.kind === 'loading' || undefined}
      onKeyDown={trapTab}
      style={navigating ? { opacity: 0, transition: 'opacity 120ms linear' } : undefined}
    >
      <div className="nwb-bg" aria-hidden onClick={requestClose} />
      <button type="button" className="nwb-x" aria-label="Close the book" onClick={requestClose}>
        <X size={20} aria-hidden />
      </button>

      <div
        className={['nwb-bk', flatSides && 'nwb-flat-sides', flat && 'nwb-flat'].filter(Boolean).join(' ')}
        style={
          {
            left: g.left,
            top: g.top,
            width: g.pageW,
            height: g.pageH,
            transform,
            '--fly': `${fly}ms`,
            '--D': `${D}px`,
          } as CSSProperties
        }
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
      >
        <div className={['nwb-bk-in', 'nwb-fade', dim && 'nwb-dim'].filter(Boolean).join(' ')}>
          {mobile ? (
            <div className="nwb-mp">
              <div className="nwb-pg r">
                {mi === 0 ? (
                  <div className={`nwb-pc flush ${slideClass}`} key="contents">
                    {plate(false)}
                  </div>
                ) : (
                  <>
                    <div className="nwb-gut" />
                    <div className={`nwb-pc ${slideClass}`} key={mi}>
                      {pageBody(contents[Math.min(mi, total) - 1], mi, true, true)}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="nwb-pg r" style={{ transform: 'translateZ(0)' }}>
                <div className="nwb-ep" />
              </div>
              {Array.from({ length: leaves }, (_, i) => {
                const turned = i < spread
                const filled = reached.current.has(i)
                return (
                  <div
                    key={i}
                    className="nwb-leaf"
                    style={
                      {
                        transform: turned ? `rotateY(-180deg) translateZ(${-(i + 1) * LEAF_Z}px)` : `rotateY(0deg) translateZ(${(leaves - i) * LEAF_Z}px)`,
                        '--turn': `${closingTurn ? 520 + i * 40 : turnMs}ms`,
                      } as CSSProperties
                    }
                  >
                    <div className="nwb-face front" inert={i !== spread}>
                      {pg('r', 2 * i, i === spread, filled)}
                    </div>
                    <div className="nwb-face back" inert={i !== spread - 1}>
                      {2 * i + 1 < total ? pg('l', 2 * i + 1, i === spread - 1, filled) : blank('l')}
                    </div>
                  </div>
                )
              })}
            </>
          )}
          <div className="nwb-edges" />
          <div
            className="nwb-cv"
            style={{ transform: coverTransform, opacity: opened && mobile ? 0 : 1, '--swing': `${swing}ms` } as CSSProperties}
            inert={mobile ? opened : false}
          >
            <BookCoverArt state={coverOf(model)} className="front" />
            <div className="nwb-cv-back" inert={mobile ? true : spread !== 0} aria-hidden={mobile || undefined}>
              {plate(true)}
            </div>
          </div>
          <span className="book-face book-spine" />
          <span className="book-face book-top" />
        </div>
      </div>

      {!mobile && (
        <>
          {settled && cur > 0 && (
            <button
              type="button"
              className="nwb-corner prev"
              aria-hidden
              tabIndex={-1}
              style={{ left: g.left - g.pageW / 2, top: g.top + g.pageH - 56 }}
              onClick={() => turn(-1)}
            />
          )}
          {settled && cur < max && (
            <button
              type="button"
              className="nwb-corner next"
              aria-hidden
              tabIndex={-1}
              style={{ left: g.left + g.pageW * 1.5 - 56, top: g.top + g.pageH - 56 }}
              onClick={() => turn(1)}
            />
          )}
        </>
      )}

      {max > 0 && (
        <nav
          className="nwb-ctl"
          aria-label="Pages"
          style={mobile ? { bottom: 'calc(14px + env(safe-area-inset-bottom))' } : { top: g.top + g.pageH + 18 }}
        >
          <button type="button" className="nwb-pbtn" disabled={cur <= 0} onClick={() => turn(-1)} aria-label="Previous page">
            <ChevronLeft size={18} aria-hidden />
            <span className="nwb-lbl">Previous</span>
          </button>
          <span className="nwb-pstat" aria-live="polite">
            {status}
          </span>
          <button type="button" className="nwb-pbtn" disabled={cur >= max} onClick={() => turn(1)} aria-label="Next page">
            <span className="nwb-lbl">Next</span>
            <ChevronRight size={18} aria-hidden />
          </button>
        </nav>
      )}
    </div>
  )
}
