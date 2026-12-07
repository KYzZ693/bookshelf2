import { memo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { prefetchBook, prefetchSeries } from '@/api/catalog'
import { CoverImage } from '@/components/CoverImage'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { preloadBookPage, preloadSeriesPage } from '@/lib/preload'
import { rememberSeries } from '@/lib/seeds'
import type { BookFormat } from '@/types/db'
import { releaseLabel, type ReleaseItem } from '@/lib/releases'
import { cn } from '@/lib/utils'

const SM_SIZES = '(min-width: 640px) 84px, 72px'

/**
 * One new release: cover, the title under it, the volume (and date) on its own line. Shared by the weekly pop-up
 * (`sm`), the /new page, the home row and the search page (`md`). A card with one new book opens that book,
 * otherwise the series. The cover box is fixed (2:3), so nothing shifts while images load.
 */
export const ReleaseCard = memo(function ReleaseCard({
  item,
  size,
  eager,
  sizes,
  onNavigate,
}: {
  item: ReleaseItem
  size: 'sm' | 'md'
  eager?: boolean
  /** Overrides the cover's `sizes` (the grid's column widths). */
  sizes?: string
  onNavigate?: () => void
}) {
  const queryClient = useQueryClient()
  // Resting on a card (or focusing it) starts loading its page (code and data), so the click feels instant.
  const warm = useHoverIntent(() => {
    if (item.bookId) {
      preloadBookPage()
      void prefetchBook(queryClient, item.bookId)
    } else {
      preloadSeriesPage()
      rememberSeries({ id: item.seriesId, title: item.title, cover_url: item.coverUrl, series_type: item.category as BookFormat })
      void prefetchSeries(queryClient, item.seriesId)
    }
  })
  const small = size === 'sm'
  const label = releaseLabel(item)
  const meta = item.dateText ? `${item.volumeText} · ${item.dateText}` : item.volumeText

  return (
    <Link
      to={item.href}
      onClick={onNavigate}
      aria-label={label}
      title={label}
      {...warm}
      className={cn('group block w-full rounded-lg', small ? 'focus-visible:outline-offset-2' : 'focus-visible:outline-offset-4')}
    >
      <div className="relative transition-transform duration-200 ease-out [@media(hover:hover)]:group-hover:-translate-y-0.5">
        <CoverImage
          src={item.coverUrl}
          title={item.title}
          category={item.category}
          eager={eager}
          sizes={small ? SM_SIZES : sizes}
          rounded={small ? 'rounded-md' : 'rounded-lg'}
          className="transition-shadow duration-200 [@media(hover:hover)]:group-hover:shadow-lift"
        />
        {item.newSeries && (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute top-1.5 left-1.5 rounded bg-accent font-semibold whitespace-nowrap text-accent-ink shadow-sm',
              small ? 'px-1 py-px text-[9px] leading-[1.4]' : 'px-1.5 py-0.5 text-[10px] leading-[1.4]',
            )}
          >
            New series
          </span>
        )}
      </div>
      <div className={cn('space-y-0.5', small ? 'mt-1.5' : 'mt-2.5')}>
        <h3
          className={cn(
            'line-clamp-2 min-h-[2lh] text-ink break-words group-hover:text-accent',
            small ? 'text-xs leading-snug font-medium' : 'text-[13px] leading-[1.5] font-semibold',
          )}
        >
          {item.title}
        </h3>
        <p className={cn('truncate text-muted tabular-nums', small ? 'text-[11px] leading-[1.5]' : 'text-xs leading-[1.5]')}>{meta}</p>
      </div>
    </Link>
  )
})
