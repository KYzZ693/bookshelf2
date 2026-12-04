import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowLeft, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '@/lib/store'
import { authModal, authModalStore, type AuthView } from '@/lib/authModal'
import { useAuth } from '@/contexts/AuthContext'
import { useOverlayHistory } from '@/hooks/useOverlayHistory'
import { cn } from '@/lib/utils'
import { ForgotPasswordForm, LoginForm, SignUpForm } from './AuthForms'
import './authBooks.css'

type View = AuthView | 'forgot'
type Pose = 'enter' | 'slot' | 'out' | 'centre' | 'peek'
interface Move {
  pose: Pose
  dur: number
  ease: 'out' | 'inout'
}
interface Place {
  x: number
  y: number
  h: number
  r: number
  z: number
  o?: number
}

const HEADINGS: Record<View, string> = {
  login: 'Welcome back',
  signup: 'Start your shelf',
  forgot: 'Reset your password',
}
const SUBLINES: Record<View, string> = {
  login: 'Log in to pick up where you left off.',
  signup: 'Free, and it takes a minute.',
  forgot: "We'll email you a link to set a new one.",
}

const other = (k: AuthView): AuthView => (k === 'login' ? 'signup' : 'login')
/** The Log in book is bound on the right: its cover opens to the right, so its form is on the left page. */
const rightBound = (k: AuthView) => k === 'login'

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

/** Sizes and positions for one viewport. Books are always laid out at full page size and scaled down. */
function geometry(vw: number, vh: number) {
  const mobile = vw < 768
  let pageW: number
  let pageH: number
  if (mobile) {
    pageW = Math.min(vw - 24, 460)
    pageH = Math.min(vh - 84, pageW * 1.7)
  } else {
    pageH = Math.min(vh * 0.84, 720)
    // Leave ~100px at each side so the other book can wait at the right edge.
    pageW = Math.min(pageH / 1.42, (vw - 200) / 2)
    pageH = Math.min(pageH, pageW * 1.5)
  }
  const ratio = pageW / pageH
  const H0 = mobile ? Math.min(vh * 0.5, (vw * 0.56) / ratio) : Math.min(vh * 0.4, 330)
  const W0 = H0 * ratio
  const shelfY = vh * 0.66
  return { vw, vh, mobile, pageW, pageH, ratio, H0, W0, shelfY }
}
type Geo = ReturnType<typeof geometry>

function placeFor(g: Geo, k: AuthView, pose: Pose, front: AuthView): Place {
  const { vw, vh, mobile, pageW, pageH, H0, W0, shelfY } = g
  if (pose === 'centre') {
    return mobile
      ? { x: (vw - pageW) / 2, y: (vh - pageH) / 2 + 22, h: pageH, r: 0, z: 30 }
      : { x: rightBound(k) ? vw / 2 - pageW : vw / 2, y: (vh - pageH) / 2 + 8, h: pageH, r: 0, z: 30 }
  }
  if (pose === 'peek') {
    const h = H0 * 0.78
    const w = h * g.ratio
    if (mobile) return { x: vw / 2 - w / 2, y: vh + 40, h, r: 0, z: 20, o: 0 }
    // The other book waits at the right edge, half in view; click it to swap.
    return { x: vw - w * 0.62, y: vh - h - 34, h, r: -7, z: 20 }
  }
  let slot: Place
  if (mobile) {
    // Phones: a stack. The front book opens; the back one comes forward and opens in one tap.
    const fx = vw / 2 - W0 / 2 - 18
    const fy = vh / 2 - H0 / 2 + 10
    slot = k === front ? { x: fx, y: fy, h: H0, r: -3, z: 11 } : { x: fx + W0 * 0.42, y: fy - H0 * 0.07, h: H0, r: 7, z: 10 }
  } else {
    slot =
      k === 'login'
        ? { x: vw / 2 - W0 - 22, y: shelfY - H0, h: H0, r: 0, z: 10 }
        : { x: vw / 2 + 22, y: shelfY - H0 * 1.06, h: H0 * 1.06, r: 0, z: 10 }
  }
  if (pose === 'enter') return { ...slot, y: slot.y + 26, o: 0 }
  if (pose === 'out') return { ...slot, x: slot.x + W0 * 0.75, y: slot.y - H0 * 0.06, r: 13 }
  return slot
}

/**
 * Login / Sign-up: two different books. Desktop: they stand face-out on a shelf; the one you pick
 * is pulled out, comes forward and opens onto its form, while the other waits at the edge of the
 * screen to swap to. Phones: the two books are stacked; tapping the back one brings it forward and
 * opens it in one go. If the caller asked for a particular book, it opens by itself.
 */
export function LoginBookAnimation() {
  const { open, initial, reason } = useStore(authModalStore)
  const { user } = useAuth()
  const navigate = useNavigate()
  const outcome = useRef<'cancel' | 'success'>('cancel')

  // The overlay's history entry has been popped (Back, or our own navigate(-1)): this is the one place that closes it.
  const finishClose = () => {
    const { leaveOnCancel, opener } = authModalStore.get()
    const signedIn = outcome.current === 'success'
    outcome.current = 'cancel'
    authModal.close()
    if (opener && document.contains(opener)) opener.focus({ preventScroll: true })
    if (leaveOnCancel && !signedIn) {
      // Don't strand the user on the guarded page: previous in-app page if there is one, else home.
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
      if (idx > 0) navigate(-1)
      else navigate('/', { replace: true })
    }
  }
  const closeViaHistory = useOverlayHistory(open, finishClose, 'authOverlay')
  const succeed = useCallback(() => {
    outcome.current = 'success'
    closeViaHistory()
  }, [closeViaHistory])

  // Signed in elsewhere (e.g. another tab) -> dismiss.
  useEffect(() => {
    if (user && open) succeed()
  }, [user, open, succeed])

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="auth-overlay"
          className="fixed inset-0 z-[80] overflow-hidden bg-paper"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.18 } }}
          transition={{ duration: 0.22 }}
          role="dialog"
          aria-modal="true"
          aria-label="Log in or create an account"
        >
          <AuthBooks initial={initial} reason={reason} onClose={closeViaHistory} onSuccess={succeed} />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function AuthBooks({
  initial,
  reason,
  onClose,
  onSuccess,
}: {
  initial: AuthView | null
  reason?: string
  onClose: () => void
  onSuccess: () => void
}) {
  const reduce = !!useReducedMotion()
  const { w, h } = useViewport()
  const g = useMemo(() => geometry(w, h), [w, h])

  const [openBook, setOpenBook] = useState<AuthView | null>(null)
  const [opened, setOpened] = useState(false)
  const [front, setFront] = useState<AuthView>(initial ?? 'login')
  const [view, setView] = useState<View>('login')
  const [unband, setUnband] = useState(false)
  const [moves, setMoves] = useState<Record<AuthView, Move>>({
    login: { pose: 'enter', dur: 0, ease: 'out' },
    signup: { pose: 'enter', dur: 0, ease: 'out' },
  })

  // Mirrors for the async sequences below, and a generation counter so a newer action cancels an older one.
  const live = useRef({ open: null as AuthView | null, front: initial ?? 'login' })
  const gen = useRef(0)
  const bookRefs = useRef<Record<AuthView, HTMLDivElement | null>>({ login: null, signup: null })
  const wait = useCallback((ms: number) => new Promise<void>((r) => window.setTimeout(r, reduce ? 0 : ms)), [reduce])

  const move = (k: AuthView, pose: Pose, dur: number, ease: Move['ease'] = 'inout') =>
    setMoves((m) => ({ ...m, [k]: { pose, dur, ease } }))
  const setOpenState = (k: AuthView | null) => {
    live.current.open = k
    setOpenBook(k)
  }
  const setFrontState = (k: AuthView) => {
    live.current.front = k
    setFront(k)
  }

  const open = useCallback(
    async (k: AuthView) => {
      const my = ++gen.current
      const was = live.current.open
      if (was && was !== k) {
        // Switching books: shut this one first (quickly), then trade places.
        setOpened(false)
        await wait(420)
        if (my !== gen.current) return
      }
      setOpenState(k)
      setView(k)
      if (g.mobile) setFrontState(k)
      if (k === 'signup') {
        setUnband(true) // the notebook's band slides off first
        await wait(200)
        if (my !== gen.current) return
      } else setUnband(false)
      move(k, 'centre', 720)
      move(other(k), 'peek', 620, 'out')
      await wait(520)
      if (my !== gen.current) return
      setOpened(true)
      await wait(820)
      if (my !== gen.current) return
      bookRefs.current[k]?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [g.mobile, wait],
  )

  const putBack = useCallback(async () => {
    const k = live.current.open
    if (!k) return
    const my = ++gen.current
    setOpened(false)
    await wait(400)
    if (my !== gen.current) return
    setOpenState(null)
    move('login', 'slot', 560)
    move('signup', 'slot', 560)
    await wait(560)
    if (my !== gen.current) return
    setUnband(false)
    bookRefs.current[k]?.focus({ preventScroll: true })
  }, [wait])

  // Phones: the back book slides out to the side, lands in front and opens, all from one tap.
  const swapAndOpen = useCallback(async () => {
    const my = ++gen.current
    const back = other(live.current.front)
    move(back, 'out', 240, 'out')
    await wait(230)
    if (my !== gen.current) return
    setFrontState(back)
    move('login', 'slot', 380)
    move('signup', 'slot', 380)
    await wait(300)
    if (my !== gen.current) return
    open(back)
  }, [open, wait])

  // Entrance: both books rise into place, one after the other; then open the requested one, if any.
  useEffect(() => {
    // Rise into the shelf slot, unless the reader has already picked a book.
    const rise = (k: AuthView) =>
      setMoves((m) => (m[k].pose === 'enter' ? { ...m, [k]: { pose: 'slot', dur: 620, ease: 'out' } } : m))
    const timers = [
      window.setTimeout(() => rise('login'), 30),
      window.setTimeout(() => rise('signup'), reduce ? 30 : 120),
      initial
        ? window.setTimeout(() => !live.current.open && open(initial), reduce ? 30 : 480)
        : window.setTimeout(() => bookRefs.current.login?.focus({ preventScroll: true }), 300),
    ]
    return () => {
      gen.current++
      timers.forEach(window.clearTimeout)
    }
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Scroll lock and Escape.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  // A resize re-lays everything out at once; animating across a breakpoint would look broken.
  const [resizing, setResizing] = useState(false)
  const firstSize = useRef(true)
  useEffect(() => {
    if (firstSize.current) {
      firstSize.current = false
      return
    }
    setResizing(true)
    const t = window.setTimeout(() => setResizing(false), 150)
    return () => window.clearTimeout(t)
  }, [w, h])

  const hoverFor = (k: AuthView) => {
    if (openBook) return openBook === k ? 'none' : 'translateX(-18px) rotate(-2deg)'
    if (g.mobile) return k === front ? 'translateY(-6px)' : 'translate(14px, -16px) rotate(2deg)'
    return 'translateY(-14px) rotateX(10deg)'
  }

  function onBookClick(k: AuthView) {
    if (openBook === k) return
    if (g.mobile && !openBook && k !== front) return void swapAndOpen()
    open(k)
  }

  const hint = openBook
    ? g.mobile
      ? null
      : `Or take the ${openBook === 'login' ? 'notebook to sign up' : 'green book to log in'}`
    : g.mobile
      ? 'Tap a book to open it'
      : 'Pick a book'

  return (
    <div className={cn('ab absolute inset-0', g.mobile && 'mobile', (reduce || resizing) && 'rm')}>
      {g.mobile ? <StackScene g={g} dim={!!openBook} /> : <ShelfScene g={g} dim={!!openBook} onClick={openBook ? putBack : undefined} />}

      {(['login', 'signup'] as const).map((k) => {
        const m = moves[k]
        const p = placeFor(g, k, m.pose, front)
        const isOpen = openBook === k
        return (
          <Book
            key={k}
            ref={(el) => {
              bookRefs.current[k] = el
            }}
            kind={k}
            place={p}
            scale={p.h / g.pageH}
            width={g.pageW}
            height={g.pageH}
            dur={m.dur}
            ease={m.ease}
            hover={hoverFor(k)}
            isOpen={isOpen}
            opened={isOpen && opened}
            unband={k === 'signup' && unband}
            onClick={() => onBookClick(k)}
          >
            {k === 'login' ? (
              <BookPage view={view === 'forgot' ? 'forgot' : 'login'} reason={reason} onShelf={putBack}>
                {view === 'forgot' ? (
                  <ForgotPasswordForm onBack={() => setView('login')} />
                ) : (
                  <LoginForm onSuccess={onSuccess} onSwitch={() => open('signup')} onForgot={() => setView('forgot')} />
                )}
              </BookPage>
            ) : (
              <BookPage view="signup" onShelf={putBack}>
                <SignUpForm onSuccess={onSuccess} onSwitch={() => open('login')} />
              </BookPage>
            )}
          </Book>
        )
      })}

      {reason && !openBook && (
        <p
          className={cn(
            'absolute left-1/2 z-40 max-w-[calc(100%-6rem)] -translate-x-1/2 rounded-full bg-surface/85 px-4 py-2 text-center text-sm font-medium text-ink shadow-card',
            g.mobile ? 'top-[calc(max(12px,env(safe-area-inset-top))+56px)]' : 'top-6',
          )}
        >
          {reason}
        </p>
      )}
      {hint && (
        <p
          aria-hidden
          className="absolute bottom-5 left-1/2 z-40 -translate-x-1/2 rounded-full bg-surface/75 px-3.5 py-1.5 text-xs whitespace-nowrap text-muted"
        >
          {hint}
        </p>
      )}

      {g.mobile ? (
        <button
          type="button"
          onClick={onClose}
          className="absolute top-[max(12px,env(safe-area-inset-top))] left-[max(12px,env(safe-area-inset-left))] z-50 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-surface/90 pr-4 pl-3 font-medium text-ink shadow-card transition-transform duration-150 ease-out active:scale-[0.97]"
          aria-label="กลับไปหน้าก่อนหน้า"
        >
          <ArrowLeft className="size-5" aria-hidden />
          กลับ
        </button>
      ) : (
        <button
          type="button"
          onClick={onClose}
          className="absolute top-[max(1.25rem,env(safe-area-inset-top))] right-[max(1.25rem,env(safe-area-inset-right))] z-50 grid size-11 place-items-center rounded-full bg-surface/85 text-muted shadow-card transition-[color,transform] duration-150 ease-out hover:text-ink active:scale-95"
          aria-label="Close"
        >
          <X className="size-5" />
        </button>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
function Book({
  ref,
  kind,
  place,
  scale,
  width,
  height,
  dur,
  ease,
  hover,
  isOpen,
  opened,
  unband,
  onClick,
  children,
}: {
  ref: (el: HTMLDivElement | null) => void
  kind: AuthView
  place: Place
  scale: number
  width: number
  height: number
  dur: number
  ease: Move['ease']
  hover: string
  isOpen: boolean
  opened: boolean
  unband: boolean
  onClick: () => void
  children: ReactNode
}) {
  const label = kind === 'login' ? 'Open the Log in book' : 'Open the Sign up notebook'
  const style = {
    width,
    height,
    zIndex: place.z,
    opacity: place.o ?? 1,
    transform: `translate3d(${place.x}px, ${place.y}px, 0) rotate(${place.r}deg) scale(${scale})`,
    '--dur': `${dur}ms`,
    '--ease': ease === 'out' ? 'var(--ab-out)' : 'var(--ab-inout)',
    '--hover': hover,
  } as CSSProperties
  return (
    <div
      ref={ref}
      className={cn('ab-book', rightBound(kind) && 'rh', opened && 'opened', unband && 'unband')}
      style={style}
      role={isOpen ? undefined : 'button'}
      tabIndex={isOpen ? undefined : 0}
      aria-label={isOpen ? undefined : label}
      onClick={isOpen ? undefined : onClick}
      onKeyDown={
        isOpen
          ? undefined
          : (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onClick()
              }
            }
      }
    >
      <div className="ab-lift">
        <div className="ab-3d">
          <div className="ab-page">
            <div className="ab-gutter" aria-hidden />
            <div className="relative h-full" inert={!opened}>
              {children}
            </div>
          </div>
          <div className="ab-edges" aria-hidden />
          <div className="ab-cover" aria-hidden>
            {kind === 'login' ? <MemberCover /> : <NotebookCover />}
            {kind === 'login' ? <BorrowerPocket /> : <OwnerPage />}
          </div>
          {kind === 'signup' && <div className="ab-band" aria-hidden />}
        </div>
      </div>
    </div>
  )
}

function BookPage({ view, reason, onShelf, children }: { view: View; reason?: string; onShelf: () => void; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col overflow-y-auto overscroll-contain px-[9%] pt-[10%] pb-5 [scrollbar-width:thin]">
      <div className="ab-it" style={{ '--i': 0 } as CSSProperties}>
        <h2 className="font-serif text-[1.85rem] leading-[1.2] text-ink">{HEADINGS[view]}</h2>
        <p className="mt-1.5 text-sm text-muted">{view === 'login' && reason ? reason : SUBLINES[view]}</p>
      </div>
      <div className="ab-it mt-6" style={{ '--i': 1 } as CSSProperties}>
        {children}
      </div>
      <div className="ab-it mt-auto pt-5" style={{ '--i': 2 } as CSSProperties}>
        <button
          type="button"
          onClick={onShelf}
          className="-mx-3 min-h-11 px-3 text-sm font-medium text-muted transition-colors duration-150 hover:text-ink"
        >
          วางหนังสือคืนชั้น
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Covers and inside covers
function MemberCover() {
  return (
    <div className="ab-face front ab-cloth">
      <div className="ab-corner t" />
      <div className="ab-corner b" />
      <div className="ab-plate">
        <small>MEMBERS' VOLUME</small>
        <b>Welcome back</b>
        <small>LOG IN</small>
      </div>
      <div className="ab-stamp">BOOK SHELF · No. 0001</div>
      <div className="ab-spine" />
      <div className="ab-gloss" />
      <div className="ab-shade" />
    </div>
  )
}

function NotebookCover() {
  return (
    <div className="ab-face front ab-kraft">
      <div className="ab-label">
        <i>Your name here</i>
        <small>SIGN UP</small>
      </div>
      <div className="ab-spine opacity-50" />
      <div className="ab-gloss opacity-60" />
      <div className="ab-shade" />
    </div>
  )
}

function BorrowerPocket() {
  return (
    <div className="ab-face back" style={{ background: '#2d6a4f' }}>
      <div className="ab-endpaper" />
      <div className="ab-card">
        <b>Borrower's card</b>
      </div>
      <div className="ab-pocket" />
      <div className="ab-fold" />
      <div className="ab-shade" />
    </div>
  )
}

function OwnerPage() {
  return (
    <div className="ab-face back">
      <div className="ab-lined" />
      <div className="ab-owner">
        This shelf belongs to
        <span />
      </div>
      <div className="ab-fold" />
      <div className="ab-shade" />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Scenes
const SPINE_COLOURS = ['#8f5e4b', '#3d5a6c', '#b08b4f', '#6d6a5a', '#7b4a5e', '#4e6b52', '#a4704b', '#5b5778', '#94886c']

function ShelfScene({ g, dim, onClick }: { g: Geo; dim: boolean; onClick?: () => void }) {
  // Decorative spines either side of the two books (same pattern every time).
  const spines = useMemo(() => {
    const out: { left: number; w: number; h: number; c: string; lean: number; origin: string }[] = []
    let seed = 7
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280
    const loginX = g.vw / 2 - g.W0 - 22
    const signupEnd = g.vw / 2 + 22 + g.W0 * 1.06
    const run = (from: number, to: number, dir: 1 | -1) => {
      let x = from
      while (dir > 0 ? x < to : x > to) {
        const w = 16 + rnd() * 20
        const h = g.H0 * (0.62 + rnd() * 0.34)
        const c = SPINE_COLOURS[Math.floor(rnd() * SPINE_COLOURS.length)]
        const left = dir > 0 ? x : x - w
        if (dir > 0 ? left + w > to : left < to) break
        const lean = rnd() < 0.12 ? dir * 6 : 0
        out.push({ left, w, h, c, lean, origin: dir > 0 ? 'bottom left' : 'bottom right' })
        x += dir * (w + 2)
      }
    }
    run(loginX - 14, 20, -1)
    run(signupEnd + 14, g.vw - 20, 1)
    return out
  }, [g.vw, g.W0, g.H0])

  return (
    <div className={cn('ab-scene ab-wall', dim && 'dim')} onClick={onClick} aria-hidden>
      <div className="absolute inset-x-0" style={{ top: g.shelfY, height: 18, background: 'var(--ab-shelf)', boxShadow: '0 14px 26px rgb(60 40 20 / 0.25)' }} />
      <div className="absolute inset-x-0" style={{ top: g.shelfY + 18, height: 8, background: 'var(--ab-shelf-lip)' }} />
      {spines.map((s, i) => (
        <div
          key={i}
          className="absolute rounded-t-[2px]"
          style={{
            left: s.left,
            top: g.shelfY - s.h,
            width: s.w,
            height: s.h,
            background: `linear-gradient(90deg, rgb(0 0 0 / 0.18), transparent 30%, rgb(255 255 255 / 0.08) 60%, rgb(0 0 0 / 0.2)), ${s.c}`,
            transform: `rotate(${s.lean}deg)`,
            transformOrigin: s.origin,
          }}
        >
          <i className="absolute inset-x-0 top-[14%] h-[3px] bg-[rgb(230_200_120/0.55)]" />
          <i className="absolute inset-x-0 bottom-[14%] h-[3px] bg-[rgb(230_200_120/0.4)]" />
        </div>
      ))}
    </div>
  )
}

function StackScene({ g, dim }: { g: Geo; dim: boolean }) {
  return (
    <div className={cn('ab-scene ab-floor', dim && 'dim')} aria-hidden>
      <div
        className="absolute left-1/2 -translate-x-1/2 rounded-[50%]"
        style={{
          top: g.vh / 2 + g.H0 / 2,
          width: g.W0 * 2.6,
          height: 46,
          background: 'radial-gradient(rgb(60 40 20 / 0.22), transparent 70%)',
        }}
      />
    </div>
  )
}
