import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { chatUi, onPhone, peekChat, takePending } from '@/lib/chatStore'
import { bindHistoryUser, draft, send, type SendEnv } from '@/lib/chatSession'
import { useStore } from '@/lib/store'
import type { ChatPageContext } from '@/types/chat'

/** The page a question is about. Its heading names it better than document.title, which most pages leave as it is. */
function pageContext(fullPath: string, title: string): ChatPageContext {
  const pathname = fullPath.split('?')[0]
  const ctx: ChatPageContext = { path: fullPath }
  const series = matchPath('/series/:id', pathname)
  const book = matchPath('/book/:id', pathname)
  const merch = matchPath('/merch/:id', pathname)
  if (series) ctx.seriesId = series.params.id
  if (book) ctx.bookId = book.params.id
  if (merch) ctx.merchId = merch.params.id
  const heading = (series || book || merch) && !title ? document.querySelector('main h1')?.textContent : title
  const t = (heading || document.title).trim().slice(0, 120)
  if (t) ctx.title = t
  return ctx
}

/** What the panel and the /ask page share: the account's history, sending, and a question typed in a search box. */
export function useBooky(onSubmit?: () => void) {
  const { user, initializing } = useAuth()
  const { pending } = useStore(chatUi)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  const userId = user?.id ?? null

  // One stable env for the session module; it always sees the current location.
  const here = useRef(pathname + search)
  here.current = pathname + search
  const env = useMemo<SendEnv>(
    () => ({
      page: () => {
        const { mode, about } = chatUi.get()
        if (mode === 'page') return about ? pageContext(about.path, about.title) : { path: '/' }
        return pageContext(here.current, '')
      },
      onAutoNavigate: (path) => {
        const { mode } = chatUi.get()
        // Closed, or left behind, while it was answering: the reply keeps its button, the visitor keeps their page.
        if (mode === 'closed') return
        // From the full page the conversation goes along in the panel (phones: the bar), beside the page it opens.
        if (mode === 'page') chatUi.set((s) => ({ ...s, mode: onPhone() ? 'peek' : 'open' }))
        else peekChat()
        navigate(path)
      },
    }),
    [navigate],
  )

  const beforeSend = useRef(onSubmit)
  beforeSend.current = onSubmit
  const submit = useCallback(
    (text: string) => {
      if (!text.trim()) return
      beforeSend.current?.()
      send(text, env)
    },
    [env],
  )

  // History is per account: bind once the session is known (a different user gets their own list).
  useLayoutEffect(() => {
    if (initializing) return
    bindHistoryUser(userId)
    setReady(true)
  }, [initializing, userId])

  useEffect(() => {
    if (ready && pending && takePending(pending.id)) submit(pending.text)
  }, [ready, pending, submit])

  return { env, submit, navigate, userId, pathname }
}

/** Into the message box, at the end of what is written: a box that was just mounted has its caret in front of the draft. */
export function focusComposer(el: HTMLTextAreaElement | null | undefined) {
  el?.focus({ preventScroll: true })
  el?.setSelectionRange(el.value.length, el.value.length)
}

/** Sends and empties the shared draft. */
export function takeDraft(): string {
  const t = draft.get()
  draft.set('')
  return t
}

/**
 * Phones: how much of the window's bottom the on-screen keyboard covers, as --kb on <html>. The layout viewport does
 * not get smaller for it, so a composer pinned to the bottom would sit underneath.
 */
export function useKeyboardInset(on: boolean) {
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const root = document.documentElement
    const update = () => {
      const covered = vv.scale > 1.05 ? 0 : Math.round(window.innerHeight - vv.height - vv.offsetTop)
      if (covered > 80) root.style.setProperty('--kb', `${covered}px`)
      else root.style.removeProperty('--kb')
    }
    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      root.style.removeProperty('--kb')
    }
  }, [on])
}
