import { releaseGridSizes } from './sizes'
import { ReleaseCard } from './ReleaseCard'
import type { ReleaseItem } from '@/lib/releases'
import { cn } from '@/lib/utils'

/** The same cards as a wrapping grid (one publisher selected). 3 columns on phones, up to 7 from `xl`. */
export function ReleaseGrid({
  items,
  eagerCount = 0,
  className,
  ariaLabel,
}: {
  items: ReleaseItem[]
  eagerCount?: number
  className?: string
  ariaLabel?: string
}) {
  return (
    <div
      role="list"
      aria-label={ariaLabel}
      className={cn('grid grid-cols-3 gap-x-3 gap-y-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7', className)}
    >
      {items.map((item, i) => (
        <div role="listitem" key={item.key}>
          <ReleaseCard item={item} size="md" eager={i < eagerCount} sizes={releaseGridSizes} />
        </div>
      ))}
    </div>
  )
}
