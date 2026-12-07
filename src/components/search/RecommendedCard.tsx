import { memo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import { prefetchSeries } from '@/api/catalog'
import type { RecommendationRow } from '@/api/recommendations'
import { CoverImage } from '@/components/CoverImage'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { useViewportWarm } from '@/hooks/useViewportWarm'
import { rememberSeries } from '@/lib/seeds'
import { preloadSeriesPage } from '@/lib/preload'
import { cn, formatDate, formatVolume } from '@/lib/utils'
import type { BookFormat, ItemCategory } from '@/types/db'

const FORMATS: readonly string[] = ['light_novel', 'manga', 'novel', 'artbook', 'other']
const GO_TO_VOLUME = new Set(['next_volume', 'start_series', 'missing_volume', 'new_volume', 'upcoming_volume', 'new_release'])
const CONTINUATION = new Set(['next_volume', 'start_series', 'missing_volume', 'new_volume', 'upcoming_volume'])

/** "3 Dec", with the year added when it is not this year. */
export function shortDate(date: string | null | undefined): string | null {
  if (!date) return null
  const year = Number(date.slice(0, 4))
  return formatDate(date, year === new Date().getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
}

/** "Vol. 7 · 3 Dec": the visible line of a release card (parts that are unknown drop out). */
export function releaseLine(row: Pick<RecommendationRow, 'target_volume' | 'target_date'>): string {
  const v = formatVolume(row.target_volume)
  return [v ? `Vol. ${v}` : null, shortDate(row.target_date)].filter(Boolean).join(' · ')
}

/** The one reason line of a personal recommendation. */
export function reasonText(row: RecommendationRow): string {
  const v = formatVolume(row.target_volume)
  const date = shortDate(row.target_date)
  const label = row.reason_label ?? ''
  const seed = row.reason_series_title ?? ''
  switch (row.reason) {
    case 'next_volume':
      return v ? `Next for you: vol. ${v}` : 'Next for you'
    case 'start_series':
      return v ? `Start with vol. ${v}` : 'Start this series'
    case 'missing_volume':
      return v ? `You're missing vol. ${v}` : "You're missing a volume"
    case 'new_volume': {
      const parts = [v ? `vol. ${v}` : null, date].filter(Boolean)
      return parts.length ? `New: ${parts.join(' · ')}` : 'New volume'
    }
    case 'upcoming_volume':
      return [v ? `Vol. ${v}` : 'Next volume', date ? `out ${date}` : null].filter(Boolean).join(' ')
    case 'author':
      return `By ${label}`
    case 'illustrator':
      return `Art by ${label}`
    case 'genre':
      switch (row.reason_source) {
        case 'owned':
          return `Because you own ${seed}`
        case 'want':
          return `Because you want ${seed}`
        case 'merch':
          return `Because you have ${seed} merch`
        case 'viewed':
          return `Because you viewed ${seed}`
        default:
          return `More ${label}`
      }
    case 'new_release':
      return date ? `New release · ${date}` : 'New release'
  }
}

/**
 * A series card with its title under the cover and one line of context (a reason, or "Vol. 7 · 3 Dec").
 * Modelled on SeriesResultCard; the "Go to vol." shortcut is a sibling of the card link, never nested in it.
 * Text blocks have fixed heights, so a row never shifts. Reusable wherever a release or recommendation is
 * listed (pass `line` and `accent`).
 */
export const RecommendedCard = memo(function RecommendedCard({
  row,
  line,
  accent = false,
  eager,
  reserveLink,
}: {
  row: Pick<RecommendationRow, 'series_id' | 'title' | 'original_title' | 'series_type' | 'cover_url' | 'target_book_id' | 'target_volume' | 'reason'>
  line: string
  /** Continuations read in the accent colour, everything else muted. */
  accent?: boolean
  eager?: boolean
  /** Some card of the row has a "Go to vol." link: keep its height so the cards stay aligned. */
  reserveLink?: boolean
}) {
  const queryClient = useQueryClient()
  const remember = () =>
    rememberSeries({
      id: row.series_id,
      title: row.title,
      cover_url: row.cover_url ?? undefined,
      original_title: row.original_title,
      series_type: (FORMATS.includes(row.series_type ?? '') ? row.series_type : 'other') as BookFormat,
    })
  const warm = useHoverIntent(() => {
    remember()
    preloadSeriesPage()
    void prefetchSeries(queryClient, row.series_id)
  })
  const viewRef = useViewportWarm<HTMLAnchorElement>(() => {
    remember()
    return prefetchSeries(queryClient, row.series_id)
  })
  const category: ItemCategory = FORMATS.includes(row.series_type ?? '') ? (row.series_type as BookFormat) : 'other'
  const volume = hasGoToVolume(row) ? formatVolume(row.target_volume) : null

  return (
    <div className="group relative w-full">
      <Link
        to={`/series/${row.series_id}`}
        ref={viewRef}
        {...warm}
        onClick={remember}
        className="block rounded-lg focus-visible:outline-offset-4"
        aria-label={line ? `${row.title}. ${line}` : row.title}
      >
        <div className="transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
          <CoverImage
            src={row.cover_url}
            title={row.title}
            category={category}
            aspect="aspect-[2/3]"
            eager={eager}
            className="transition-shadow duration-200 group-hover:shadow-lift"
          />
        </div>
        <div className="mt-2.5 space-y-0.5">
          <h3 className="line-clamp-2 min-h-[39px] text-[13px] leading-[1.5] font-semibold text-ink group-hover:text-accent">{row.title}</h3>
          <p className={cn('line-clamp-2 min-h-[36px] text-xs leading-[1.5]', accent ? 'font-medium text-accent' : 'text-muted')}>{line}</p>
        </div>
      </Link>
      {volume ? (
        <Link
          to={`/book/${row.target_book_id}`}
          aria-label={`Go to volume ${volume} of ${row.title}`}
          className="mt-1 -mb-1 inline-flex min-h-11 items-center gap-1 rounded-md pr-2 text-xs font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-offset-2"
        >
          Go to vol. {volume}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : (
        reserveLink && <div className="mt-1 -mb-1 min-h-11" aria-hidden />
      )}
    </div>
  )
})

export const isContinuation = (reason: string) => CONTINUATION.has(reason)
export function hasGoToVolume(row: Pick<RecommendationRow, 'reason' | 'target_book_id' | 'target_volume'>): boolean {
  return GO_TO_VOLUME.has(row.reason) && !!row.target_book_id && formatVolume(row.target_volume) !== null
}
