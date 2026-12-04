import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { PublisherChips, chipId } from '@/components/releases/PublisherChips'
import { PublisherRow } from '@/components/releases/PublisherRow'
import { weekRangeShort } from '@/lib/week'
import type { PublisherGroup } from '@/lib/releases'

const EASE_OUT = [0.23, 1, 0.32, 1] as const
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
/** Cards per publisher row in the pop-up; "See all" opens the rest on the page. */
const MAX_PER_ROW = 12

/**
 * "New this week" pop-up: a bottom sheet on phones, a centred panel from `sm` up. One sideways row of covers per
 * publisher, publisher chips filter in place. Closing it (Got it, X, Escape, backdrop or following a link) calls
 * `onClose`; marking the books as seen is the caller's job.
 */
export function WeeklyAdditionsDialog({
  groups,
  weekStart,
  onClose,
}: {
  groups: PublisherGroup[]
  weekStart: string
  onClose: () => void
}) {
  const titleId = useId()
  const descId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const reduce = useReducedMotion()
  const [wide] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches)
  const [publisher, setPublisher] = useState<string | null>(null)

  const totalBooks = groups.reduce((n, g) => n + g.bookCount, 0)
  const shown = publisher ? groups.filter((g) => chipId(g.publisherId) === publisher) : groups
  const books = `${totalBooks.toLocaleString('en-GB')} ${totalBooks === 1 ? 'book' : 'books'}`
  const publishers = `${groups.length.toLocaleString('en-GB')} ${groups.length === 1 ? 'publisher' : 'publishers'}`

  // Scroll lock, focus in / focus back, Escape.
  useEffect(() => {
    const body = document.body
    const prevOverflow = body.style.overflow
    const prevPadding = body.style.paddingRight
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // A classic (Windows) scrollbar disappears with the lock: pad by its width so the page does not jump sideways.
    const scrollbar = window.innerWidth - document.documentElement.clientWidth
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`
    body.style.overflow = 'hidden'
    primaryRef.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      // Something opened on top of us (login, the opened book): Escape belongs to it.
      for (const el of document.querySelectorAll('[aria-modal="true"]')) if (el !== panelRef.current) return
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      body.style.overflow = prevOverflow
      body.style.paddingRight = prevPadding
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus({ preventScroll: true })
    }
  }, [])

  // Tab / Shift+Tab stay inside the panel.
  const trapTab = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    if (!items.length) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || !panelRef.current?.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !panelRef.current?.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }

  const panelMotion = reduce
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : wide
      ? { initial: { opacity: 0, y: 8, scale: 0.97 }, animate: { opacity: 1, y: 0, scale: 1 }, exit: { opacity: 0, y: 4, scale: 0.98 } }
      : { initial: { opacity: 0, y: 24 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: 16 } }

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-4">
      <motion.div
        aria-hidden
        className="absolute inset-0 bg-black/45"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.2, ease: 'easeOut' } }}
        exit={{ opacity: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
        onClick={onClose}
      />
      <motion.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onKeyDown={trapTab}
        initial={panelMotion.initial}
        animate={{ ...panelMotion.animate, transition: { duration: 0.22, ease: EASE_OUT } }}
        exit={{ ...panelMotion.exit, transition: { duration: 0.16, ease: EASE_OUT } }}
        className="relative flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-lift sm:max-h-[80dvh] sm:max-w-lg sm:rounded-2xl"
      >
        <span aria-hidden className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line sm:hidden" />
        <header className="flex shrink-0 items-start gap-3 px-4 pt-3 pb-2 sm:px-5 sm:pt-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-serif text-xl leading-tight text-ink">
              New this week
            </h2>
            <p id={descId} className="mt-1 text-sm text-muted tabular-nums">
              <span className="sm:hidden">
                {books} {'·'} {publishers}
              </span>
              <span className="hidden sm:inline">
                {books} from {publishers} {'·'} {weekRangeShort(weekStart)}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mt-1 -mr-2 grid size-11 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-ink active:scale-[0.97]"
          >
            <X className="size-5" aria-hidden />
          </button>
        </header>

        {groups.length > 1 && (
          <div className="shrink-0 border-b border-line px-3 sm:px-4">
            <PublisherChips
              groups={groups.map((g) => ({ id: g.publisherId, name: g.name, count: g.bookCount }))}
              total={totalBooks}
              value={publisher}
              onChange={setPublisher}
            />
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain py-2">
          {shown.map((g) => (
            <PublisherRow
              key={g.publisherId ?? 'none'}
              group={g}
              size="sm"
              inset="panel"
              headingLevel={3}
              maxItems={MAX_PER_ROW}
              seeAllHref={`/new?publisher=${encodeURIComponent(chipId(g.publisherId))}`}
              onNavigate={onClose}
            />
          ))}
        </div>

        <footer className="safe-bottom shrink-0 border-t border-line bg-surface">
          <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row-reverse sm:items-center sm:justify-between sm:gap-3 sm:px-5">
            <Button ref={primaryRef} size="lg" className="h-11 w-full sm:w-auto sm:min-w-32" onClick={onClose}>
              Got it
            </Button>
            <Link
              to="/new"
              onClick={onClose}
              className="inline-flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-medium text-accent transition-colors hover:bg-accent-soft"
            >
              Open New this week
            </Link>
          </div>
        </footer>
      </motion.div>
    </div>,
    document.body,
  )
}
