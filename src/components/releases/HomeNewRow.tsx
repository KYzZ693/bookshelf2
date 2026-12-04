import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { toPublisherGroups, useNewBooksWeek } from '@/api/updates'
import { useRecentSeries } from '@/api/catalog'
import { SeriesCard } from '@/components/cards/SeriesCard'
import { CarouselItem, HorizontalBookCarousel } from '@/components/HorizontalBookCarousel'
import { roundRobin } from '@/lib/releases'
import { addWeeks, currentWeekStart } from '@/lib/week'
import { cn } from '@/lib/utils'
import { ReleaseCard } from './ReleaseCard'
import { ReleaseRowSkeleton } from './ReleaseSkeleton'

const PER_PUBLISHER = 3
const MAX_CARDS = 16
const EAGER = 8
const sectionTitle = 'font-serif text-[1.65rem] leading-[1.3] text-ink'

/**
 * The home page's first row: this week's new books, one mixed row (round-robin by publisher), "See all" opens /new.
 * An empty week shows last week ("New last week"). When get_new_books is not deployed (or failed with nothing saved)
 * the old "Recently added" series row is shown unchanged, and only then is it requested.
 */
export function HomeNewRow() {
  const thisWeek = currentWeekStart()
  const lastWeek = addWeeks(thisWeek, -1)
  const cur = useNewBooksWeek(thisWeek)
  const curEmpty = cur.data?.length === 0
  const last = useNewBooksWeek(lastWeek, { enabled: curEmpty })
  const curUnavailable = cur.data === null || (cur.isError && !cur.data)
  const lastUnavailable = curEmpty && (last.data === null || (last.isError && !last.data))
  const fallback = curUnavailable || lastUnavailable
  const recent = useRecentSeries(16, fallback)

  const week = curEmpty ? lastWeek : thisWeek
  const rows = curEmpty ? last.data : cur.data
  const model = useMemo(() => {
    if (!rows?.length) return null
    const groups = toPublisherGroups(rows, { withDate: true })
    return {
      items: roundRobin(groups, PER_PUBLISHER, MAX_CARDS),
      books: groups.reduce((n, g) => n + g.bookCount, 0),
      publishers: groups.length,
    }
  }, [rows])

  const title = fallback ? 'Recently added' : week === thisWeek ? 'New this week' : 'New last week'
  const pending = fallback ? recent.isPending : cur.isPending || (curEmpty && last.isPending)
  const nothing = !fallback && !pending && !model
  if (nothing) return null

  return (
    <section className="space-y-1" aria-labelledby="recent-heading">
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h2 id="recent-heading" className={cn(sectionTitle)}>
            {title}
          </h2>
          {model && !fallback && (
            <span className="text-sm text-muted tabular-nums">
              {model.books.toLocaleString('en-GB')} {model.books === 1 ? 'book' : 'books'}
              <span className="hidden sm:inline">
                {' · '}
                {model.publishers.toLocaleString('en-GB')} {model.publishers === 1 ? 'publisher' : 'publishers'}
              </span>
            </span>
          )}
        </div>
        {model && !fallback && (
          <Link
            to={week === thisWeek ? '/new' : `/new?week=${week}`}
            className="-mr-2 inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-medium text-accent transition-colors hover:bg-accent-soft"
          >
            See all
            <ArrowRight className="size-4" aria-hidden />
          </Link>
        )}
      </div>

      {pending ? (
        <ReleaseRowSkeleton title={false} />
      ) : fallback ? (
        recent.data?.length ? (
          <HorizontalBookCarousel ariaLabel="Recently added series">
            {recent.data.map((s, i) => (
              <CarouselItem key={s.id}>
                <SeriesCard series={s} eager={i < EAGER} />
              </CarouselItem>
            ))}
          </HorizontalBookCarousel>
        ) : null
      ) : (
        <HorizontalBookCarousel ariaLabel={`${title}: new books`}>
          {model!.items.map((item, i) => (
            <CarouselItem key={item.key}>
              <ReleaseCard item={item} size="md" eager={i < EAGER} />
            </CarouselItem>
          ))}
        </HorizontalBookCarousel>
      )}
    </section>
  )
}
