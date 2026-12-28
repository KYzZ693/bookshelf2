import { memo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Check } from 'lucide-react'
import { prefetchSeries } from '@/api/catalog'
import type { SeriesHit } from '@/api/search'
import { CoverImage } from '@/components/CoverImage'
import { Highlight } from '@/components/search/Highlight'
import { MatchedName } from '@/components/search/MatchedName'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { preloadSeriesPage } from '@/lib/preload'
import { cn, formatVolume } from '@/lib/utils'
import './searchShelf.css'
import { STATUS_LABEL } from '@/lib/labels'
import type { BookFormat, ItemCategory } from '@/types/db'

const FORMATS: readonly string[] = ['light_novel', 'manga', 'novel', 'artbook', 'other']

/**
 * One series in the search results: its cover, how many volumes matched, and (when the query names
 * a volume, "witch watch 3") a separate shortcut straight to that volume.
 * Modelled on SeriesCard; the shortcut is a sibling of the card link, never nested inside it.
 */
export const SeriesResultCard = memo(function SeriesResultCard({
  hit,
  query,
  browsing,
}: {
  hit: SeriesHit
  query: string
  /** No query and no filters: the count is the series' volumes in the catalog, not matches. */
  browsing: boolean
}) {
  const queryClient = useQueryClient()
  // Resting on or focusing the card starts loading the series page (code and data), so the click feels instant.
  // The short hover intent keeps a sweep of the mouse across the results from loading every series on the way.
  const warm = useHoverIntent(() => {
    preloadSeriesPage()
    prefetchSeries(queryClient, hit.series_id)
  })
  const category: ItemCategory = hit.cover_is_special ? 'special_edition' : FORMATS.includes(hit.series_type ?? '') ? (hit.series_type as BookFormat) : 'other'
  const n = hit.match_count
  const count = `${n.toLocaleString()} ${browsing ? '' : 'matching '}volume${n === 1 ? '' : 's'}`
  const finished = hit.completion_status === 'completed'
  const volume = hit.best_is_volume_hit && hit.best_edition_type === 'regular' ? formatVolume(hit.best_volume) : null

  return (
    <div className="group relative w-full">
      <Link
        to={`/series/${hit.series_id}`}
        {...warm}
        className="block rounded-lg focus-visible:outline-offset-4"
        aria-label={`${hit.title}, series, ${count}`}
      >
        <div className="cover-plank">
          <div className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
            <CoverImage
              src={hit.cover_url}
              title={hit.title}
              category={category}
              aspect={hit.cover_is_special ? 'aspect-square' : 'aspect-[2/3]'}
              fit={hit.cover_is_special ? 'contain' : 'cover'}
              className="transition-shadow duration-200 group-hover:shadow-lift"
            />
          </div>
        </div>
        <div className="mt-3.5 space-y-0.5">
          <h3 className="line-clamp-2 text-[13px] leading-[1.5] font-semibold text-ink group-hover:text-accent">
            {query ? <Highlight text={hit.title} query={query} /> : hit.title}
          </h3>
          {query && <MatchedName seriesId={hit.series_id} title={hit.title} originalTitle={hit.original_title} query={query} />}
          <p className="text-xs leading-[1.5] font-medium text-ink tabular-nums">{count}</p>
          {(hit.publisher_name || finished) && (
            <p className="flex items-center gap-1.5 text-xs leading-[1.5] text-muted">
              {hit.publisher_name && <span className="truncate">{hit.publisher_name}</span>}
              {finished && (
                <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-accent">
                  <Check className="size-3" aria-hidden />
                  {STATUS_LABEL.completed}
                </span>
              )}
            </p>
          )}
        </div>
      </Link>
      {volume && (
        // The obi band sits over the cover but is a sibling of the card link (never nested), so it is
        // its own tab stop after the card.
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 top-0 transition-transform duration-200 ease-out group-hover:-translate-y-0.5',
            hit.cover_is_special ? 'aspect-square' : 'aspect-[2/3]',
          )}
        >
          <Link
            to={`/book/${hit.best_book_id}`}
            className="obi focus-visible:outline-offset-2"
          >
            Go to vol. {volume}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </div>
      )}
    </div>
  )
})
