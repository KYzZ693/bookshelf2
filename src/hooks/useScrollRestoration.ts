import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

const STORE = 'bookshelf:scroll'
const MAX_ENTRIES = 80
const MAX_WAIT_MS = 1500
const SETTLE_MS = 600

function load(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(STORE) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}

/**
 * One scroll policy for every route (BrowserRouter has no <ScrollRestoration/>):
 * - PUSH/REPLACE to a new pathname -> top. Search-param changes on the same page keep the position.
 * - POP (Back/Forward) to a different pathname -> that history entry's saved position (keyed by
 *   location.key, kept in sessionStorage). Async content may not be tall enough yet, so it waits up to
 *   ~1.5 s for the document to grow, restores once, and gives up if the user scrolls first.
 */
export function useScrollRestoration() {
  const { pathname, key } = useLocation()
  const navType = useNavigationType()
  const saved = useRef<Record<string, number>>(load())
  const keyRef = useRef(key)
  const paused = useRef(false) // true while a restore is pending: don't record the transient position
  const prevPath = useRef<string | null>(null)

  // Browser-native restoration would fight us (it runs before async content exists).
  useEffect(() => {
    const prev = history.scrollRestoration
    history.scrollRestoration = 'manual'
    return () => {
      history.scrollRestoration = prev
    }
  }, [])

  // Record the position of the current entry.
  useEffect(() => {
    let raf = 0
    const flush = () => {
      raf = 0
      const map = saved.current
      const keys = Object.keys(map)
      if (keys.length > MAX_ENTRIES) for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete map[k]
      try {
        sessionStorage.setItem(STORE, JSON.stringify(map))
      } catch {
        /* storage full or blocked: memory copy still works */
      }
    }
    const onScroll = () => {
      // Memory is updated synchronously (a click right after a scroll must not lose it); storage is throttled.
      if (!paused.current) saved.current[keyRef.current] = Math.round(window.scrollY)
      if (!raf) raf = requestAnimationFrame(flush)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    // Also snapshot right before a navigation starts (capture phase, ahead of the router), in case the last
    // scroll event has not been delivered yet.
    window.addEventListener('click', onScroll, true)
    window.addEventListener('popstate', onScroll, true)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('click', onScroll, true)
      window.removeEventListener('popstate', onScroll, true)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  // Layout effect: runs before paint, so a PUSH never flashes the old offset and a POP is not shown at 0.
  useLayoutEffect(() => {
    keyRef.current = key
    const pathChanged = prevPath.current !== pathname
    const first = prevPath.current === null
    prevPath.current = pathname
    if (!pathChanged) return

    // First render of a document: only a reload / history traversal restores (a typed URL starts at the top,
    // even though the initial entry's key is always 'default').
    const nav = first ? (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type : undefined
    const restorable = navType === 'POP' && (!first || nav === 'reload' || nav === 'back_forward')
    const target = restorable ? saved.current[key] : undefined
    if (target === undefined) {
      paused.current = false
      if (!first) window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
      return
    }
    if (target <= 0) {
      paused.current = false
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
      return
    }

    paused.current = true
    const start = performance.now()
    let raf = 0
    const stop = () => {
      cancelAnimationFrame(raf)
      paused.current = false
      window.removeEventListener('wheel', stop)
      window.removeEventListener('touchstart', stop)
      window.removeEventListener('keydown', stop)
      window.removeEventListener('pointerdown', stop)
    }
    // Once tall enough, jump there, then keep pinning for a short settle window: late content above the
    // viewport (recommendations, cover rows) otherwise shifts the page via scroll anchoring.
    let reached = 0
    const tick = () => {
      const now = performance.now()
      const maxY = document.documentElement.scrollHeight - window.innerHeight
      if (!reached && (maxY >= target || now - start > MAX_WAIT_MS)) reached = now
      if (reached) {
        const y = Math.min(target, Math.max(maxY, 0))
        if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior })
        if (now - reached > SETTLE_MS || now - start > MAX_WAIT_MS + SETTLE_MS) {
          stop()
          return
        }
      }
      raf = requestAnimationFrame(tick)
    }
    window.addEventListener('wheel', stop, { passive: true })
    window.addEventListener('touchstart', stop, { passive: true })
    window.addEventListener('keydown', stop)
    window.addEventListener('pointerdown', stop)
    tick()
    return stop
  }, [pathname, key, navType])
}
