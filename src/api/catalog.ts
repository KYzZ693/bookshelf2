import { useMemo } from 'react'
import { useQuery, keepPreviousData, queryOptions, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { interleaveByPublisher, unwrap } from '@/lib/utils'
import { readPersisted, writePersisted } from '@/lib/persistedCache'
import { canWarm } from '@/lib/preload'
import type {
  BookCredits,
  BookDetail,
  BookListItem,
  SeriesBookRow,
  Genre,
  GenreShelf,
  Merchandise,
  MerchandiseDetail,
  Person,
  PersonRole,
  Publisher,
  SeriesOverview,
  ShelfSeries,
} from '@/types/db'

/** A card on the "Recently added" row: the same fields as a shelf card. */
type RecentSeries = Omit<ShelfSeries, 'group_key'>
import { qk } from './keys'

/** Explicit column lists keep generated search columns out of responses. */
export const BOOK_COLUMNS =
  'id, series_id, title, volume_number, item_type, edition_type, edition_notes, cover_url, synopsis, price, currency, publisher_id, publisher_product_url, publication_date, isbn, page_count, regular_book_id, bonus_items, created_at, updated_at'
/**
 * The series page's volume list: only what a card (and the "Special" tag) reads. The synopsis, ISBN, page count,
 * bonus items and product link are long or unused there; the book page asks for them in its own query.
 */
export const SERIES_BOOK_COLUMNS = 'id, series_id, title, volume_number, item_type, edition_type, cover_url, price, currency, publication_date, regular_book_id'
export const CREDIT_COLUMNS =
  'book_authors(position, author:authors(id, name)), book_illustrators(position, illustrator:illustrators(id, name)), book_translators(position, translator:translators(id, name))'
export const MERCH_COLUMNS =
  'id, series_id, title, merch_type, description, image_url, price, currency, publisher_id, product_url, release_date, model_url, model_format, model_source, model_params, reference_urls, reconstruction_status, reconstruction_notes, preview_available, created_at, updated_at'

const PEOPLE_TABLE: Record<PersonRole, 'authors' | 'illustrators' | 'translators'> = {
  author: 'authors',
  illustrator: 'illustrators',
  translator: 'translators',
}

// ---------------------------------------------------------------------------
// Reference data (small, cached for a long time)
// ---------------------------------------------------------------------------
export function useGenres() {
  return useQuery({
    queryKey: qk.genres,
    staleTime: 30 * 60_000,
    queryFn: async () =>
      unwrap(await supabase.from('genres').select('id, name, slug, sort_order').order('sort_order').order('name')) as Genre[],
  })
}

/**
 * Every publisher with its number of series (the public pages hide publishers that have none; the admin
 * screens list them all). 'publishers:v2': rows cached before the count existed are not used.
 */
export function usePublishers() {
  const saved = useMemo(() => readPersisted<Publisher[]>('publishers:v2'), [])
  return useQuery({
    queryKey: qk.publishers,
    staleTime: 30 * 60_000,
    initialData: saved?.data,
    initialDataUpdatedAt: saved?.at,
    queryFn: async () => {
      // PostgREST answers series: [{ count: n }] for an embedded count.
      const raw = unwrap(await supabase.from('publishers').select('*, series(count)').order('name')) as unknown as (Publisher & {
        series: { count: number }[] | null
      })[]
      const rows: Publisher[] = raw.map(({ series, ...p }) => ({ ...p, series_count: series?.[0]?.count ?? 0 }))
      writePersisted('publishers:v2', rows)
      return rows
    },
  })
}

/** Publishers worth showing on public pages: an unknown count counts as "has series". */
export const hasSeries = (p: Publisher) => (p.series_count ?? 1) > 0

/**
 * Escape LIKE wildcards so a typed "%" or "_" is matched literally. PostgREST also reads "*" as a
 * wildcard and has no way to escape it, so it becomes the one-character wildcard "_".
 */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, '_')

/** Collapse runs of whitespace the way a saved name is. */
export const normalizeName = (s: string) => s.trim().replace(/\s+/g, ' ')

/**
 * Type-ahead for the people filters and pickers. There are thousands of authors and PostgREST cuts a
 * response at 1,000 rows, so the match runs in the database and only `limit` names come back. The request
 * is aborted when the term changes. `allowEmpty` lists the first names alphabetically for an empty term.
 */
export function usePeopleSearch(
  role: PersonRole,
  term: string,
  { limit = 8, allowEmpty = false, enabled = true }: { limit?: number; allowEmpty?: boolean; enabled?: boolean } = {},
) {
  const t = normalizeName(term)
  return useQuery({
    queryKey: [...qk.people(role), 'search', t.toLowerCase(), limit],
    enabled: enabled && (allowEmpty || t.length >= 1),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => {
      let q = supabase.from(PEOPLE_TABLE[role]).select('id, name')
      if (t) q = q.ilike('name', `%${escapeLike(t)}%`)
      return unwrap(await q.order('name').limit(limit).abortSignal(signal)) as Person[]
    },
  })
}

/** The person whose name equals `name` (case-insensitive), or null: asked of the database, not of a loaded page. */
export const personByNameOptions = (role: PersonRole, name: string) => {
  const n = normalizeName(name)
  const lower = n.toLowerCase()
  return queryOptions({
    queryKey: [...qk.people(role), 'name', lower],
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const rows = unwrap(await supabase.from(PEOPLE_TABLE[role]).select('id, name').ilike('name', escapeLike(n)).limit(5).abortSignal(signal)) as Person[]
      // "*" and unicode case folding can differ between the database and JS: confirm the match here.
      return rows.find((p) => p.name.toLowerCase() === lower) ?? null
    },
  })
}

/** One page of people for the admin list: `limit` names from the top, filtered and counted by the database. */
export function usePeopleList(role: PersonRole, search: string, limit: number) {
  const t = normalizeName(search)
  return useQuery<{ rows: Person[]; total: number }>({
    queryKey: [...qk.people(role), 'list', t.toLowerCase(), limit],
    staleTime: 60_000,
    // Keep the rows while a longer page or a new search loads, but never another role's.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[2] === role ? previous : undefined),
    queryFn: async ({ signal }) => {
      let q = supabase.from(PEOPLE_TABLE[role]).select('id, name', { count: 'exact' })
      if (t) q = q.ilike('name', `%${escapeLike(t)}%`)
      const res = await q.order('name').range(0, limit - 1).abortSignal(signal)
      const rows = unwrap(res) as Person[]
      return { rows, total: res.count ?? rows.length }
    },
  })
}

/** The selected people, to label their chips. */
export function usePeopleByIds(role: PersonRole, ids: string[]) {
  return useQuery({
    queryKey: [...qk.people(role), 'ids', [...ids].sort()],
    enabled: ids.length > 0,
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async () => unwrap(await supabase.from(PEOPLE_TABLE[role]).select('id, name').in('id', ids)) as Person[],
  })
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
export type ShelfGrouping = 'author' | 'translator' | 'publisher' | 'illustrator'

export function useGenreShelves(groupBy: ShelfGrouping) {
  // The last visit's shelves paint at once; the query still runs and replaces them.
  const saved = useMemo(() => readPersisted<GenreShelf[]>(`shelves:${groupBy}`), [groupBy])
  return useQuery({
    queryKey: qk.shelves(groupBy),
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    initialData: saved?.data,
    initialDataUpdatedAt: saved?.at,
    meta: { progress: true },
    // The anon statement_timeout is 3 s and this query takes 2-4 s on the full catalog: a timeout is
    // usually gone on the second try. unwrap() throws the PostgREST error itself, so its code is on err.code.
    retry: (count, err) => count < 1 && (err as { code?: string } | null)?.code === '57014',
    retryDelay: 800,
    queryFn: async () => {
      const shelves = unwrap(await supabase.rpc('get_genre_shelves', { p_per_genre: 30, p_group_by: groupBy })) as GenreShelf[]
      writePersisted(`shelves:${groupBy}`, shelves)
      return shelves
    },
  })
}

/** How many cards one publisher may take on the "Recently added" row. */
const RECENT_PER_PUBLISHER = 3

type RecentRow = RecentSeries & { created_at: string }

/** `enabled` false = no request (the home page only needs it when the "New this week" row is unavailable). */
export function useRecentSeries(limit = 16, enabled = true) {
  const saved = useMemo(() => readPersisted<RecentSeries[]>('recent'), [])
  return useQuery({
    queryKey: qk.recentSeries,
    enabled,
    staleTime: 5 * 60_000,
    initialData: saved?.data,
    initialDataUpdatedAt: saved?.at,
    queryFn: async () => {
      // Newest first would let the last imported publisher fill the whole row: take a wider slice and
      // mix the publishers (round-robin, newest publisher first).
      const recent = () =>
        supabase
          .from('series_overview')
          .select('id, title, original_title, cover_url, series_type, completion_status, regular_volume_count, special_volume_count, publisher_name, author_names, created_at')
          // merchandise-only series live in the Merchandise gallery, not on the shelf
          .or('regular_volume_count.gt.0,special_volume_count.gt.0')
          .order('created_at', { ascending: false })
      const fetched = unwrap(await recent().limit(limit * 4)) as unknown as RecentRow[]
      let rows = interleaveByPublisher(fetched, limit, RECENT_PER_PUBLISHER)
      // A slice that came back short already holds every series, so no other publisher has anything to add.
      if (rows.length < limit && fetched.length >= limit * 4) {
        // One big import (4,000 series from one publisher) can fill the whole slice. Ask for the newest few of
        // every publisher that is not in it yet: a handful of tiny parallel requests, only when needed.
        const inSlice = new Set(fetched.map((r) => r.publisher_name))
        const names = (unwrap(await supabase.from('publishers').select('name')) as { name: string }[]).map((p) => p.name).filter((n) => !inSlice.has(n))
        const more = await Promise.all(names.map(async (n) => ((await recent().eq('publisher_name', n).limit(RECENT_PER_PUBLISHER)).data ?? []) as unknown as RecentRow[]))
        rows = interleaveByPublisher([...fetched, ...more.flat()], limit, RECENT_PER_PUBLISHER)
      }
      writePersisted('recent', rows)
      return rows as RecentSeries[]
    },
  })
}

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------
// The query options are shared by the hooks and by prefetchSeries(), so a prefetch fills the very
// cache entries the series page reads.
const seriesOptions = (id: string) =>
  queryOptions({
    queryKey: qk.series(id),
    meta: { progress: true },
    queryFn: async () =>
      unwrap(await supabase.from('series_overview').select('*').eq('id', id).maybeSingle()) as SeriesOverview | null,
  })

const seriesBooksOptions = (seriesId: string) =>
  queryOptions({
    queryKey: qk.seriesBooks(seriesId),
    queryFn: async () =>
      unwrap(
        await supabase
          .from('books')
          .select(`${SERIES_BOOK_COLUMNS}, ${CREDIT_COLUMNS}`)
          .eq('series_id', seriesId)
          .order('volume_number', { ascending: true, nullsFirst: false })
          .order('publication_date', { ascending: true, nullsFirst: false })
          .order('title'),
      ) as unknown as SeriesBookRow[],
  })

export function useSeries(id: string | undefined) {
  return useQuery({ ...seriesOptions(id ?? ''), enabled: !!id })
}

export function useSeriesBooks(seriesId: string | undefined) {
  return useQuery({ ...seriesBooksOptions(seriesId ?? ''), enabled: !!seriesId })
}

/**
 * Start loading a series page's data (called when a card is hovered, focused or stays in view on a touch screen).
 * The same query options as the page, so the answer lands in the cache entries the page reads; public catalog data
 * only, through the same client and RLS as the page. Nothing runs with Save-Data on or on a 2G link, and a fresh
 * cache entry is not fetched again (prefetchQuery honours staleTime). No progress-bar meta: a hover must not flash the bar.
 */
export function prefetchSeries(client: QueryClient, id: string): Promise<unknown> {
  if (!canWarm()) return Promise.resolve()
  return Promise.all([client.prefetchQuery({ ...seriesOptions(id), meta: undefined }), client.prefetchQuery(seriesBooksOptions(id))])
}

export function useSeriesMerch(seriesId: string | undefined) {
  return useQuery({
    queryKey: qk.seriesMerch(seriesId ?? ''),
    enabled: !!seriesId,
    queryFn: async () =>
      unwrap(
        await supabase.from('merchandise').select(MERCH_COLUMNS).eq('series_id', seriesId!).order('merch_type').order('title'),
      ) as Merchandise[],
  })
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------
const bookOptions = (id: string) =>
  queryOptions({
    queryKey: qk.book(id),
    meta: { progress: true },
    queryFn: async () =>
      unwrap(
        await supabase
          .from('books')
          .select(
            `${BOOK_COLUMNS}, ${CREDIT_COLUMNS},
             publisher:publishers(id, name, website_url, logo_url),
             series:series(id, title, cover_url, completion_status, series_type,
               publisher:publishers(id, name, website_url),
               series_genres(genre:genres(id, name, slug)))`,
          )
          .eq('id', id)
          .maybeSingle(),
      ) as unknown as BookDetail | null,
  })

export function useBook(id: string | undefined) {
  return useQuery({ ...bookOptions(id ?? ''), enabled: !!id })
}

export function useMerch(id: string | undefined) {
  return useQuery({
    queryKey: qk.merch(id ?? ''),
    enabled: !!id,
    meta: { progress: true },
    queryFn: async () =>
      unwrap(
        await supabase
          .from('merchandise')
          .select(
            `${MERCH_COLUMNS},
             publisher:publishers(id, name, website_url, logo_url),
             series:series(id, title, completion_status, publisher:publishers(id, name, website_url))`,
          )
          .eq('id', id!)
          .maybeSingle(),
      ) as unknown as MerchandiseDetail | null,
  })
}

export type EditionBrief = Pick<
  BookListItem,
  'id' | 'title' | 'volume_number' | 'edition_type' | 'edition_notes' | 'cover_url' | 'price' | 'currency' | 'bonus_items'
>
const EDITION_BRIEF = 'id, title, volume_number, edition_type, edition_notes, cover_url, price, currency, bonus_items'

const specialEditionsOptions = (regularId: string) =>
  queryOptions({
    queryKey: [...qk.book(regularId), 'specials'],
    staleTime: 5 * 60_000,
    queryFn: async () =>
      unwrap(
        await supabase.from('books').select(EDITION_BRIEF).eq('regular_book_id', regularId).order('edition_type').order('title'),
      ) as unknown as EditionBrief[],
  })

const regularVolumeOptions = (id: string) =>
  queryOptions({
    queryKey: [...qk.book(id), 'brief'],
    staleTime: 5 * 60_000,
    queryFn: async () => unwrap(await supabase.from('books').select(EDITION_BRIEF).eq('id', id).maybeSingle()) as unknown as EditionBrief | null,
  })

const volumeNavOptions = (seriesId: string) =>
  queryOptions({
    queryKey: [...qk.seriesBooks(seriesId), 'nav'],
    staleTime: 5 * 60_000,
    queryFn: async () =>
      unwrap(
        await supabase
          .from('books')
          .select('id, title, volume_number, edition_type')
          .eq('series_id', seriesId)
          .eq('edition_type', 'regular')
          .order('volume_number', { ascending: true, nullsFirst: false })
          .order('publication_date', { ascending: true, nullsFirst: false }),
      ) as { id: string; title: string; volume_number: number | null; edition_type: string }[],
  })

/**
 * Special editions packaging a regular volume (books.regular_book_id). Needs only the id from the URL, so it
 * runs beside useBook instead of after it; for a book that is not a regular volume it simply returns [].
 */
export function useSpecialEditions(regularId: string | undefined) {
  return useQuery({ ...specialEditionsOptions(regularId ?? ''), enabled: !!regularId })
}

/** The regular volume a special edition belongs to. */
export function useRegularVolume(id: string | null | undefined) {
  return useQuery({ ...regularVolumeOptions(id ?? ''), enabled: !!id })
}

/** Sibling volumes for prev / next navigation on the book page. */
export function useSeriesVolumeNav(seriesId: string | undefined) {
  return useQuery({ ...volumeNavOptions(seriesId ?? ''), enabled: !!seriesId })
}

/**
 * Start loading a book page's data (called when a card is hovered or focused): the book, then everything
 * that depends on it (volume nav, special editions, the regular volume), so the page opens with all of it
 * already cached. A failure is ignored: the page will ask again.
 */
export async function prefetchBook(client: QueryClient, id: string) {
  if (!canWarm()) return
  void client.prefetchQuery(specialEditionsOptions(id))
  try {
    // No progress-bar meta: a hover must not flash the loading bar.
    const book = await client.fetchQuery({ ...bookOptions(id), meta: undefined })
    if (!book) return
    if (book.series_id) void client.prefetchQuery(volumeNavOptions(book.series_id))
    if (book.edition_type !== 'regular' && book.regular_book_id) void client.prefetchQuery(regularVolumeOptions(book.regular_book_id))
  } catch {
    /* ignored */
  }
}

export function creditNames(item: BookCredits) {
  const byPos = <T extends { position: number }>(a: T, b: T) => a.position - b.position
  return {
    authors: [...(item.book_authors ?? [])].sort(byPos).map((x) => x.author).filter(Boolean) as Person[],
    illustrators: [...(item.book_illustrators ?? [])].sort(byPos).map((x) => x.illustrator).filter(Boolean) as Person[],
    translators: [...(item.book_translators ?? [])].sort(byPos).map((x) => x.translator).filter(Boolean) as Person[],
  }
}
