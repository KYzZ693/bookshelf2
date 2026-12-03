import { motion } from 'framer-motion'
import { AlertCircle } from 'lucide-react'
import { useCollectionStats } from '@/api/collection'
import { Skeleton } from '@/components/ui/Skeleton'
import { CATEGORY_LABEL, CATEGORY_ORDER, COVER_PALETTE } from '@/lib/labels'
import { errorMessage, formatPrice } from '@/lib/utils'

/** Statistics computed by get_collection_stats() from real collection rows. */
export function CollectionStats() {
  const { data, isPending, isError, error } = useCollectionStats()

  if (isError) {
    return (
      <p className="flex items-center gap-2 rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger" role="alert">
        <AlertCircle className="size-4" aria-hidden /> {errorMessage(error)}
      </p>
    )
  }

  const rows: { label: string; value: string | undefined; hint?: string }[] = [
    { label: 'Owned items', value: data && (data.owned_count ?? 0).toLocaleString() },
    { label: 'Wishlist items', value: data && (data.want_count ?? 0).toLocaleString() },
    { label: 'Series collected', value: data && (data.series_collected ?? 0).toLocaleString() },
    { label: 'Series completed', value: data && (data.series_completed ?? 0).toLocaleString(), hint: 'You own every regular volume' },
    { label: 'Collection value', value: data ? (formatPrice(data.owned_value ?? 0) ?? '—') : undefined },
    { label: 'Wishlist value', value: data ? (formatPrice(data.want_value ?? 0) ?? '—') : undefined },
  ]

  const breakdown = CATEGORY_ORDER.map((c) => ({ c, n: Number(data?.owned_by_type?.[c] ?? 0) })).filter((x) => x.n > 0)
  const max = Math.max(1, ...breakdown.map((b) => b.n))
  const ownedTotal = breakdown.reduce((s, b) => s + b.n, 0)

  return (
    <div className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
      <dl className="divide-y divide-line border-y border-line">
        {rows.map(({ label, value, hint }) => (
          <div key={label} className="flex items-baseline justify-between gap-4 py-3" title={hint}>
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="text-lg font-semibold text-ink tabular-nums">{isPending ? <Skeleton className="h-5 w-14" /> : value}</dd>
          </div>
        ))}
      </dl>

      <div>
        <h3 className="text-sm font-semibold text-ink">Owned by type</h3>
        <div className="mt-4 space-y-3.5">
          {isPending ? (
            Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-6 w-full" />)
          ) : breakdown.length === 0 ? (
            <p className="text-sm text-muted">Mark items as Owned to see how your shelf is made up.</p>
          ) : (
            breakdown.map(({ c, n }, i) => (
              <div key={c}>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="text-ink">{CATEGORY_LABEL[c]}</span>
                  <span className="text-muted tabular-nums">
                    {n.toLocaleString()} ({Math.round((n / ownedTotal) * 100)}%)
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                  <motion.div
                    className="h-full rounded-full"
                    style={{ backgroundColor: COVER_PALETTE[c][0] }}
                    initial={{ width: 0 }}
                    animate={{ width: `${(n / max) * 100}%` }}
                    transition={{ duration: 0.5, delay: i * 0.04, ease: 'easeOut' }}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
