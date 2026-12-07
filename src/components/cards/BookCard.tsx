import { memo, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Bookmark, Check, Loader2, Sparkles } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { Highlight } from '@/components/search/Highlight'
import { useCollectionToggle } from '@/api/collection'
import { prefetchBook } from '@/api/catalog'
import { useHoverIntent } from '@/hooks/useHoverIntent'
import { preloadBookPage } from '@/lib/preload'
import { rememberBook } from '@/lib/seeds'
import { cn, formatPrice, formatVolume } from '@/lib/utils'
import { CATEGORY_DOT, CATEGORY_LABEL, MERCH_LABEL } from '@/lib/labels'
import type { CollectionStatus, ItemCategory, ItemKind, MerchType } from '@/types/db'

export interface ItemCardData {
  id: string
  kind: ItemKind
  title: string
  image_url: string | null
  category: ItemCategory
  series_title?: string | null
  /** Lets the book page start the series' volume list at once, without waiting for the book. */
  series_id?: string | null
  volume_number?: number | null
  price?: number | null
  currency?: string | null
  merch_type?: MerchType | null
  edition_label?: string | null
  /** Publisher / manufacturer, shown on framed cards. */
  publisher_name?: string | null
  /** Artist / author line for artbooks. */
  creator?: string | null
  /** Publication or release date (already formatted). */
  date_label?: string | null
  /** Regular volumes: number of special editions that package this volume. */
  special_count?: number
  /** Replaces the title line, e.g. "Vol. 25" inside the book's own series. The full title stays as the tooltip. */
  caption?: { primary: string; secondary?: string | null }
}

/**
 * One catalog item.
 * - Books: book-shaped cover, links to the book page.
 * - Special editions: square, uncropped product photo.
 * - Merchandise: framed product photo (no spine), links to the merchandise preview.
 * - Artbooks: gallery-framed artwork, links to the artbook's page (no opening-book preview).
 *
 * Owned / Want: on pointers that hover, two buttons appear over the cover; on touch they are
 * always shown under the card as 44px targets.
 */
export const BookCard = memo(function BookCard({
  item,
  className,
  query,
  showSeries = true,
  showType = true,
  quickActions = true,
  eager,
}: {
  item: ItemCardData
  className?: string
  query?: string
  showSeries?: boolean
  /** Hide the type label where every card shares it (inside one series). */
  showType?: boolean
  quickActions?: boolean
  eager?: boolean
}) {
  const { current, toggle, pendingFor } = useCollectionToggle(item.kind, item.id, item.title)
  const queryClient = useQueryClient()
  // Resting on a book card (or focusing it) starts loading the book page, code and data. Merchandise has its own page.
  const remember = () => {
    if (item.kind !== 'book') return
    rememberBook({
      id: item.id,
      title: item.title,
      cover_url: item.image_url,
      category: item.category,
      volume_number: item.volume_number,
      series_id: item.series_id,
      series_title: item.series_title,
      publisher_name: item.publisher_name,
    })
  }
  const warm = useHoverIntent(() => {
    if (item.kind !== 'book') return
    remember()
    preloadBookPage()
    void prefetchBook(queryClient, item.id)
  })
  const isMerch = item.kind === 'merchandise'
  const isArtbook = item.kind === 'book' && item.category === 'artbook'
  const isSpecial = !isMerch && (item.category === 'special_edition' || !!item.edition_label)
  const typeLabel = isMerch ? MERCH_LABEL[item.merch_type ?? 'other'] : CATEGORY_LABEL[item.category]
  const price = formatPrice(item.price, item.currency ?? 'THB')
  const vol = formatVolume(item.volume_number)

  const act = (target: CollectionStatus) => (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    toggle(target)
  }
  const pending = (target: CollectionStatus) => pendingFor === target || (pendingFor === 'remove' && current === target)

  const ribbon = current && (
    <span
      className={cn(
        'absolute top-2 right-2 z-10 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold',
        current === 'owned' ? 'bg-accent text-accent-ink' : 'bg-want text-want-ink',
      )}
    >
      {current === 'owned' ? <Check className="size-3" aria-hidden /> : <Bookmark className="size-3" aria-hidden />}
      {current === 'owned' ? 'Owned' : 'Want'}
    </span>
  )

  // --- Picture --------------------------------------------------------------
  let picture: ReactNode
  if (isMerch) {
    picture = (
      <div className="rounded-xl border border-line bg-surface p-2 transition-colors group-hover:border-faint">
        <div className="overflow-hidden rounded-lg bg-[#f6f4f0] dark:bg-[#26241f]">
          <CoverImage
            src={item.image_url}
            title={item.title}
            subtitle={typeLabel}
            category="merchandise"
            eager={eager}
            plain
            fit="contain"
            rounded="rounded-lg"
            aspect="aspect-[4/5]"
            className="transition-transform duration-300 group-hover:scale-[1.03]"
          />
        </div>
      </div>
    )
  } else if (isArtbook) {
    picture = (
      // Gallery frame: dark moulding + cream mat, so artbooks read as artwork, not products.
      <div className="rounded-[6px] bg-[#2b2620] p-[7px]">
        <div className="bg-[#f4efe4] p-[9%] shadow-[inset_0_1px_3px_rgb(0_0_0/0.25)]">
          <CoverImage
            src={item.image_url}
            title={item.title}
            subtitle={typeLabel}
            category="artbook"
            eager={eager}
            plain
            fit="contain"
            rounded="rounded-[2px]"
            aspect="aspect-[4/5]"
          />
        </div>
      </div>
    )
  } else {
    picture = (
      <CoverImage
        src={item.image_url}
        title={item.title}
        subtitle={vol ? `Vol. ${vol}` : typeLabel}
        category={item.category}
        eager={eager}
        aspect={isSpecial ? 'aspect-square' : 'aspect-[2/3]'}
        fit={isSpecial ? 'contain' : 'cover'}
        className="transition-shadow duration-200 group-hover:shadow-lift"
      />
    )
  }

  const titleClass = 'line-clamp-2 text-[13px] leading-[1.5] font-semibold text-ink group-hover:text-accent'
  const meta = (
    <div className={cn('space-y-0.5', isMerch || isArtbook ? 'mt-3' : 'mt-2.5')}>
      {item.caption ? (
        <>
          <h3 className={titleClass} title={item.title}>
            {item.caption.primary}
          </h3>
          {item.caption.secondary && <p className="line-clamp-1 text-xs leading-[1.5] text-muted">{item.caption.secondary}</p>}
        </>
      ) : (
        <h3 className={titleClass}>{query ? <Highlight text={item.title} query={query} /> : item.title}</h3>
      )}
      {showSeries && item.series_title && (
        <p className="truncate text-xs leading-[1.5] text-muted">
          {query ? <Highlight text={item.series_title} query={query} /> : item.series_title}
        </p>
      )}
      {(isMerch || isArtbook) && (item.creator || item.publisher_name || item.date_label) && (
        <p className="truncate text-xs leading-[1.5] text-muted">{[item.creator, item.publisher_name, item.date_label].filter(Boolean).join(' · ')}</p>
      )}
      {(showType || item.edition_label || price) && (
        <p className="flex items-center gap-1.5 pt-0.5 text-xs leading-[1.5] text-muted">
          {showType && (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('size-1.5 shrink-0 rounded-full', CATEGORY_DOT[isMerch ? 'merchandise' : item.category])} aria-hidden />
              <span className="truncate">{typeLabel}</span>
            </span>
          )}
          {item.edition_label && !showType && <span className="truncate font-medium text-special">{item.edition_label}</span>}
          {price && <span className={cn('shrink-0 font-medium text-ink tabular-nums', (showType || !!item.edition_label) && 'ml-auto')}>{price}</span>}
        </p>
      )}
    </div>
  )

  const touchActions = quickActions && (
    <div className="mt-1.5 hidden gap-1.5 [@media(hover:none)]:flex">
      <TouchButton active={current === 'owned'} pending={pending('owned')} onClick={act('owned')} label="Owned" icon={<Check className="size-3.5" aria-hidden />} tone="owned" />
      <TouchButton active={current === 'want'} pending={pending('want')} onClick={act('want')} label="Want" icon={<Bookmark className="size-3.5" aria-hidden />} tone="want" />
    </div>
  )

  const hoverActions = quickActions && (
    <div className="absolute inset-x-2 bottom-2 hidden gap-1.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:hover)]:flex">
      <HoverButton active={current === 'owned'} pending={pending('owned')} onClick={act('owned')} label="Owned" icon={<Check className="size-3.5" aria-hidden />} tone="owned" />
      <HoverButton active={current === 'want'} pending={pending('want')} onClick={act('want')} label="Want" icon={<Bookmark className="size-3.5" aria-hidden />} tone="want" />
    </div>
  )

  const href = item.kind === 'book' ? `/book/${item.id}` : `/merch/${item.id}`
  return (
    <div className={cn('group relative w-full', className)}>
      <Link to={href} {...warm} onClick={remember} className="block rounded-lg focus-visible:outline-offset-4">
        <div className="relative transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
          {picture}
          {!!item.special_count && (
            <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-md bg-special px-1.5 py-0.5 text-[11px] font-semibold text-special-ink [@media(hover:hover)]:group-hover:opacity-0">
              <Sparkles className="size-3" aria-hidden /> {item.special_count > 1 ? `${item.special_count} special` : 'Special'}
            </span>
          )}
          {ribbon}
          {hoverActions}
        </div>
        {meta}
      </Link>
      {/* Outside the link: separate, real controls. */}
      {touchActions}
    </div>
  )
})

function TouchButton({
  active,
  pending,
  onClick,
  label,
  icon,
  tone,
}: {
  active: boolean
  pending: boolean
  onClick: (e: MouseEvent) => void
  label: string
  icon: ReactNode
  tone: 'owned' | 'want'
}) {
  // 44px hit area around a 32px visual button.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={active ? `Remove from ${label}` : `Mark as ${label}`}
      className="flex h-11 flex-1 items-center"
    >
      <span
        className={cn(
          'flex h-8 w-full items-center justify-center gap-1 rounded-lg border text-xs font-medium transition-colors',
          active ? (tone === 'owned' ? 'border-accent bg-accent text-accent-ink' : 'border-want bg-want text-want-ink') : 'border-line bg-surface text-ink',
        )}
      >
        {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : icon}
        {label}
      </span>
    </button>
  )
}

function HoverButton({
  active,
  pending,
  onClick,
  label,
  icon,
  tone,
}: {
  active: boolean
  pending: boolean
  onClick: (e: MouseEvent) => void
  label: string
  icon: ReactNode
  tone: 'owned' | 'want'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={active ? `Remove from ${label}` : `Mark as ${label}`}
      className={cn(
        'flex h-8 flex-1 items-center justify-center gap-1 rounded-md text-xs font-semibold transition-colors',
        active ? (tone === 'owned' ? 'bg-accent text-accent-ink' : 'bg-want text-want-ink') : 'bg-white text-[#1a1814] hover:bg-[#f0ede6]',
      )}
    >
      {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : icon}
      {label}
    </button>
  )
}
