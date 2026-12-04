import { useEffect, useRef } from 'react'
import { authModalStore } from '@/lib/authModal'
import { shouldAutoOpen } from '@/lib/newBook'
import { currentWeekStart } from '@/lib/week'

const FIRST_DELAY_MS = 1200
const RECHECK_MS = 2000
const GIVE_UP_MS = 60_000
const STORAGE_KEY = 'bookshelf:newbook:auto'

/** At most one automatic open per page load (also when storage is blocked). */
let autoOpenedThisLoad = false
/** The week this page was loaded in: a tab that stays open across Monday swaps its book but does not auto-open. */
const LOAD_WEEK = currentWeekStart()

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function writeStored(weekStart: string) {
  try {
    window.localStorage.setItem(STORAGE_KEY, weekStart)
  } catch {
    /* storage blocked: the module flag still limits it to once per load */
  }
}

/** Opening the book by hand on a week with books counts as this week's open: it will not open by itself later. */
export function noteWeekOpened(weekStart: string) {
  autoOpenedThisLoad = true
  if (readStored() !== weekStart) writeStored(weekStart)
}

const typing = () => {
  const el = document.activeElement
  return el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)
}

/**
 * The once-a-week open: on the first page load of a Bangkok week whose books are in, about 1.2 s after they are ready,
 * the side book opens by itself. The week is written down the moment it starts (a reload or a quick close never shows
 * it twice). Empty weeks, the "Recently added" fallback, loading and errors do not open it and do not record the week.
 * While the app is busy (hidden route, hidden tab, login, another dialog, typing) it checks again every 2 s for a minute.
 */
export function useWeeklyAutoOpen({
  weekStart,
  state,
  hasRows,
  hidden,
  open,
  openBook,
}: {
  weekStart: string
  state: 'ready' | 'loading' | 'error' | 'fallback'
  hasRows: boolean
  hidden: boolean
  open: boolean
  openBook: (opts: { auto: true }) => void
}) {
  const live = useRef({ hidden, open, openBook })
  useEffect(() => {
    live.current = { hidden, open, openBook }
  })

  useEffect(() => {
    if (weekStart !== LOAD_WEEK) return
    if (!shouldAutoOpen({ weekStart, stored: readStored(), rowsCount: hasRows ? 1 : 0, state, alreadyThisLoad: autoOpenedThisLoad })) return
    let elapsed = FIRST_DELAY_MS
    let timer = 0
    const attempt = () => {
      if (autoOpenedThisLoad || live.current.open) return
      const busy =
        live.current.hidden ||
        document.hidden ||
        authModalStore.get().open ||
        !!document.querySelector('[aria-modal="true"]') ||
        typing()
      if (!busy) {
        autoOpenedThisLoad = true
        writeStored(weekStart)
        live.current.openBook({ auto: true })
        return
      }
      if (elapsed >= GIVE_UP_MS) return
      elapsed += RECHECK_MS
      timer = window.setTimeout(attempt, RECHECK_MS)
    }
    timer = window.setTimeout(attempt, FIRST_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [weekStart, state, hasRows])
}
