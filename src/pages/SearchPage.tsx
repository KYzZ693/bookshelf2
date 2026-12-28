import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, Building2, ChevronDown, PenLine, SearchX, X } from 'lucide-react'
import {
  countActiveFilters,
  EMPTY_SEARCH,
  FALLBACK_BOOK_LIMIT,
  MIN_QUERY_LENGTH,
  matchStrength,
  parseSearchParams,
  toSearchParams,
  useCatalogSearch,
  type SearchParamsState,
} from '@/api/search'
import { useGenres, usePeopleByIds, usePublishers } from '@/api/catalog'
import { useDebouncedValue } from '@/hooks/useDebounce'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { SearchBar } from '@/components/search/SearchBar'
import { FilterPanel } from '@/components/search/FilterPanel'
import { Highlight } from '@/components/search/Highlight'
import { resultHref } from '@/components/search/resultHref'
import { BookCard, type ItemCardData } from '@/components/cards/BookCard'
import { SeriesResultCard } from '@/components/search/SeriesResultCard'
import { RecommendedRow } from '@/components/search/RecommendedRow'
import { RecentSearchField } from '@/components/search/RecentSearches'
import { useRecentSearches } from '@/hooks/useRecentSearches'
import { SkeletonGrid } from '@/components/ui/Skeleton'
import { EmptyState } from '@/components/ui/EmptyState'
import { AskLibrarianInstead, AskLibrarianRow } from '@/components/chat/AskEntry'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { CATEGORY_LABEL, ROLE_LABEL, STATUS_LABEL } from '@/lib/labels'
import { cn, errorMessage } from '@/lib/utils'
import '@/components/search/searchShelf.css'
import type { BookFormat, EditionType, ItemCategory, MerchType, PersonRole, SearchRow } from '@/types/db'

const PAGE = 24

export default function SearchPage() {
  const [params, setParams] = useSearchParams()
  const state = useMemo(() => parseSearchParams(params), [params])
  const [text, setText] = useState(state.q)
  const debounced = useDebouncedValue(text, 300)
  const lastPushed = useRef(state.q)
  const [limit, setLimit] = useState(PAGE)
  const [merchLimit, setMerchLimit] = useState(PAGE)
  const isDesktop = useMediaQuery('(min-width: 768px)')
  const [filtersOpen, setFiltersOpen] = useState(() => countActiveFilters(state) > 0 && window.innerWidth >= 768)
  const inputRef = useRef<HTMLInputElement>(null)
  const { record: recordSearch } = useRecentSearches()

  function update(patch: Partial<SearchParamsState>) {
    const next = { ...state, ...patch }
    if (patch.q !== undefined) lastPushed.current = patch.q
    setParams(toSearchParams(next), { replace: true })
  }

  // Debounced text -> URL
  useEffect(() => {
    if (debounced !== state.q) update({ q: debounced })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced])

  // URL -> text (only when the change came from outside, e.g. navbar search)
  useEffect(() => {
    if (state.q !== lastPushed.current) {
      lastPushed.current = state.q
      setText(state.q)
    }
  }, [state.q])

  // Reset pagination whenever the question changes
  const signature = params.toString()
  useEffect(() => {
    setLimit(PAGE)
    setMerchLimit(PAGE)
  }, [signature])

  const filterCount = countActiveFilters(state)
  const hasQuery = state.q.trim().length > 0
  const browsing = !hasQuery && filterCount === 0
  const tooShort = hasQuery && state.q.trim().length < MIN_QUERY_LENGTH
  // One letter matches nearly everything: nothing is requested until there are two.
  const { data, isPending, isFetching, isError, error, refetch, isPlaceholderData } = useCatalogSearch(state, limit, merchLimit, !tooShort)
  const total = data ? data.totals.series + data.totals.merchandise : 0
  // In fallback mode everything is already loaded and "Show more" just reveals it; in RPC mode the slices are no-ops.
  const series = data ? data.series.slice(0, limit) : []
  const merchandise = data ? data.merchandise.slice(0, merchLimit) : []

  // A query that has stayed for 2 s with its results on screen was a finished search, not a keystroke on the way.
  const settled = hasQuery && !tooShort && !!data && !isPlaceholderData && !isFetching && total + data.people.length + data.publishers.length > 0
  useEffect(() => {
    if (!settled) return
    const t = window.setTimeout(() => recordSearch(state.q), 2000)
    return () => window.clearTimeout(t)
  }, [settled, state.q, recordSearch])

  function clearFilters() {
    // Keeps the current query text.
    update({ ...EMPTY_SEARCH, q: state.q })
  }

  const panel = <FilterPanel state={state} onChange={update} onClear={clearFilters} resultCount={data ? total : undefined} />

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      {/* The search box is the page's heading in all but name: the title is for screen readers. */}
      <h1 className="sr-only">Search</h1>

      <div className="sticky top-16 z-20 -mx-4 -mt-2 bg-paper px-4 pt-2 pb-3 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <RecentSearchField
          empty={text === ''}
          onPick={(q) => {
            setText(q)
            update({ q })
            inputRef.current?.blur()
          }}
        >
          <SearchBar
            ref={inputRef}
            value={text}
            onChange={setText}
            onSubmit={() => {
              recordSearch(text)
              update({ q: text })
              inputRef.current?.blur()
            }}
            loading={isFetching && !isPending}
            filterCount={filterCount}
            filtersOpen={filtersOpen}
            onToggleFilters={() => setFiltersOpen((o) => !o)}
            autoFocus={!state.q && isDesktop}
            placeholder={isDesktop ? 'Search titles, volumes, creators, publishers…' : 'Title, volume or author…'}
          />
        </RecentSearchField>
        <ActiveFilters state={state} onChange={update} onClear={clearFilters} />
      </div>

      {/* Desktop: inline panel. Mobile: bottom sheet. */}
      {isDesktop ? (
        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              id="search-filters"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.22 }}
              className="overflow-hidden"
            >
              <div className="mt-2 mb-6 rounded-xl border border-line bg-surface p-5">{panel}</div>
            </motion.div>
          )}
        </AnimatePresence>
      ) : (
        <Modal
          open={filtersOpen}
          onClose={() => setFiltersOpen(false)}
          title="Filters"
          footer={
            <Button className="w-full" onClick={() => setFiltersOpen(false)}>
              Show {data ? total.toLocaleString() : ''} results
            </Button>
          }
        >
          {panel}
        </Modal>
      )}

      <div className="mt-3 empty:hidden">
        <AskLibrarianRow text={text} />
      </div>

      {browsing && <RecommendedRow />}

      <div className="mt-4">
        {tooShort ? (
          <EmptyState icon={SearchX} title="Keep typing…" description="Search starts at two characters, for example “witch watch 3”." />
        ) : isPending ? (
          <SkeletonGrid count={12} />
        ) : isError ? (
          <EmptyState
            icon={AlertCircle}
            title="Search is unavailable right now"
            description={errorMessage(error)}
            action={<Button onClick={() => refetch()}>Try again</Button>}
          />
        ) : total === 0 && data.people.length === 0 && data.publishers.length === 0 ? (
          <EmptyState
            icon={SearchX}
            title={hasQuery ? `Nothing on the shelf matches “${state.q}”` : 'No results for these filters'}
            description={
              filterCount
                ? 'Try removing a filter or two — filters combine to narrow the results.'
                : 'Check the spelling, try fewer words, or search by author, illustrator or publisher.'
            }
            action={
              <>
                {filterCount > 0 && <Button onClick={clearFilters}>Clear filters</Button>}
                {hasQuery && (
                  <Button variant="secondary" onClick={() => setText('')}>
                    Clear search
                  </Button>
                )}
                {hasQuery && <AskLibrarianInstead text={state.q} />}
              </>
            }
          />
        ) : (
          <div
            className={cn('space-y-12 transition-opacity', isPlaceholderData && 'opacity-60')}
            // Opening any result of a query records that query.
            onClickCapture={(e) => {
              if (hasQuery && (e.target as Element).closest('a[href]')) recordSearch(state.q)
            }}
          >
            {/* Running head: what was asked, then how much the shelf holds for it. */}
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 border-b border-line pt-1 pb-3 text-[13px] text-muted" aria-live="polite">
              <span className="min-w-0 font-serif text-2xl leading-[1.3] break-words text-ink">
                {hasQuery ? state.q : filterCount ? 'Filtered catalog' : 'The whole catalog'}
              </span>
              <span className="tabular-nums">
                <b className="font-semibold text-ink">{data.totals.series.toLocaleString()}</b> series ·{' '}
                <b className="font-semibold text-ink">{data.totals.books.toLocaleString()}</b> {data.totals.books === 1 ? 'volume' : 'volumes'}
                {browsing ? '' : ' matching'}
              </span>
              {hasQuery && data.series[0] && matchStrength(data.series[0]) < 0.75 && <span className="text-faint">· showing closest matches · <AskLibrarianInstead text={state.q} /></span>}
            </div>

            {(data.people.length > 0 || data.publishers.length > 0) && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {data.people.length > 0 && (
                  <ResultSection title="Authors & creators" count={data.people.length}>
                    <EntityList rows={data.people} query={state.q} />
                  </ResultSection>
                )}
                {data.publishers.length > 0 && (
                  <ResultSection title="Publishers" count={data.totals.publishers}>
                    <EntityList rows={data.publishers} query={state.q} />
                  </ResultSection>
                )}
              </div>
            )}

            {series.length > 0 && (
              <ResultSection
                title={browsing ? 'Recently updated' : 'Series'}
                count={data.totals.series}
                more={data.totals.series > series.length}
                moreLabel="Show more"
                onMore={() => setLimit((l) => l + PAGE)}
                loadingMore={isFetching && !data.fallback}
              >
                <Grid>
                  {series.map((s) => (
                    <SeriesResultCard key={s.series_id} hit={s} query={state.q} browsing={browsing} />
                  ))}
                </Grid>
                {data.seriesCapped && (
                  <p className="mt-5 text-center text-xs leading-[1.5] text-muted">
                    Series grouped from the {FALLBACK_BOOK_LIMIT} best-matching volumes. Type a more specific query or use filters to see more.
                  </p>
                )}
              </ResultSection>
            )}

            {!browsing && data.merchandise.length > 0 && (
              <ResultSection
                title="Merchandise"
                count={data.totals.merchandise}
                more={data.fallback ? data.merchandise.length > merchandise.length : data.totals.merchandise > merchandise.length}
                onMore={() => setMerchLimit((l) => l + PAGE)}
                loadingMore={isFetching && !data.fallback}
              >
                <Grid>
                  {merchandise.map((r) => (
                    <BookCard key={r.id} query={state.q} item={rowToItem(r)} />
                  ))}
                </Grid>
              </ResultSection>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function rowToItem(r: SearchRow): ItemCardData {
  const isMerch = r.kind === 'merchandise'
  const category: ItemCategory = isMerch
    ? 'merchandise'
    : r.edition_type && (r.edition_type as EditionType) !== 'regular'
      ? 'special_edition'
      : ((r.item_type as BookFormat) ?? 'other')
  return {
    id: r.id,
    kind: isMerch ? 'merchandise' : 'book',
    title: r.title,
    image_url: r.image_url,
    category,
    series_title: r.series_title,
    volume_number: r.volume_number,
    price: r.price,
    merch_type: isMerch ? (r.item_type as MerchType) : null,
  }
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-x-4 gap-y-9 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">{children}</div>
}

function ResultSection({
  title,
  count,
  children,
  more,
  moreLabel = 'Show more',
  onMore,
  loadingMore,
}: {
  title: string
  count: number
  children: ReactNode
  more?: boolean
  moreLabel?: string
  onMore?: () => void
  loadingMore?: boolean
}) {
  return (
    <section className="min-w-0">
      <h2 className="ruled mb-5 flex items-center gap-2 font-serif text-2xl leading-[1.3] text-ink">
        {title} <span className="font-sans text-sm font-normal text-muted tabular-nums">{count.toLocaleString()}</span>
      </h2>
      {children}
      {more && onMore && (
        <div className="mt-6 flex justify-center">
          <Button variant="secondary" onClick={onMore} loading={loadingMore} rightIcon={<ChevronDown className="size-4" />}>
            {moreLabel}
          </Button>
        </div>
      )}
    </section>
  )
}

function EntityList({ rows, query }: { rows: SearchRow[]; query: string }) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
      {rows.map((r) => {
        const isPublisher = r.kind === 'publisher'
        const Icon = isPublisher ? Building2 : PenLine
        const meta = isPublisher
          ? `${r.subtitle ?? 0} series`
          : `${ROLE_LABEL[r.kind as PersonRole]} · ${r.subtitle ?? 0} ${Number(r.subtitle) === 1 ? 'book' : 'books'}`
        return (
          <li key={`${r.kind}-${r.id}`}>
            <Link to={resultHref(r)} className="flex min-h-14 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-surface-2">
              <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-surface-2 text-muted">
                {isPublisher && r.image_url ? <img src={r.image_url} alt="" width={36} height={36} className="size-full object-cover" /> : <Icon className="size-4" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">
                  <Highlight text={r.title} query={query} />
                </span>
                <span className="block text-xs text-muted">{meta}</span>
              </span>
              <span className="shrink-0 text-xs font-medium text-accent">View works</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

/** Selected filters stay visible as removable chips under the search bar. */
function ActiveFilters({ state, onChange, onClear }: { state: SearchParamsState; onChange: (p: Partial<SearchParamsState>) => void; onClear: () => void }) {
  const count = countActiveFilters(state)
  const publishers = usePublishers()
  const genres = useGenres()
  const authors = usePeopleByIds('author', state.authors)
  const illustrators = usePeopleByIds('illustrator', state.illustrators)
  const translators = usePeopleByIds('translator', state.translators)
  if (!count) return null

  const name = (list: { id: string; name: string }[] | undefined, id: string) => list?.find((x) => x.id === id)?.name ?? '…'
  const chips: { key: string; label: string; remove: () => void }[] = [
    ...state.publishers.map((id) => ({ key: `p${id}`, label: name(publishers.data, id), remove: () => onChange({ publishers: state.publishers.filter((x) => x !== id) }) })),
    ...state.types.map((t) => ({ key: `t${t}`, label: CATEGORY_LABEL[t] ?? t, remove: () => onChange({ types: state.types.filter((x) => x !== t) }) })),
    ...state.genres.map((id) => ({ key: `g${id}`, label: name(genres.data, id), remove: () => onChange({ genres: state.genres.filter((x) => x !== id) }) })),
    ...state.status.map((s) => ({ key: `s${s}`, label: STATUS_LABEL[s] ?? s, remove: () => onChange({ status: state.status.filter((x) => x !== s) }) })),
    ...state.collection.map((c) => ({ key: `c${c}`, label: c === 'owned' ? 'Owned' : 'Want', remove: () => onChange({ collection: state.collection.filter((x) => x !== c) }) })),
    ...state.authors.map((id) => ({ key: `a${id}`, label: `Author: ${name(authors.data, id)}`, remove: () => onChange({ authors: state.authors.filter((x) => x !== id) }) })),
    ...state.illustrators.map((id) => ({ key: `i${id}`, label: `Illustrator: ${name(illustrators.data, id)}`, remove: () => onChange({ illustrators: state.illustrators.filter((x) => x !== id) }) })),
    ...state.translators.map((id) => ({ key: `r${id}`, label: `Translator: ${name(translators.data, id)}`, remove: () => onChange({ translators: state.translators.filter((x) => x !== id) }) })),
  ]

  return (
    <div className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto">
      {chips.map((c) => (
        <span key={c.key} className="inline-flex shrink-0 items-center gap-1 rounded-full border border-accent/30 bg-accent-soft py-1 pr-1 pl-3 text-xs font-medium text-accent">
          {c.label}
          <button onClick={c.remove} className="relative grid size-5 place-items-center rounded-full before:absolute before:-inset-3 before:content-[''] hover:bg-accent/15" aria-label={`Remove filter ${c.label}`}>
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      <button onClick={onClear} className="min-h-11 shrink-0 px-2 text-xs font-semibold text-muted underline-offset-2 hover:text-ink hover:underline">
        Clear all
      </button>
    </div>
  )
}
