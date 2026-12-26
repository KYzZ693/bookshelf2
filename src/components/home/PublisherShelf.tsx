import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { List, Search } from 'lucide-react'
import { hasSeries, usePublishers } from '@/api/catalog'
import { useCollectionStats } from '@/api/collection'
import { useAuth } from '@/contexts/AuthContext'
import { Modal } from '@/components/ui/Modal'
import { PUBLISHER_CLOTH, PUBLISHER_LOGOS, publisherSlug } from './publisherColors'
import type { Publisher } from '@/types/db'
import './publisherShelf.css'

/** Plain cloth for publishers with no known brand colour: quiet neutrals, so they never pass for a brand. [cloth, text] */
const PLAIN: [string, string][] = [
  ['#4a5560', '#f3efe6'],
  ['#d9ccb0', '#1a1814'],
  ['#6b6459', '#f3efe6'],
  ['#3d3a35', '#f3efe6'],
]

function hash(s: string) {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
const publisherHref = (p: Publisher) => `/search?publishers=${p.id}`
const LOGO_BASE = `${import.meta.env.BASE_URL}publisher-logos/`

type SpineStyle = CSSProperties & Record<'--sp' | '--sp-ink' | '--w-m' | '--w-d' | '--h-m' | '--h-d', string> & { '--band'?: string }

/**
 * Size and cloth are worked out from the publisher, so a spine looks the same on every visit: the publisher's
 * brand colour where we know it, otherwise a plain cloth. Thicker spines for publishers with more series;
 * heights vary a little, like a real shelf.
 */
function spineStyle(p: Publisher, i: number, prevPlain: number): { style: SpineStyle; plain: number } {
  const brand = PUBLISHER_CLOTH[p.name.toLowerCase()]
  let plain = -1
  if (!brand) {
    plain = hash(p.id) % PLAIN.length
    if (plain === prevPlain) plain = (plain + 1) % PLAIN.length
  }
  const [cloth, text, band] = brand ?? PLAIN[plain]
  const share = Math.min(p.series_count ?? 0, 500) / 500
  const jitter = (p.name.length * 13 + i * 29) % 30
  return {
    plain,
    style: {
      '--sp': cloth,
      '--sp-ink': text,
      ...(band && { '--band': band }),
      // Phones: at least 40 px wide, so each spine is an easy tap.
      '--w-m': `${40 + Math.round(share * 8)}px`,
      '--w-d': `${28 + Math.round(share * 14)}px`,
      '--h-m': `${132 + Math.round(jitter * 0.8)}px`,
      '--h-d': `${186 + jitter}px`,
    },
  }
}

/** The home hero's shelf: every publisher as a spine; a signed-in reader's own shelf stands at the left end. */
export function PublisherShelf() {
  const { data: all, isPending } = usePublishers()
  const publishers = useMemo(
    () => (all ?? []).filter(hasSeries).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
    [all],
  )
  const [find, setFind] = useState('')
  const [listOpen, setListOpen] = useState(false)
  const shelfRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const typeahead = useRef({ text: '', timer: 0 })

  const term = norm(find)
  const hits = useMemo(() => (term ? new Set(publishers.filter((p) => norm(p.name).includes(term)).map((p) => p.id)) : null), [publishers, term])

  if (!isPending && !publishers.length) return null

  const spines = () => Array.from(shelfRef.current?.querySelectorAll<HTMLAnchorElement>('a.spine') ?? [])

  function focusSpine(el: HTMLAnchorElement | undefined) {
    if (!el) return
    for (const s of spines()) s.tabIndex = -1
    el.tabIndex = 0
    el.focus({ preventScroll: true })
    el.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }

  // One Tab stop for the whole shelf: arrows walk along it, Home/End jump, letters find a publisher.
  function onShelfKey(e: KeyboardEvent<HTMLDivElement>) {
    const list = spines()
    const i = list.indexOf(document.activeElement as HTMLAnchorElement)
    if (i < 0) return
    let next: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(list.length - 1, i + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, i - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = list.length - 1
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const ta = typeahead.current
      window.clearTimeout(ta.timer)
      ta.text += e.key.toLowerCase()
      ta.timer = window.setTimeout(() => (ta.text = ''), 700)
      const found = list.findIndex((s) => (s.dataset.name ?? '').toLowerCase().startsWith(ta.text))
      if (found >= 0) next = found
    }
    if (next !== null) {
      e.preventDefault()
      focusSpine(list[next])
    }
  }

  function onFind(value: string) {
    setFind(value)
    const t = norm(value)
    if (!t) return
    const first = publishers.find((p) => norm(p.name).includes(t))
    const el = first && shelfRef.current?.querySelector<HTMLElement>(`[data-id="${first.id}"]`)
    el?.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }

  let prevPlain = -1
  return (
    <div className="mt-4 sm:mt-7">
      <div className="flex items-center justify-between gap-3 px-4 pb-2 sm:px-6 sm:pb-2.5 lg:px-8">
        <h2 id="publisher-shelf" className="flex items-baseline gap-1.5 font-serif text-xl leading-[1.3] text-ink">
          Publishers
          {!isPending && <span className="font-sans text-[13px] text-muted tabular-nums">{publishers.length}</span>}
        </h2>
        {/* Desktop: lift matching spines. Phones: a searchable list in a sheet. */}
        <label className="hidden h-9 w-60 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-faint focus-within:border-accent md:flex">
          <Search className="size-4 shrink-0" aria-hidden />
          <span className="sr-only">Find a publisher on the shelf</span>
          <input
            type="search"
            value={find}
            onChange={(e) => onFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFind('')
              if (e.key === 'Enter') {
                const first = publishers.find((p) => hits?.has(p.id))
                if (first) navigate(publisherHref(first))
              }
            }}
            placeholder="Find a publisher…"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-ink placeholder:text-faint focus:outline-none [&::-webkit-search-cancel-button]:hidden"
          />
        </label>
        <button
          type="button"
          onClick={() => setListOpen(true)}
          aria-haspopup="dialog"
          className="inline-flex h-11 items-center gap-1.5 rounded-xl border border-line bg-surface px-3.5 text-sm font-medium text-ink active:scale-[0.97] md:hidden"
        >
          <List className="size-4 text-muted" aria-hidden />
          All publishers
        </button>
      </div>

      <div
        ref={shelfRef}
        className="pshelf"
        role="list"
        aria-labelledby="publisher-shelf"
        aria-describedby="publisher-shelf-help"
        aria-busy={isPending || undefined}
        onKeyDown={onShelfKey}
      >
        <OwnShelf />
        {isPending
          ? Array.from({ length: 16 }, (_, i) => (
              <span
                key={i}
                className="spine-sk skeleton"
                style={{ '--w-m': '42px', '--w-d': '30px', '--h-m': `${120 + ((i * 29) % 24)}px`, '--h-d': `${170 + ((i * 29) % 30)}px` } as CSSProperties}
                aria-hidden
              />
            ))
          : publishers.map((p, i) => {
              const { style, plain } = spineStyle(p, i, prevPlain)
              prevPlain = plain
              const count = p.series_count ?? 0
              const slug = publisherSlug(p.name)
              const logo = PUBLISHER_LOGOS.has(slug)
              return (
                <Link
                  key={p.id}
                  to={publisherHref(p)}
                  role="listitem"
                  className={logo ? 'spine has-logo' : 'spine'}
                  style={style}
                  tabIndex={i === 0 ? 0 : -1}
                  data-id={p.id}
                  data-name={p.name}
                  data-hit={hits?.has(p.id) || undefined}
                  data-dim={(hits && !hits.has(p.id)) || undefined}
                  aria-label={`${p.name}, ${count.toLocaleString()} series`}
                >
                  <b>{p.name}</b>
                  {logo && <img src={`${LOGO_BASE}${slug}.webp`} alt="" width={64} height={64} loading="lazy" decoding="async" />}
                  <small aria-hidden>{count}</small>
                </Link>
              )
            })}
      </div>
      <div className="pshelf-plank" aria-hidden />
      <p id="publisher-shelf-help" className="sr-only">
        Use the arrow keys to move along the shelf. Type a letter to jump to a publisher.
      </p>

      <Modal open={listOpen} onClose={() => setListOpen(false)} title="Publishers" description={`${publishers.length} publishers, A to Z`}>
        <PublisherList publishers={publishers} onPick={() => setListOpen(false)} />
      </Modal>
    </div>
  )
}

/** Signed in: owned and wanted stand at the left end of the shelf, behind a bookend. */
function OwnShelf() {
  const { user } = useAuth()
  const stats = useCollectionStats()
  if (!user || !stats.data) return null
  const owned = stats.data.owned_count ?? 0
  const want = stats.data.want_count ?? 0
  const own = (w: string, h: [number, number]) => ({ '--w-m': w, '--w-d': w, '--h-m': `${h[0]}px`, '--h-d': `${h[1]}px` }) as CSSProperties

  return (
    <>
      {owned + want === 0 ? (
        <p className="pshelf-empty" role="listitem">
          Your shelf is empty. Open any volume and mark it Owned or Want.
        </p>
      ) : (
        <>
          <Link to="/collection" role="listitem" tabIndex={-1} className="spine spine-own" style={own('50px', [146, 190])} data-name="" aria-label={`Your shelf: ${owned.toLocaleString()} owned`}>
            <b>{owned.toLocaleString()} owned</b>
            <small aria-hidden>You</small>
          </Link>
          <Link
            to="/collection?tab=want"
            role="listitem"
            tabIndex={-1}
            className="spine spine-own spine-want"
            style={own('50px', [136, 176])}
            data-name=""
            aria-label={`Your wishlist: ${want.toLocaleString()} wanted`}
          >
            <b>{want.toLocaleString()} wanted</b>
            <small aria-hidden>You</small>
          </Link>
        </>
      )}
      <hr aria-hidden />
    </>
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
