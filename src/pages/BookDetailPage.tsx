import { lazy, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AlertCircle, ArrowLeft, ChevronLeft, ChevronRight, Gift, Sparkles } from 'lucide-react'
import { creditNames, useBook, useRegularVolume, useSeriesVolumeNav, useSpecialEditions, type EditionBrief } from '@/api/catalog'
import { CoverImage } from '@/components/CoverImage'
import { recordSeriesView } from '@/lib/recentViews'
import { ItemDetailLayout, PublisherLinkButton, type InfoRow } from '@/components/detail/ItemDetailLayout'
import { CollectionButtons } from '@/components/detail/CollectionButtons'
import { OpenableBook } from '@/components/detail/OpenableBook'
import { Badge, CategoryBadge, StatusBadge } from '@/components/ui/Badge'
import { Skeleton } from '@/components/ui/Skeleton'
import { EmptyState } from '@/components/ui/EmptyState'
import { Button } from '@/components/ui/Button'
import { PageContainer } from '@/components/layout/PageContainer'
import NotFoundPage from './NotFoundPage'
import { bookCategory, EDITION_LABEL, FORMAT_LABEL } from '@/lib/labels'
import { useAuth } from '@/contexts/AuthContext'
import { bookSeed } from '@/lib/seeds'
import { errorMessage, formatDate, formatPrice, formatVolume } from '@/lib/utils'
import type { Person } from '@/types/db'

function PeopleLinks({ people, param }: { people: Person[]; param: 'authors' | 'illustrators' | 'translators' }) {
  if (!people.length) return null
  return (
    <>
      {people.map((p, i) => (
        <span key={p.id}>
          {i > 0 && ', '}
          <Link to={`/search?${param}=${p.id}`} className="inline-flex min-h-9 items-center text-ink underline decoration-line underline-offset-4 hover:text-accent hover:decoration-accent">
            {p.name}
          </Link>
        </span>
      ))}
    </>
  )
}

// Admin-only editor inside the opened book: its own chunk, never loaded for readers.
const BookQuickEdit = lazy(() => import('@/components/detail/BookQuickEdit'))

/** The cover column is w-48 / sm:w-56 / md:260px / lg:320px wide. */
const BOOK_COVER_SIZES = '(min-width: 1024px) 320px, (min-width: 768px) 260px, (min-width: 640px) 224px, 192px'

function ArtbookCover({ url, title }: { url: string | null; title: string }) {
  return (
    <div className="rounded-[8px] bg-[#2b2620] p-[9px] shadow-book">
      <div className="bg-[#f4efe4] p-[8%] shadow-[inset_0_1px_3px_rgb(0_0_0/0.25)]">
        <CoverImage src={url} title={title} category="artbook" plain fit="contain" eager aspect="aspect-[4/5]" rounded="rounded-[2px]" sizes={BOOK_COVER_SIZES} />
      </div>
    </div>
  )
}

/**
 * The book's own query is still running. A plain function (not a component) called from BookDetailPage's return, so the
 * layout element stays at the same place in the tree when the data arrives and nothing remounts. The same layout as the loaded page (so nothing moves when it answers),
 * with the title, cover and volume that the clicked card already knew, and placeholders for everything else.
 */
function bookLoading(seed: ReturnType<typeof bookSeed>) {
  const vol = formatVolume(seed?.volume_number)
  const artbook = seed?.category === 'artbook'
  return (
    <ItemDetailLayout
      loading
      crumbs={[
        { label: 'Bookshelf', to: '/' },
        ...(seed?.series_id && seed.series_title ? [{ label: seed.series_title, to: `/series/${seed.series_id}` }] : []),
        ...(seed ? [{ label: vol ? `Vol. ${vol}` : seed.title }] : []),
      ]}
      cover={
        !seed ? (
          <Skeleton className="aspect-[2/3] w-full rounded-xl" />
        ) : artbook ? (
          <ArtbookCover url={seed.cover_url} title={seed.title} />
        ) : (
          <div>
            <CoverImage
              src={seed.cover_url}
              title={seed.title}
              subtitle={vol ? `Vol. ${vol}` : null}
              category={seed.category}
              eager
              rounded="rounded-xl rounded-l-md"
              className="shadow-book"
              aspect={seed.category === 'special_edition' ? 'aspect-square' : 'aspect-[2/3]'}
              fit={seed.category === 'special_edition' ? 'contain' : 'cover'}
              sizes={BOOK_COVER_SIZES}
            />
            {/* the "Open to read the synopsis" button under the loaded cover */}
            <div className="mx-auto mt-2 h-11" aria-hidden />
          </div>
        )
      }
      eyebrow={
        seed?.series_id && seed.series_title ? (
          <Link to={`/series/${seed.series_id}`} className="font-medium text-accent hover:underline">
            {seed.series_title}
          </Link>
        ) : (
          <Skeleton className="h-5 w-32" />
        )
      }
      subtitle={<Skeleton className="h-5 w-40" />}
      title={seed?.title ?? ''}
      badges={seed ? <>
        <CategoryBadge category={seed.category} />
        {vol && <Badge className="bg-surface-2 text-ink">Vol. {vol}</Badge>}
      </> : <Skeleton className="h-6 w-24" />}
      actions={<Skeleton className="h-11 w-44 rounded-xl" />}
      rows={[]}
      synopsis={artbook ? null : undefined}
    />
  )
}

export default function BookDetailPage() {
  const { id } = useParams()
  // One instance per book, so per-visit state (startedPending) does not carry over to the next one.
  return <BookDetail key={id} id={id} />
}

function BookDetail({ id }: { id: string | undefined }) {
  const { isAdmin } = useAuth()
  const { data: book, isPending, isError, error, refetch } = useBook(id)
  // This visit started on the placeholder: the page must not replay its entrance animation when the data arrives.
  const [startedPending] = useState(isPending)
  // What the card that was clicked already knew: paints in the first frame, and gives the series id so the volume
  // list is asked for beside the book instead of after it.
  const seed = bookSeed(id)
  const nav = useSeriesVolumeNav(book?.series_id ?? seed?.series_id ?? undefined)
  const viewedSeries = book?.series_id
  useEffect(() => {
    if (viewedSeries) recordSeriesView(viewedSeries)
  }, [viewedSeries])
  const isRegular = book?.edition_type === 'regular'
  // Needs only the id from the URL: starts with the book instead of after it.
  const specials = useSpecialEditions(id)
  const parent = useRegularVolume(book && !isRegular ? book.regular_book_id : null)

  if (isPending) return bookLoading(seed)
  if (isError) {
    return (
      <PageContainer>
        <EmptyState
          icon={AlertCircle}
          title="This book didn't load"
          description={errorMessage(error)}
          action={<Button onClick={() => refetch()}>Try again</Button>}
        />
      </PageContainer>
    )
  }
  if (!book) return <NotFoundPage title="Book not found" />

  const { authors, illustrators, translators } = creditNames(book)
  const category = bookCategory(book)
  const vol = formatVolume(book.volume_number)
  const publisher = book.publisher ?? book.series?.publisher ?? null
  const publisherHref = book.publisher_product_url ?? publisher?.website_url ?? null
  const genres = (book.series?.series_genres ?? []).map((g) => g.genre).filter(Boolean)

  const rows: InfoRow[] = [
    { label: 'Series', value: book.series ? <Link to={`/series/${book.series.id}`} className="inline-flex min-h-9 items-center hover:text-accent">{book.series.title}</Link> : null },
    { label: 'Volume', value: vol },
    { label: 'Item type', value: FORMAT_LABEL[book.item_type] },
    { label: 'Edition', value: book.edition_type !== 'regular' ? EDITION_LABEL[book.edition_type] : null },
    { label: 'Edition details', value: book.edition_notes, wide: true },
    {
      label: 'Special edition of',
      value: parent.data ? (
        <Link to={`/book/${parent.data.id}`} className="hover:text-accent">{parent.data.title}</Link>
      ) : null,
    },
    {
      label: 'Included in this edition',
      wide: true,
      value: book.bonus_items?.length ? (
        <ul className="mt-1 space-y-1">
          {book.bonus_items.map((b, i) => (
            <li key={i} className="flex gap-2">
              <Gift className="mt-0.5 size-3.5 shrink-0 text-special" /> {b}
            </li>
          ))}
        </ul>
      ) : null,
    },
    { label: authors.length > 1 ? 'Authors' : 'Author', value: authors.length ? <PeopleLinks people={authors} param="authors" /> : null },
    { label: illustrators.length > 1 ? 'Illustrators' : 'Illustrator', value: illustrators.length ? <PeopleLinks people={illustrators} param="illustrators" /> : null },
    { label: translators.length > 1 ? 'Translators' : 'Translator', value: translators.length ? <PeopleLinks people={translators} param="translators" /> : null },
    { label: 'Publisher', value: publisher ? <Link to={`/search?publishers=${publisher.id}`} className="inline-flex min-h-9 items-center hover:text-accent">{publisher.name}</Link> : null },
    { label: 'Price', value: formatPrice(book.price, book.currency) },
    { label: 'Genre', value: genres.length ? genres.map((g) => g!.name).join(', ') : null },
    { label: 'Published', value: formatDate(book.publication_date, { dateStyle: 'long' }) },
    // Readers do not see the ISBN; admins still check it here (and edit it in BookQuickEdit / Admin).
    { label: 'ISBN', value: isAdmin ? book.isbn : null },
    { label: 'Pages', value: book.page_count ? book.page_count.toLocaleString() : null },
  ]

  // Prev / next regular volume
  const list = nav.data ?? []
  const idx = list.findIndex((b) => b.id === book.id)
  const prev = idx > 0 ? list[idx - 1] : null
  const next = idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null

  return (
    <ItemDetailLayout
      instant={startedPending}
      crumbs={[
        { label: 'Bookshelf', to: '/' },
        ...(book.series ? [{ label: book.series.title, to: `/series/${book.series.id}` }] : []),
        { label: vol ? `Vol. ${vol}` : book.title },
      ]}
      cover={
        book.item_type === 'artbook' ? (
          // Artbooks: the artwork in a gallery frame; the synopsis is a normal tab, not an opening book.
          <ArtbookCover url={book.cover_url} title={book.title} />
        ) : (
        <OpenableBook
          coverUrl={book.cover_url}
          title={book.title}
          subtitle={vol ? `Vol. ${vol}` : null}
          category={category}
          synopsis={book.synopsis}
          showcase={book.edition_type !== 'regular'}
          renderEditor={isAdmin ? (done) => <BookQuickEdit book={book} category={category} onDone={done} /> : undefined}
          meta={[book.series?.title !== book.title ? book.series?.title : null, vol ? `Vol. ${vol}` : null, publisher?.name].filter(Boolean).join(' · ') || null}
        />
        )
      }
      eyebrow={
        book.series && (
          <Link to={`/series/${book.series.id}`} className="font-medium text-accent hover:underline">
            {book.series.title}
          </Link>
        )
      }
      title={book.title}
      subtitle={authors.length ? `by ${authors.map((a) => a.name).join(', ')}` : null}
      badges={
        <>
          <CategoryBadge category={category} />
          {vol && <Badge className="bg-surface-2 text-ink">Vol. {vol}</Badge>}
          {book.series && <StatusBadge status={book.series.completion_status} />}
        </>
      }
      actions={
        <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center">
          <CollectionButtons kind="book" id={book.id} title={book.title} />
          <PublisherLinkButton href={publisherHref} />
          {!isRegular && parent.data && (
            <Link
              to={`/book/${parent.data.id}`}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-line bg-surface px-5 text-sm font-semibold text-ink transition-colors hover:border-accent hover:text-accent"
            >
              <ArrowLeft className="size-4" /> Regular volume
            </Link>
          )}
          {isRegular && !!specials.data?.length && <SpecialEditionsPanel editions={specials.data} />}
        </div>
      }
      rows={rows}
      synopsis={book.item_type === 'artbook' ? book.synopsis : undefined}
      synopsisLabel="Description"
      footer={
        (prev || next) && (
          <div className="grid grid-cols-2 gap-3">
            {prev ? (
              <Link to={`/book/${prev.id}`} className="group rounded-xl border border-line bg-surface p-3.5 transition-colors hover:border-accent">
                <span className="flex items-center gap-1 text-xs text-muted"><ChevronLeft className="size-3.5" /> Previous volume</span>
                <span className="mt-1 line-clamp-1 text-sm font-medium text-ink group-hover:text-accent">{prev.title}</span>
              </Link>
            ) : <span />}
            {next ? (
              <Link to={`/book/${next.id}`} className="group rounded-xl border border-line bg-surface p-3.5 text-right transition-colors hover:border-accent">
                <span className="flex items-center justify-end gap-1 text-xs text-muted">Next volume <ChevronRight className="size-3.5" /></span>
                <span className="mt-1 line-clamp-1 text-sm font-medium text-ink group-hover:text-accent">{next.title}</span>
              </Link>
            ) : <span />}
          </div>
        )
      }
    />
  )
}

/** Prominent link from a regular volume to the special editions that package it. */
function SpecialEditionsPanel({ editions }: { editions: EditionBrief[] }) {
  return (
    <section
      aria-label="Special editions of this volume"
      className="mt-2 w-full rounded-xl border border-special/35 bg-special-soft p-4 sm:basis-full"
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-special">
        <Sparkles className="size-4" aria-hidden />
        {editions.length > 1 ? `Also available as ${editions.length} special editions` : 'Also available as a special edition'}
      </p>
      <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
        {editions.map((e) => (
          <Link
            key={e.id}
            to={`/book/${e.id}`}
            className="group flex items-center gap-3 rounded-xl border border-line bg-surface p-2.5 pr-3 transition-colors hover:border-special"
          >
            <CoverImage src={e.cover_url} title={e.title} category="special_edition" aspect="aspect-square" fit="contain" rounded="rounded-lg" className="w-16 shrink-0" sizes="64px" />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-special">{EDITION_LABEL[e.edition_type]}</span>
              <span className="line-clamp-2 text-sm leading-snug font-semibold text-ink group-hover:text-special">{e.title}</span>
              <span className="mt-0.5 block truncate text-xs text-muted">
                {[e.edition_notes, formatPrice(e.price, e.currency)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-special px-3 text-xs font-semibold text-special-ink">
              View <ChevronRight className="size-3.5" />
            </span>
          </Link>
        ))}
      </div>
    </section>
  )
}
