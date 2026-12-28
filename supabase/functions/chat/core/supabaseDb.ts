// The Db interface over a Supabase client. The client is built by the caller with the visitor's own
// Authorization header, so every read here runs under row level security as that visitor (or as anon).
// Read-only: select and read-only RPCs, nothing else.
import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  BookDetailRow,
  BookRow,
  BrowseOptions,
  BrowseSeriesRow,
  CollectionEntryRow,
  CollectionStatsRow,
  Db,
  GenreRow,
  NewBooksRow,
  NotableSeries,
  PublisherRow,
  RecommendationRow,
  SearchFilters,
  SearchRow,
  SeriesHitRow,
  SeriesOverviewRow,
  SeriesSignalRow,
  ShelfStatus,
} from './types.ts'
import { num } from './util.ts'

const BOOK_COLUMNS =
  'id, series_id, title, volume_number, item_type, edition_type, edition_notes, cover_url, synopsis, price, currency, publication_date, isbn, page_count, regular_book_id, bonus_items'
/** Lists of a series' volumes do not need the synopsis. */
const BOOK_LIST_COLUMNS =
  'id, series_id, title, volume_number, item_type, edition_type, edition_notes, cover_url, price, currency, publication_date, isbn, page_count, regular_book_id, bonus_items'
const OVERVIEW_COLUMNS =
  'id, title, original_title, description, cover_url, series_type, completion_status, publisher_id, publisher_name, genre_names, regular_volume_count, special_volume_count, merchandise_count, latest_publication_date, author_names, illustrator_names, translator_names'
/** What recommend scores by: no description, cover or titles, so a few hundred rows stay small and fast. */
const SIGNAL_COLUMNS =
  'id, title, series_type, completion_status, publisher_id, genre_names, author_names, regular_volume_count, special_volume_count, merchandise_count, latest_publication_date'
/** PostgREST returns at most this many rows per request on the hosted project. */
const PAGE = 1000
/** Ids go in the URL: this many uuids stay well under the gateway's URL limit. */
const ID_SLICE = 150
/** series_popularity reads at most this many ids per call. */
const POPULARITY_SLICE = 100
/** Special editions are read in this many pages at most (5,000 books; the catalog has about 3,200). */
const SPECIAL_PAGES = 5

/** PostgREST answers these when a function or table is not deployed yet. */
const MISSING = new Set(['PGRST202', 'PGRST205', '42883', '42P01'])

/** A database error with its PostgREST / Postgres code and nothing from the query itself. */
export class DbError extends Error {
  code: string | null
  constructor(code: string | null, message: string) {
    super(message)
    this.name = 'DbError'
    this.code = code
  }
}

interface Result<T> {
  data: T | null
  error: { code?: string; message?: string } | null
}

function unwrap<T>(res: Result<T>): T {
  if (res.error) throw new DbError(res.error.code ?? null, res.error.message ?? 'database error')
  return res.data as T
}

const nullIfEmpty = <T>(a: T[] | undefined) => (a && a.length ? a : null)

const searchArgs = (query: string, f: SearchFilters) => ({
  p_query: query,
  p_publisher_ids: nullIfEmpty(f.publisherIds),
  p_item_types: nullIfEmpty(f.itemTypes),
  p_genre_ids: nullIfEmpty(f.genreIds),
  p_statuses: nullIfEmpty(f.statuses),
  p_collection: null,
  p_author_ids: null,
  p_illustrator_ids: null,
  p_translator_ids: null,
})

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

function toBook(r: Record<string, unknown>): BookRow {
  return {
    ...(r as unknown as BookRow),
    volume_number: num(r.volume_number),
    price: num(r.price),
    page_count: num(r.page_count),
    synopsis: (r.synopsis as string | null | undefined) ?? null,
    bonus_items: strings(r.bonus_items),
  }
}

type Named = { name: string } | null
type Credit<K extends string> = { position: number } & Record<K, Named>
const credits = <K extends string>(rows: unknown, key: K): string[] =>
  (Array.isArray(rows) ? (rows as Credit<K>[]) : [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((x) => x[key]?.name)
    .filter((n): n is string => !!n)

export function supabaseDb(client: SupabaseClient, userId: string | null): Db {
  // Small reference lists are read once per reply.
  let publishers: Promise<PublisherRow[]> | null = null
  let genres: Promise<GenreRow[]> | null = null

  return {
    async searchSeries(query, filters, limit) {
      const rows = unwrap<Record<string, unknown>[]>(await client.rpc('search_series', { ...searchArgs(query, filters), p_limit: limit, p_offset: 0 })) ?? []
      return rows.map(
        (r): SeriesHitRow => ({
          ...(r as unknown as SeriesHitRow),
          best_volume: num(r.best_volume),
          best_is_volume_hit: r.best_is_volume_hit === true,
          match_count: Number(r.match_count ?? 0),
          score: Number(r.score ?? 0),
          total_series: Number(r.total_series ?? 0),
          total_books: Number(r.total_books ?? 0),
        }),
      )
    },

    async searchBooks(query, filters, limit) {
      const rows = unwrap<Record<string, unknown>[]>(await client.rpc('search_books', { ...searchArgs(query, filters), p_limit: limit })) ?? []
      return rows.map((r): SearchRow => ({ ...(r as unknown as SearchRow), volume_number: num(r.volume_number), score: Number(r.score ?? 0), kind_total: Number(r.kind_total ?? 0) }))
    },

    publishers() {
      publishers ??= (async () => {
        const rows = unwrap<{ id: string; name: string; series: { count: number }[] | null }[]>(
          await client.from('publishers').select('id, name, series(count)').order('name'),
        )
        return (rows ?? []).map((p) => ({ id: p.id, name: p.name, series_count: Number(p.series?.[0]?.count ?? 0) }))
      })()
      return publishers
    },

    genres() {
      genres ??= (async () => {
        type Row = GenreRow & { series_genres: { count: number }[] | null }
        // The count comes from the link table in the same request: a rarer genre says more about a wish.
        const res = await client.from('genres').select('id, name, slug, series_genres(count)').order('sort_order').order('name')
        return (unwrap<Row[]>(res as unknown as Result<Row[]>) ?? []).map(({ series_genres, ...g }): GenreRow => ({ ...g, series_count: Number(series_genres?.[0]?.count ?? 0) }))
      })()
      return genres
    },

    async seriesOverviews(ids) {
      if (!ids.length) return []
      const rows = unwrap<Record<string, unknown>[]>(await client.from('series_overview').select(OVERVIEW_COLUMNS).in('id', ids)) ?? []
      const mapped = rows.map(
        (r): SeriesOverviewRow => ({
          ...(r as unknown as SeriesOverviewRow),
          genre_names: strings(r.genre_names),
          author_names: strings(r.author_names),
          illustrator_names: strings(r.illustrator_names),
          translator_names: strings(r.translator_names),
          regular_volume_count: Number(r.regular_volume_count ?? 0),
          special_volume_count: Number(r.special_volume_count ?? 0),
          merchandise_count: Number(r.merchandise_count ?? 0),
        }),
      )
      const order = new Map(ids.map((id, i) => [id, i]))
      return mapped.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    },

    async seriesBooks(seriesId) {
      const rows =
        unwrap<Record<string, unknown>[]>(
          await client
            .from('books')
            .select(BOOK_LIST_COLUMNS)
            .eq('series_id', seriesId)
            .order('volume_number', { ascending: true, nullsFirst: false })
            .order('publication_date', { ascending: true, nullsFirst: false })
            .order('title')
            .limit(1000),
        ) ?? []
      return rows.map(toBook)
    },

    async book(id) {
      const r = unwrap<Record<string, unknown> | null>(
        await client
          .from('books')
          .select(
            `${BOOK_COLUMNS}, publisher:publishers(name), series:series(title, publisher:publishers(name)),
             book_authors(position, author:authors(name)), book_illustrators(position, illustrator:illustrators(name)), book_translators(position, translator:translators(name))`,
          )
          .eq('id', id)
          .maybeSingle(),
      )
      if (!r) return null
      const series = r.series as { title: string; publisher: Named } | null
      const detail: BookDetailRow = {
        ...toBook(r),
        series_title: series?.title ?? null,
        publisher_name: (r.publisher as Named)?.name ?? series?.publisher?.name ?? null,
        authors: credits(r.book_authors, 'author'),
        illustrators: credits(r.book_illustrators, 'illustrator'),
        translators: credits(r.book_translators, 'translator'),
      }
      return detail
    },

    async editionsOf(regularBookId) {
      const rows =
        unwrap<Record<string, unknown>[]>(
          await client.from('books').select(BOOK_LIST_COLUMNS).eq('regular_book_id', regularBookId).order('edition_type').order('title').limit(50),
        ) ?? []
      return rows.map(toBook)
    },

    async shelfStatuses(bookIds) {
      const out: Record<string, ShelfStatus> = {}
      if (!userId || !bookIds.length) return out
      // Ids go in the URL: ask in slices so a 300-volume series stays under the gateway's URL limit.
      for (let i = 0; i < bookIds.length; i += 150) {
        const rows =
          unwrap<{ book_id: string | null; status: ShelfStatus }[]>(
            await client.from('user_collections').select('book_id, status').in('book_id', bookIds.slice(i, i + 150)),
          ) ?? []
        for (const r of rows) if (r.book_id) out[r.book_id] = r.status
      }
      return out
    },

    async browseSeries(o: BrowseOptions) {
      const columns = 'id, title, original_title, series_type, completion_status, cover_url, publisher_id, publisher:publishers(name)'
      type SeriesRow = Omit<BrowseSeriesRow, 'publisher_name' | 'genre_hits'> & { publisher: Named }
      const shape = (s: SeriesRow, hits: number): BrowseSeriesRow => ({
        id: s.id,
        title: s.title,
        original_title: s.original_title,
        series_type: s.series_type,
        completion_status: s.completion_status,
        cover_url: s.cover_url,
        publisher_id: s.publisher_id,
        publisher_name: s.publisher?.name ?? null,
        genre_hits: hits,
      })

      if (!o.genreIds.length && o.before) {
        // Dates are on the view only. By id: any other order would always give the same end of the shelf.
        let q = client.from('series_overview').select('id, title, original_title, series_type, completion_status, cover_url, publisher_id, publisher_name').lt('latest_publication_date', o.before)
        if (o.itemType) q = q.eq('series_type', o.itemType)
        if (o.publisherId) q = q.eq('publisher_id', o.publisherId)
        const rows = unwrap<(SeriesRow & { publisher_name: string | null })[]>((await q.order('id').limit(o.limit)) as unknown as Result<(SeriesRow & { publisher_name: string | null })[]>) ?? []
        return rows.map((s) => ({ ...shape(s, 0), publisher_name: s.publisher_name }))
      }
      if (!o.genreIds.length) {
        let q = client.from('series').select(columns)
        if (o.itemType) q = q.eq('series_type', o.itemType)
        if (o.publisherId) q = q.eq('publisher_id', o.publisherId)
        const rows = unwrap<SeriesRow[]>((await q.order('created_at', { ascending: false }).limit(o.limit)) as unknown as Result<SeriesRow[]>) ?? []
        return rows.map((s) => shape(s, 0))
      }

      // One indexed read per genre through series_genres (search_series' genre browse can exceed the
      // public role's 3 s statement timeout); series carrying more of the asked genres rank first.
      const found = new Map<string, BrowseSeriesRow>()
      await Promise.all(
        o.genreIds.slice(0, 5).map(async (genreId) => {
          // A large genre has more series than one request returns: read it in pages, side by side.
          const pages = Math.max(1, Math.ceil(o.limit / PAGE))
          const lists = await Promise.all(
            Array.from({ length: pages }, async (_, page) => {
              let q = client.from('series_genres').select(`series:series!inner(${columns})`).eq('genre_id', genreId)
              if (o.itemType) q = q.eq('series.series_type', o.itemType)
              if (o.publisherId) q = q.eq('series.publisher_id', o.publisherId)
              const from = page * PAGE
              const paged = pages > 1 ? q.order('series_id').range(from, Math.min(o.limit, from + PAGE) - 1) : q.limit(o.limit)
              return unwrap<{ series: SeriesRow }[]>((await paged) as unknown as Result<{ series: SeriesRow }[]>) ?? []
            }),
          )
          for (const r of lists.flat()) {
            if (!r.series) continue
            const old = found.get(r.series.id)
            if (old) old.genre_hits++
            else found.set(r.series.id, shape(r.series, 1))
          }
        }),
      )
      return [...found.values()].sort((a, b) => b.genre_hits - a.genre_hits)
    },

    async recommendations(seedSeriesIds, limit) {
      const res = (await client.rpc('get_recommendations', { p_limit: limit, p_viewed_series: seedSeriesIds.length ? seedSeriesIds : null })) as Result<Record<string, unknown>[]>
      if (res.error?.code && MISSING.has(res.error.code)) return null
      return (unwrap(res) ?? []).map((r): RecommendationRow => ({ ...(r as unknown as RecommendationRow), regular_count: Number(r.regular_count ?? 0), score: Number(r.score ?? 0) }))
    },

    async newBooks(weekStart, seriesPerPublisher) {
      const res = (await client.rpc('get_new_books', { p_week_start: weekStart, p_series_per_publisher: seriesPerPublisher })) as Result<Record<string, unknown>[]>
      if (res.error?.code && MISSING.has(res.error.code)) return null
      return (unwrap(res) ?? []).map(
        (r): NewBooksRow => ({
          ...(r as unknown as NewBooksRow),
          publisher_book_count: Number(r.publisher_book_count ?? 0),
          publisher_series_count: Number(r.publisher_series_count ?? 0),
          book_count: Number(r.book_count ?? 0),
          regular_count: Number(r.regular_count ?? 0),
          special_count: Number(r.special_count ?? 0),
          volumes: Array.isArray(r.volumes) ? (r.volumes as unknown[]).map(Number).filter(Number.isFinite) : [],
          is_new_series: r.is_new_series === true,
        }),
      )
    },

    async collectionStats() {
      const s = unwrap<Record<string, unknown>>(await client.rpc('get_collection_stats')) ?? {}
      const stats: CollectionStatsRow = {
        owned_count: Number(s.owned_count ?? 0),
        want_count: Number(s.want_count ?? 0),
        series_collected: Number(s.series_collected ?? 0),
        series_completed: Number(s.series_completed ?? 0),
      }
      return stats
    },

    async myCollection(status, limit) {
      const rows =
        unwrap<Record<string, unknown>[]>(
          await client
            .from('my_collection')
            .select('status, created_at, item_kind, item_id, title, series_id, series_title, edition_type, volume_number, image_url, publisher_name')
            .eq('status', status)
            .order('created_at', { ascending: false })
            .limit(limit),
        ) ?? []
      return rows.map((r): CollectionEntryRow => ({ ...(r as unknown as CollectionEntryRow), volume_number: num(r.volume_number) }))
    },

    async shelfSeriesIds() {
      if (!userId) return { owned: [], want: [] }
      const rows = unwrap<{ series_id: string; status: string }[]>(await client.from('my_collection').select('series_id, status').order('created_at', { ascending: false }).limit(2000)) ?? []
      const of = (status: string) => [...new Set(rows.filter((r) => r.status === status && r.series_id).map((r) => r.series_id))]
      const owned = of('owned')
      return { owned, want: of('want').filter((id) => !owned.includes(id)) }
    },

    async seriesSignals(ids) {
      const slices: string[][] = []
      for (let i = 0; i < ids.length; i += ID_SLICE) slices.push(ids.slice(i, i + ID_SLICE))
      const parts = await Promise.all(
        slices.map(async (slice) => unwrap<Record<string, unknown>[]>(await client.from('series_overview').select(SIGNAL_COLUMNS).in('id', slice)) ?? []),
      )
      return parts.flat().map(
        (r): SeriesSignalRow => ({
          ...(r as unknown as SeriesSignalRow),
          genre_names: strings(r.genre_names),
          author_names: strings(r.author_names),
          regular_volume_count: Number(r.regular_volume_count ?? 0),
          special_volume_count: Number(r.special_volume_count ?? 0),
          merchandise_count: Number(r.merchandise_count ?? 0),
        }),
      )
    },

    async notableSeries() {
      // Two narrow reads instead of series_overview for the whole catalog: only the series id of every
      // special edition and of every merchandise item, counted here.
      const ids = (table: 'books' | 'merchandise', page: number) => {
        const q = client.from(table).select('series_id')
        // Only series_id and edition_type are touched, in series_id order: both are in books_series_order_idx
        // (and merchandise_series_idx), so Postgres answers from the index without reading the 75 MB of book
        // rows, which made this read time out whenever the table was not in memory. 'regular' is the first
        // value of the edition_type enum: "greater than regular" is every other edition.
        return (table === 'books' ? q.gt('edition_type', 'regular') : q).order('series_id').range(page * PAGE, (page + 1) * PAGE - 1)
      }
      const [merch, ...specials] = await Promise.all([
        ids('merchandise', 0),
        ...Array.from({ length: SPECIAL_PAGES }, (_, page) => ids('books', page)),
      ])
      const out = new Map<string, NotableSeries>()
      const count = (rows: { series_id: string | null }[] | null, key: keyof NotableSeries) => {
        for (const r of rows ?? []) {
          if (!r.series_id) continue
          const n = out.get(r.series_id) ?? { specials: 0, merch: 0 }
          n[key]++
          out.set(r.series_id, n)
        }
      }
      count(unwrap<{ series_id: string | null }[]>(merch), 'merch')
      for (const page of specials) count(unwrap<{ series_id: string | null }[]>(page), 'specials')
      return out
    },

    async seriesPopularity(ids) {
      const out = new Map<string, number>()
      const read = async (slice: string[]): Promise<boolean> => {
        const res = (await client.rpc('series_popularity', { p_series_ids: slice })) as Result<{ series_id: string; readers: number }[]>
        if (res.error?.code && MISSING.has(res.error.code)) return false
        for (const r of unwrap(res) ?? []) out.set(r.series_id, Number(r.readers ?? 0))
        return true
      }
      const slices: string[][] = []
      for (let i = 0; i < ids.length; i += POPULARITY_SLICE) slices.push(ids.slice(i, i + POPULARITY_SLICE))
      // The first call tells whether the function exists; only then are the rest worth sending.
      if (!slices.length || !(await read(slices[0]))) return slices.length ? null : out
      const rest = await Promise.all(slices.slice(1).map(read))
      return rest.every(Boolean) ? out : null
    },

    async feedbackAdjustments(ids) {
      const out = new Map<string, number>()
      const read = async (slice: string[]): Promise<boolean> => {
        const res = (await client.rpc('chat_feedback_adjustments', { p_series_ids: slice })) as Result<{ series_id: string; adjustment: number }[]>
        if (res.error?.code && MISSING.has(res.error.code)) return false
        for (const r of unwrap(res) ?? []) out.set(r.series_id, Math.max(-5, Math.min(5, Number(r.adjustment) || 0)))
        return true
      }
      const slices: string[][] = []
      for (let i = 0; i < ids.length; i += POPULARITY_SLICE) slices.push(ids.slice(i, i + POPULARITY_SLICE))
      // As in seriesPopularity: the first call tells whether the function exists.
      if (!slices.length || !(await read(slices[0]))) return slices.length ? null : out
      const rest = await Promise.all(slices.slice(1).map(read))
      return rest.every(Boolean) ? out : null
    },

    async authorReach(names) {
      const out = new Map<string, number>()
      if (!names.length) return out
      type Row = { name: string; book_authors: { book: { series_id: string | null } | null }[] | null }
      const rows =
        unwrap<Row[]>(
          (await client
            .from('authors')
            .select('name, book_authors(book:books(series_id))')
            .in('name', names)
            .limit(80, { referencedTable: 'book_authors' })) as unknown as Result<Row[]>,
        ) ?? []
      for (const r of rows) {
        const series = new Set((r.book_authors ?? []).map((x) => x.book?.series_id).filter(Boolean))
        out.set(r.name, Math.max(out.get(r.name) ?? 0, series.size))
      }
      return out
    },
  }
}
