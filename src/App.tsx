import { lazy } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { MotionConfig } from 'framer-motion'
import { queryClient } from '@/lib/queryClient'
import { isSupabaseConfigured } from '@/lib/supabase'
import { AuthProvider } from '@/contexts/AuthContext'
import { AppLayout } from '@/components/layout/AppLayout'
import { RequireAuth, RequireAdmin } from '@/components/layout/Guards'
import SetupRequired from '@/pages/SetupRequired'
import HomePage from '@/pages/HomePage'
import { loadBookPage, loadCollectionPage, loadNewPage, loadSearchPage, loadSeriesPage, trackChunk } from '@/lib/preload'

// Route-level code splitting. The Suspense boundary lives in AppLayout, above the routes, so a click keeps the
// current page on screen while the next chunk loads (the router switches pages inside a transition) and the
// progress bar, started by trackChunk, is the only sign of it. The most common pages share their import with
// lib/preload.ts, so a hover, an idle preload and the route itself download each chunk once.
const chunk = <T,>(load: () => Promise<T>) => () => trackChunk(load())
const SearchPage = lazy(chunk(loadSearchPage))
const NewThisWeekPage = lazy(chunk(loadNewPage))
const SeriesDetailPage = lazy(chunk(loadSeriesPage))
const BookDetailPage = lazy(chunk(loadBookPage))
const MerchDetailPage = lazy(chunk(() => import('@/pages/MerchDetailPage')))
const MerchandisePage = lazy(chunk(() => import('@/pages/MerchandisePage')))
const CollectionPage = lazy(chunk(loadCollectionPage))
const ProfilePage = lazy(chunk(() => import('@/pages/ProfilePage')))
const AdminPage = lazy(chunk(() => import('@/pages/AdminPage')))
const AuthCallbackPage = lazy(chunk(() => import('@/pages/AuthCallbackPage')))
const ResetPasswordPage = lazy(chunk(() => import('@/pages/ResetPasswordPage')))
const NotFoundPage = lazy(chunk(() => import('@/pages/NotFoundPage')))

// Dev-only admin preview (dead code in production builds).
const AdminPreviewPage = import.meta.env.DEV ? lazy(() => import('@/pages/AdminPreviewPage')) : null

const basename = import.meta.env.BASE_URL.replace(/\/$/, '') || undefined

export default function App() {
  if (!isSupabaseConfigured) return <SetupRequired />

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <AuthProvider>
          <BrowserRouter basename={basename}>
            <Routes>
              <Route element={<AppLayout />}>
                <Route index element={<HomePage />} />
                <Route path="search" element={<SearchPage />} />
                <Route path="new" element={<NewThisWeekPage />} />
                <Route path="series/:id" element={<SeriesDetailPage />} />
                <Route path="book/:id" element={<BookDetailPage />} />
                <Route path="merch/:id" element={<MerchDetailPage />} />
                <Route path="merchandise" element={<MerchandisePage />} />
                <Route
                  path="collection"
                  element={<RequireAuth reason="Sign in to see your collection."><CollectionPage /></RequireAuth>}
                />
                <Route
                  path="profile"
                  element={<RequireAuth reason="Sign in to view your profile."><ProfilePage /></RequireAuth>}
                />
                <Route path="admin/*" element={<RequireAdmin><AdminPage /></RequireAdmin>} />
                {AdminPreviewPage && <Route path="__admin-preview/*" element={<AdminPreviewPage />} />}
                <Route path="auth/callback" element={<AuthCallbackPage />} />
                <Route path="reset-password" element={<ResetPasswordPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </MotionConfig>
    </QueryClientProvider>
  )
}
