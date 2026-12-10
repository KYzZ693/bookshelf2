import { useDeferredValue, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AlertCircle, BookOpen, Search, ShieldCheck } from 'lucide-react'
import { hasSeries, useGenreShelves, usePublishers, type ShelfGrouping } from '@/api/catalog'
import { useCollectionStats } from '@/api/collection'
import { useAuth } from '@/contexts/AuthContext'
import { GenreSection } from '@/components/GenreSection'
import { Skeleton, SkeletonShelf } from '@/components/ui/Skeleton'
import { LazyMount } from '@/components/ui/LazyMount'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { cn, errorMessage } from '@/lib/utils'
import { RecentSearchField } from '@/components/search/RecentSearches'
import { useRecentSearches } from '@/hooks/useRecentSearches'

const GROUPINGS: { value: ShelfGrouping; label: string }[] = [
  { value: 'author', label: 'Author' },
  { value: 'translator', label: 'Translator' },
  { value: 'publisher', label: 'Publisher' },
  { value: 'illustrator', label: 'Illustrator' },
]
const GROUP_KEY = 'bookshelf-shelf-grouping'

function readGrouping(): ShelfGrouping {
  try {
    const v = localStorage.getItem(GROUP_KEY)
    if (v && GROUPINGS.some((g) => g.value === v)) return v as ShelfGrouping
  } catch {
    /* ignore */
  }
  return 'author'
}

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

/** Shelves built immediately; the rest wait until they are close to the viewport. */
const FIRST_SHELVES = 2
/** Roughly one shelf (heading + a row of covers + captions), for the placeholder. */
const SHELF_HEIGHT = 380

const sectionTitle ='font-serif text-[1.65rem] leading-[1.3] text-ink'

export default function HomePage() {
  // The button reacts at once (picked); the shelves re-sort a moment later in the background (groupBy).
  const [picked, setPicked] = useState<ShelfGrouping>(readGrouping)
  const groupBy = useDeferredValue(picked)
  const shelves = useGenreShelves(groupBy)

  function changeGrouping(g: ShelfGrouping) {
    setPicked(g)
    try {
      localStorage.setItem(GROUP_KEY, g)
    } catch {
      /* ignore */
    }
  }

  const catalogEmpty = shelves.isSuccess && shelves.data.length === 0
  // A failed refresh keeps the shelves we already have (saved or from the last fetch); the error page is only for "nothing at all".
  const hasShelves = !!shelves.data?.length

  return (
    <div className="mx-auto max-w-[1600px] space-y-10 pb-10 sm:space-y-12">
      <Intro />

      {catalogEmpty ? (
        <div className="px-4 sm:px-6 lg:px-8">
          <EmptyCatalog />
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3 border-t border-line px-4 pt-8 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:px-8">
            <h2 className={sectionTitle}>Browse by genre</h2>
            <div className="flex items-center gap-3">
              <span id="group-label" className="shrink-0 text-sm text-muted">
                Group by
              </span>
              <div
                role="group"
                aria-labelledby="group-label"
                className="no-scrollbar inline-flex max-w-full overflow-x-auto rounded-xl border border-line bg-surface p-1"
              >
                {GROUPINGS.map((g) => (
                  <button
                    key={g.value}
                    aria-pressed={picked === g.value}
                    onClick={() => changeGrouping(g.value)}
                    className={cn(
                      'relative h-11 rounded-lg px-3.5 text-sm font-medium whitespace-nowrap transition-colors sm:h-9',
                      picked === g.value ? 'text-accent-ink' : 'text-muted hover:text-ink',
                    )}
                  >
                    {picked === g.value && (
                      <motion.span layoutId="grouping-pill" className="absolute inset-0 rounded-lg bg-accent" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />
                    )}
                    <span className="relative">{g.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {shelves.isPending && !hasShelves ? (
            <div className="space-y-10">
              <SkeletonShelf />
              <SkeletonShelf />
              <SkeletonShelf />
            </div>
          ) : shelves.isError && !hasShelves ? (
            <div className="px-4 sm:px-6 lg:px-8">
              <EmptyState
                icon={AlertCircle}
                title="The shelves didn't load"
                description={errorMessage(shelves.error)}
                action={<Button onClick={() => shelves.refetch()}>Try again</Button>}
              />
            </div>
          ) : (
            <div className={cn('space-y-10 transition-opacity sm:space-y-12', shelves.isPlaceholderData && 'opacity-60')}>
              {shelves.isError && (
                <p role="status" className="px-4 text-sm text-muted sm:px-6 lg:px-8">
                  Couldn't refresh the shelves. Showing the last saved version.{' '}
                  <button
                    type="button"
                    onClick={() => shelves.refetch()}
                    disabled={shelves.isFetching}
                    className="inline-flex min-h-11 items-center font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-accent disabled:opacity-50 sm:min-h-9"
                  >
                    Try again
                  </button>
                </p>
              )}
              {shelves.data?.map((shelf, i) =>
                i < FIRST_SHELVES ? (
                  <GenreSection key={shelf.genre_slug} shelf={shelf} groupBy={groupBy} index={i} />
                ) : (
                  // Below the first screen: built when it is about to be scrolled to.
                  <LazyMount key={shelf.genre_slug} minHeight={SHELF_HEIGHT}>
                    <GenreSection shelf={shelf} groupBy={groupBy} index={i} />
                  </LazyMount>
                ),
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/**
 * Top of the page: who is here, what is on their shelf, and the one thing everybody comes to do —
 * find a book. Kept short so the first covers are in the first screen.
 */
function Intro() {
  const { user, profile, initializing } = useAuth()
  const stats = useCollectionStats()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const { record: recordSearch } = useRecentSearches()
  const name = profile?.display_name || profile?.username

  function submit(e: FormEvent) {
    e.preventDefault()
    const term = q.trim()
    recordSearch(term)
    navigate(term ? `/search?q=${encodeURIComponent(term)}` : '/search')
  }

  const link = 'font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-accent tabular-nums'

  return (
    <section className="px-4 pt-7 sm:px-6 sm:pt-10 lg:px-8" aria-labelledby="home-title">
      <div className="max-w-3xl">
        <h1 id="home-title" className="font-serif text-[2rem] leading-[1.3] text-ink sm:text-[2.5rem]">
          {initializing ? <Skeleton className="h-10 w-72" /> : user ? `${greeting()}${name ? `, ${name}` : ''}` : 'Manga, light novels and collectibles'}
        </h1>
        <div className="mt-2 min-h-6 text-[15px] leading-relaxed text-muted">
          {initializing ? null : !user ? (
            <p>Every volume and special edition in one catalog. Log in to mark what you own and what you want.</p>
          ) : stats.isPending ? (
            <Skeleton className="h-5 w-64" />
          ) : (stats.data?.owned_count ?? 0) + (stats.data?.want_count ?? 0) === 0 ? (
            <p>Your shelf is empty. Open any volume and mark it Owned or Want.</p>
          ) : (
            <p>
              <Link to="/collection" className={link}>
                {(stats.data?.owned_count ?? 0).toLocaleString()} owned
              </Link>
              {', '}
              <Link to="/collection?tab=want" className={link}>
                {(stats.data?.want_count ?? 0).toLocaleString()} on your wishlist
              </Link>
              {stats.data?.series_collected ? ` across ${stats.data.series_collected.toLocaleString()} series.` : '.'}
            </p>
          )}
        </div>

        <form role="search" onSubmit={submit} className="mt-5 flex gap-2">
          <RecentSearchField empty={q === ''} onPick={(picked) => navigate(`/search?q=${encodeURIComponent(picked)}`)} className="min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted" aria-hidden />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              type="search"
              name="q"
              enterKeyHint="search"
              autoComplete="off"
              placeholder="Search the catalog…"
              aria-label="Search the catalog"
              className="h-12 w-full rounded-xl border border-line bg-surface pr-4 pl-11 text-base text-ink placeholder:text-faint focus:border-accent focus:ring-3 focus:ring-accent/15 focus:outline-none"
            />
          </RecentSearchField>
          <Button type="submit" size="lg" className="shrink-0">
            Search
          </Button>
        </form>
      </div>

      <Publishers />
    </section>
  )
}

function Publishers() {
  const { data: all, isPending } = usePublishers()
  const data = all?.filter(hasSeries)
  if (!isPending && !data?.length) return null
  return (
    <nav aria-label="Browse by publisher" className="no-scrollbar mt-4 flex items-center gap-x-5 overflow-x-auto sm:flex-wrap sm:overflow-visible">
      <span className="shrink-0 text-sm text-muted">Publishers</span>
      {isPending
        ? Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="my-2.5 h-4 w-20 shrink-0" />)
        : data!.map((p) => (
            <Link
              key={p.id}
              to={`/search?publishers=${p.id}`}
              className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium whitespace-nowrap text-ink underline-offset-4 hover:text-accent hover:underline sm:min-h-9"
            >
              {p.name}
            </Link>
          ))}
    </nav>
  )
}

function EmptyCatalog() {
  const { isAdmin } = useAuth()
  return (
    <EmptyState
      icon={BookOpen}
      title="The shelf is empty"
      description={
        isAdmin
          ? 'Add your first series from the admin dashboard, or run supabase/seed.sql to load demo data.'
          : 'No series have been added to the catalog yet. Check back soon.'
      }
      action={
        isAdmin ? (
          <Link to="/admin/series">
            <Button leftIcon={<ShieldCheck className="size-4" />}>Open admin dashboard</Button>
          </Link>
        ) : undefined
      }
    />
  )
}
