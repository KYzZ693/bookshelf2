import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'

export function Logo({ className }: { className?: string }) {
  return (
    <Link to="/" className={cn('inline-flex min-h-11 items-center font-serif text-[1.6rem] leading-none tracking-tight text-ink', className)} aria-label="Book Shelf home" translate="no">
      Book<span className="text-accent">Shelf</span>
    </Link>
  )
}
