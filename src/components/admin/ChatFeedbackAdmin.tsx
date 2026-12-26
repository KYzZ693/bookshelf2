import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { MessageSquareText, ThumbsDown, ThumbsUp } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'
import { cn, errorMessage, formatDate, unwrap } from '@/lib/utils'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { SkeletonRows } from '@/components/ui/Skeleton'
import type { ChatRejectReason } from '@/types/chat'
import { ListCard, Pagination } from './shared'

// ---------------------------------------------------------------------------
// Data: public.chat_feedback_summary / chat_feedback_list (migration 20261226000100). Both check is_admin().
// ---------------------------------------------------------------------------
type Verdict = 'up' | 'down'

interface TimeBucket {
  /** First day of the bucket, 'YYYY-MM-DD', Bangkok time. */
  start: string
  up: number
  down: number
}

interface TurnedDownSeries {
  series_id: string
  title: string
  total: number
  already_read: number
  wrong_info: number
  /** What the shared learning does to its match score now, -5..5. */
  adjustment: number
}

interface FeedbackSummary {
  unit: 'day' | 'week'
  up: number
  down: number
  guests: number
  over_time: TimeBucket[]
  reasons: { reason: ChatRejectReason | 'none'; count: number }[]
  series: TurnedDownSeries[]
}

interface FeedbackRow {
  created_at: string
  verdict: Verdict
  reason: ChatRejectReason | null
  note: string | null
  question: string
  reply: string
  item_kind: 'series' | 'book' | null
  item_id: string | null
  item_title: string | null
  item_score: number | null
  signed_in: boolean
  total: number
}

const PAGE_SIZE = 20

const isMissing = (error: { code?: string } | null) => error?.code === 'PGRST202' || error?.code === '42883'

/** Under ['me', …] because it holds what readers wrote: signing out drops it from memory. */
const feedbackKey = (uid: string | undefined, ...rest: unknown[]) => ['me', uid ?? null, 'chat-feedback', ...rest]

/** data is null while the migration is not applied: that is a state to explain, not an error. */
function useFeedbackSummary(days: number) {
  const { user } = useAuth()
  return useQuery({
    queryKey: feedbackKey(user?.id, 'summary', days),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }): Promise<FeedbackSummary | null> => {
      const res = await supabase.rpc('chat_feedback_summary', { p_days: days }).abortSignal(signal)
      return isMissing(res.error) ? null : (unwrap(res) as FeedbackSummary)
    },
  })
}

function useFeedbackList(days: number, verdict: Verdict | null, notesOnly: boolean, page: number) {
  const { user } = useAuth()
  return useQuery({
    queryKey: feedbackKey(user?.id, 'list', days, verdict, notesOnly, page),
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }) =>
      unwrap(
        await supabase
          .rpc('chat_feedback_list', {
            p_days: days,
            p_verdict: verdict,
            p_notes_only: notesOnly,
            p_limit: PAGE_SIZE,
            p_offset: page * PAGE_SIZE,
          })
          .abortSignal(signal),
      ) as FeedbackRow[],
  })
}

// ---------------------------------------------------------------------------
// Wording and colours
// ---------------------------------------------------------------------------
const RANGES = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 84, label: '12 weeks' },
  { days: 168, label: '24 weeks' },
]

const REASON_LABEL: Record<ChatRejectReason | 'none', string> = {
  already_read: 'Already read',
  wrong_genre: 'Wrong genre',
  not_the_one: 'Not the one they meant',
  wrong_info: 'Wrong information',
  other: 'Other',
  none: 'No reason given',
}

const VERDICT_LABEL: Record<Verdict, string> = { up: 'Fits', down: 'Does not fit' }

// Checked for colour-blind separation on both surfaces. Not the site's green and red: those two are the pair that
// red-green colour blindness merges (in dark mode they fail), and "does not fit" is an answer, not an error.
const UP_FILL = 'bg-[#257de0] dark:bg-[#338ced]'
const DOWN_FILL = 'bg-[#f47230] dark:bg-[#e76624]'

const dayLabel = (iso: string) => formatDate(iso, { day: 'numeric', month: 'short' }) ?? iso
const bucketLabel = (b: TimeBucket, unit: FeedbackSummary['unit']) => (unit === 'week' ? `Week of ${dayLabel(b.start)}` : dayLabel(b.start))

/** The next 1, 2 or 5 times a power of ten: a clean top for the axis. */
function niceMax(n: number): number {
  if (n <= 1) return 1
  const pow = 10 ** Math.floor(Math.log10(n))
  return ([1, 2, 5, 10].find((m) => m * pow >= n) ?? 10) * pow
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------
export function ChatFeedbackAdmin() {
  const [days, setDays] = useState(30)
  const summary = useFeedbackSummary(days)
  const data = summary.data

  if (summary.isPending) return <SkeletonRows rows={6} />
  if (summary.isError) {
    return (
      <EmptyState
        icon={MessageSquareText}
        title="Could not load the feedback"
        description={errorMessage(summary.error)}
        action={
          <Button variant="secondary" onClick={() => summary.refetch()}>
            Retry
          </Button>
        }
      />
    )
  }
  if (!data) {
    return (
      <EmptyState
        icon={MessageSquareText}
        title="Not set up yet"
        description="The database does not have the feedback tables. Until migration 20261226000100_chat_feedback.sql is applied, what readers tell Booky stays on their own device and cannot be shown here."
        action={
          <Button variant="secondary" loading={summary.isFetching} onClick={() => summary.refetch()}>
            Check again
          </Button>
        }
      />
    )
  }

  const total = data.up + data.down
  return (
    <div>
      <Segmented
        label="Time range"
        options={RANGES.map((r) => ({ value: r.days, label: r.label }))}
        value={days}
        onChange={setDays}
        className="mb-4"
      />
      {total === 0 ? (
        <EmptyState
          icon={MessageSquareText}
          title="No feedback in this time"
          description="When a reader marks a Booky reply or card as fitting or not, it is counted here. Feedback is kept for 180 days."
        />
      ) : (
        // A new range keeps the old numbers, dimmed, until its own arrive.
        <div className={cn('space-y-6 transition-opacity', summary.isPlaceholderData && 'opacity-60')} aria-busy={summary.isPlaceholderData}>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Fits" value={data.up.toLocaleString()} />
            <Tile label="Does not fit" value={data.down.toLocaleString()} />
            <Tile label="Share that fits" value={`${Math.round((100 * data.up) / total)}%`} />
            <Tile label="From guests" value={data.guests.toLocaleString()} />
          </dl>
          <OverTime key={days} buckets={data.over_time} unit={data.unit} />
          <div className="grid gap-6 lg:grid-cols-2">
            <Reasons reasons={data.reasons} />
            <TurnedDown series={data.series} />
          </div>
          <Notes key={`notes-${days}`} days={days} />
        </div>
      )}
    </div>
  )
}

function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  className?: string
}) {
  return (
    <div role="group" aria-label={label} className={cn('flex w-fit max-w-full flex-wrap gap-1 rounded-xl border border-line bg-surface p-1', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'min-h-9 rounded-lg px-3 text-sm font-medium transition-colors',
            o.value === value ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-2xl font-semibold text-ink">{value}</dd>
    </div>
  )
}

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl border border-line bg-surface p-4">
      <h2 className="text-sm font-semibold text-ink">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

/** "Fits" above the line, "does not fit" below it, on one scale. Hover, or focus and the arrow keys, reads a column. */
function OverTime({ buckets, unit }: { buckets: TimeBucket[]; unit: FeedbackSummary['unit'] }) {
  const [active, setActive] = useState<number | null>(null)
  const max = niceMax(Math.max(...buckets.map((b) => Math.max(b.up, b.down))))
  const current = active === null ? null : buckets[active]
  const last = buckets.length - 1

  function onKeyDown(e: React.KeyboardEvent) {
    const at = active ?? last
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[e.key]
    if (next === undefined) {
      if (e.key === 'Escape') setActive(null)
      return
    }
    e.preventDefault()
    setActive(Math.min(last, Math.max(0, next)))
  }

  return (
    <Panel title="Over time" note={`Replies and cards marked by readers, per ${unit}. Bangkok time.`}>
      <ul className="mb-3 flex flex-wrap gap-4 text-xs text-muted">
        <li className="flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-sm', UP_FILL)} aria-hidden /> Fits
        </li>
        <li className="flex items-center gap-1.5">
          <span className={cn('size-2.5 rounded-sm', DOWN_FILL)} aria-hidden /> Does not fit
        </li>
      </ul>

      <div className="flex gap-2">
        <div className="flex h-44 w-8 shrink-0 flex-col justify-between text-right text-[11px] leading-none text-muted tabular-nums" aria-hidden>
          <span>{max.toLocaleString()}</span>
          <span>0</span>
          <span>{max.toLocaleString()}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="group"
            tabIndex={0}
            aria-label={`Feedback per ${unit}. Use the left and right arrow keys to read each ${unit}.`}
            onKeyDown={onKeyDown}
            onFocus={() => setActive((a) => a ?? last)}
            onBlur={() => setActive(null)}
            onPointerLeave={() => setActive(null)}
            className="relative flex h-44 border-y border-line"
          >
            <span className="absolute inset-x-0 top-1/2 h-px bg-faint/60" aria-hidden />
            {buckets.map((b, i) => (
              <div
                key={b.start}
                aria-hidden
                onPointerEnter={() => setActive(i)}
                onPointerDown={() => setActive(i)}
                className={cn('flex h-full min-w-0 flex-1 flex-col items-center px-px', i === active && 'bg-surface-2')}
              >
                <div className="flex h-1/2 w-full max-w-6 items-end pb-px">
                  <span className={cn('w-full rounded-t-[4px]', UP_FILL)} style={{ height: `${(100 * b.up) / max}%` }} />
                </div>
                <div className="flex h-1/2 w-full max-w-6 items-start pt-px">
                  <span className={cn('w-full rounded-b-[4px]', DOWN_FILL)} style={{ height: `${(100 * b.down) / max}%` }} />
                </div>
              </div>
            ))}
            {current && active !== null && (
              <div
                aria-hidden
                className="pointer-events-none absolute top-2 z-10 rounded-lg border border-line bg-surface px-3 py-2 text-xs whitespace-nowrap shadow-lift"
                // On the side with room, so it never leaves the plot.
                style={
                  active <= last / 2
                    ? { left: `calc(${(100 * (active + 1)) / buckets.length}% + 4px)` }
                    : { right: `calc(${(100 * (buckets.length - active)) / buckets.length}% + 4px)` }
                }
              >
                <p className="text-muted">{bucketLabel(current, unit)}</p>
                {(['up', 'down'] as const).map((v) => (
                  <p key={v} className="mt-1 flex items-center gap-1.5">
                    <span className={cn('h-0.5 w-3', v === 'up' ? UP_FILL : DOWN_FILL)} />
                    <strong className="font-semibold text-ink tabular-nums">{current[v].toLocaleString()}</strong>
                    <span className="text-muted">{VERDICT_LABEL[v]}</span>
                  </p>
                ))}
              </div>
            )}
          </div>
          <div className="mt-1.5 flex justify-between text-[11px] text-muted">
            <span>{dayLabel(buckets[0].start)}</span>
            <span>{dayLabel(buckets[last].start)}</span>
          </div>
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {current && `${bucketLabel(current, unit)}: ${current.up} fits, ${current.down} does not fit`}
      </p>

      <details className="mt-3 text-xs">
        <summary className="w-fit cursor-pointer py-1 text-muted hover:text-ink">Show as a table</summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <table className="w-full max-w-sm text-left tabular-nums">
            <thead className="text-muted">
              <tr>
                <th scope="col" className="py-1 font-medium">{unit === 'week' ? 'Week' : 'Day'}</th>
                <th scope="col" className="py-1 text-right font-medium">Fits</th>
                <th scope="col" className="py-1 text-right font-medium">Does not fit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-ink">
              {buckets.map((b) => (
                <tr key={b.start}>
                  <th scope="row" className="py-1 font-normal">{bucketLabel(b, unit)}</th>
                  <td className="py-1 text-right">{b.up.toLocaleString()}</td>
                  <td className="py-1 text-right">{b.down.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  )
}

function Reasons({ reasons }: { reasons: FeedbackSummary['reasons'] }) {
  const max = Math.max(1, ...reasons.map((r) => r.count))
  return (
    <Panel title="Why it did not fit" note="A reason is optional for readers.">
      {reasons.length === 0 ? (
        <p className="text-sm text-muted">Nothing was marked as not fitting in this time.</p>
      ) : (
        <ul className="space-y-3">
          {reasons.map((r) => (
            <li key={r.reason} className="text-sm">
              <span className="text-ink">{REASON_LABEL[r.reason] ?? r.reason}</span>
              <span className="mt-1 flex items-center gap-2">
                <span
                  className={cn('h-2.5 rounded-r-[4px]', DOWN_FILL)}
                  style={{ width: `calc((100% - 3.5rem) * ${r.count / max})` }}
                  aria-hidden
                />
                <span className="text-xs text-muted tabular-nums">{r.count.toLocaleString()}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function TurnedDown({ series }: { series: TurnedDownSeries[] }) {
  return (
    <Panel
      title="Most often turned down"
      note="Counts cards marked “not this one”. The score change applies once 5 signed-in readers agree; “already read”, “not the one they meant” and “wrong information” do not count against a series."
    >
      {series.length === 0 ? (
        <p className="text-sm text-muted">No card was turned down in this time.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th scope="col" className="pb-2 font-medium">Series</th>
                <th scope="col" className="pb-2 pl-3 text-right font-medium">Turned down</th>
                <th scope="col" className="pb-2 pl-3 text-right font-medium">Already read</th>
                <th scope="col" className="pb-2 pl-3 text-right font-medium">Wrong info</th>
                <th scope="col" className="pb-2 pl-3 text-right font-medium">Score change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line text-ink tabular-nums">
              {series.map((s) => (
                <tr key={s.series_id}>
                  <th scope="row" className="min-w-36 py-2 font-normal">
                    <Link to={`/series/${s.series_id}`} className="line-clamp-2 hover:text-accent">
                      {s.title}
                    </Link>
                  </th>
                  <td className="py-2 pl-3 text-right font-medium">{s.total.toLocaleString()}</td>
                  <td className="py-2 pl-3 text-right text-muted">{s.already_read.toLocaleString()}</td>
                  <td className="py-2 pl-3 text-right text-muted">{s.wrong_info.toLocaleString()}</td>
                  <td className="py-2 pl-3 text-right text-muted">
                    {s.adjustment === 0 ? 'None' : `${s.adjustment > 0 ? '+' : '−'}${Math.abs(s.adjustment)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/**
 * What readers typed. All of it is untrusted: it is only ever a React text child, so markup and links in it stay
 * plain characters, and dir="auto" keeps right-to-left characters from reordering the text around them.
 */
function Notes({ days }: { days: number }) {
  const [verdict, setVerdict] = useState<Verdict | 'all'>('all')
  const [notesOnly, setNotesOnly] = useState(true)
  const [page, setPage] = useState(0)
  const list = useFeedbackList(days, verdict === 'all' ? null : verdict, notesOnly, page)
  const rows = list.data ?? []

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="mr-auto text-sm font-semibold text-ink">Newest feedback</h2>
        <label className="flex min-h-9 items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={notesOnly}
            onChange={(e) => {
              setNotesOnly(e.target.checked)
              setPage(0)
            }}
          />
          Only with a note
        </label>
        <Segmented
          label="Which feedback"
          options={[
            { value: 'all', label: 'All' },
            { value: 'up', label: VERDICT_LABEL.up },
            { value: 'down', label: VERDICT_LABEL.down },
          ]}
          value={verdict}
          onChange={(v) => {
            setVerdict(v)
            setPage(0)
          }}
        />
      </div>
      {list.isPending ? (
        <SkeletonRows rows={4} />
      ) : list.isError ? (
        <EmptyState
          compact
          icon={MessageSquareText}
          title="Could not load the feedback"
          description={errorMessage(list.error)}
          action={
            <Button variant="secondary" onClick={() => list.refetch()}>
              Retry
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState compact icon={MessageSquareText} title={notesOnly ? 'No written notes here' : 'No feedback here'} />
      ) : (
        <div className={cn('transition-opacity', list.isPlaceholderData && 'opacity-60')}>
          <ListCard>
            {rows.map((r, i) => (
              <NoteRow key={`${page}-${i}-${r.created_at}`} row={r} />
            ))}
          </ListCard>
          <Pagination page={page} pageSize={PAGE_SIZE} total={Number(rows[0].total)} onPage={setPage} />
        </div>
      )}
    </section>
  )
}

function NoteRow({ row }: { row: FeedbackRow }) {
  const Icon = row.verdict === 'up' ? ThumbsUp : ThumbsDown
  return (
    <li className="px-3 py-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink">
          <Icon className="size-3.5" aria-hidden />
          {VERDICT_LABEL[row.verdict]}
        </span>
        {row.reason && <Badge className="bg-surface-2 text-muted">{REASON_LABEL[row.reason] ?? row.reason}</Badge>}
        <span>{formatDate(row.created_at, { dateStyle: 'medium', timeStyle: 'short' })}</span>
        <span>{row.signed_in ? 'Signed in' : 'Guest'}</span>
      </div>
      {row.item_id && (
        <p className="mt-1 text-xs text-muted">
          About{' '}
          {row.item_title ? (
            <Link to={`/${row.item_kind}/${row.item_id}`} className="text-ink hover:text-accent">
              {row.item_title}
            </Link>
          ) : (
            'an item that is no longer in the catalog'
          )}
          {row.item_score !== null && `, shown as ${row.item_score}% match`}
        </p>
      )}
      {row.note && (
        <p dir="auto" className="mt-1.5 text-sm break-words whitespace-pre-wrap text-ink">
          {row.note}
        </p>
      )}
      <details className="mt-1.5 text-sm">
        <summary className="w-fit cursor-pointer py-1 text-xs text-muted hover:text-ink">Question and reply</summary>
        <div className="mt-1 space-y-2 rounded-xl bg-surface-2 p-3 break-words whitespace-pre-wrap text-ink">
          <p className="text-xs text-muted">Question</p>
          <p dir="auto">{row.question}</p>
          <p className="text-xs text-muted">Booky’s reply</p>
          <p dir="auto">{row.reply}</p>
        </div>
      </details>
    </li>
  )
}
