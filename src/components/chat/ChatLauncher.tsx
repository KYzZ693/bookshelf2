import { lazy, Suspense, useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { chatUi, closeChat, toggleChat } from '@/lib/chatStore'
import { isSupabaseConfigured } from '@/lib/supabase'
import { useStore } from '@/lib/store'

// The panel, its styles and the conversation code are one lazy chunk: nothing of it loads until the first open (or a
// hover / focus on an entry point warms it).
const ChatPanel = lazy(() => import('./ChatPanel'))

/** Booky is not offered on admin pages or when Supabase is not configured. */
export function useChatAvailable() {
  const { pathname } = useLocation()
  return isSupabaseConfigured && !pathname.startsWith('/admin') && !pathname.startsWith('/__admin-preview')
}

/** Mounts the panel after its first open and owns the Ctrl/Cmd+J shortcut. Rendered once, in AppLayout. */
export function ChatLauncher() {
  const available = useChatAvailable()
  const { mode } = useStore(chatUi)
  const onAskPage = useLocation().pathname === '/ask'
  const [mounted, setMounted] = useState(false)
  if (available && !onAskPage && (mode === 'open' || mode === 'peek') && !mounted) setMounted(true)

  useEffect(() => {
    if (!available) {
      if (chatUi.get().mode !== 'closed') closeChat()
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        toggleChat()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [available])

  // The full page is the same conversation: no panel over it.
  if (!available || onAskPage || !mounted) return null
  return (
    <Suspense fallback={null}>
      <ChatPanel />
    </Suspense>
  )
}
