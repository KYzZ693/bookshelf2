// Admin-only editor shown inside the opened book (lazy-loaded, so readers never download it).
import { useState } from 'react'
import { htmlToPlainText } from '@/lib/plainText'
import { Button } from '@/components/ui/Button'
import { TextArea, TextField } from '@/components/ui/Field'
import { ImageUploadField, hasErrors, toNull, toNumber, validate, type Errors } from '@/components/admin/shared'
import { adminApi, useAdminMutation, type BookInput } from '@/api/admin'
import { creditNames } from '@/api/catalog'
import type { BookDetail, ItemCategory } from '@/types/db'

type Field = 'title' | 'volume_number' | 'cover_url' | 'synopsis' | 'price' | 'isbn' | 'publication_date'

export default function BookQuickEdit({
  book,
  category,
  onDone,
}: {
  book: BookDetail
  category: ItemCategory
  onDone: () => void
}) {
  const [title, setTitle] = useState(book.title)
  const [volume, setVolume] = useState(book.volume_number != null ? String(book.volume_number) : '')
  const [cover, setCover] = useState(book.cover_url ?? '')
  const [synopsis, setSynopsis] = useState(htmlToPlainText(book.synopsis))
  const [price, setPrice] = useState(book.price != null ? String(book.price) : '')
  const [isbn, setIsbn] = useState(book.isbn ?? '')
  const [pubDate, setPubDate] = useState(book.publication_date ?? '')
  const [uploading, setUploading] = useState(false)
  const [errors, setErrors] = useState<Errors<Field>>({})

  const save = useAdminMutation(
    (input: BookInput) => {
      // admin_save_book replaces the credit links, so send the current ones back unchanged.
      const { authors, illustrators, translators } = creditNames(book)
      return adminApi.saveBook(
        input,
        authors.map((p) => p.id),
        illustrators.map((p) => p.id),
        translators.map((p) => p.id),
      )
    },
    { success: 'Book updated', onSuccess: onDone },
  )

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const errs: Errors<Field> = {
      title: validate.title(title),
      volume_number: validate.nonNegative(volume, 'Volume') ?? (volume.trim() && Number(volume) > 99999 ? 'Volume is too large.' : undefined),
      cover_url: validate.url(cover),
      synopsis: validate.maxLen(synopsis, 20000, 'Synopsis'),
      price: validate.nonNegative(price, 'Price'),
      isbn: validate.isbn(isbn),
    }
    setErrors(errs)
    if (hasErrors(errs)) return
    save.mutate({
      id: book.id,
      series_id: book.series_id,
      title: title.trim(),
      volume_number: toNumber(volume),
      item_type: book.item_type,
      edition_type: book.edition_type,
      edition_notes: book.edition_notes,
      cover_url: toNull(cover),
      synopsis: synopsis.trim() ? synopsis.replace(/\r\n/g, '\n').trim() : null,
      price: toNumber(price),
      currency: book.currency,
      publisher_id: book.publisher_id,
      publisher_product_url: book.publisher_product_url,
      publication_date: toNull(pubDate),
      isbn: toNull(isbn),
      page_count: book.page_count,
    })
  }

  return (
    <form onSubmit={submit} noValidate className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pt-5 pb-3 sm:px-7">
        <ImageUploadField
          label="Cover"
          value={cover}
          onChange={setCover}
          folder="books"
          title={title}
          category={category}
          error={errors.cover_url}
          aspect={book.edition_type !== 'regular' ? 'aspect-square' : 'aspect-[2/3]'}
          onUploadingChange={setUploading}
        />
        <TextField label="Title" required value={title} onChange={(e) => setTitle(e.target.value)} error={errors.title} maxLength={300} />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Volume" inputMode="decimal" value={volume} onChange={(e) => setVolume(e.target.value)} error={errors.volume_number} />
          <TextField label={`Price (${book.currency})`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} error={errors.price} />
          <TextField label="ISBN" value={isbn} onChange={(e) => setIsbn(e.target.value)} error={errors.isbn} />
          <TextField label="Published" type="date" value={pubDate} onChange={(e) => setPubDate(e.target.value)} error={errors.publication_date} />
        </div>
        <TextArea label="Synopsis" rows={6} value={synopsis} onChange={(e) => setSynopsis(e.target.value)} error={errors.synopsis} />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3 sm:px-7">
        <Button variant="secondary" onClick={onDone} disabled={save.isPending}>
          Cancel
        </Button>
        <Button type="submit" loading={save.isPending} disabled={uploading}>
          Save
        </Button>
      </div>
    </form>
  )
}
