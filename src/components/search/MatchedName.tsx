import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { MIN_QUERY_LENGTH, nameMatches, searchNorm, splitVolumeQuery } from '@/lib/searchText'

/**
 * `Matches “<name>”` on a search result that was found only through a hidden search name
 * (series_search_names: a Thai, English or Japanese name that is not the series' title). It explains why a
 * Thai-titled series shows up for an English query. This is the only place a hidden name is shown, and it
 * is never a title. Everything for it lives in this file: delete the file and its two uses
 * (SeriesResultCard, QuickSearch) to remove the line.
 */

/** False once the database says the table is not there (the migration is not applied yet). */
let hasNamesTable = true

// Cards ask one by one; the ids asked for in the same moment go to the database as one request.
let pending = new Map<string, ((names: string[]) => void)[]>()
let timer: number | undefined

async function flush() {
  const batch = pending
  pending = new Map()
  timer = undefined
  const bySeries = new Map<string, string[]>()
  if (hasNamesTable) {
    const { data, error } = await supabase.from('series_search_names').select('series_id, name').in('series_id', [...batch.keys()])
    // Missing table (PGRST205 / 42P01) or any other failure: the line is optional, results stay as they are.
    if (error && (error.code === 'PGRST205' || error.code === '42P01')) hasNamesTable = false
    for (const r of (data ?? []) as { series_id: string; name: string }[]) {
      const list = bySeries.get(r.series_id)
      if (list) list.push(r.name)
      else bySeries.set(r.series_id, [r.name])
    }
  }
  for (const [id, resolvers] of batch) for (const resolve of resolvers) resolve(bySeries.get(id) ?? [])
}

function loadNames(seriesId: string): Promise<string[]> {
  if (!hasNamesTable) return Promise.resolve([])
  return new Promise((resolve) => {
    const waiting = pending.get(seriesId)
    if (waiting) waiting.push(resolve)
    else pending.set(seriesId, [resolve])
    timer ??= window.setTimeout(flush, 20)
  })
}

export function MatchedName({
  seriesId,
  title,
  originalTitle,
  query,
  className,
}: {
  seriesId: string
  title: string
  originalTitle?: string | null
  query: string
  className?: string
}) {
  const needle = searchNorm(splitVolumeQuery(query).core)
  // The title (or original title) already explains the match: nothing to ask, nothing to show.
  const explained = needle.length < MIN_QUERY_LENGTH || searchNorm(title).includes(needle) || (!!originalTitle && searchNorm(originalTitle).includes(needle))
  const { data } = useQuery({
    queryKey: ['catalog', 'search-names', seriesId],
    enabled: !explained && hasNamesTable,
    staleTime: 60 * 60_000,
    retry: false,
    meta: { progress: false },
    queryFn: () => loadNames(seriesId),
  })
  if (explained || !data) return null
  const name = data.find((n) => nameMatches(n, needle))
  if (!name) return null
  return <span className={className ?? 'line-clamp-1 block text-xs leading-[1.5] text-muted'}>Matches “{name}”</span>
}
