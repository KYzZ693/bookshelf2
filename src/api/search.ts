import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { unwrap } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import type { CollectionStatus, CompletionStatus, ItemCategory, SearchRow } from '@/types/db'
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

/**
 * Volumes first: search_books never returns series (see migration 20261203000300).
 * Until that migration is applied the database answers PGRST202 ("function not found"); then we
 * fall back to the older search_catalog and drop its series rows, so search keeps working.
 */
let hasSearchBooks = true

async function runSearch(p: SearchParamsState, limit: number, signal?: AbortSignal): Promise<SearchRow[]> {
  const args = {
    p_query: p.q.trim(),
    p_publisher_ids: nullIfEmpty(p.publishers),
    p_item_types: nullIfEmpty(p.types),
    p_genre_ids: nullIfEmpty(p.genres),
    p_statuses: nullIfEmpty(p.status),
    p_collection: nullIfEmpty(p.collection),
    p_author_ids: nullIfEmpty(p.authors),
    p_illustrator_ids: nullIfEmpty(p.illustrators),
    p_translator_ids: nullIfEmpty(p.translators),
    p_limit: limit,
  }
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

export interface GroupedResults {
  books: SearchRow[]
  merchandise: SearchRow[]
  people: SearchRow[]
  publishers: SearchRow[]
  totals: { books: number; merchandise: number; people: number; publishers: number }
}

export function groupResults(rows: SearchRow[]): GroupedResults {
  const g: GroupedResults = {
    books: [],
    merchandise: [],
    people: [],
    publishers: [],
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
      default:
        g.people.push(r)
    }
  }
  g.people.sort((a, b) => b.score - a.score)
  g.totals.people = g.people.length
  return g
}

export function useCatalogSearch(params: SearchParamsState, limit: number) {
  const { user } = useAuth()
  return useQuery({
    queryKey: qk.search(params, limit, user?.id),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    queryFn: async ({ signal }) => groupResults(await runSearch(params, limit, signal)),
  })
}

/** Small, fast query used by the navbar's instant-results dropdown. */
export function useQuickSearch(q: string) {
  const term = q.trim()
  return useQuery({
    queryKey: qk.quickSearch(term),
    enabled: term.length >= MIN_QUERY_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    meta: { progress: false },
    queryFn: async ({ signal }) => groupResults(await runSearch({ ...EMPTY_SEARCH, q: term }, 6, signal)),
  })
}
