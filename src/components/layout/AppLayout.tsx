import { useState } from 'react'
import { useScrollRestoration } from '@/hooks/useScrollRestoration'
import { Outlet, useLocation } from 'react-router-dom'
import { Navbar } from './Navbar'
import { MobileNav } from './MobileNav'
import { Footer } from './Footer'
import { LoadingProgressBar } from '@/components/LoadingProgressBar'
import { Toaster } from '@/components/ui/Toaster'
import { LoginGate } from '@/components/auth/LoginGate'
import { SideNewBook } from '@/components/newbook/SideNewBook'
import { ChatLauncher } from '@/components/chat/ChatLauncher'
import { resetCoverPriority } from '@/components/CoverImage'

export function AppLayout() {
  const { pathname } = useLocation()

  // A new page gets its own few high-priority covers (see CoverImage). Reset before the page renders its cards.
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    resetCoverPriority()
  }

  // New page -> top; Back/Forward -> that entry's saved position; search param changes keep position.
  useScrollRestoration()

  return (
    <div className="flex min-h-dvh flex-col">
      <LoadingProgressBar />
      <a
        href="#main"
        className="sr-only z-[60] rounded-lg bg-accent px-3 py-2 text-accent-ink focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <Navbar />
      <SideNewBook />
      <main id="main" className="flex-1 pb-24 md:pb-0">
        <Outlet />
      </main>
      {/* /ask fills the window and scrolls inside itself. */}
      {pathname !== '/ask' && <Footer />}
      <MobileNav />
      <ChatLauncher />
      <LoginGate />
      <Toaster />
    </div>
  )
}
