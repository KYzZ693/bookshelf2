import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { unwrap } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import type { CollectionStatus, CompletionStatus, EditionType, ItemCategory, SearchRow } from '@/types/db'
import { qk } from './keys'

export interface SearchParamsState {
  q: string
  publishers: string[]
  types: ItemCategory[]
  genres: string[]
  status: CompletionStatus[]
  collection: CollectionStatus[]
  authors: string[]
  illustrators: string[]
  translators: string[]
}

export const FILTER_KEYS = [
  'publishers',
  'types',
  'genres',
  'status',
  'collection',
  'authors',
  'illustrators',
  'translators',
] as const
export type FilterKey = (typeof FILTER_KEYS)[number]

export const EMPTY_SEARCH: SearchParamsState = {
  q: '',
  publishers: [],
  types: [],
  genres: [],
  status: [],
  collection: [],
  authors: [],
  illustrators: [],
  translators: [],
}

/** URL <-> state. Multi-value filters are stored comma-separated. */
export function parseSearchParams(sp: URLSearchParams): SearchParamsState {
  const list = (k: string) =>
    (sp.get(k) ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  return {
    q: sp.get('q') ?? '',
    publishers: list('publishers'),
    types: list('types') as ItemCategory[],
    genres: list('genres'),
    status: list('status') as CompletionStatus[],
    collection: list('collection') as CollectionStatus[],
    authors: list('authors'),
    illustrators: list('illustrators'),
    translators: list('translators'),
  }
}

export function toSearchParams(s: SearchParamsState): URLSearchParams {
  const sp = new URLSearchParams()
  if (s.q.trim()) sp.set('q', s.q)
  for (const k of FILTER_KEYS) if (s[k].length) sp.set(k, [...s[k]].join(','))
  return sp
}

export function countActiveFilters(s: SearchParamsState) {
  return FILTER_KEYS.reduce((n, k) => n + s[k].length, 0)
}

const nullIfEmpty = <T,>(a: T[]) => (a.length ? a : null)

/** One letter matches nearly everything, so the database waits for a second one. */
export const MIN_QUERY_LENGTH = 2

/** One series in the results: how many of its volumes matched, and its best match. */
export interface SeriesHit {
  series_id: string
  title: string
  original_title: string | null
  series_type: string | null
  completion_status: CompletionStatus | null
  publisher_name: string | null
  cover_url: string | null
  /** True when the cover is a special edition's (square) photo, the last resort. */
  cover_is_special: boolean
  best_book_id: string
  best_volume: number | null
  best_edition_type: EditionType | null
  /** The query named this regular volume ("witch watch 3"), and it is the best match. */
  best_is_volume_hit: boolean
  match_count: number
  score: number
  latest_added_at: string | null
}

/** Rows the client fallback groups: the 200 best matching volumes (the most search_books returns). */
export const FALLBACK_BOOK_LIMIT = 200

const rpcArgs = (p: SearchParamsState) => ({
  p_query: p.q.trim(),
  p_publisher_ids: nullIfEmpty(p.publishers),
  p_item_types: nullIfEmpty(p.types),
  p_genre_ids: nullIfEmpty(p.genres),
  p_statuses: nullIfEmpty(p.status),
  p_collection: nullIfEmpty(p.collection),
  p_author_ids: nullIfEmpty(p.authors),
  p_illustrator_ids: nullIfEmpty(p.illustrators),
  p_translator_ids: nullIfEmpty(p.translators),
})

/**
 * Volumes first: search_books never returns series (see migration 20261203000300).
 * Until that migration is applied the database answers PGRST202 ("function not found"); then we
 * fall back to the older search_catalog and drop its series rows, so search keeps working.
 */
let hasSearchBooks = true

async function runSearch(p: SearchParamsState, limit: number, signal?: AbortSignal): Promise<SearchRow[]> {
  const args = { ...rpcArgs(p), p_limit: limit }
  if (hasSearchBooks) {
    const call = supabase.rpc('search_books', args)
    const { data, error } = await (signal ? call.abortSignal(signal) : call)
    if (!error) return (data ?? []) as SearchRow[]
    if (error.code !== 'PGRST202') unwrap({ data, error })
    hasSearchBooks = false
  }
  const call = supabase.rpc('search_catalog', args)
  const rows = unwrap(await (signal ? call.abortSignal(signal) : call)) as SearchRow[] | null
  return (rows ?? []).filter((r) => r.kind !== 'series')
}

/**
 * Series grouped in the database (migration 20261204000200, search_series). While that migration is
 * not applied the database answers PGRST202; then the session uses the client fallback below.
 */
let hasSearchSeries = true
/** The first search of a session also finds out whether search_series exists; see searchCatalog. */
let seriesProbed = false

interface SeriesPage {
  rows: SeriesHit[]
  totalSeries: number
  totalBooks: number
}

/**
 * Postgres "statement timeout". The anon role is cut off after 3 s and a big publisher (Bongkoch, 14k
 * volumes) or an empty browse can exceed that on the general search path. It is not a reason to give up on
 * the function: that request falls back to grouping search_books rows, the next one tries again.
 */
const STATEMENT_TIMEOUT = '57014'
const isTimeout = (e: unknown) => (e as { code?: string } | null)?.code === STATEMENT_TIMEOUT

/** Query retry rule for searches: a timeout is retried once (three tries of 3 s is a long wait), other transient errors twice. */
export const retrySearch = (count: number, error: unknown) => {
  if (isTimeout(error)) return count < 1
  const code = (error as { code?: string } | null)?.code
  return !(code && /^(PGRST|42|22|23|28)/.test(code)) && count < 2
}

/** `null` = no page for this request: the function does not exist (yet), or it timed out. */
async function runSeriesSearch(p: SearchParamsState, limit: number, signal?: AbortSignal): Promise<SeriesPage | null> {
  const call = supabase.rpc('search_series', { ...rpcArgs(p), p_limit: limit, p_offset: 0 })
  const { data, error } = await (signal ? call.abortSignal(signal) : call)
  // A timeout proves the function exists, so the session stops probing without giving up on it.
  if (!error || error.code === 'PGRST202' || error.code === STATEMENT_TIMEOUT) seriesProbed = true
  if (error) {
    if (error.code === 'PGRST202') {
      hasSearchSeries = false
      return null
    }
    if (error.code === STATEMENT_TIMEOUT) return null
    unwrap({ data, error })
  }
  const raw = (data ?? []) as (SeriesHit & { total_series: number; total_books: number })[]
  return {
    rows: raw.map((r) => ({
      ...r,
      cover_is_special: !!r.cover_is_special,
      best_volume: r.best_volume == null ? null : Number(r.best_volume),
      match_count: Number(r.match_count),
      score: Number(r.score),
    })),
    totalSeries: raw.length ? Number(raw[0].total_series) : 0,
    totalBooks: raw.length ? Number(raw[0].total_books) : 0,
  }
}

const VOLUME_AT_END = /^(.*?)\s*(?:(?:เล่มที่|เล่ม|volume|vol\.?|v\.?|no\.?|#)\s*)?(\d{1,3}(?:\.\d)?)\s*$/

/** The volume number a query ends in ("witch watch 3" -> 3), read the way search_books reads it. */
export function parseVolumeQuery(q: string): number | null {
  const v = q.trim().toLowerCase().slice(0, 100)
  if (!v || /^[0-9x-]{10,17}$/.test(v)) return null // an ISBN is not a volume number
  const m = VOLUME_AT_END.exec(v)
  if (!m || m[1].trim().length < 2) return null
  return Number(m[2])
}

/**
 * Client fallback: collapse search_books' volume rows into series. The rows arrive best match first,
 * so the first row of a series is its best match and series keep the database's ranking.
 * Unknown here (the rows do not carry it): the series' own cover and the date of its newest volume.
 */
export function groupBooksBySeries(rows: SearchRow[], volume: number | null = null): SeriesHit[] {
  const groups = new Map<string, SearchRow[]>()
  for (const r of rows) {
    if (r.kind !== 'book' || !r.series_id) continue
    const g = groups.get(r.series_id)
    if (g) g.push(r)
    else groups.set(r.series_id, [r])
  }
  const hits: SeriesHit[] = []
  for (const [seriesId, g] of groups) {
    const best = g[0]
    const regularCover = g.find((r) => r.edition_type === 'regular' && r.image_url)
    const volumeHit = volume !== null && best.edition_type === 'regular' && best.volume_number != null && Number(best.volume_number) === volume
    hits.push({
      series_id: seriesId,
      title: best.series_title ?? best.title,
      original_title: null,
      series_type: best.item_type,
      completion_status: best.completion_status,
      publisher_name: g.find((r) => r.publisher_name)?.publisher_name ?? null,
      cover_url: regularCover?.image_url ?? best.image_url ?? null,
      cover_is_special: !regularCover && !!best.image_url && best.edition_type !== 'regular',
      best_book_id: best.id,
      best_volume: best.volume_number == null ? null : Number(best.volume_number),
      best_edition_type: best.edition_type,
      best_is_volume_hit: volumeHit,
      match_count: g.length,
      // like search_series: a volume asked for by number carries a +0.3 bonus (rows only hold the plain score)
      score: Number(best.score) + (volumeHit ? 0.3 : 0),
      latest_added_at: null,
    })
  }
  return hits
}

/** How well the best match fits, without the bonus a volume asked for by number earns. */
export const matchStrength = (s: SeriesHit) => s.score - (s.best_is_volume_hit ? 0.3 : 0)

export interface GroupedResults {
  series: SeriesHit[]
  merchandise: SearchRow[]
  people: SearchRow[]
  publishers: SearchRow[]
  totals: { series: number; books: number; merchandise: number; people: number; publishers: number }
  /** Grouped in the browser from the best 200 volumes (search_series is not in the database yet). */
  fallback: boolean
  /** Fallback only: more volumes match than the 200 that were grouped. */
  seriesCapped: boolean
}

/** Splits search_books' rows by kind; the book rows are returned apart for the caller to group. */
function splitRows(rows: SearchRow[]) {
  const g = {
    books: [] as SearchRow[],
    merchandise: [] as SearchRow[],
    people: [] as SearchRow[],
    publishers: [] as SearchRow[],
    totals: { books: 0, merchandise: 0, people: 0, publishers: 0 },
  }
  for (const r of rows) {
    switch (r.kind) {
      case 'book':
        g.books.push(r)
        g.totals.books = Number(r.kind_total)
        break
      case 'merchandise':
        g.merchandise.push(r)
        g.totals.merchandise = Number(r.kind_total)
        break
      case 'publisher':
        g.publishers.push(r)
        g.totals.publishers = Number(r.kind_total)
        break
      case 'series':
        break
      default:
        g.people.push(r)
    }
  }
  g.people.sort((a, b) => b.score - a.score)
  return g
}

function fromRpc(page: SeriesPage, rows: SearchRow[], extrasLimit: number): GroupedResults {
  const g = splitRows(rows)
  return {
    series: page.rows,
    merchandise: g.merchandise.slice(0, extrasLimit),
    people: g.people,
    publishers: g.publishers.slice(0, extrasLimit),
    totals: { series: page.totalSeries, books: page.totalBooks, merchandise: g.totals.merchandise, people: g.people.length, publishers: g.totals.publishers },
    fallback: false,
    seriesCapped: false,
  }
}

/** Fallback: group the best `rowLimit` volumes here and keep the top `keep` series. */
function fromBooks(rows: SearchRow[], q: string, keep: number): GroupedResults {
  const g = splitRows(rows)
  const all = groupBooksBySeries(g.books, parseVolumeQuery(q))
  return {
    series: all.slice(0, keep),
    merchandise: g.merchandise,
    people: g.people,
    publishers: g.publishers,
    totals: { series: all.length, books: g.totals.books, merchandise: g.totals.merchandise, people: g.people.length, publishers: g.totals.publishers },
    fallback: true,
    seriesCapped: g.totals.books > g.books.length,
  }
}

interface GroupOptions {
  seriesLimit: number
  /** Merchandise / publisher rows kept per kind in RPC mode. */
  extrasLimit: number
  /** Volumes search_books returns for the client fallback (and for the first, probing request). */
  fallbackRows: number
  /** Series kept in fallback mode. */
  keep: number
}

/** Runs search_books without letting a failure escape, so the caller decides whether it matters. */
const settle = (p: Promise<SearchRow[]>) => p.then((rows) => ({ rows, error: null as unknown }), (error: unknown) => ({ rows: null, error }))

/**
 * Series + merchandise + creators + publishers for a search.
 * - RPC mode: search_series (paged by `seriesLimit`) and search_books (for the rest, `extrasLimit` per kind)
 *   run in parallel; search_books' own volume rows are ignored. If search_books times out (anon
 *   statement_timeout = 3 s, big publishers) the series still show, only without creators / merchandise.
 * - Fallback mode: one search_books call for the best volumes, grouped here. The limits are not
 *   used: the page reveals more of what is already loaded. Here a timeout is a real error: nothing else
 *   is left to show.
 * Fallback mode is also used for one request when search_series times out (57014).
 */
async function searchGrouped(p: SearchParamsState, o: GroupOptions, signal?: AbortSignal): Promise<GroupedResults> {
  if (hasSearchSeries) {
    // Until we know the function exists, ask search_books for the fallback's rows right away (in
    // parallel), so a database without search_series costs one search_books request, not two.
    const probing = !seriesProbed
    const [page, books] = await Promise.all([
      runSeriesSearch(p, o.seriesLimit, signal),
      settle(runSearch(p, probing ? o.fallbackRows : o.extrasLimit, signal)),
    ])
    if (page) {
      if (books.error && !isTimeout(books.error)) throw books.error
      return fromRpc(page, books.rows ?? [], o.extrasLimit)
    }
    // Both calls timed out together (they compete for the same database): try the grouping source again alone below.
    if (probing && books.rows) return fromBooks(books.rows, p.q, o.keep)
  }
  return fromBooks(await runSearch(p, o.fallbackRows, signal), p.q, o.keep)
}

/**
 * A result grouped in the browser while search_series exists (it timed out for this request) is degraded:
 * it stays under the normal key for the UI, but is stale at once, so the next mount or focus asks again
 * instead of serving it for a minute.
 */
const searchStaleTime = (query: { state: { data?: GroupedResults } }) => (query.state.data?.fallback && hasSearchSeries ? 0 : 60_000)

const searchCatalog = (p: SearchParamsState, seriesLimit: number, extrasLimit: number, signal?: AbortSignal) =>
  searchGrouped(p, { seriesLimit, extrasLimit, fallbackRows: FALLBACK_BOOK_LIMIT, keep: Infinity }, signal)

export function useCatalogSearch(params: SearchParamsState, seriesLimit: number, merchLimit: number, enabled = true) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  // The fallback fetches once: its key carries no reveal limit, so "Show more" never refetches.
  const rpc = hasSearchSeries
  return useQuery({
    queryKey: qk.search(params, rpc ? seriesLimit : 0, rpc ? merchLimit : 0, user?.id),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: searchStaleTime,
    retry: retrySearch,
    queryFn: async ({ signal }) => {
      const result = await searchCatalog(params, seriesLimit, merchLimit, signal)
      // The first search of a session finds out the function is missing. The next render uses the
      // fallback's key: store the result there too, so that does not start a second request.
      if (result.fallback && rpc && !hasSearchSeries) queryClient.setQueryData(qk.search(params, 0, 0, user?.id), result)
      return result
    },
  })
}

/** A series hit shaped like a search row, so the navbar dropdown can list it with everything else. */
export function seriesToRow(s: SeriesHit): SearchRow {
  return {
    kind: 'series',
    id: s.series_id,
    title: s.title,
    subtitle: String(s.match_count),
    image_url: s.cover_url,
    series_id: s.series_id,
    series_title: s.title,
    item_type: s.series_type,
    edition_type: s.cover_is_special ? s.best_edition_type : 'regular',
    volume_number: s.best_volume,
    publisher_name: s.publisher_name,
    completion_status: s.completion_status,
    genre_names: null,
    price: null,
    my_status: null,
    score: s.score,
    kind_total: s.match_count,
  }
}

/** Small, fast query used by the navbar's instant-results dropdown. */
export function useQuickSearch(q: string) {
  const term = q.trim()
  return useQuery({
    queryKey: qk.quickSearch(term),
    enabled: term.length >= MIN_QUERY_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: searchStaleTime,
    retry: retrySearch,
    meta: { progress: false },
    queryFn: async ({ signal }): Promise<GroupedResults> => {
      return searchGrouped({ ...EMPTY_SEARCH, q: term }, { seriesLimit: 5, extrasLimit: 3, fallbackRows: 30, keep: 5 }, signal)
    },
  })
}
