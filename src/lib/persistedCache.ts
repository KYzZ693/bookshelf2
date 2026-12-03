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

export function writePersisted<T>(key: string, data: T): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ at: Date.now(), data } satisfies Entry<T>))
  } catch {
    /* storage full or unavailable: the page just loads from the network next time */
  }
}
