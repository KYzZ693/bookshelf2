import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { unwrap } from '@/lib/utils'
import type { Merchandise, MerchType } from '@/types/db'
import { MERCH_COLUMNS } from './catalog'

export const MERCH_PAGE_SIZE = 40
/** Rows per request when reading the whole table: PostgREST's max-rows. */
const FACET_PAGE = 1000

export type MerchSort = 'newest' | 'name' | 'price_asc' | 'price_desc' | 'series'

export interface MerchFilters {
  q: string
  types: MerchType[]
  series: string | null
  sort: MerchSort
}

export type MerchListItem = Merchandise & {
  series: { id: string; title: string } | null
  publisher: { id: string; name: string } | null
}

interface MerchFacets {
  total: number
  types: Map<MerchType, number>
  series: { id: string; title: string; count: number }[]
}

/** get_merch_facets (migration 20261206000100) is missing until applied: PGRST202 sends the session to the paged read, once. */
let hasMerchFacetsRpc = true

async function readFacetsRpc(): Promise<MerchFacets | null> {
  if (!hasMerchFacetsRpc) return null
  const { data, error } = await supabase.rpc('get_merch_facets')
  if (error) {
    if (error.code !== 'PGRST202') throw error
    hasMerchFacetsRpc = false
    return null
  }
  const f = data as { total: number; types: Record<string, number>; series: MerchFacets['series'] }
  return { total: Number(f.total), types: new Map(Object.entries(f.types) as [MerchType, number][]), series: f.series }
}

/** Fallback: PostgREST answers at most 1,000 rows per request (a bigger .limit() is silently cut), so read every page in a stable order. */
async function readFacetsPaged(): Promise<MerchFacets> {
  const rows: { merch_type: MerchType; series: { id: string; title: string } | null }[] = []
  for (let from = 0; ; from += FACET_PAGE) {
    const page = unwrap(
      await supabase.from('merchandise').select('merch_type, series:series(id, title)').order('id').range(from, from + FACET_PAGE - 1),
    ) as unknown as typeof rows
    rows.push(...page)
    if (page.length < FACET_PAGE) break
  }
  const types = new Map<MerchType, number>()
  const series = new Map<string, { id: string; title: string; count: number }>()
  for (const r of rows) {
    types.set(r.merch_type, (types.get(r.merch_type) ?? 0) + 1)
    if (r.series) {
      const s = series.get(r.series.id) ?? { ...r.series, count: 0 }
      s.count++
      series.set(r.series.id, s)
    }
  }
  return {
    total: rows.length,
    types,
    series: [...series.values()].sort((a, b) => a.title.localeCompare(b.title, 'th')),
  }
}

/** Type counts and the series filter for every merchandise item. */
export function useMerchFacets() {
  return useQuery({
    queryKey: ['catalog', 'merch', 'facets'],
    staleTime: 5 * 60_000,
    queryFn: async () => (await readFacetsRpc()) ?? readFacetsPaged(),
  })
}

export function useMerchCatalog(f: MerchFilters) {
  return useInfiniteQuery({
    queryKey: ['catalog', 'merch', 'list', f],
    initialPageParam: 0,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    meta: { progress: true },
    queryFn: async ({ pageParam }) => {
      let q = supabase
        .from('merchandise')
        .select(`${MERCH_COLUMNS}, series:series(id, title), publisher:publishers(id, name)`, { count: 'exact' })
      if (f.types.length) q = q.in('merch_type', f.types)
      if (f.series) q = q.eq('series_id', f.series)
      const term = f.q.trim()
      if (term) q = q.ilike('title', `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)
      switch (f.sort) {
        case 'name':
          q = q.order('title')
          break
        case 'price_asc':
          q = q.order('price', { ascending: true, nullsFirst: false })
          break
        case 'price_desc':
          q = q.order('price', { ascending: false, nullsFirst: false })
          break
        case 'series':
          q = q.order('series_id').order('merch_type').order('title')
          break
        default:
          q = q.order('created_at', { ascending: false }).order('title')
      }
      const from = pageParam * MERCH_PAGE_SIZE
      const { data, error, count } = await q.range(from, from + MERCH_PAGE_SIZE - 1)
      if (error) throw error
      return { rows: (data ?? []) as unknown as MerchListItem[], count: count ?? 0, page: pageParam }
    },
    getNextPageParam: (last) => ((last.page + 1) * MERCH_PAGE_SIZE < last.count ? last.page + 1 : undefined),
  })
}
