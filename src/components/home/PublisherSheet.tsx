import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Search } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import type { Publisher } from '@/types/db'

// Same as the shelf's helpers; kept here so this lazy chunk imports nothing from the initial bundle's modules.
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
const publisherHref = (p: Publisher) => `/search?publishers=${p.id}`

/** "All publishers" on phones: a bottom sheet. Lazy, loaded on the first tap (or hover/focus) of its button. */
export default function PublisherSheet({ open, onClose, publishers }: { open: boolean; onClose: () => void; publishers: Publisher[] }) {
  return (
    <Modal open={open} onClose={onClose} title="Publishers" description={`${publishers.length} publishers, A to Z`}>
      <PublisherList publishers={publishers} onPick={onClose} />
    </Modal>
  )
}

/** The phone sheet: a filter field over every publisher, grouped by first letter. */
function PublisherList({ publishers, onPick }: { publishers: Publisher[]; onPick: () => void }) {
  const [q, setQ] = useState('')
  const t = norm(q)
  const list = t ? publishers.filter((p) => norm(p.name).includes(t)) : publishers
  const groups = new Map<string, Publisher[]>()
  for (const p of list) {
    const k = /[a-z]/i.test(p.name[0] ?? '') ? p.name[0].toUpperCase() : '0–9'
    groups.set(k, [...(groups.get(k) ?? []), p])
  }

  return (
    <div className="-mt-1">
      <label className="sticky top-0 z-10 -mx-5 -mt-4 flex items-center gap-2 border-b border-line bg-surface px-5 py-3">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="sr-only">Find a publisher</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find a publisher…"
          autoComplete="off"
          enterKeyHint="search"
          className="h-11 min-w-0 flex-1 bg-transparent text-base text-ink placeholder:text-faint focus:outline-none"
        />
      </label>
      {list.length === 0 ? (
        <p className="py-6 text-sm text-muted">No publisher matches “{q}”.</p>
      ) : (
        [...groups].map(([letter, ps]) => (
          <section key={letter} className="pt-3">
            <h3 className="pb-1 font-serif text-lg text-faint">{letter}</h3>
            <ul>
              {ps.map((p) => (
                <li key={p.id}>
                  <Link
                    to={publisherHref(p)}
                    onClick={onPick}
                    className="flex min-h-12 items-center justify-between gap-3 border-b border-line text-[15px] text-ink last:border-0 hover:text-accent"
                  >
                    <span className="truncate">{p.name}</span>
                    <span className="shrink-0 text-xs text-muted tabular-nums">{(p.series_count ?? 0).toLocaleString()} series</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}
