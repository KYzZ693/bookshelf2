import { useSearchParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { useCollectionStats } from '@/api/collection'
import { CollectionGrid } from '@/components/profile/CollectionGrid'
import { PageContainer, PageHeader } from '@/components/layout/PageContainer'
import { cn } from '@/lib/utils'
import type { CollectionStatus } from '@/types/db'

export default function CollectionPage() {
  const [params, setParams] = useSearchParams()
  const tab: CollectionStatus = params.get('tab') === 'want' ? 'want' : 'owned'
  const stats = useCollectionStats()

  const tabs: { value: CollectionStatus; label: string; n?: number }[] = [
    { value: 'owned', label: 'Owned', n: stats.data?.owned_count },
    { value: 'want', label: 'Wishlist', n: stats.data?.want_count },
  ]

  return (
    <PageContainer wide>
      <PageHeader title="My collection" />

      <div role="tablist" aria-label="Collection" className="mb-6 flex gap-1 border-b border-line">
        {tabs.map(({ value, label, n }) => (
          <button
            key={value}
            role="tab"
            aria-selected={tab === value}
            onClick={() => setParams(value === 'want' ? { tab: 'want' } : {}, { replace: true })}
            className={cn('relative -mb-px flex min-h-11 items-center gap-2 px-4 text-sm font-medium transition-colors', tab === value ? 'text-ink' : 'text-muted hover:text-ink')}
          >
            {label}
            {n !== undefined && <span className="text-xs font-normal text-muted tabular-nums">{n.toLocaleString()}</span>}
            {tab === value && <motion.span layoutId="collection-tab" className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />}
          </button>
        ))}
      </div>

      <CollectionGrid key={tab} status={tab} />
    </PageContainer>
  )
}
