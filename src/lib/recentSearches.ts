/**
 * The last searches made on this device, newest first (max 5). They stay in localStorage: never sent to
 * Supabase, analytics or any other server. Every read and write is guarded, so private mode or a full
 * quota never breaks search.
 */
import { MIN_QUERY_LENGTH, normalizeQuery } from './searchText.ts'

export const RECENT_SEARCHES_KEY = 'bookshelf:recent-searches:v1'
export const MAX_RECENT_SEARCHES = 5
/** A query that extends the newest entry within this time replaces it ("witch" -> "witch watch"). */
export const EXTEND_WINDOW_MS = 60_000
const MAX_QUERY_CHARS = 100

export interface RecentSearch {
  /** The text as the visitor typed it (trimmed). */
  q: string
  /** When it was saved, ms since the epoch. */
  at: number
}

const isEntry = (v: unknown): v is RecentSearch =>
  typeof v === 'object' && v !== null && typeof (v as RecentSearch).q === 'string' && Number.isFinite((v as RecentSearch).at)

/** Whatever was stored, as a clean list: valid entries only, no duplicates, at most 5. */
export function sanitizeRecent(raw: unknown): RecentSearch[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: RecentSearch[] = []
  for (const v of raw) {
    if (!isEntry(v)) continue
    const key = normalizeQuery(v.q)
    if (key.length < MIN_QUERY_LENGTH || seen.has(key)) continue
    seen.add(key)
    out.push({ q: v.q.trim().slice(0, MAX_QUERY_CHARS), at: v.at })
    if (out.length === MAX_RECENT_SEARCHES) break
  }
  return out
}

/**
 * The list after one more search. A query already in the list moves to the top; a query that extends the
 * newest entry (saved under a minute ago) replaces it; a query under two characters changes nothing.
 */
export function addRecent(list: RecentSearch[], query: string, now: number = Date.now()): RecentSearch[] {
  const q = query.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_CHARS)
  const key = normalizeQuery(q)
  if (key.length < MIN_QUERY_LENGTH) return list
  let rest = list
  const newest = list[0]
  if (newest && now >= newest.at && now - newest.at < EXTEND_WINDOW_MS && key.startsWith(normalizeQuery(newest.q))) rest = list.slice(1)
  return [{ q, at: now }, ...rest.filter((e) => normalizeQuery(e.q) !== key)].slice(0, MAX_RECENT_SEARCHES)
}

export function removeRecent(list: RecentSearch[], query: string): RecentSearch[] {
  const key = normalizeQuery(query)
  return list.filter((e) => normalizeQuery(e.q) !== key)
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function storage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null // reading the property itself can throw (blocked storage)
  }
}

export function readRecentSearches(): RecentSearch[] {
  try {
    return sanitizeRecent(JSON.parse(storage()?.getItem(RECENT_SEARCHES_KEY) ?? '[]'))
  } catch {
    return []
  }
}

function write(list: RecentSearch[]): void {
  try {
    if (list.length) storage()?.setItem(RECENT_SEARCHES_KEY, JSON.stringify(list))
    else storage()?.removeItem(RECENT_SEARCHES_KEY)
  } catch {
    /* private mode or a full quota: the list is just not kept */
  }
}

// One in-memory copy for every component on the page, so the list also works for the rest of a visit
// when storage cannot be written.
let current: RecentSearch[] | null = null
const listeners = new Set<() => void>()

function commit(next: RecentSearch[]): void {
  if (next === current) return
  current = next
  write(next)
  listeners.forEach((l) => l())
}

/** The current list. The same array is returned until the list changes (safe for useSyncExternalStore). */
export function getRecentSearches(): RecentSearch[] {
  return (current ??= readRecentSearches())
}

export function recordSearch(query: string, now: number = Date.now()): void {
  commit(addRecent(getRecentSearches(), query, now))
}

export function removeRecentSearch(query: string): void {
  const list = getRecentSearches()
  const next = removeRecent(list, query)
  if (next.length !== list.length) commit(next)
}

export function clearRecentSearches(): void {
  if (getRecentSearches().length) commit([])
}

export function subscribeRecentSearches(listener: () => void): () => void {
  listeners.add(listener)
  // Another tab changed the list.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== RECENT_SEARCHES_KEY) return
    current = readRecentSearches()
    listener()
  }
  try {
    globalThis.addEventListener?.('storage', onStorage as EventListener)
  } catch {
    /* no window */
  }
  return () => {
    listeners.delete(listener)
    try {
      globalThis.removeEventListener?.('storage', onStorage as EventListener)
    } catch {
      /* no window */
    }
  }
}

/** Tests only: forget the in-memory copy so the next read comes from storage. */
export function resetRecentSearchesForTests(): void {
  current = null
}
