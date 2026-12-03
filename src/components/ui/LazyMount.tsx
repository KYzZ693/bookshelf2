import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Renders its children only once the block is about to scroll into view, and keeps them afterwards.
 * Until then a placeholder of the same height holds the space, so the scrollbar and the layout do
 * not jump. Used for the long list of genre shelves: only the first screen is built up front.
 */
export function LazyMount({
  children,
  minHeight,
  rootMargin = '700px 0px',
  className,
}: {
  children: ReactNode
  /** Height of the placeholder, close to the real block. */
  minHeight: number
  rootMargin?: string
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(() => typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    const el = ref.current
    if (shown || !el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true)
          io.disconnect()
        }
      },
      { rootMargin },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [shown, rootMargin])

  if (shown) return <>{children}</>
  return <div ref={ref} className={className} style={{ minHeight }} aria-hidden />
}
