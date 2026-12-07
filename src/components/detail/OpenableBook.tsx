import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { BookOpen, BookOpenText, Pencil, X } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { cn } from '@/lib/utils'
import { synopsisParagraphs } from '@/lib/plainText'
import { COVER_PALETTE } from '@/lib/labels'
import type { ItemCategory } from '@/types/db'

type Phase = 'closed' | 'enter' | 'open' | 'closing' | 'leave'

const OPEN_EASE = [0.645, 0.045, 0.355, 1] as const

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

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

/**
 * A book cover that can be opened. Clicking it lifts the book off the page into the
 * centre of the screen, swings the cover open on its spine and shows the back-cover
 * synopsis on the first page. Closing reverses the animation back into place.
 */
export function OpenableBook({
  coverUrl,
  title,
  subtitle,
  category,
  synopsis,
  meta,
  showcase = false,
  renderEditor,
}: {
  /** Product photo (special set): the cover on the page is square and shows the whole picture. */
  showcase?: boolean
  coverUrl: string | null | undefined
  title: string
  /** e.g. "Vol. 3" — also shown on the generated cover when there is no image. */
  subtitle?: string | null
  category: ItemCategory
  synopsis: string | null | undefined
  /** Small line under the heading inside the book, e.g. "Vol. 3 · Phoenix Next". */
  meta?: string | null
  /** Admins only: when given, the opened book shows an Edit button that swaps this form in over the cover page. */
  renderEditor?: (done: () => void) => ReactNode
}) {
  const [phase, setPhase] = useState<Phase>('closed')
  const [from, setFrom] = useState<Rect | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const timers = useRef<number[]>([])
  const reduce = useReducedMotion()

  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms))
  const clearTimers = () => {
    timers.current.forEach(window.clearTimeout)
    timers.current = []
  }
  useEffect(() => clearTimers, [])

  const measure = (): Rect | null => {
    const r = triggerRef.current?.getBoundingClientRect()
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
  }

  function openBook() {
    clearTimers()
    setFrom(measure())
    setPhase('enter')
    later(() => setPhase('open'), reduce ? 50 : 560)
  }

  const closeBook = useCallback(() => {
    clearTimers()
    setPhase((p) => (p === 'closed' || p === 'leave' ? p : 'closing'))
    later(() => {
      setFrom(measure())
      setPhase('leave')
    }, reduce ? 50 : 640)
  }, [reduce])

  const finish = useCallback(() => {
    setPhase('closed')
    setFrom(null)
    // Give focus back to the book on the page.
    window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
  }, [])

  const isOpen = phase !== 'closed'

  return (
    <div>
      <motion.button
        ref={triggerRef}
        type="button"
        onClick={openBook}
        aria-haspopup="dialog"
        aria-label={`Open “${title}” to read the back-cover synopsis`}
        className={cn(
          'group relative block w-full rounded-xl text-left outline-none focus-visible:ring-4 focus-visible:ring-accent/40',
          isOpen && 'invisible',
        )}
        style={{ perspective: 1600 }}
        whileTap={{ scale: 0.985 }}
      >
        <motion.div
          className="preserve-3d relative"
          style={{ transformOrigin: 'left center' }}
          whileHover={reduce ? undefined : { rotateY: -16, x: 6 }}
          transition={{ type: 'spring', stiffness: 220, damping: 22 }}
        >
          <PageEdges />
          <CoverImage
            src={coverUrl}
            title={title}
            subtitle={subtitle}
            category={category}
            eager
            rounded="rounded-xl rounded-l-md"
            className="shadow-book"
            aspect={showcase ? 'aspect-square' : 'aspect-[2/3]'}
            fit={showcase ? 'contain' : 'cover'}
            sizes="(min-width: 1024px) 320px, (min-width: 768px) 260px, (min-width: 640px) 224px, 192px"
          />
          <span className="pointer-events-none absolute inset-x-3 bottom-3 flex items-center justify-center gap-1.5 rounded-lg bg-black/75 px-3 py-2 text-xs font-medium text-white opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100">
            <BookOpen className="size-3.5" aria-hidden /> Open the book
          </span>
        </motion.div>
      </motion.button>

      <button
        type="button"
        onClick={openBook}
        className="mx-auto mt-2 flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-medium text-muted transition-colors hover:bg-surface-2 hover:text-accent"
      >
        <BookOpenText className="size-4" aria-hidden />
        {synopsis ? 'Open to read the synopsis' : 'Open the book'}
      </button>

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {isOpen && from && (
              <ReaderOverlay
                key="reader"
                phase={phase}
                from={from}
                coverUrl={coverUrl}
                title={title}
                subtitle={subtitle}
                category={category}
                synopsis={synopsis}
                meta={meta}
                showcase={showcase}
                reduce={!!reduce}
                renderEditor={renderEditor}
                onClose={closeBook}
                onLeft={finish}
              />
            )}
          </AnimatePresence>,
          document.body,
        )}
    </div>
  )
}

// ---------------------------------------------------------------------------
function ReaderOverlay({
  phase,
  from,
  coverUrl,
  title,
  subtitle,
  category,
  synopsis,
  meta,
  showcase,
  reduce,
  renderEditor,
  onClose,
  onLeft,
}: {
  showcase: boolean
  phase: Phase
  from: Rect
  coverUrl: string | null | undefined
  title: string
  subtitle?: string | null
  category: ItemCategory
  synopsis: string | null | undefined
  meta?: string | null
  reduce: boolean
  renderEditor?: (done: () => void) => ReactNode
  onClose: () => void
  onLeft: () => void
}) {
  const [editing, setEditing] = useState(false)
  const editingRef = useRef(false)
  editingRef.current = editing
  const { w, h } = useViewport()
  const mobile = w < 768
  const closeRef = useRef<HTMLButtonElement>(null)
  const opened = phase === 'open'
  // The edit controls wait until the cover has finished swinging open (1.05 s), so they never sit on a moving cover.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (!opened) {
      setSettled(false)
      return
    }
    const t = window.setTimeout(() => setSettled(true), reduce ? 0 : 1100)
    return () => window.clearTimeout(t)
  }, [opened, reduce])
  const paragraphs = useMemo(() => synopsisParagraphs(synopsis), [synopsis])
  // Phones: once the book is open and the cover has faded out, the cover layer (rotated to -112deg, opacity 0) and the
  // 3D context around the page are taken out of the scene. An invisible rotated plane inside an active 3D context
  // breaks touch scrolling / hit-testing in WebKit. Both come back as soon as the closing animation starts.
  const flat = mobile && settled && opened

  // Size of one page (the closed book). Desktop: a two-page spread must fit the screen.
  const pageH = mobile ? Math.min(h - 72, (Math.min(w - 24, 440)) * 1.5) : Math.min(h - 112, 660, ((w - 96) / 2) * 1.5)
  const pageW = mobile ? Math.min(w - 24, 440) : pageH / 1.5
  const left = (w - pageW) / 2
  const top = (h - pageH) / 2

  // FLIP: start exactly where the cover sits on the page.
  const start = {
    x: from.left - left,
    y: from.top - top,
    scaleX: from.width / pageW,
    scaleY: from.height / pageH,
  }
  const leaving = phase === 'leave'
  const target = leaving ? start : { x: opened && !mobile ? pageW / 2 : 0, y: 0, scaleX: 1, scaleY: 1 }

  // Scroll lock, Escape, focus.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // First Escape leaves the editor, the next one closes the book.
      if (editingRef.current) setEditing(false)
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])
  useEffect(() => {
    if (!opened) return
    const t = window.setTimeout(() => closeRef.current?.focus({ preventScroll: true }), reduce ? 0 : 700)
    return () => window.clearTimeout(t)
  }, [opened, reduce])

  const coverAngle = opened ? (mobile ? -112 : -180) : 0
  const [, endpaper] = COVER_PALETTE[category] ?? COVER_PALETTE.other

  return (
    <motion.div
      className="fixed inset-0 z-[80]"
      role="dialog"
      aria-modal="true"
      aria-label={`Synopsis of ${title}`}
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.12 } }}
    >
      <motion.div
        aria-hidden
        className="absolute inset-0 touch-none bg-paper"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: leaving ? 0 : 1 }}
        // Quick on the way in so the page behind is not seen once the book has lifted off it;
        // slower on the way out, where the page is meant to come back into view.
        transition={{ duration: leaving ? 0.35 : 0.18, ease: [0.23, 1, 0.32, 1] }}
      />

      <motion.button
        ref={closeRef}
        onClick={onClose}
        className="absolute top-3 right-3 z-10 grid size-10 place-items-center rounded-full bg-surface/85 text-muted shadow-card hover:text-ink sm:top-5 sm:right-5"
        aria-label="Close the book"
        initial={{ opacity: 0 }}
        animate={{ opacity: leaving ? 0 : 1 }}
      >
        <X className="size-5" />
      </motion.button>

      {renderEditor && settled && mobile && !editing && (
        <motion.button
          type="button"
          onClick={() => setEditing(true)}
          className="absolute top-3 right-16 z-10 flex min-h-10 items-center gap-1.5 rounded-full bg-surface/90 px-3.5 text-xs font-medium text-ink shadow-card active:scale-[0.97]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2 }}
        >
          <Pencil className="size-3.5" aria-hidden /> Edit
        </motion.button>
      )}

      <motion.div
        className="absolute"
        style={{ left, top, width: pageW, height: pageH, transformOrigin: '0 0' }}
        initial={reduce ? { ...target, opacity: 0 } : start}
        animate={{ ...target, opacity: reduce && leaving ? 0 : 1 }}
        transition={
          reduce
            ? { duration: 0.2 }
            : phase === 'enter' || leaving
              ? { duration: leaving ? 0.45 : 0.55, ease: OPEN_EASE }
              : { duration: 0.95, ease: OPEN_EASE }
        }
        onAnimationComplete={() => leaving && onLeft()}
      >
        <div className={cn('relative h-full w-full', !flat && 'preserve-3d')} style={{ perspective: flat ? 'none' : 2400 }}>
          {/* First page: the back-cover synopsis */}
          <div className="absolute inset-0 overflow-hidden rounded-md rounded-l-sm bg-[#fbf8f1] shadow-book dark:bg-[#1f1d19]">
            {!mobile && (
              <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-10 bg-gradient-to-r from-black/12 to-transparent" />
            )}
            <motion.div
              className="relative flex h-full min-h-0 touch-pan-y flex-col overflow-y-auto overscroll-contain px-6 pt-7 pb-5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50 sm:px-9 sm:pt-9"
              initial={false}
              animate={{ opacity: opened ? 1 : 0 }}
              transition={{ delay: opened && !reduce ? 0.45 : 0, duration: 0.3 }}
              style={{ pointerEvents: opened ? 'auto' : 'none' }}
              aria-hidden={!opened}
              role="region"
              tabIndex={opened ? 0 : -1}
              aria-label="เรื่องย่อ"
            >
              <h2 className="font-serif text-2xl leading-[1.3] text-ink sm:text-[1.7rem]">{title}</h2>
              {meta && <p className="mt-1 text-xs text-muted">{meta}</p>}
              <div className="my-5 h-px w-16 bg-line" />

              {paragraphs.length ? (
                <div className="prose-reading space-y-4 text-[15px] leading-[1.85] text-ink">
                  {paragraphs.map((p, i) => (
                    <p key={i} className={cn('whitespace-pre-line [overflow-wrap:anywhere]', i === 0 && 'first-letter:font-serif first-letter:text-[1.6em]')}>
                      {p}
                    </p>
                  ))}
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
                  <BookOpenText className="size-8 text-faint" />
                  <p className="mt-3 font-serif text-lg text-ink">No synopsis yet</p>
                  <p className="mt-1 max-w-[28ch] text-sm text-muted">The back-cover text for this book hasn't been added to the catalog.</p>
                </div>
              )}

              <div className="mt-auto flex items-center justify-between border-t border-dashed border-line pt-3 text-xs">
                <button onClick={onClose} className="font-medium text-muted hover:text-ink">
                  Close the book
                </button>
                <span className="font-serif text-faint italic">p. 1</span>
              </div>
            </motion.div>
          </div>

          {/* Page edges visible while the book is closed */}
          <motion.div
            // Faded out, not removed: without pointer-events-none this invisible layer sits on top of the page and
            // swallows every touch / wheel event, so the synopsis could not be scrolled.
            className="pointer-events-none absolute inset-0"
            animate={{ opacity: opened || phase === 'closing' ? 0 : 1 }}
            transition={{ duration: 0.2 }}
            aria-hidden
          >
            <PageEdges />
          </motion.div>

          {/* The cover, hinged on the spine */}
          <motion.div
            className={cn('preserve-3d absolute inset-0', opened && 'pointer-events-none')}
            style={{ transformOrigin: 'left center', visibility: flat ? 'hidden' : 'visible' }}
            initial={false}
            animate={{ rotateY: reduce ? (opened ? -180 : 0) : coverAngle, opacity: (mobile || reduce) && opened ? 0 : 1 }}
            transition={{
              rotateY: reduce ? { duration: 0 } : { duration: phase === 'closing' ? 0.6 : 1.05, ease: OPEN_EASE },
              opacity: { delay: mobile && opened && !reduce ? 0.55 : 0, duration: 0.3 },
            }}
          >
            <div className="backface-hidden absolute inset-0">
              <CoverImage
                src={coverUrl}
                title={title}
                subtitle={subtitle}
                category={category}
                eager
                rounded="rounded-md rounded-l-sm"
                className="h-full shadow-book"
                aspect=""
                fit={showcase ? 'contain' : 'cover'}
                sizes="440px"
              />
            </div>
            <div className="backface-hidden absolute inset-0" style={{ transform: 'rotateY(180deg)' }}>
              <CoverPage color={endpaper} coverUrl={coverUrl} title={title} subtitle={subtitle} category={category} showcase={showcase} />
            </div>
          </motion.div>

          {/* Admin: edit the book without leaving it */}
          {renderEditor && settled && (editing || !mobile) && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.2 }}
              className={cn(
                'absolute z-20 overflow-hidden rounded-md',
                // The page colour must only exist while editing: `dark:bg-…` outranks `bg-transparent`,
                // so an always-on colour would paint over the cover page lying under this panel.
                editing ? 'bg-[#fbf8f1] shadow-book dark:bg-[#1f1d19]' : 'pointer-events-none',
              )}
              style={{ left: mobile ? 0 : -pageW, top: 0, width: pageW, height: pageH }}
            >
              {editing ? (
                <Suspense fallback={<p className="p-6 text-sm text-muted">Loading editor…</p>}>
                  {renderEditor(() => setEditing(false))}
                </Suspense>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="pointer-events-auto absolute top-3 left-3 flex min-h-10 items-center gap-1.5 rounded-full bg-surface/90 px-3.5 text-xs font-medium text-ink shadow-card backdrop-blur transition-transform duration-150 hover:text-accent active:scale-[0.97]"
                >
                  <Pencil className="size-3.5" aria-hidden /> Edit this book
                </button>
              )}
            </motion.div>
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}

function PageEdges() {
  return (
    <div
      aria-hidden
      className="absolute top-[1.5%] -right-[3.5%] bottom-[1.5%] w-[7%] rounded-r-sm"
      style={{
        background: 'repeating-linear-gradient(90deg, #f3eee2 0 1px, #e3dccb 1px 2px)',
        boxShadow: 'inset -2px 0 3px rgb(0 0 0 / 0.12)',
      }}
    />
  )
}

/** The left page of the open book: the cover itself, laid on the endpaper, shaded towards the spine. */
function CoverPage({
  color,
  coverUrl,
  title,
  subtitle,
  category,
  showcase,
}: {
  color: string
  coverUrl: string | null | undefined
  title: string
  subtitle?: string | null
  category: ItemCategory
  showcase: boolean
}) {
  return (
    <div className="absolute inset-0 overflow-hidden rounded-md rounded-r-sm" style={{ backgroundColor: showcase ? '#f4efe4' : color }}>
      <CoverImage
        src={coverUrl}
        title={title}
        subtitle={subtitle}
        category={category}
        eager
        rounded="rounded-none"
        className="h-full"
        aspect=""
        fit={showcase ? 'contain' : 'cover'}
        sizes="440px"
      />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-[10%] bg-gradient-to-l from-black/35 to-transparent" aria-hidden />
    </div>
  )
}
