import { useEffect, useId, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertCircle, CalendarOff, ChevronLeft, ChevronRight, SearchX, Sparkles } from 'lucide-react'
import { markWeekSeen, newestAddedAt, toPublisherGroups, useNewBooksWeek, type NewBooksRow } from '@/api/updates'
import { useAuth } from '@/contexts/AuthContext'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { Skeleton } from '@/components/ui/Skeleton'
import { ReleaseGridSkeleton, ReleaseRowSkeleton } from '@/components/releases/ReleaseSkeleton'
import { Chip, PublisherChips, chipId } from '@/components/releases/PublisherChips'
import { PublisherHeader, PublisherRow } from '@/components/releases/PublisherRow'
import { ReleaseGrid } from '@/components/releases/ReleaseGrid'
import { OTHER_PUBLISHERS, type PublisherGroup } from '@/lib/releases'
import { FIRST_WEEK, addWeeks, currentWeekStart, parseWeekParam, weekLabel, weekRange, weekRangeShort } from '@/lib/week'
import { cn, errorMessage } from '@/lib/utils'

const PAD = 'px-4 sm:px-6 lg:px-8'
const EAGER_COVERS = 6
const TYPE_LABEL: Record<string, string> = {
  manga: 'Manga',
  light_novel: 'Light novels',
  novel: 'Novels',
  artbook: 'Artbooks',
  other: 'Other',
}
const TYPE_ORDER = ['manga', 'light_novel', 'novel', 'artbook', 'other']

interface Filters {
  publisher: string | null
  type: string | null
  onlyNew: boolean
}

const pubKey = (r: NewBooksRow) => chipId(r.publisher_id)

/** Rows that pass the filters; `skip` leaves one filter out (the counts on a chip row ignore that row's own filter). */
function applyFilters(rows: NewBooksRow[], f: Filters, skip?: keyof Filters): NewBooksRow[] {
  return rows.filter(
    (r) =>
      (skip === 'publisher' || !f.publisher || pubKey(r) === f.publisher) &&
      (skip === 'type' || !f.type || r.series_type === f.type) &&
      (skip === 'onlyNew' || !f.onlyNew || r.is_new_series),
  )
}

/** Route: /new. One calendar week of new books, a row per publisher; one publisher selected = a grid. */
export default function NewThisWeekPage() {
  const [params, setParams] = useSearchParams()
  const { user } = useAuth()
  const uid = user?.id
  const queryClient = useQueryClient()

  const current = currentWeekStart()
  const ws = parseWeekParam(params.get('week'))
  const isCurrent = ws === current
  const query = useNewBooksWeek(ws, { keepPrevious: true })
  const rows = query.data ?? null // null = function not deployed (or nothing loaded yet)
  const dimmed = query.isPlaceholderData

  useEffect(() => {
    document.title = 'New this week · Book Shelf'
  }, [])

  // Opening the current week counts as seen (same as closing the pop-up): once per page view and newest book.
  const newest = isCurrent && rows && !dimmed ? newestAddedAt(rows) : null
  const seenKey = useRef('')
  useEffect(() => {
    if (!uid || !newest) return
    const key = `${uid}:${ws}:${newest}`
    if (seenKey.current === key) return
    seenKey.current = key
    markWeekSeen(queryClient, uid, [{ latest_added_at: newest }])
  }, [uid, ws, newest, queryClient])

  // ---- everything below is derived from the URL and the rows during render ----
  const derived = useMemo(() => {
    const all = rows ?? []
    const weekPublishers = new Set(all.map(pubKey))
    const weekTypes = new Set(all.map((r) => r.series_type))
    const hasNew = all.some((r) => r.is_new_series)
    const rawPublisher = params.get('publisher')
    const rawType = params.get('type')
    // A filter that does not exist in this week counts as "All".
    const f: Filters = {
      publisher: rawPublisher && weekPublishers.has(rawPublisher) ? rawPublisher : null,
      type: rawType && weekTypes.has(rawType) ? rawType : null,
      onlyNew: params.get('series') === 'new' && hasNew,
    }
    const groups = toPublisherGroups(
      // chip counts and results follow the type / new-series filters; the publisher filter picks one group
      applyFilters(all, f, 'publisher'),
      { withDate: true },
    )
    const typeOrOnlyNew = !!f.type || f.onlyNew
    if (typeOrOnlyNew) {
      // totals of a filtered view are recomputed from the rows (the RPC totals are for the whole week)
      const sums = new Map<string, number>()
      for (const r of applyFilters(all, f, 'publisher')) sums.set(pubKey(r), (sums.get(pubKey(r)) ?? 0) + r.book_count)
      for (const g of groups) {
        g.bookCount = sums.get(chipId(g.publisherId)) ?? 0
        g.seriesCount = g.items.length
      }
    }
    const typeRows = applyFilters(all, f, 'type')
    const typeCounts = new Map<string, number>()
    for (const r of typeRows) typeCounts.set(r.series_type, (typeCounts.get(r.series_type) ?? 0) + r.book_count)
    const types = [...typeCounts.entries()]
      .sort((a, b) => TYPE_ORDER.indexOf(a[0]) - TYPE_ORDER.indexOf(b[0]))
      .map(([id, count]) => ({ id, count }))
    const newCount = applyFilters(all, f, 'onlyNew').filter((r) => r.is_new_series).length
    // The week's own totals (the header line) come from the unfiltered rows.
    const weekGroups = toPublisherGroups(all, { withDate: true })
    const weekBooks = weekGroups.reduce((n, g) => n + g.bookCount, 0)
    const shown: PublisherGroup[] = f.publisher ? groups.filter((g) => chipId(g.publisherId) === f.publisher) : groups
    const shownBooks = shown.reduce((n, g) => n + g.bookCount, 0)
    return {
      f,
      groups,
      shown,
      shownBooks,
      types,
      newCount,
      hasNew,
      weekTypeCount: weekTypes.size,
      weekBooks,
      weekPublishers: weekGroups.length,
      chipTotal: groups.reduce((n, g) => n + g.bookCount, 0),
      hasFilter: !!f.publisher || !!f.type || f.onlyNew,
    }
  }, [rows, params])
  const { f, groups, shown, hasFilter } = derived

  const update = (changes: Record<string, string | null>, replace: boolean) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(changes)) {
      if (v === null) next.delete(k)
      else next.set(k, v)
    }
    setParams(next, { replace })
  }
  const goWeek = (week: string) => update({ week: week === current ? null : week }, false)
  const clearFilters = () => update({ publisher: null, type: null, series: null }, true)

  const prev = addWeeks(ws, -1)
  const next = addWeeks(ws, 1)
  const canPrev = ws > FIRST_WEEK
  const canNext = ws < current

  // ---- what to show ----
  const missing = query.isSuccess && query.data === null
  const loading = query.isPending
  const failed = query.isError && !rows
  const empty = !!rows && rows.length === 0
  const noMatch = !!rows && rows.length > 0 && shown.length === 0
  const publisherName = f.publisher ? (shown[0]?.name ?? groups.find((g) => chipId(g.publisherId) === f.publisher)?.name ?? OTHER_PUBLISHERS) : null

  const status = !rows || rows.length === 0
    ? ''
    : noMatch
      ? 'No books match these filters'
      : `Showing ${derived.shownBooks.toLocaleString('en-GB')} ${derived.shownBooks === 1 ? 'book' : 'books'}${publisherName ? ` from ${publisherName}` : ''}`

  return (
    <div>
      <div className={cn('mx-auto max-w-[1600px] pt-7 sm:pt-10', PAD)}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-serif text-[2rem] leading-[1.3] text-ink sm:text-[2.5rem]">New this week</h1>
            <div className="mt-1.5 min-h-6 text-[15px] leading-relaxed text-muted tabular-nums">
              {rows && rows.length > 0 ? (
                <p>
                  <span className="hidden sm:inline">{weekRange(ws)}</span>
                  <span className="sm:hidden">{weekRangeShort(ws)}</span>
                  {' · '}
                  <span className="sm:hidden">{count(derived.weekBooks, 'book')}</span>
                  <span className="hidden sm:inline">
                    {count(derived.weekBooks, 'book')} from {count(derived.weekPublishers, 'publisher')}
                  </span>
                </p>
              ) : loading ? (
                <Skeleton className="h-5 w-56" />
              ) : (
                <p>
                  <span className="hidden sm:inline">{weekRange(ws)}</span>
                  <span className="sm:hidden">{weekRangeShort(ws)}</span>
                </p>
              )}
            </div>
          </div>

          <nav aria-label="Week" className="flex shrink-0 items-center gap-1 self-stretch sm:self-auto">
            <StepButton label={`Previous week, ${weekRangeShort(prev)}`} disabled={!canPrev} onClick={() => goWeek(prev)}>
              <ChevronLeft className="size-5" aria-hidden />
            </StepButton>
            <span className="min-w-28 flex-1 text-center text-[15px] font-semibold text-ink sm:flex-none" aria-live="polite">
              {weekLabel(ws)}
            </span>
            <StepButton label={`Next week, ${weekRangeShort(next)}`} disabled={!canNext} onClick={() => goWeek(next)}>
              <ChevronRight className="size-5" aria-hidden />
            </StepButton>
          </nav>
        </div>

        <details className="group mt-1 text-sm text-muted">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg hover:text-ink [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden />
            How this list works
          </summary>
          <p className="max-w-2xl pb-2 pl-[22px] leading-relaxed">
            Books added to Book Shelf this week, plus books from first-time catalog imports whose release date falls in the week. Some publishers only give a
            release month.
          </p>
        </details>
      </div>

      {rows && rows.length > 0 && (
        <div className="sticky top-16 z-30 border-b border-line bg-paper">
          <div className={cn('mx-auto max-w-[1600px] py-1', PAD)}>
            <PublisherChips
              className="-mx-1"
              groups={groups.map((g) => ({ id: g.publisherId, name: g.name, count: g.bookCount }))}
              total={derived.chipTotal}
              value={f.publisher}
              onChange={(id) => update({ publisher: id }, true)}
            />
            {(derived.weekTypeCount > 1 || derived.hasNew) && (
              <div className="no-scrollbar -mx-1 flex items-center overflow-x-auto px-1 sm:flex-wrap sm:overflow-visible">
                {derived.weekTypeCount > 1 && (
                  <div role="group" aria-label="Type" className="flex shrink-0 items-center sm:flex-wrap">
                    {derived.types.map((t) => (
                      <Chip
                        key={t.id}
                        pressed={f.type === t.id}
                        name={TYPE_LABEL[t.id] ?? t.id}
                        count={t.count}
                        onClick={() => update({ type: f.type === t.id ? null : t.id }, true)}
                      />
                    ))}
                  </div>
                )}
                {derived.hasNew && (
                  <div className="shrink-0 pl-2">
                    <Chip
                      pressed={f.onlyNew}
                      name="New series"
                      count={derived.newCount}
                      onClick={() => update({ series: f.onlyNew ? null : 'new' }, true)}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <div className={cn('mx-auto max-w-[1600px] py-6 sm:py-8', 'pb-10')}>
        <p role="status" className={cn(hasFilter && status ? cn('mb-3 text-[13px] text-muted', PAD) : 'sr-only')}>
          {status}
        </p>

        {loading && !rows ? (
          <Loading grid={!!f.publisher} />
        ) : failed ? (
          <div className={PAD}>
            <EmptyState
              icon={AlertCircle}
              title="Couldn't load this week's books"
              description={errorMessage(query.error)}
              action={<Button onClick={() => query.refetch()}>Try again</Button>}
            />
          </div>
        ) : missing ? (
          <div className={PAD}>
            <EmptyState icon={Sparkles} title="This page isn't switched on yet." description="New books by week will show up here once the catalog update is live. Check back soon." />
          </div>
        ) : empty ? (
          <div className={PAD}>
            {isCurrent ? (
              <EmptyState
                icon={CalendarOff}
                title="Nothing new yet this week"
                description="Phoenix Next and Luckpim are checked every Monday morning. Other publishers appear when their release dates fall in the week."
                action={<Button onClick={() => goWeek(prev)}>See last week</Button>}
              />
            ) : (
              <EmptyState
                icon={CalendarOff}
                title="Nothing new that week"
                action={
                  <>
                    {canPrev && (
                      <Button variant="secondary" onClick={() => goWeek(prev)}>
                        Previous week
                      </Button>
                    )}
                    <Button onClick={() => goWeek(current)}>This week</Button>
                  </>
                }
              />
            )}
          </div>
        ) : noMatch ? (
          <div className={PAD}>
            <EmptyState
              icon={SearchX}
              title="No books match these filters"
              action={<Button onClick={clearFilters}>Clear filters</Button>}
            />
          </div>
        ) : (
          <div className={cn('transition-opacity', dimmed && 'opacity-60')} aria-busy={dimmed || undefined}>
            {f.publisher ? (
              <OnePublisher group={shown[0]} />
            ) : (
              <div className="space-y-6 sm:space-y-8">
                {shown.map((g, i) => (
                  <PublisherRow
                    key={g.publisherId ?? 'none'}
                    group={g}
                    size="md"
                    inset="page"
                    headingLevel={2}
                    eagerCount={i === 0 ? EAGER_COVERS : 0}
                    seeAllHref={`?${seeAllParams(params, g.publisherId)}`}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function count(n: number, noun: string) {
  return `${n.toLocaleString('en-GB')} ${n === 1 ? noun : `${noun}s`}`
}

/** "See all": the same week and filters, narrowed to one publisher. */
function seeAllParams(params: URLSearchParams, publisherId: string | null) {
  const next = new URLSearchParams(params)
  next.set('publisher', chipId(publisherId))
  return next.toString()
}

function StepButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-11 shrink-0 place-items-center rounded-xl border border-line bg-surface text-ink transition-[background-color,transform] hover:bg-surface-2 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  )
}

function OnePublisher({ group }: { group: PublisherGroup }) {
  const id = useId()
  return (
    <section aria-labelledby={id}>
      <PublisherHeader group={group} headingId={id} headingLevel={2} inset="page" />
      <ReleaseGrid items={group.items} eagerCount={EAGER_COVERS} className={cn('pt-1', PAD)} ariaLabel={`${group.name}: new books`} />
    </section>
  )
}

function Loading({ grid }: { grid: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading new books">
      {grid ? (
        <ReleaseGridSkeleton />
      ) : (
        <div className="space-y-6 sm:space-y-8">
          {[0, 1, 2].map((r) => (
            <ReleaseRowSkeleton key={r} />
          ))}
        </div>
      )}
    </div>
  )
}
