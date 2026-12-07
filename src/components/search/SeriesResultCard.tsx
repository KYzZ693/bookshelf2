import { memo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Check } from 'lucide-react'
import { prefetchSeries } from '@/api/catalog'
import type { SeriesHit } from '@/api/search'
import { CoverImage } from '@/components/CoverImage'
import { Highlight } from '@/components/search/Highlight'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { useViewportWarm } from '@/hooks/useViewportWarm'
import { rememberSeries } from '@/lib/seeds'
import { preloadSeriesPage } from '@/lib/preload'
import { formatVolume } from '@/lib/utils'
import { STATUS_LABEL } from '@/lib/labels'
import type { BookFormat, ItemCategory } from '@/types/db'

/** The search grid is 2 columns on a phone up to 6 on a wide screen (see SearchPage's Grid): the cover's real width. */
const GRID_SIZES =
  '(min-width: 1280px) calc((min(100vw, 1400px) - 144px) / 6), (min-width: 1024px) calc((100vw - 128px) / 5), (min-width: 768px) calc((100vw - 96px) / 4), (min-width: 640px) calc((100vw - 80px) / 3), calc((100vw - 44px) / 2)'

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
  eager,
}: {
  /** The first row of a page: loaded at once, not lazily. */
  eager?: boolean
  hit: SeriesHit
  query: string
  /** No query and no filters: the count is the series' volumes in the catalog, not matches. */
  browsing: boolean
}) {
  const queryClient = useQueryClient()
  // Resting on or focusing the card starts loading the series page (code and data), so the click feels instant.
  // The short hover intent keeps a sweep of the mouse across the results from loading every series on the way.
  const remember = () =>
    rememberSeries({
      id: hit.series_id,
      title: hit.title,
      // no cover: the hit's cover is the best-matching volume's, not the series' own
      original_title: hit.original_title,
      series_type: (FORMATS.includes(hit.series_type ?? '') ? hit.series_type : 'other') as BookFormat,
      publisher_name: hit.publisher_name,
    })
  const warm = useHoverIntent(() => {
    remember()
    preloadSeriesPage()
    void prefetchSeries(queryClient, hit.series_id)
  })
  const viewRef = useViewportWarm<HTMLAnchorElement>(() => {
    remember()
    return prefetchSeries(queryClient, hit.series_id)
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
        ref={viewRef}
        {...warm}
        onClick={remember}
        className="block rounded-lg focus-visible:outline-offset-4"
        aria-label={`${hit.title}, series, ${count}`}
      >
        <div className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
          <CoverImage
            src={hit.cover_url}
            title={hit.title}
            category={category}
            eager={eager}
            sizes={GRID_SIZES}
            aspect={hit.cover_is_special ? 'aspect-square' : 'aspect-[2/3]'}
            fit={hit.cover_is_special ? 'contain' : 'cover'}
            className="transition-shadow duration-200 group-hover:shadow-lift"
          />
        </div>
        <div className="mt-2.5 space-y-0.5">
          <h3 className="line-clamp-2 text-[13px] leading-[1.5] font-semibold text-ink group-hover:text-accent">
            {query ? <Highlight text={hit.title} query={query} /> : hit.title}
          </h3>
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
        <Link
          to={`/book/${hit.best_book_id}`}
          className="mt-1 -mb-1 inline-flex min-h-11 items-center gap-1 rounded-md pr-2 text-xs font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-offset-2"
        >
          Go to vol. {volume}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  )
})
