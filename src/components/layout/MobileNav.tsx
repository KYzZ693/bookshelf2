import { NavLink } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useUnseenNewBooks } from '@/api/updates'
import { cn } from '@/lib/utils'
import { openLogin } from '@/components/auth/openLogin'
import { NAV_ITEMS } from './nav'

/** Thumb-reachable bottom tab bar for phones. */
export function MobileNav() {
  const { user, isAdmin } = useAuth()
  const unseenNew = useUnseenNewBooks()
  const items = NAV_ITEMS.filter((i) => i.mobile !== false && (!i.admin || isAdmin))
  return (
    <nav
      className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper md:hidden"
      aria-label="Main"
    >
      <ul className="mx-auto flex max-w-md items-stretch justify-around">
        {items.map(({ to, short, icon: Icon, end, auth, label, preload }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              end={end}
              onFocus={preload}
              onClick={(e) => {
                if (auth && !user) {
                  e.preventDefault()
                  openLogin(`Sign in to open ${label}.`)
                }
              }}
              className={({ isActive }) =>
                cn(
                  'flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors',
                  isActive ? 'text-accent' : 'text-muted active:text-ink',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cn(
                      'relative grid h-7 w-12 place-items-center rounded-full transition-colors',
                      isActive && 'bg-accent-soft',
                    )}
                  >
                    <Icon className="size-[19px]" strokeWidth={isActive ? 2.2 : 1.8} />
                    {to === '/new' && unseenNew && <span aria-hidden className="absolute top-0 right-1 size-2 rounded-full bg-accent ring-2 ring-paper" />}
                  </span>
                  {short}
                  {to === '/new' && unseenNew && <span className="sr-only">, new books</span>}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}
