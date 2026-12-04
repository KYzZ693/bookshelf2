import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { unwrap } from '@/lib/utils'
import type { RecommendationReason, RecommendationRow, RecommendationSource } from '@/api/recommendations'
import { PersonalRow } from '@/components/search/RecommendedRow'

/**
 * DEV ONLY (reached through ?rec-preview=1; the production build drops it). Shows the personal
 * "Recommended for you" row with sample data built from real catalog series, so the look can be judged
 * before get_recommendations exists in the database. Nothing here is a real recommendation.
 */
interface SeriesRow {
  id: string
  title: string
  original_title: string | null
  series_type: string | null
  cover_url: string
  publisher: { name: string } | null
}

const PLAN: [RecommendationReason, RecommendationSource | null, number | null][] = [
  ['next_volume', 'owned', null],
  ['author', 'owned', null],
  ['new_volume', 'owned', -12],
  ['genre', 'owned', null],
  ['missing_volume', 'owned', null],
  ['illustrator', 'want', null],
  ['upcoming_volume', 'owned', 18],
  ['genre', 'want', null],
  ['start_series', 'merch', null],
  ['genre', 'viewed', null],
  ['author', 'viewed', null],
  ['genre', null, null],
]

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString('en-CA')

async function loadPreview(): Promise<RecommendationRow[]> {
  const series = unwrap(
    await supabase
      .from('series')
      .select('id, title, original_title, series_type, cover_url, publisher:publishers(name)')
      .not('cover_url', 'is', null)
      .order('created_at', { ascending: false })
      .limit(PLAN.length + 4),
  ) as unknown as SeriesRow[]
  const ids = series.map((s) => s.id)
  const books = unwrap(
    await supabase.from('books').select('id, series_id, volume_number').in('series_id', ids).eq('edition_type', 'regular').order('volume_number'),
  ) as { id: string; series_id: string; volume_number: number | null }[]
  const people = unwrap(await supabase.from('authors').select('name').limit(6)) as { name: string }[]
  const genres = unwrap(await supabase.from('genres').select('name').limit(6)) as { name: string }[]

  return PLAN.map(([reason, source, offset], i): RecommendationRow => {
    const s = series[i]
    const seed = series[(i + 5) % series.length]
    const vols = books.filter((b) => b.series_id === s.id)
    const target = vols[Math.min(vols.length - 1, 2)] ?? null
    const discovery = reason === 'author' || reason === 'illustrator' || reason === 'genre'
    const label = reason === 'genre' ? (genres[i % Math.max(genres.length, 1)]?.name ?? 'Fantasy') : (people[i % Math.max(people.length, 1)]?.name ?? 'Author')
    return {
      series_id: s.id,
      title: s.title,
      original_title: s.original_title,
      series_type: s.series_type,
      publisher_id: null,
      publisher_name: s.publisher?.name ?? null,
      cover_url: s.cover_url,
      regular_count: vols.length,
      target_book_id: discovery ? (vols[0]?.id ?? null) : (target?.id ?? null),
      target_volume: discovery ? (vols[0]?.volume_number ?? 1) : (target?.volume_number ?? 3),
      target_date: offset === null ? null : day(offset),
      reason,
      reason_label: discovery ? label : null,
      reason_series_id: discovery && source ? seed.id : null,
      reason_series_title: discovery && source ? seed.title : null,
      reason_source: source,
      score: 0,
      personalized: true,
    }
  })
}

export default function RecommendedPreview() {
  const { data } = useQuery({ queryKey: ['dev', 'rec-preview'], queryFn: loadPreview, staleTime: Infinity })
  if (!data) return null
  return (
    <PersonalRow rows={data} subtitle="Based on your shelf" notice="Preview with sample data (dev only). The real row needs the get_recommendations migration." />
  )
}
