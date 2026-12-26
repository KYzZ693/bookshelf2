import { MessageCircle } from 'lucide-react'
import { chatUi, PANEL_ID, toggleChat, warmChat } from '@/lib/chatStore'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { useChatAvailable } from './ChatLauncher'

/** Desktop navbar entry point: icon and label, Ctrl/Cmd+J. */
export function AskButton() {
  const available = useChatAvailable()
  const { mode } = useStore(chatUi)
  if (!available) return null
  const open = mode !== 'closed'
  return (
    <button
      type="button"
      data-chat-opener
      onClick={toggleChat}
      onPointerEnter={warmChat}
      onFocus={warmChat}
      aria-expanded={open}
      aria-controls={open ? PANEL_ID : undefined}
      aria-keyshortcuts="Control+J Meta+J"
      title="Ask the Librarian (Ctrl+J)"
      className={cn(
        'hidden h-9 items-center md:inline-flex gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors print:hidden',
        open ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted hover:border-faint hover:text-ink',
      )}
    >
      <MessageCircle className="size-4" aria-hidden />
      Ask
    </button>
  )
}
