import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Clock, X } from 'lucide-react'
import { useRecentSearches } from '@/hooks/useRecentSearches'
import type { RecentSearch } from '@/lib/recentSearches'
import { cn } from '@/lib/utils'

/**
 * The "Recent searches" list: one row per query with a remove button, and "Clear" for all of them.
 * The same list is used by the navbar dropdown, the search page and the home page.
 */
export function RecentSearchList({
  items,
  active = -1,
  onSelect,
  onRemove,
  onClear,
  className,
}: {
  items: RecentSearch[]
  /** Row highlighted by the arrow keys (-1 = none). */
  active?: number
  onSelect: (q: string) => void
  onRemove: (q: string) => void
  onClear: () => void
  className?: string
}) {
  if (!items.length) return null
  return (
    // Pressing a row must not take the focus from the input: the list only shows while it is focused.
    <div role="group" aria-label="Recent searches" className={className} onMouseDown={(e) => e.preventDefault()}>
      <div className="flex items-center justify-between pr-1 pl-2.5">
        <p className="text-xs font-semibold text-muted">Recent searches</p>
        <button
          type="button"
          onClick={onClear}
          className="min-h-11 rounded-md px-2 text-xs font-semibold text-muted underline-offset-2 hover:text-ink hover:underline sm:min-h-8"
        >
          Clear
        </button>
      </div>
      <ul>
        {items.map((item, i) => (
          <li key={item.q} className={cn('flex items-center rounded-xl transition-colors', i === active ? 'bg-surface-2' : 'hover:bg-surface-2')}>
            <button
              type="button"
              onClick={() => onSelect(item.q)}
              aria-current={i === active || undefined}
              className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pr-1 pl-2.5 text-left"
            >
              <Clock className="size-4 shrink-0 text-muted" aria-hidden />
              <span className="truncate text-sm text-ink">{item.q}</span>
            </button>
            <button
              type="button"
              onClick={() => onRemove(item.q)}
              aria-label={`Remove "${item.q}" from recent searches`}
              className="grid size-11 shrink-0 place-items-center rounded-xl text-muted hover:text-ink"
            >
              <X className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Wraps a search form: while its input is focused and empty, the recent searches float under it.
 * Arrow keys move through the rows, Enter opens the highlighted one, Escape hides the list.
 */
export function RecentSearchField({
  empty,
  onPick,
  children,
  className,
}: {
  /** The input holds no text. */
  empty: boolean
  /** A row was chosen (it is already back on top of the list). */
  onPick: (q: string) => void
  children: ReactNode
  className?: string
}) {
  const { items, record, remove, clear } = useRecentSearches()
  const boxRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState(-1)
  const open = focused && empty && items.length > 0

  function pick(q: string) {
    record(q)
    setFocused(false)
    setActive(-1)
    onPick(q)
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!open || !(e.target instanceof HTMLInputElement)) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => Math.min(items.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(-1, i - 1))
    } else if (e.key === 'Enter' && active >= 0 && items[active]) {
      e.preventDefault() // not a form submit: the row is the search
      pick(items[active].q)
    } else if (e.key === 'Escape') {
      setFocused(false)
      setActive(-1)
    }
  }

  return (
    <div
      ref={boxRef}
      className={cn('relative', className)}
      onFocus={(e) => {
        // Only the text input opens the list, not the other buttons of the form. The Tab key may pass over
        // those buttons on its way from the input to the rows, so they do not close it either.
        const inList = panelRef.current?.contains(e.target) ?? false
        if (!inList) setActive(-1)
        if (e.target instanceof HTMLInputElement) setFocused(true)
      }}
      onBlur={(e) => {
        if (!boxRef.current?.contains(e.relatedTarget)) setFocused(false)
      }}
      // Pressing another control of the form (the filter button) puts the list away.
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement) && !panelRef.current?.contains(e.target as Node)) setFocused(false)
      }}
      // A click in the input that already has the focus brings the list back after Escape.
      onClick={(e) => {
        if (e.target instanceof HTMLInputElement) setFocused(true)
      }}
      onKeyDown={onKeyDown}
    >
      {children}
      {open && (
        <div ref={panelRef} className="absolute inset-x-0 top-full z-30 mt-2 rounded-2xl border border-line bg-surface p-1.5 shadow-lift">
          <RecentSearchList items={items} active={active} onSelect={pick} onRemove={remove} onClear={clear} />
        </div>
      )}
    </div>
  )
}
