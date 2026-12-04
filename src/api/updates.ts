import { useMemo } from 'react'
import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { readPersisted, writePersisted } from '@/lib/persistedCache'
import { currentWeekStart } from '@/lib/week'
import { OTHER_PUBLISHERS, longDate, shortDate, volumeText, type DateKind, type PublisherGroup, type ReleaseItem } from '@/lib/releases'
import type { ItemCategory } from '@/types/db'
import { qk } from './keys'

/** One (publisher, series) row of public.get_new_books(). */
export interface NewBooksRow {
  week_start: string
  publisher_id: string | null
  publisher_name: string | null
  publisher_book_count: number
  publisher_series_count: number
  series_id: string
  series_title: string
  series_type: string
  cover_url: string | null
  first_book_id: string
  book_count: number
  regular_count: number
  special_count: number
  volumes: number[]
  latest_on: string
  date_kind: DateKind
  is_new_series: boolean
  latest_added_at: string
}

/**
 * Until migration 20261204000300 is applied the digest table is missing (PGRST205 / 42P01); until 20261208000100
 * is applied get_new_books is missing (PGRST202 / 42883): the feature then stays silently off.
 */
const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])
const MISSING_FUNCTION = new Set(['PGRST202', '42883'])

const toNum = (v: unknown) => (v === null || v === undefined ? 0 : Number(v))

const SERIES_PER_PUBLISHER = 200
/** Above this the saved copy is not written (localStorage is small and its parsing is on the critical path). */
const PERSIST_MAX_CHARS = 150_000
const PERSIST_KEY = 'new-books:v1'

interface SavedWeek {
  weekStart: string
  rows: NewBooksRow[]
}

/**
 * What is new in one calendar week (Bangkok, Monday to Sunday). null = get_new_books is not deployed yet.
 * The page, the home row, the nav dot and the pop-up all read this one query key: one request.
 */
export function useNewBooksWeek(weekStart: string, opts: { enabled?: boolean; keepPrevious?: boolean } = {}) {
  const current = weekStart === currentWeekStart()
  // The last visit's current week paints at once (only when it is the same week); the query still runs.
  const saved = useMemo(() => (current ? readPersisted<SavedWeek>(PERSIST_KEY) : undefined), [current])
  const usable = saved && saved.data?.weekStart === weekStart && Array.isArray(saved.data.rows) ? saved : undefined
  return useQuery({
    queryKey: qk.newBooks(weekStart),
    enabled: opts.enabled ?? true,
    staleTime: current ? 10 * 60_000 : 24 * 3_600_000,
    placeholderData: opts.keepPrevious ? keepPreviousData : undefined,
    initialData: usable ? usable.data.rows : undefined,
    initialDataUpdatedAt: usable?.at,
    refetchOnWindowFocus: false,
    // The anon statement_timeout is short: a timeout is usually gone on the second try.
    retry: (count, err) => count < 1 && (err as { code?: string } | null)?.code === '57014',
    retryDelay: 800,
    queryFn: async (): Promise<NewBooksRow[] | null> => {
      const { data, error } = await supabase.rpc('get_new_books', { p_week_start: weekStart, p_series_per_publisher: SERIES_PER_PUBLISHER })
      if (error) {
        if (error.code && MISSING_FUNCTION.has(error.code)) return null
        throw error
      }
      const rows = ((data ?? []) as Record<string, unknown>[]).map(
        (r): NewBooksRow => ({
          ...(r as unknown as NewBooksRow),
          publisher_book_count: toNum(r.publisher_book_count),
          publisher_series_count: toNum(r.publisher_series_count),
          book_count: toNum(r.book_count),
          regular_count: toNum(r.regular_count),
          special_count: toNum(r.special_count),
          volumes: Array.isArray(r.volumes) ? (r.volumes as unknown[]).map(Number) : [],
          is_new_series: r.is_new_series === true,
        }),
      )
      if (current) {
        const saveable: SavedWeek = { weekStart, rows }
        if (JSON.stringify(saveable).length <= PERSIST_MAX_CHARS) writePersisted(PERSIST_KEY, saveable)
      }
      return rows
    },
  })
}

/** One card for a series. `withDate` adds the short date to the volume line (the pop-up leaves it out). */
export function toReleaseItem(row: NewBooksRow, { withDate }: { withDate: boolean }): ReleaseItem {
  const single = row.book_count === 1
  const kind = row.date_kind
  return {
    key: row.series_id,
    href: single ? `/book/${row.first_book_id}` : `/series/${row.series_id}`,
    seriesId: row.series_id,
    bookId: single ? row.first_book_id : null,
    title: row.series_title,
    coverUrl: row.cover_url,
    category: row.series_type as ItemCategory,
    volumeText: volumeText(row.volumes, row.regular_count, row.special_count),
    dateText: withDate && row.latest_on ? shortDate(row.latest_on, kind) : null,
    dateLong: row.latest_on ? longDate(row.latest_on, kind) : null,
    newSeries: row.is_new_series,
  }
}

/** Groups rows by publisher, keeping the order the database returned them in. */
export function toPublisherGroups(rows: NewBooksRow[], { withDate }: { withDate: boolean }): PublisherGroup[] {
  const groups: PublisherGroup[] = []
  const byKey = new Map<string, PublisherGroup>()
  for (const row of rows) {
    const key = row.publisher_id ?? ''
    let g = byKey.get(key)
    if (!g) {
      g = {
        publisherId: row.publisher_id,
        name: row.publisher_name || OTHER_PUBLISHERS,
        bookCount: row.publisher_book_count,
        seriesCount: row.publisher_series_count,
        items: [],
      }
      byKey.set(key, g)
      groups.push(g)
    }
    g.items.push(toReleaseItem(row, { withDate }))
  }
  return groups
}

/** The user's own "seen through" time (ISO string), or null when there is none yet / the table is missing. */
export function useDigestState(enabled: boolean) {
  const { user } = useAuth()
  return useQuery({
    queryKey: qk.digestState(user?.id),
    enabled: enabled && !!user,
    staleTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await supabase
        .from('user_digest_state')
        .select('additions_seen_through')
        .maybeSingle()
      if (error) {
        if (error.code && MISSING_CODES.has(error.code)) return null
        throw error
      }
      return (data as { additions_seen_through: string } | null)?.additions_seen_through ?? null
    },
  })
}

const later = (a: string | null | undefined, b: string | null | undefined) => {
  const ta = a ? Date.parse(a) : NaN
  const tb = b ? Date.parse(b) : NaN
  if (Number.isNaN(ta)) return Number.isNaN(tb) ? null : (b as string)
  if (Number.isNaN(tb)) return a as string
  return tb > ta ? (b as string) : (a as string)
}

/**
 * Records that the user has seen everything added up to `through`. A plain async function (not a
 * useMutation): the top progress bar lights up for every mutation and this should stay invisible.
 * Never throws; resolves to false when the write failed (the localStorage guard still applies).
 */
export async function markAdditionsSeen(queryClient: QueryClient, uid: string, through: string): Promise<boolean> {
  queryClient.setQueryData<string | null>(qk.digestState(uid), (prev) => later(prev, through))
  try {
    const { error } = await supabase
      .from('user_digest_state')
      .upsert({ user_id: uid, additions_seen_through: through }, { onConflict: 'user_id' })
    return !error
  } catch {
    return false
  }
}

type HasAddedAt = { latest_added_at: string }

/** The newest `latest_added_at` among the rows (the original string, so no precision is lost), or null. */
export function newestAddedAt(rows: HasAddedAt[]): string | null {
  let best: string | null = null
  let bestMs = -Infinity
  for (const r of rows) {
    const ms = Date.parse(r.latest_added_at)
    if (!Number.isNaN(ms) && ms > bestMs) {
      bestMs = ms
      best = r.latest_added_at
    }
  }
  return best
}

// ---- localStorage guard: keeps the pop-up from coming back when the upsert fails or the state query is slow ----
const localKey = (uid: string) => `bookshelf:additions-seen:${uid}`

export function readLocalSeen(uid: string): string | null {
  try {
    return window.localStorage.getItem(localKey(uid))
  } catch {
    return null
  }
}

export function writeLocalSeen(uid: string, iso: string) {
  try {
    window.localStorage.setItem(localKey(uid), iso)
  } catch {
    /* storage unavailable: the database state still applies */
  }
}

/** True when something in the week was added after the user's last "seen through" time. */
export function hasUnseenAdditions(rows: HasAddedAt[], dbSeen: string | null | undefined, localSeen: string | null | undefined): boolean {
  const newest = newestAddedAt(rows)
  if (!newest) return false
  const seen = later(dbSeen, localSeen)
  if (!seen) return true
  return Date.parse(newest) > Date.parse(seen)
}

/** True when the current week has books the signed-in user has not seen (the dot on the nav item). */
export function useUnseenNewBooks(): boolean {
  const { user, initializing } = useAuth()
  const uid = user?.id
  const active = !!uid && !initializing
  const rows = useNewBooksWeek(currentWeekStart(), { enabled: active })
  const digest = useDigestState(active)
  if (!active || !uid || !rows.data?.length || !(digest.isSuccess || digest.isError)) return false
  return hasUnseenAdditions(rows.data, digest.data ?? null, readLocalSeen(uid))
}

/** Records that the user has seen the rows' newest book (the page was opened, or the pop-up closed). No-op without rows. */
export function markWeekSeen(queryClient: QueryClient, uid: string, rows: HasAddedAt[]): void {
  const through = newestAddedAt(rows)
  if (!through) return
  writeLocalSeen(uid, through)
  void markAdditionsSeen(queryClient, uid, through)
}
