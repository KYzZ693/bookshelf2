import { cn } from '@/lib/utils'

export type CoverState =
  | { kind: 'loading' | 'error'; range: string }
  | { kind: 'empty' }
  | { kind: 'week'; books: number; range: string }
  | { kind: 'recent'; count: number }

/**
 * The cloth cover with its gold-foil title and the paper band (obi) that carries the count. Pure markup: the side book
 * wraps it in its 3D layers, the open book uses it as the front cover. `range` is the short week range ("30 Nov – 6 Dec").
 */
export function BookCoverArt({ state, className }: { state: CoverState; className?: string }) {
  let n: number | null = null
  let line1: string
  let line2: string
  switch (state.kind) {
    case 'week':
      n = state.books
      line1 = state.books === 1 ? 'new book' : 'new books'
      line2 = state.range
      break
    case 'empty':
      n = 0
      line1 = 'new books'
      line2 = 'this week'
      break
    case 'recent':
      n = state.count
      line1 = 'series'
      line2 = 'newest first'
      break
    default:
      line1 = 'New books'
      line2 = state.range
  }
  const recent = state.kind === 'recent'
  return (
    <span className={cn('book-face book-cf', className)} aria-hidden>
      <span className="book-hinge" />
      <span className="book-foil">
        {recent ? (
          <>
            <b data-long>Recently</b>
            <i>added</i>
          </>
        ) : (
          <>
            <b>New</b>
            <i>this week</i>
          </>
        )}
      </span>
      <span className="book-obi">
        {state.kind === 'loading' && <span className="book-obi-sk" />}
        {n !== null && <span className="book-obi-n">{n}</span>}
        <span className="book-obi-t">
          {line1}
          <span>{line2}</span>
        </span>
      </span>
      <span className="book-gloss" />
    </span>
  )
}
