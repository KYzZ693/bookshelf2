import { useId } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { CarouselItem, HorizontalBookCarousel } from '@/components/HorizontalBookCarousel'
import { groupCounts, type PublisherGroup } from '@/lib/releases'
import { cn } from '@/lib/utils'
import { ReleaseCard } from './ReleaseCard'

const PAD = { panel: 'px-4 sm:px-5', page: 'px-4 sm:px-6 lg:px-8' } as const

/** Name, counts and the optional "See all" link of one publisher (also the header of the one-publisher grid). */
export function PublisherHeader({
  group,
  headingId,
  headingLevel,
  inset,
  seeAllHref,
  onNavigate,
}: {
  group: Pick<PublisherGroup, 'name' | 'bookCount' | 'seriesCount'>
  headingId: string
  headingLevel: 2 | 3
  inset: 'page' | 'panel'
  seeAllHref?: string
  onNavigate?: () => void
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  return (
    <div className={cn('flex min-h-11 items-center justify-between gap-3', PAD[inset])}>
      <div className="flex min-w-0 items-baseline gap-2">
        <Heading id={headingId} className="min-w-0 truncate text-base leading-[1.5] font-semibold text-ink sm:text-[17px]">
          {group.name}
        </Heading>
        <span className="shrink-0 text-[13px] text-muted tabular-nums">
          <span className="sm:hidden">{groupCounts(group, false)}</span>
          <span className="hidden sm:inline">{groupCounts(group)}</span>
        </span>
      </div>
      {seeAllHref && (
        <Link
          to={seeAllHref}
          onClick={onNavigate}
          aria-label={`See all ${group.name} books`}
          className="-mr-2 inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-accent transition-colors hover:bg-accent-soft"
        >
          See all
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  )
}

/**
 * One publisher: a header (name, counts, optional "See all") over a sideways row of release cards.
 * `inset="page"` bleeds to the page padding like the home rows; `inset="panel"` uses the dialog's own padding.
 */
export function PublisherRow({
  group,
  size,
  inset,
  headingLevel,
  seeAllHref,
  onNavigate,
  eagerCount = 0,
  maxItems,
  className,
}: {
  group: PublisherGroup
  size: 'sm' | 'md'
  inset: 'page' | 'panel'
  headingLevel: 2 | 3
  seeAllHref?: string
  onNavigate?: () => void
  /** The first N cards load eagerly (the first row of a page); the rest are lazy. */
  eagerCount?: number
  /** Show at most this many cards (the pop-up's 12). */
  maxItems?: number
  className?: string
}) {
  const headingId = useId()
  const items = maxItems ? group.items.slice(0, maxItems) : group.items
  return (
    <section aria-labelledby={headingId} className={className}>
      <PublisherHeader group={group} headingId={headingId} headingLevel={headingLevel} inset={inset} seeAllHref={seeAllHref} onNavigate={onNavigate} />
      <HorizontalBookCarousel ariaLabel={`${group.name}: new books`} inset={inset}>
        {items.map((item, i) => (
          <CarouselItem key={item.key} width={size === 'sm' ? 'w-[72px] sm:w-[84px]' : undefined}>
            <ReleaseCard item={item} size={size} eager={i < eagerCount} onNavigate={onNavigate} />
          </CarouselItem>
        ))}
      </HorizontalBookCarousel>
    </section>
  )
}
