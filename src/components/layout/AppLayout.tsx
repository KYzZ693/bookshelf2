import { Suspense, useEffect, useState } from 'react'
import { useScrollRestoration } from '@/hooks/useScrollRestoration'
import { Outlet, useLocation } from 'react-router-dom'
import { Navbar } from './Navbar'
import { MobileNav } from './MobileNav'
import { Footer } from './Footer'
import { LoadingProgressBar, RouteProgress } from '@/components/LoadingProgressBar'
import { Toaster } from '@/components/ui/Toaster'
import { LoginGate } from '@/components/auth/LoginGate'
import { SideNewBook } from '@/components/newbook/SideNewBook'
import { resetCoverPriority } from '@/components/CoverImage'
import { useAuth } from '@/contexts/AuthContext'
import { preloadCommonRoutes } from '@/lib/preload'
import { resetWarmBudget } from '@/lib/viewportWarm'

export function AppLayout() {
  const { pathname } = useLocation()

  // A new page gets its own few high-priority covers (see CoverImage). Reset before the page renders its cards.
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    resetCoverPriority()
    resetWarmBudget()
  }

  // New page -> top; Back/Forward -> that entry's saved position; search param changes keep position.
  useScrollRestoration()

  // After the first paint, fetch the code of the pages most visits go to next (never the 3D viewer or admin).
  const signedIn = !!useAuth().user
  useEffect(() => preloadCommonRoutes(signedIn), [signedIn])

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
        {/* One boundary above every route: while a lazy page's chunk loads, the page already on screen stays (the
            fallback only shows on a cold first load of a deep link). */}
        <Suspense fallback={<RouteProgress />}>
          <Outlet />
        </Suspense>
      </main>
      <Footer />
      <MobileNav />
      <LoginGate />
      <Toaster />
    </div>
  )
}
