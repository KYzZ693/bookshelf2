import type { CSSProperties } from 'react'
import './publisherShelf.css'

/**
 * Holds the publisher shelf's place, at its exact size, while the shelf's own chunk loads (it is kept out of
 * the initial JS). The shelf CSS is imported here, so it is in the initial CSS and the shelf paints at once.
 */
export function ShelfPlaceholder() {
  return (
    <div className="mt-4 sm:mt-7" aria-hidden>
      <div className="flex items-center justify-between gap-3 px-4 pb-2 sm:px-6 sm:pb-2.5 lg:px-8">
        <p className="font-serif text-xl leading-[1.3] text-ink">Publishers</p>
        <span className="skeleton hidden h-9 w-60 rounded-full md:block" />
        <span className="skeleton h-11 w-[150px] rounded-xl md:hidden" />
      </div>
      <div className="pshelf">
        {Array.from({ length: 16 }, (_, i) => (
          <span
            key={i}
            className="spine-sk skeleton"
            style={{ '--w-m': '42px', '--w-d': '32px', '--h-m': `${136 + ((i * 29) % 24)}px`, '--h-d': `${188 + ((i * 29) % 30)}px` } as CSSProperties}
          />
        ))}
      </div>
      <div className="pshelf-plank" />
    </div>
  )
}
