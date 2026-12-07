// Starts downloading a route's code before it is needed. Importing the same module again is free,
// so the lazy route in App.tsx picks up the already-loaded chunk.
import { startProgress } from './progress'

const once = <T>(load: () => Promise<T>) => {
  let p: Promise<T> | undefined
  // A failed download is forgotten, so a later attempt (a click, the next idle slot) tries again.
  return () => (p ??= load().catch((e) => ((p = undefined), Promise.reject(e))))
}

export const loadSearchPage = once(() => import('@/pages/SearchPage'))
export const loadNewPage = once(() => import('@/pages/NewThisWeekPage'))
export const loadSeriesPage = once(() => import('@/pages/SeriesDetailPage'))
export const loadBookPage = once(() => import('@/pages/BookDetailPage'))
export const loadCollectionPage = once(() => import('@/pages/CollectionPage'))

export const preloadSeriesPage = (): void => void loadSeriesPage()
export const preloadBookPage = (): void => void loadBookPage()
export const preloadNewPage = (): void => void loadNewPage()

/**
 * Wraps a route chunk's import so the top progress bar runs while it downloads. The old page stays on screen
 * during that time (the router switches inside a transition), so the bar is the only sign of a pending click.
 */
export function trackChunk<T>(promise: Promise<T>): Promise<T> {
  // Not synchronously: this runs while React renders the next page, and changing the (external) progress store in
  // the middle of that render would turn the transition into a blocking update, which swaps in the Suspense fallback.
  let done: (() => void) | undefined
  const timer = window.setTimeout(() => (done = startProgress()), 0)
  return promise.finally(() => {
    window.clearTimeout(timer)
    done?.()
  })
}

interface NetworkInformation {
  saveData?: boolean
  effectiveType?: string
}

/**
 * False when the visitor asked to save data or is on a 2G link: nothing speculative (data prefetch, idle chunk
 * preloading, viewport warming) should use their connection then. Opening a page still works as usual.
 */
export function canWarm(): boolean {
  const c = (navigator as Navigator & { connection?: NetworkInformation }).connection
  return !(c?.saveData || c?.effectiveType === '2g' || c?.effectiveType === 'slow-2g')
}

/** Runs `fn` when the browser is idle (with a timer fallback for Safari); returns a cancel function. */
export function whenIdle(fn: () => void, timeout = 2500): () => void {
  if (typeof requestIdleCallback === 'function') {
    const h = requestIdleCallback(fn, { timeout })
    return () => cancelIdleCallback(h)
  }
  const h = window.setTimeout(fn, 400)
  return () => window.clearTimeout(h)
}

/**
 * After the first paint, downloads the code of the pages most visits go to next. One chunk per idle slot, so
 * it never competes with the page's own requests. The 3D merchandise viewer and the admin page are never in it.
 */
export function preloadCommonRoutes(signedIn: boolean): () => void {
  if (!canWarm()) return () => {}
  const queue = [loadSearchPage, loadSeriesPage, loadBookPage, loadNewPage, ...(signedIn ? [loadCollectionPage] : [])]
  let cancel = () => {}
  const next = () => {
    const load = queue.shift()
    if (!load) return
    void load().catch(() => {})
    cancel = whenIdle(next)
  }
  cancel = whenIdle(next, 4000)
  return () => cancel()
}
