import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Horizontally scrollable row with snap points, edge fades, and arrow buttons
 * on pointer devices. Touch devices simply swipe.
 */
export function HorizontalBookCarousel({
  children,
  className,
  ariaLabel,
  onNearEnd,
  inset = 'page',
}: {
  children: ReactNode
  className?: string
  ariaLabel?: string
  /** Called when the row is scrolled close to its last card: the owner can add more cards. */
  onNearEnd?: () => void
  /** 'page' (default) bleeds to the page padding; 'panel' uses the 16 / 20 px padding of a dialog and fades into the panel colour. */
  inset?: 'page' | 'panel'
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)
  const nearEnd = useRef(onNearEnd)
  nearEnd.current = onNearEnd

  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    setCanLeft(el.scrollLeft > 4)
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
    if (el.scrollLeft + el.clientWidth > el.scrollWidth - el.clientWidth * 1.5) nearEnd.current?.()
  }, [])

  // The cards are fixed width, so the row only gets longer or shorter when the number of cards changes.
  const count = Children.count(children)
  useEffect(() => {
    update()
  }, [update, count])

  // Subscribed once (not on every parent render).
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [update])

  // At most one measurement per frame while scrolling.
  const frame = useRef(0)
  const onScroll = useCallback(() => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      update()
    })
  }, [update])
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const scroll = (dir: 1 | -1) => {
    const el = ref.current
    if (!el) return
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' })
  }

  return (
    <div className={cn('group/carousel relative', className)}>
      <div
        ref={ref}
        onScroll={onScroll}
        role="list"
        aria-label={ariaLabel}
        className={cn(
          'no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pt-1 pb-3 sm:gap-4',
          inset === 'panel'
            ? 'scroll-px-4 px-4 sm:scroll-px-5 sm:px-5'
            : 'scroll-px-4 px-4 sm:scroll-px-6 sm:px-6 lg:scroll-px-8 lg:px-8',
        )}
      >
        {children}
        <div className="w-px shrink-0" aria-hidden />
      </div>

      {/* edge fades */}
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 left-0 w-10 bg-gradient-to-r to-transparent transition-opacity',
          inset === 'panel' ? 'from-surface' : 'from-paper',
          canLeft ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        aria-hidden
        className={cn(
          'pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l to-transparent transition-opacity',
          inset === 'panel' ? 'from-surface' : 'from-paper',
          canRight ? 'opacity-100' : 'opacity-0',
        )}
      />

      <ArrowButton side="left" visible={canLeft} inset={inset} onClick={() => scroll(-1)} />
      <ArrowButton side="right" visible={canRight} inset={inset} onClick={() => scroll(1)} />
    </div>
  )
}

function ArrowButton({ side, visible, inset, onClick }: { side: 'left' | 'right'; visible: boolean; inset: 'page' | 'panel'; onClick: () => void }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight
  return (
    <button
      onClick={onClick}
      tabIndex={visible ? 0 : -1}
      aria-label={side === 'left' ? 'Scroll left' : 'Scroll right'}
      className={cn(
        'absolute top-[38%] z-10 hidden size-10 -translate-y-1/2 place-items-center rounded-full border border-line bg-surface text-ink shadow-lift transition-[opacity,transform,color] duration-200 hover:scale-105 hover:text-accent [@media(hover:hover)]:grid',
        inset === 'panel' ? (side === 'left' ? 'left-3' : 'right-3') : side === 'left' ? 'left-2 lg:left-4' : 'right-2 lg:right-4',
        visible ? 'opacity-0 group-hover/carousel:opacity-100 focus-visible:opacity-100' : 'pointer-events-none opacity-0',
      )}
    >
      <Icon className="size-5" />
    </button>
  )
}

/** Fixed-width slot for a card inside the carousel. `width` replaces the default widths (a compact row of small cards). */
export function CarouselItem({ children, className, width = 'w-[122px] sm:w-[148px] lg:w-[160px]' }: { children: ReactNode; className?: string; width?: string }) {
  return (
    <div role="listitem" className={cn('shrink-0 snap-start', width, className)}>
      {children}
    </div>
  )
}
