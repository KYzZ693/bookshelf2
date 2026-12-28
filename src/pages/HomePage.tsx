import { lazy, Suspense, useDeferredValue, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AlertCircle, BookOpen, CornerDownLeft, Search, ShieldCheck, X } from 'lucide-react'
import { hasSeries, useGenreShelves, usePublishers, type ShelfGrouping } from '@/api/catalog'
import { useCollectionStats } from '@/api/collection'
import { useAuth } from '@/contexts/AuthContext'
import { GenreSection } from '@/components/GenreSection'
import { Skeleton, SkeletonShelf } from '@/components/ui/Skeleton'
import { LazyMount } from '@/components/ui/LazyMount'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { AskHomeEntry } from '@/components/chat/AskEntry'
import { ShelfPlaceholder } from '@/components/home/ShelfPlaceholder'
import { openLogin } from '@/components/auth/openLogin'
import { heroSearchVisible } from '@/lib/heroSearch'
import { cn, errorMessage } from '@/lib/utils'
import { RecentSearchField } from '@/components/search/RecentSearches'
import { useRecentSearches } from '@/hooks/useRecentSearches'

// The publisher shelf is its own chunk, fetched as soon as this page's code runs; a same-size placeholder
// holds its place meanwhile, so nothing below it moves.
const shelfChunk = import('@/components/home/PublisherShelf')
const PublisherShelf = lazy(() => shelfChunk.then((m) => ({ default: m.PublisherShelf })))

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
    <div className="mx-auto max-w-[1600px] space-y-6 pb-10 sm:space-y-10">
      <Intro />

      {catalogEmpty ? (
        <div className="px-4 sm:px-6 lg:px-8">
          <EmptyCatalog />
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3 border-t border-line px-4 pt-6 sm:px-6 sm:pt-8 lg:flex-row lg:items-center lg:justify-between lg:px-8">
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
            <div className={cn('space-y-10 transition-opacity', shelves.isPlaceholderData && 'opacity-60')}>
              {shelves.isError && (
                <p role="status" className="px-4 text-sm text-muted sm:px-6 lg:px-8">
                  Couldn't refresh the shelves. Showing the last saved version.{' '}
                  <button
                    type="button"
                    onClick={() => shelves.refetch()}
                    disabled={shelves.isFetching}
                    className="inline-flex min-h-11 items-center font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-accent disabled:opacity-55 sm:min-h-9"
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
 * Top of the page: who is here and the one thing everybody comes to do, find a book. Then the
 * publishers, as spines on a shelf. Kept short so the first covers are in the first screen.
 */
function Intro() {
  const { user, profile, initializing } = useAuth()
  const stats = useCollectionStats()
  const { data: publishers } = usePublishers()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const formRef = useRef<HTMLFormElement>(null)
  const { record: recordSearch } = useRecentSearches()
  const name = profile?.display_name || profile?.username
  const publisherCount = publishers?.filter(hasSeries).length

  // While this box is on screen the navbar hides its own search box, so there is only ever one.
  useEffect(() => {
    const el = formRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([entry]) => heroSearchVisible.set(entry.isIntersecting), { rootMargin: '-64px 0px 0px 0px' })
    io.observe(el)
    return () => {
      io.disconnect()
      heroSearchVisible.set(false)
    }
  }, [])

  function search(term: string) {
    const t = term.trim()
    recordSearch(t)
    navigate(t ? `/search?q=${encodeURIComponent(t)}` : '/search')
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    search(q)
  }

  const link = 'font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-accent tabular-nums'
  const example = 'inline-flex min-h-8 items-center px-0.5 font-medium text-ink underline decoration-line underline-offset-4 hover:decoration-accent'

  return (
    <section className="pt-5 sm:pt-9" aria-labelledby="home-title">
      <div className="grid gap-4 px-4 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:items-end lg:gap-10 lg:px-8">
        <div className="min-w-0">
          <h1 id="home-title" className="font-serif text-[2rem] leading-[1.25] text-ink sm:text-[2.5rem] sm:leading-[1.3]">
            {initializing ? <Skeleton className="h-10 w-72" /> : user ? `${greeting()}${name ? `, ${name}` : ''}` : 'Manga, light novels and collectibles'}
          </h1>
          <div className="mt-1.5 min-h-6 text-[15px] leading-relaxed text-muted">
            {initializing ? null : !user ? (
              <p>
                Every volume and special edition<span className="hidden sm:inline">{publisherCount ? ` from ${publisherCount} publishers` : ''}</span>.{' '}
                <button type="button" onClick={() => openLogin()} className={link}>
                  Log in
                </button>{' '}
                to mark what you own<span className="hidden sm:inline"> and what you want</span>.
              </p>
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
        </div>

        <div className="min-w-0">
          <form ref={formRef} role="search" onSubmit={submit}>
            {/* While the box is focused and empty, recent searches float under it. */}
            <RecentSearchField empty={q === ''} onPick={(picked) => navigate(`/search?q=${encodeURIComponent(picked)}`)}>
              <div className="relative flex h-13 items-center rounded-xl border border-line bg-surface text-muted focus-within:border-accent focus-within:ring-3 focus-within:ring-accent/15">
                <Search className="pointer-events-none absolute left-4 size-5" aria-hidden />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  type="search"
                  name="q"
                  enterKeyHint="search"
                  autoComplete="off"
                  placeholder="Title, volume, author or publisher…"
                  aria-label="Search the catalog"
                  className="h-full min-w-0 flex-1 bg-transparent pr-2 pl-12 text-base text-ink serif-placeholder placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden"
                />
                {q && (
                  <>
                    <span className="mr-1 hidden h-7 items-center gap-1 rounded-md border border-line px-2 text-xs whitespace-nowrap text-muted sm:inline-flex" aria-hidden>
                      Enter <CornerDownLeft className="size-3" />
                    </span>
                    <button
                      type="button"
                      onClick={() => setQ('')}
                      className="mr-1.5 grid size-10 shrink-0 place-items-center rounded-full hover:bg-surface-2 hover:text-ink"
                      aria-label="Clear search text"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </>
                )}
              </div>
            </RecentSearchField>
          </form>
          <p className="mt-1 hidden text-[13px] text-muted sm:block">
            Try{' '}
            <button type="button" className={example} onClick={() => search('witch watch 3')}>
              witch watch 3
            </button>{' '}
            or{' '}
            <button type="button" className={example} onClick={() => search('แม่มด')}>
              แม่มด
            </button>
            <span>. Typos are fine.</span>
          </p>
          <AskHomeEntry text={q} />
        </div>
      </div>

      <Suspense fallback={<ShelfPlaceholder />}>
        <PublisherShelf />
      </Suspense>
    </section>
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
