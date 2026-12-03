import { Fragment, memo, useCallback, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { SeriesCard } from '@/components/cards/SeriesCard'
import { CarouselItem, HorizontalBookCarousel } from '@/components/HorizontalBookCarousel'
import type { ShelfGrouping } from '@/api/catalog'
import type { GenreShelf } from '@/types/db'

/** Covers built per shelf up front, and added per step while the row is scrolled. */
const INITIAL_CARDS = 14

const GROUP_LABEL: Record<ShelfGrouping, string> = {
  author: 'Author',
  translator: 'Translator',
  publisher: 'Publisher',
  illustrator: 'Illustrator',
}

/**
 * One Netflix-style genre row. Series arrive pre-sorted by the database
 * (chosen grouping first, then Author -> Translator -> Publisher -> Illustrator);
 * a slim divider marks where each secondary group begins.
 */
export const GenreSection = memo(function GenreSection({
  shelf,
  groupBy,
  index,
}: {
  shelf: GenreShelf
  groupBy: ShelfGrouping
  index: number
}) {
  const seeAll = shelf.genre_id ? `/search?genres=${shelf.genre_id}` : '/search'
  const hasMore = shelf.genre_total > shelf.series.length
  // Only the first covers are built; the rest are added as the row is scrolled (see onNearEnd).
  const [limit, setLimit] = useState(INITIAL_CARDS)
  const more = useCallback(() => setLimit((n) => Math.min(n + INITIAL_CARDS, shelf.series.length)), [shelf.series.length])
  const visible = shelf.series.length > limit ? shelf.series.slice(0, limit) : shelf.series

  return (
    <section aria-labelledby={`genre-${shelf.genre_slug}`} className="space-y-3">
      <div className="flex items-end justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="min-w-0">
          <h2 id={`genre-${shelf.genre_slug}`} className="font-serif text-[1.65rem] leading-[1.3] text-ink">
            {shelf.genre_name}
            <span className="ml-2 align-middle font-sans text-sm font-normal text-muted tabular-nums">{shelf.genre_total.toLocaleString()}</span>
          </h2>
        </div>
        <Link
          to={seeAll}
          className="inline-flex min-h-11 shrink-0 items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-accent hover:bg-accent-soft sm:min-h-9"
        >
          {hasMore ? 'See all' : 'Browse'} <ChevronRight className="size-4" aria-hidden />
        </Link>
      </div>

      <HorizontalBookCarousel ariaLabel={`${shelf.genre_name} series`} onNearEnd={visible.length < shelf.series.length ? more : undefined}>
        {visible.map((s, i) => {
          const prev = visible[i - 1]
          const key = s.group_key ?? null
          const newGroup = i === 0 || (prev?.group_key ?? null) !== key
          return (
            <Fragment key={s.id}>
              {newGroup && <GroupMarker label={key} kind={GROUP_LABEL[groupBy]} first={i === 0} />}
              <CarouselItem>
                <SeriesCard series={s} eager={index < 1 && i < 8} />
              </CarouselItem>
            </Fragment>
          )
        })}
      </HorizontalBookCarousel>
    </section>
  )
})

function GroupMarker({ label, kind, first }: { label: string | null; kind: string; first: boolean }) {
  return (
    <div
      role="presentation"
      className={`flex w-7 shrink-0 snap-start items-start justify-center pt-2 ${first ? '' : 'ml-2 border-l border-line'}`}
    >
      <span
        className="max-h-[200px] truncate text-[11px] font-semibold tracking-wide text-muted"
        style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
        title={label ? `${kind}: ${label}` : `${kind} unknown`}
      >
        {label ?? `Unknown ${kind.toLowerCase()}`}
      </span>
    </div>
  )
}
