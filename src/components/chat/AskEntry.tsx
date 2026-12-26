import { Link } from 'react-router-dom'
import { ArrowRight, MessageCircle } from 'lucide-react'
import { askLibrarian, rememberPage, warmAsk } from '@/lib/chatStore'
import { looksLikeQuestion } from '@/lib/chatIntent'
import { useChatAvailable } from './ChatLauncher'

/**
 * Search is the front door, so a sentence typed into it gets one extra row: ask Booky instead.
 * Titles ("witch watch 3") never show it.
 */
export function AskLibrarianRow({ text, onAsk }: { text: string; onAsk?: () => void }) {
  const available = useChatAvailable()
  const t = text.trim()
  if (!available || !looksLikeQuestion(t)) return null
  return (
    <button
      type="button"
      onClick={() => {
        onAsk?.()
        askLibrarian(t)
      }}
      className="flex min-h-11 w-full items-center gap-3 rounded-xl bg-accent-soft px-3 py-2 text-left text-sm font-medium text-accent transition-colors hover:brightness-95 print:hidden"
    >
      <MessageCircle className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">Ask Booky: “{t}”</span>
      <ArrowRight className="size-4 shrink-0" aria-hidden />
    </button>
  )
}

/** "Ask Booky instead", for the search page when nothing matched well. */
export function AskLibrarianInstead({ text }: { text: string }) {
  const available = useChatAvailable()
  const t = text.trim()
  if (!available || t.length < 2) return null
  return (
    <button
      type="button"
      onClick={() => askLibrarian(t)}
      className="inline-flex min-h-9 items-center gap-1 font-medium text-accent underline underline-offset-4 hover:decoration-accent print:hidden"
    >
      Ask Booky instead
    </button>
  )
}

/**
 * The way in from the home page, under the search box: for when there is no title to type. Search stays the front door,
 * so this is one line; a whole question typed into the box turns it into "Ask Booky: ...".
 */
export function AskHomeEntry({ text }: { text: string }) {
  const available = useChatAvailable()
  if (!available) return null
  if (looksLikeQuestion(text)) {
    return (
      <div className="mt-2">
        <AskLibrarianRow text={text} />
      </div>
    )
  }
  return (
    <Link
      to="/ask"
      onClick={rememberPage} // forgets the series asked about before: the home page is about none
      onPointerEnter={warmAsk}
      onFocus={warmAsk}
      className="mt-2 flex min-h-11 items-center gap-3 rounded-xl bg-accent-soft px-3 text-sm font-medium text-accent transition-colors hover:brightness-95 print:hidden"
    >
      <MessageCircle className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">Don’t know the title? Ask Booky</span>
      <ArrowRight className="size-4 shrink-0" aria-hidden />
    </Link>
  )
}
