import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { unwrap } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import { readPersisted, writePersisted } from '@/lib/persistedCache'
import { qk } from './keys'
import { retrySearch } from './search'

export type RecommendationReason =
  | 'next_volume'
  | 'missing_volume'
  | 'new_volume'
  | 'upcoming_volume'
  | 'start_series'
  | 'author'
  | 'illustrator'
  | 'genre'
  | 'new_release'

export type RecommendationSource = 'owned' | 'want' | 'merch' | 'viewed'

/** One card of public.get_recommendations() (migration 20261207000100). */
export interface RecommendationRow {
  series_id: string
  title: string
  original_title: string | null
  series_type: string | null
  /** New releases: the publisher whose row the card belongs to. */
  publisher_id: string | null
  publisher_name: string | null
  cover_url: string | null
  regular_count: number
  target_book_id: string | null
  target_volume: number | null
  /** ISO date (YYYY-MM-DD) of the target volume; null when undated. */
  target_date: string | null
  reason: RecommendationReason
  reason_label: string | null
  reason_series_id: string | null
  reason_series_title: string | null
  reason_source: RecommendationSource | null
  score: number
  /** True when the caller had any signal (collection or viewed list): "Recommended for you". */
  personalized: boolean
}

const MISSING_CODES = new Set(['PGRST202', '42883'])
/**
 * Until migration 20261207000100 is applied the function answers PGRST202. The session then stops asking
 * and builds the "New releases" rows from the catalog tables instead (fallbackNewReleases).
 */
let hasRpc = true

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

const PER_PUBLISHER = 12
const FALLBACK_BOOKS = 300

/** UTC day, like the database's current_date in get_recommendations. */
const isoDay = (d: Date) => d.toISOString().slice(0, 10)

interface FallbackBook {
  id: string
  series_id: string
  volume_number: number | null
  publication_date: string
  cover_url: string | null
  publisher_id: string | null
  publisher: { name: string } | null
  series: {
    title: string
    original_title: string | null
    series_type: string | null
    cover_url: string | null
    publisher_id: string | null
    publisher: { name: string } | null
  }
}

/**
 * Read-only stand-in for the database function's cold start: the newest released regular volumes
 * (publication_date <= today, never created_at), one card per series, grouped per publisher in the
 * client. Bounded to 300 volumes. Publishers without dated releases do not appear.
 */
async function fallbackNewReleases(signal: AbortSignal): Promise<RecommendationRow[]> {
  const today = new Date()
  const load = async (days: number) => {
    const since = new Date(today.getTime() - days * 86_400_000)
    const res = await supabase
      .from('books')
      .select(
        'id, series_id, volume_number, publication_date, cover_url, publisher_id, publisher:publishers(name), series!inner(title, original_title, series_type, cover_url, publisher_id, publisher:publishers(name))',
      )
      .eq('edition_type', 'regular')
      .lte('publication_date', isoDay(today))
      .gt('publication_date', isoDay(since))
      .order('publication_date', { ascending: false })
      .order('volume_number', { ascending: false, nullsFirst: false })
      .limit(FALLBACK_BOOKS)
      .abortSignal(signal)
    return unwrap(res) as unknown as FallbackBook[]
  }
  let books = await load(180)
  if (new Set(books.map((b) => b.series_id)).size < 24) books = await load(365)

  const byPublisher = new Map<string, RecommendationRow[]>() // insertion order = newest release first
  const seen = new Set<string>()
  for (const b of books) {
    if (seen.has(b.series_id)) continue
    seen.add(b.series_id)
    const pub = b.publisher_id ?? b.series.publisher_id
    if (!pub) continue
    const rows = byPublisher.get(pub) ?? []
    if (rows.length >= PER_PUBLISHER) continue
    rows.push({
      series_id: b.series_id,
      title: b.series.title,
      original_title: b.series.original_title,
      series_type: b.series.series_type,
      publisher_id: pub,
      publisher_name: (b.publisher ?? b.series.publisher)?.name ?? null,
      cover_url: b.series.cover_url ?? b.cover_url,
      regular_count: 0,
      target_book_id: b.id,
      target_volume: num(b.volume_number),
      target_date: b.publication_date,
      reason: 'new_release',
      reason_label: null,
      reason_series_id: null,
      reason_series_title: null,
      reason_source: null,
      score: 0,
      personalized: false,
    })
    byPublisher.set(pub, rows)
  }
  return [...byPublisher.values()].flat()
}

/** The generic "New releases" rows (no signal from the visitor): public, the same for everyone, they change daily at most. */
const PERSIST_KEY = 'recommendations:v1'

/**
 * The search page's recommendation rows. `viewed` is the device-local list (see recentViews.ts); it is only
 * an argument. Key and cache live under ['me', uid, ...], so sign-out drops them. Only the generic "New releases"
 * answer (a signed-out visitor with nothing viewed on this device) is kept in localStorage, so the next visit
 * paints it at once; a personal answer (anything from a collection or the viewed list) is never written.
 */
export function useRecommendations(viewed: string[], enabled: boolean) {
  const { user, initializing } = useAuth()
  const generic = !user && !initializing && viewed.length === 0
  const saved = useMemo(() => (generic ? readPersisted<RecommendationRow[]>(PERSIST_KEY) : undefined), [generic])
  const usable = saved && Array.isArray(saved.data) && saved.data.length > 0 && !saved.data[0].personalized ? saved : undefined
  return useQuery({
    queryKey: qk.recommendations(user?.id, viewed),
    enabled,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
    initialData: usable?.data,
    initialDataUpdatedAt: usable?.at,
    retry: retrySearch,
    meta: { progress: false },
    queryFn: async ({ signal }): Promise<RecommendationRow[]> => {
      if (hasRpc) {
        const { data, error } = await supabase
          .rpc('get_recommendations', { p_limit: 24, p_viewed_series: viewed.length ? viewed : null })
          .abortSignal(signal)
        if (!error) {
          const rows = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
            ...(r as unknown as RecommendationRow),
            regular_count: Number(r.regular_count ?? 0),
            target_volume: num(r.target_volume),
            score: Number(r.score ?? 0),
          }))
          if (generic && rows.length && !rows[0].personalized) writePersisted(PERSIST_KEY, rows)
          return rows
        }
        if (!(error.code && MISSING_CODES.has(error.code))) throw error
        hasRpc = false
      }
      return fallbackNewReleases(signal)
    },
  })
}
