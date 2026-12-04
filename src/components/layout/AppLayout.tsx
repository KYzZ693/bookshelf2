import { lazy, Suspense, useEffect, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { Navbar } from './Navbar'
import { MobileNav } from './MobileNav'
import { Footer } from './Footer'
import { LoadingProgressBar } from '@/components/LoadingProgressBar'
import { Toaster } from '@/components/ui/Toaster'
import { LoginGate } from '@/components/auth/LoginGate'
import { resetCoverPriority } from '@/components/CoverImage'

// Signed-in users only: anonymous visitors never download it.
const WeeklyAdditionsGate = lazy(() => import('@/components/updates/WeeklyAdditionsGate'))

export function AppLayout() {
  const { pathname } = useLocation()
  const { user } = useAuth()

  // A new page gets its own few high-priority covers (see CoverImage). Reset before the page renders its cards.
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    resetCoverPriority()
  }

  // New page -> start at the top (search param changes keep the scroll position).
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
  }, [pathname])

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
      <main id="main" className="flex-1 pb-24 md:pb-0">
        <Outlet />
      </main>
      <Footer />
      <MobileNav />
      <LoginGate />
      {user && (
        <Suspense fallback={null}>
          <WeeklyAdditionsGate />
        </Suspense>
      )}
      <Toaster />
    </div>
  )
}
