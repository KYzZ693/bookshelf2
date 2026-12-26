import { MessageCircle } from 'lucide-react'
import { chatUi, PANEL_ID, toggleChat, warmChat } from '@/lib/chatStore'
import { useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { useChatAvailable } from './ChatLauncher'

/** Desktop navbar button: the panel, for asking beside the page you are on (Ctrl/Cmd+J). Not on /ask, which is Booky. */
export function AskButton() {
  const available = useChatAvailable()
  const { mode } = useStore(chatUi)
  if (!available || mode === 'page') return null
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
      title="Ask Booky about this page (Ctrl+J)"
      className={cn(
        'hidden h-9 items-center gap-1.5 md:flex rounded-full border px-3.5 text-sm font-semibold whitespace-nowrap transition-colors print:hidden',
        open ? 'border-accent bg-accent text-accent-ink' : 'border-accent bg-accent-soft text-accent hover:brightness-95',
      )}
    >
      <MessageCircle className="size-4" aria-hidden />
      <span>
        Ask<span className="hidden lg:inline"> Booky</span>
      </span>
    </button>
  )
}
