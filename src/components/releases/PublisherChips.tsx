import { cn } from '@/lib/utils'

export interface PublisherChip {
  id: string | null
  name: string
  count: number
}

/** Chips need to be selectable as one element each: the null id (no publisher) uses this stand-in in `value`/`onChange`. */
export const NO_PUBLISHER = 'none'
export const chipId = (id: string | null) => id ?? NO_PUBLISHER

/**
 * Single-choice publisher filter: "All N" first, then the publishers by count. `aria-pressed` buttons in a labelled
 * group (it is a filter, not a tablist). One line that scrolls sideways on small screens, wrapping from `sm`. The chip
 * looks about 32 px tall and its hit area is 44 px on touch screens (36 px on pointer devices, as on the home page).
 * State changes are instant: it is a frequent action.
 */
export function PublisherChips({
  groups,
  total,
  value,
  onChange,
  label = 'Publisher',
  className,
}: {
  groups: PublisherChip[]
  total: number
  /** The selected publisher (see chipId), or null for All. */
  value: string | null
  onChange: (id: string | null) => void
  label?: string
  className?: string
}) {
  return (
    <div role="group" aria-label={label} className={cn('no-scrollbar flex items-center overflow-x-auto px-1 sm:flex-wrap sm:overflow-visible', className)}>
      <Chip pressed={value === null} onClick={() => onChange(null)} name="All" count={total} />
      {groups.map((g) => (
        <Chip key={chipId(g.id)} pressed={value === chipId(g.id)} onClick={() => onChange(chipId(g.id))} name={g.name} count={g.count} />
      ))}
    </div>
  )
}

export function Chip({ pressed, onClick, name, count }: { pressed: boolean; onClick: () => void; name: string; count?: number }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      // The visible pill is the inner span (32 px); the button around it is the 44 px target.
      className="group/chip flex min-h-11 shrink-0 items-center px-0.5 focus-visible:outline-none sm:min-h-10"
    >
      <span
        className={cn(
          'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium whitespace-nowrap transition-colors group-focus-visible/chip:outline-2 group-focus-visible/chip:outline-offset-2 group-focus-visible/chip:outline-accent',
          pressed ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface text-ink group-hover/chip:border-accent/60',
        )}
      >
        {name}
        {count !== undefined && <span className={cn('tabular-nums', pressed ? 'text-accent-ink/80' : 'text-muted')}>{count.toLocaleString('en-GB')}</span>}
      </span>
    </button>
  )
}
