// Development only (see src/lib/adminPreview.ts): the real admin dashboard, read-only.
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { adminPreview } from '@/lib/adminPreview'
import { AdminDashboard } from '@/components/admin/AdminDashboard'

export default function AdminPreviewPage() {
  const [params] = useSearchParams()
  const off = params.has('off')
  useEffect(() => {
    adminPreview.set(!off)
  }, [off])
  // Set it before the first render so the dashboard and the book pages see it straight away.
  if (!off) adminPreview.set(true)

  if (off) {
    return (
      <p className="p-8 text-sm text-muted">
        Admin preview is off. <Link to="/__admin-preview" className="text-accent underline">Turn it on</Link>
      </p>
    )
  }
  return (
    <>
      <div role="status" className="border-b border-line bg-special-soft px-4 py-2 text-center text-xs font-medium text-special">
        Admin preview · read-only · nothing you do here is saved ·{' '}
        <Link to="/__admin-preview?off" className="underline">turn off</Link>
      </div>
      <AdminDashboard base="/__admin-preview" />
    </>
  )
}
