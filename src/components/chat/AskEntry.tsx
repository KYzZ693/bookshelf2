import { ArrowRight, MessageCircle } from 'lucide-react'
import { askLibrarian } from '@/lib/chatStore'
import { looksLikeQuestion } from '@/lib/chatIntent'
import { useChatAvailable } from './ChatLauncher'

/**
 * Search is the front door, so a sentence typed into it gets one extra row: ask the Librarian instead.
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
      <span className="min-w-0 flex-1 truncate">Ask the Librarian: “{t}”</span>
      <ArrowRight className="size-4 shrink-0" aria-hidden />
    </button>
  )
}

/** "Ask the Librarian instead", for the search page when nothing matched well. */
export function AskLibrarianInstead({ text }: { text: string }) {
  const available = useChatAvailable()
  const t = text.trim()
  if (!available || t.length < 2) return null
  return (
    <button
      type="button"
      onClick={() => askLibrarian(t)}
      className="inline-flex min-h-8 items-center gap-1 font-medium text-accent underline underline-offset-4 hover:text-accent-hover print:hidden"
    >
      Ask the Librarian instead
    </button>
  )
}
