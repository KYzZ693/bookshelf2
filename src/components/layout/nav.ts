import { rememberPage, warmAsk } from '@/lib/chatStore'
import { Gem, Home, Library, MessageCircle, Search, ShieldCheck, type LucideIcon } from 'lucide-react'

export interface NavItem {
  to: string
  label: string
  short: string
  icon: LucideIcon
  auth?: boolean
  admin?: boolean
  end?: boolean
  /** false = not in the phone bottom bar (kept to 5 items); it stays in the desktop bar and the avatar menu. */
  mobile?: boolean
  /** Warms the route's code on hover / focus. */
  preload?: () => void
  /** Runs as the link is followed. */
  onOpen?: () => void
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Bookshelf', short: 'Shelf', icon: Home, end: true },
  { to: '/search', label: 'Search', short: 'Search', icon: Search },
  { to: '/merchandise', label: 'Merchandise', short: 'Merch', icon: Gem },
  { to: '/collection', label: 'My Collection', short: 'Collection', icon: Library, auth: true },
  { to: '/ask', label: 'Booky', short: 'Ask', icon: MessageCircle, preload: warmAsk, onOpen: rememberPage },
  // The profile page stays at /profile; it is reached from the avatar / account menu.
  { to: '/admin', label: 'Admin', short: 'Admin', icon: ShieldCheck, admin: true, mobile: false },
]
