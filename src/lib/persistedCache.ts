// A tiny stale-while-revalidate store for the public catalog data on the home page.
//
// The home page's shelves are the same for every visitor and change about once a week. Keeping
// the last response in localStorage lets the next visit paint the shelves immediately; the normal
// query then runs in the background and replaces them if anything changed.
//
// Only public catalog data goes here (never a collection, profile or anything personal).
const PREFIX = 'bookshelf-cache:v1:'
const MAX_AGE = 7 * 24 * 60 * 60 * 1000

interface Entry<T> {
  at: number
  data: T
}

export function readPersisted<T>(key: string): Entry<T> | undefined {
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return undefined
    const entry = JSON.parse(raw) as Entry<T>
    if (typeof entry?.at !== 'number' || Date.now() - entry.at > MAX_AGE) return undefined
    return entry
  } catch {
    return undefined
  }
}

// Writes are queued and done in idle time: stringifying the shelves (hundreds of KB) and writing localStorage
// is synchronous, and it used to run inside the query function, in the middle of rendering the shelves.
// A newer write to the same key replaces the queued one.
const queued = new Map<string, Entry<unknown>>()
let flushHandle = 0

function flush() {
  flushHandle = 0
  for (const [key, entry] of queued) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(entry))
    } catch {
      /* storage full or unavailable: the page just loads from the network next time */
    }
  }
  queued.clear()
}

// A write still waiting when the tab is hidden or closed is done right then, not lost.
let flushOnLeave = false
function flushNow() {
  if (flushHandle && typeof cancelIdleCallback === 'function') cancelIdleCallback(flushHandle)
  flush()
}

export function writePersisted<T>(key: string, data: T): void {
  queued.set(key, { at: Date.now(), data } satisfies Entry<T>)
  if (!flushOnLeave) {
    flushOnLeave = true
    window.addEventListener('pagehide', flushNow)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushNow())
  }
  if (flushHandle) return
  flushHandle = typeof requestIdleCallback === 'function' ? requestIdleCallback(flush, { timeout: 3000 }) : setTimeout(flush, 300)
}
