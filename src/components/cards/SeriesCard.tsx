import { memo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { prefetchSeries } from '@/api/catalog'
import { preloadSeriesPage } from '@/lib/preload'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { useViewportWarm } from '@/hooks/useViewportWarm'
import { rememberSeries } from '@/lib/seeds'
import { Check } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { Highlight } from '@/components/search/Highlight'
import { CATEGORY_DOT, CATEGORY_LABEL, STATUS_LABEL } from '@/lib/labels'
import { cn, pluralize } from '@/lib/utils'
import type { BookFormat, CompletionStatus } from '@/types/db'

export interface SeriesCardData {
  id: string
  title: string
  cover_url: string | null
  series_type: BookFormat
  completion_status: CompletionStatus
  genre_names?: string[] | null
  regular_volume_count?: number
  special_volume_count?: number
  publisher_name?: string | null
  author_names?: string[] | null
  original_title?: string | null
}

/**
 * Series card: the cover leads, the text underneath is everything a collector scans for —
 * title, who made it, how many volumes, whether it is finished. No hover-only information,
 * so touch screens see exactly what a mouse sees.
 */
export const SeriesCard = memo(function SeriesCard({
  series: s,
  className,
  query,
  eager,
  showType = false,
}: {
  series: SeriesCardData
  className?: string
  query?: string
  eager?: boolean
  /** Mixed lists (search) name the type; a shelf of one genre does not need to. */
  showType?: boolean
}) {
  const queryClient = useQueryClient()
  // Resting on a card (or focusing it) starts loading its page (code and data), so the click feels instant.
  // What this card knows about the series is handed to its page, which paints it in the first frame.
  const remember = () =>
    rememberSeries({
      id: s.id,
      title: s.title,
      cover_url: s.cover_url,
      series_type: s.series_type,
      regular_volume_count: s.regular_volume_count,
      special_volume_count: s.special_volume_count,
      publisher_name: s.publisher_name,
      author_names: s.author_names ?? undefined,
      original_title: s.original_title,
    })
  const warm = useHoverIntent(() => {
    remember()
    preloadSeriesPage()
    void prefetchSeries(queryClient, s.id)
  })
  // Touch screens: a card that stays in view for ~300 ms is warmed too (idle, at most 6 at a time).
  const viewRef = useViewportWarm<HTMLAnchorElement>(() => {
    remember()
    return prefetchSeries(queryClient, s.id)
  })
  const volumes = s.regular_volume_count ?? null
  const author = s.author_names?.[0] ?? s.publisher_name ?? null
  const finished = s.completion_status === 'completed'
  const otherStatus = s.completion_status === 'hiatus' || s.completion_status === 'cancelled'

  return (
    <Link
      to={`/series/${s.id}`}
      ref={viewRef}
      {...warm}
      onClick={remember}
      className={cn('group block w-full rounded-lg focus-visible:outline-offset-4', className)}
      aria-label={`${s.title} — ${CATEGORY_LABEL[s.series_type]} series`}
    >
      <div className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
        <CoverImage
          src={s.cover_url}
          title={s.title}
          subtitle={author}
          category={s.series_type}
          eager={eager}
          className="transition-shadow duration-200 group-hover:shadow-lift"
        />
      </div>
      <div className="mt-2.5 space-y-0.5">
        <h3 className="line-clamp-2 text-[13px] leading-[1.5] font-semibold text-ink group-hover:text-accent">
          {query ? <Highlight text={s.title} query={query} /> : s.title}
        </h3>
        {author && <p className="truncate text-xs leading-[1.5] text-muted">{author}</p>}
        <p className="flex items-center gap-1.5 text-xs leading-[1.5] text-muted tabular-nums">
          {showType && <span className={cn('size-1.5 shrink-0 rounded-full', CATEGORY_DOT[s.series_type])} aria-hidden />}
          <span className="truncate">
            {showType && `${CATEGORY_LABEL[s.series_type]}${volumes ? ' · ' : ''}`}
            {volumes ? pluralize(volumes, 'vol') : ''}
          </span>
          {finished && (
            <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-accent">
              <Check className="size-3" aria-hidden />
              {STATUS_LABEL.completed}
            </span>
          )}
          {otherStatus && <span className="shrink-0 font-medium text-want">{STATUS_LABEL[s.completion_status]}</span>}
        </p>
      </div>
    </Link>
  )
})
