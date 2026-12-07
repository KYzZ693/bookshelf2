import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import { useRecommendations, type RecommendationRow } from '@/api/recommendations'
import { useStatusMap } from '@/api/collection'
import { useAuth } from '@/contexts/AuthContext'
import { HorizontalBookCarousel, CarouselItem } from '@/components/HorizontalBookCarousel'
import { openLogin } from '@/components/auth/openLogin'
import { hasGoToVolume, isContinuation, reasonText, RecommendedCard, releaseLine, shortDate } from '@/components/search/RecommendedCard'
import { Skeleton } from '@/components/ui/Skeleton'
import { readRecentSeries } from '@/lib/recentViews'
import { cn } from '@/lib/utils'

// Dev only (never in a production build: the flag is a build-time constant): ?rec-preview=1 shows the personal row with sample data.
const RecommendedPreview = import.meta.env.DEV ? lazy(() => import('./RecommendedPreview')) : null

/**
 * The search page's recommendation block while browsing: "Recommended for you" (one mixed row) when the
 * visitor has any signal, otherwise "New releases" with one row per publisher.
 */
export function RecommendedRow() {
  if (RecommendedPreview && new URLSearchParams(window.location.search).has('rec-preview')) {
    return (
      <Suspense fallback={<RecommendedSkeleton />}>
        <RecommendedPreview />
      </Suspense>
    )
  }
  return <LiveRecommendations />
}

/**
 * The query only exists once auth has settled: its key (and the saved generic copy) depend on who is signed in, and
 * a query built earlier would ignore the saved rows for good.
 */
function LiveRecommendations() {
  const { initializing } = useAuth()
  return initializing ? <RecommendedSkeleton /> : <ResolvedRecommendations />
}

function ResolvedRecommendations() {
  const [viewed] = useState(readRecentSeries) // one snapshot per mount: viewing a series does not refetch mid-page
  const { user } = useAuth()
  const { data, isPending, isError, refetch } = useRecommendations(viewed, true)
  const statuses = useStatusMap()
  const hasShelf = !!statuses.data && Object.keys(statuses.data).length > 0

  if (isPending) return <RecommendedSkeleton />
  if (isError) {
    return (
      <div role="status" className="mt-4 mb-8 flex min-h-[116px] items-start gap-2 text-sm text-muted">
        <span>Recommendations didn’t load.</span>
        <button onClick={() => refetch()} className="font-semibold text-accent underline-offset-2 hover:underline">
          Try again
        </button>
      </div>
    )
  }
  if (!data.length) return null
  if (data[0].personalized) {
    return <PersonalRow rows={data} subtitle={hasShelf ? 'Based on your shelf' : 'Based on series you viewed on this device'} />
  }
  return <NewReleases rows={data} signedIn={!!user} />
}

/** One carousel of cards, sized like the home page's shelves. */
function CardRow({ rows, label, eagerFirst }: { rows: RecommendationRow[]; label: string; eagerFirst?: boolean }) {
  const reserveLink = rows.some(hasGoToVolume)
  return (
    <div className="-mx-4 sm:-mx-6 lg:-mx-8">
      <HorizontalBookCarousel ariaLabel={label}>
        {rows.map((r, i) => (
          <CarouselItem key={r.series_id}>
            <RecommendedCard
              row={r}
              line={r.reason === 'new_release' && !r.personalized ? releaseLine(r) : reasonText(r)}
              accent={isContinuation(r.reason)}
              eager={eagerFirst && i < 4}
              reserveLink={reserveLink}
            />
          </CarouselItem>
        ))}
      </HorizontalBookCarousel>
    </div>
  )
}

export function PersonalRow({ rows, subtitle, notice }: { rows: RecommendationRow[]; subtitle: string; notice?: string }) {
  return (
    <section aria-labelledby="rec-heading" className="mt-4 mb-8">
      <h2 id="rec-heading" className="font-serif text-2xl leading-[1.3] text-ink">
        Recommended for you
      </h2>
      <p className="mb-3 text-sm text-muted">{subtitle}</p>
      {notice && <p className="mb-3 inline-block rounded-md border border-dashed border-accent/40 bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent">{notice}</p>}
      <CardRow rows={rows} label="Recommended series" eagerFirst />
    </section>
  )
}

interface PublisherGroup {
  id: string
  name: string
  rows: RecommendationRow[]
}

/** The rows arrive grouped by publisher, newest publisher first; this keeps that order. */
function groupByPublisher(rows: RecommendationRow[]): PublisherGroup[] {
  const groups = new Map<string, PublisherGroup>()
  for (const r of rows) {
    if (!r.publisher_id) continue
    const g = groups.get(r.publisher_id) ?? { id: r.publisher_id, name: r.publisher_name ?? 'Publisher', rows: [] }
    g.rows.push(r)
    groups.set(r.publisher_id, g)
  }
  return [...groups.values()]
}

function NewReleases({ rows, signedIn }: { rows: RecommendationRow[]; signedIn: boolean }) {
  const groups = groupByPublisher(rows)
  const [picked, setPicked] = useState<string | null>(null) // publisher id; null = all
  const shown = picked ? groups.filter((g) => g.id === picked) : groups
  if (!groups.length) return null

  return (
    <section aria-labelledby="rec-heading" className="mt-4 mb-8">
      <h2 id="rec-heading" className="font-serif text-2xl leading-[1.3] text-ink">
        New releases
      </h2>
      <p className="text-sm text-muted">
        {signedIn ? 'Newest first by release date. Mark books as Owned or Want to get personal picks.' : 'Newest first by release date, one row per publisher.'}
        {!signedIn && (
          <>
            {' '}
            <button onClick={() => openLogin('Sign in to get recommendations based on your shelf.')} className="font-semibold text-accent underline-offset-2 hover:underline">
              Sign in for picks based on your shelf
            </button>
          </>
        )}
      </p>

      {groups.length > 1 && (
        <div role="group" aria-label="Publishers" className="no-scrollbar -mx-4 mt-2 flex items-center gap-1.5 overflow-x-auto px-4 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
          <Chip active={picked === null} onClick={() => setPicked(null)} label="All" count={rows.length} />
          {groups.map((g) => (
            <Chip key={g.id} active={picked === g.id} onClick={() => setPicked(g.id)} label={g.name} count={g.rows.length} />
          ))}
        </div>
      )}

      <div className="mt-2 space-y-6">
        {shown.map((g, gi) => (
          <div key={g.id}>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-semibold text-ink">
                {g.name}
                {g.rows[0].target_date && <span className="font-normal text-muted"> · latest {shortDate(g.rows[0].target_date)}</span>}
              </p>
              <Link
                to={`/search?publishers=${g.id}`}
                aria-label={`See all from ${g.name}`}
                className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md text-xs font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-offset-2"
              >
                See all
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
            <CardRow rows={g.rows} label={`New releases from ${g.name}`} eagerFirst={gi === 0} />
          </div>
        ))}
      </div>
    </section>
  )
}

function Chip({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button onClick={onClick} aria-pressed={active} className="relative shrink-0 rounded-full py-2 before:absolute before:-inset-y-1 before:inset-x-0 before:content-['']">
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
          active ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-muted hover:text-ink',
        )}
      >
        {label}
        <span className={cn('tabular-nums', active ? 'text-white/80' : 'text-faint')}>{count}</span>
      </span>
    </button>
  )
}

/** Same text and card heights as the loaded row, so nothing shifts when the data arrives. */
function RecommendedSkeleton() {
  return (
    <section className="mt-4 mb-8" aria-busy="true" aria-label="Loading recommendations">
      <Skeleton className="h-[31px] w-56" />
      <Skeleton className="mt-1 mb-3 h-5 w-72 max-w-full" />
      <div className="-mx-4 flex gap-3 overflow-hidden px-4 pt-1 pb-3 sm:-mx-6 sm:gap-4 sm:px-6 lg:-mx-8 lg:px-8">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="w-[122px] shrink-0 sm:w-[148px] lg:w-[160px]" aria-hidden>
            <Skeleton className="aspect-[2/3] w-full rounded-lg" />
            <div className="mt-2.5 space-y-0.5">
              <div className="min-h-[39px] space-y-1.5 pt-1">
                <Skeleton className="h-3.5 w-11/12" />
                <Skeleton className="h-3.5 w-2/3" />
              </div>
              <div className="min-h-[36px] pt-1">
                <Skeleton className="h-3 w-3/5" />
              </div>
            </div>
            <div className="mt-1 -mb-1 min-h-11" />
          </div>
        ))}
      </div>
    </section>
  )
}
