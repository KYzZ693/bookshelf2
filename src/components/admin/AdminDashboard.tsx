import { useEffect, useRef } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BookOpen, Building2, Library, MessageSquareText, Package, Tags, Users, type LucideIcon } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import { PageContainer, PageHeader } from '@/components/layout/PageContainer'
import { SeriesAdmin } from './SeriesAdmin'
import { BooksAdmin } from './BooksAdmin'
import { MerchAdmin } from './MerchAdmin'
import { PublishersAdmin } from './PublishersAdmin'
import { GenresAdmin } from './GenresAdmin'
import { PeopleAdmin } from './PeopleAdmin'
import { ChatFeedbackAdmin } from './ChatFeedbackAdmin'

const TABS: { path: string; label: string; icon: LucideIcon; count?: CountTable }[] = [
  { path: 'series', label: 'Series', icon: Library, count: 'series' },
  { path: 'books', label: 'Books', icon: BookOpen, count: 'books' },
  { path: 'merchandise', label: 'Merchandise', icon: Package, count: 'merchandise' },
  { path: 'publishers', label: 'Publishers', icon: Building2, count: 'publishers' },
  { path: 'genres', label: 'Genres', icon: Tags },
  { path: 'people', label: 'People', icon: Users },
  { path: 'feedback', label: 'Booky feedback', icon: MessageSquareText },
]

type CountTable = 'series' | 'books' | 'merchandise' | 'publishers'

function useCatalogCounts() {
  return useQuery({
    queryKey: ['admin', 'counts'],
    staleTime: 60_000,
    queryFn: async () => {
      const tables: CountTable[] = ['series', 'books', 'merchandise', 'publishers']
      const results = await Promise.all(
        tables.map((t) => supabase.from(t).select('id', { count: 'exact', head: true })),
      )
      const out = {} as Record<CountTable, number>
      results.forEach((r, i) => {
        if (r.error) throw r.error
        out[tables[i]] = r.count ?? 0
      })
      return out
    },
  })
}

/**
 * base: where the dashboard is mounted ("/admin"). Links are absolute on purpose: relative links
 * inside a splat route ("admin/*") resolve against the whole URL in React Router 7, so a tab link
 * from /admin/series became /admin/series/books and the catch-all redirect looped forever.
 */
export function AdminDashboard({ base = "/admin" }: { base?: string }) {
  const counts = useCatalogCounts()
  const { pathname } = useLocation()
  const tabs = useRef<HTMLElement>(null)
  // On a phone the last tabs are off to the side: bring the open one into view.
  useEffect(() => {
    tabs.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [pathname, counts.data])

  return (
    <PageContainer wide className="max-w-7xl">
      <PageHeader title="Catalog management" description="Changes here update the shared catalog for every reader." />

      <nav
        ref={tabs}
        aria-label="Admin sections"
        className="no-scrollbar -mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-line px-4 sm:mx-0 sm:px-0"
      >
        {TABS.map(({ path, label, icon: Icon, count }) => (
          <NavLink
            key={path}
            to={`${base}/${path}`}
            className={({ isActive }) =>
              cn(
                '-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-medium transition-colors',
                isActive ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink',
              )
            }
          >
            <Icon className="size-4" aria-hidden />
            {label}
            {count && counts.data && <span className="text-xs font-normal text-muted tabular-nums">{counts.data[count].toLocaleString()}</span>}
          </NavLink>
        ))}
      </nav>

      <Routes>
        <Route index element={<Navigate to={`${base}/series`} replace />} />
        <Route path="series" element={<SeriesAdmin />} />
        <Route path="books" element={<BooksAdmin />} />
        <Route path="merchandise" element={<MerchAdmin />} />
        <Route path="publishers" element={<PublishersAdmin />} />
        <Route path="genres" element={<GenresAdmin />} />
        <Route path="people" element={<PeopleAdmin />} />
        <Route path="feedback" element={<ChatFeedbackAdmin />} />
        <Route path="*" element={<Navigate to={`${base}/series`} replace />} />
      </Routes>
    </PageContainer>
  )
}
