import { createStore } from './store'

/**
 * UI state of the Librarian panel. Small on purpose: it is read by the navbar, the tab bar, the side book and the
 * search boxes, so it lives in the initial bundle. The conversation itself is in chatSession.ts (lazy, with the panel).
 *   closed -> not shown; open -> the panel (desktop: right sheet; phone: bottom sheet); peek -> phone only, the sheet
 *   collapsed to a one-line bar above the tab bar so the visitor can see the page the assistant opened;
 *   page -> the full page at /ask is showing. It is the same conversation, so nothing may open the panel over it.
 */
export type ChatMode = 'closed' | 'open' | 'peek' | 'page'

export interface ChatUi {
  mode: ChatMode
  /** A question typed elsewhere (search boxes) that the panel sends as soon as it is mounted. */
  pending: { id: number; text: string } | null
  /** The book, series or item page the visitor came to /ask from, so "this one" still means it there. */
  about: { path: string; title: string } | null
}

export const chatUi = createStore<ChatUi>({ mode: 'closed', pending: null, about: null })

export const PANEL_ID = 'librarian-panel'
export const ASK_INPUT_ID = 'ask-input'
const PHONE = '(max-width: 767.98px)'
export const onPhone = () => typeof window !== 'undefined' && window.matchMedia(PHONE).matches

let opener: HTMLElement | null = null
let seq = 0

function rememberOpener() {
  const el = document.activeElement
  opener = el instanceof HTMLElement && el !== document.body ? el : null
}

export function openChat() {
  if (chatUi.get().mode === 'page') return
  if (chatUi.get().mode === 'closed') rememberOpener()
  chatUi.set((s) => ({ ...s, mode: 'open' }))
}

export function closeChat() {
  const panel = document.getElementById(PANEL_ID)
  const hadFocus = !!panel && panel.contains(document.activeElement)
  chatUi.set((s) => ({ ...s, mode: 'closed' }))
  if (hadFocus) {
    const back = opener?.isConnected ? opener : [...document.querySelectorAll<HTMLElement>('[data-chat-opener]')].find((b) => b.offsetParent !== null)
    // Wait a frame: the panel is made inert in this same update and would swallow the focus call.
    requestAnimationFrame(() => back?.focus({ preventScroll: true }))
  }
  opener = null
}

/** Phones: collapse to the peek bar (used when the assistant, or a tap on its card, opens a page). */
export function peekChat() {
  if (onPhone() && chatUi.get().mode === 'open') chatUi.set((s) => ({ ...s, mode: 'peek' }))
}

export function toggleChat() {
  const { mode } = chatUi.get()
  if (mode === 'page') document.getElementById(ASK_INPUT_ID)?.focus()
  else if (mode === 'closed') openChat()
  else closeChat()
}

/** Open the panel (or stay on /ask) and send `text` as the visitor's next message. */
export function askLibrarian(text: string) {
  const t = text.trim()
  if (!t) return
  if (chatUi.get().mode === 'closed') rememberOpener()
  chatUi.set((s) => ({ ...s, mode: s.mode === 'page' ? 'page' : 'open', pending: { id: ++seq, text: t } }))
}

/** True for the one caller that gets to send it. */
export function takePending(id: number): boolean {
  if (chatUi.get().pending?.id !== id) return false
  chatUi.set((s) => ({ ...s, pending: null }))
  return true
}

/** Called on the way to /ask: remembers a book, series or item page, so the visitor can go on asking about it. */
export function rememberPage() {
  const path = window.location.pathname.slice(import.meta.env.BASE_URL.length - 1)
  if (path === '/ask') return
  const title = /^\/(series|book|merch)\//.test(path) && document.querySelector('main h1')?.textContent?.trim()
  chatUi.set((s) => ({ ...s, about: title ? { path, title } : null }))
}

/** Warm the code of the panel, or of the page (hover / focus on an entry point). */
export const warmChat = () => void import('@/components/chat/ChatPanel').catch(() => undefined)
export const warmAsk = () => void import('@/pages/AskPage').catch(() => undefined)
