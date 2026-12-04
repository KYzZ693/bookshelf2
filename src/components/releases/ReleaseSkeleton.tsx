import { Skeleton } from '@/components/ui/Skeleton'
import { cn } from '@/lib/utils'

const PAD = 'px-4 sm:px-6 lg:px-8'

/** Same geometry as a real ReleaseCard (cover, two title lines, volume line), so content swaps in without a shift. */
function CardSkeleton({ className }: { className?: string }) {
  return (
    <div className={className} aria-hidden>
      <Skeleton className="aspect-[2/3] w-full rounded-lg" />
      <div className="mt-2.5 space-y-1.5">
        <Skeleton className="h-3.5 w-11/12" />
        <Skeleton className="h-3.5 w-2/3" />
        <Skeleton className="mt-1.5 h-3 w-1/2" />
      </div>
    </div>
  )
}

/** One publisher row: a header line and a row of cards (the page's rows and the home row). */
export function ReleaseRowSkeleton({ title = true, count = 8 }: { title?: boolean; count?: number }) {
  return (
    <div aria-hidden>
      {title && (
        <div className={cn('flex min-h-11 items-center', PAD)}>
          <Skeleton className="h-5 w-48" />
        </div>
      )}
      <div className={cn('flex gap-3 overflow-hidden pt-1 pb-3 sm:gap-4', PAD)}>
        {Array.from({ length: count }).map((_, i) => (
          <CardSkeleton key={i} className="w-[122px] shrink-0 sm:w-[148px] lg:w-[160px]" />
        ))}
      </div>
    </div>
  )
}

/** The one-publisher grid (header + wrapping cards). */
export function ReleaseGridSkeleton({ count = 14 }: { count?: number }) {
  return (
    <div aria-hidden>
      <div className={cn('flex min-h-11 items-center', PAD)}>
        <Skeleton className="h-5 w-40" />
      </div>
      <div className={cn('grid grid-cols-3 gap-x-3 gap-y-6 pt-1 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7', PAD)}>
        {Array.from({ length: count }).map((_, i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    </div>
  )
}
