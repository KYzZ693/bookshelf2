import { lazy, Suspense } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/Button'
import { openLogin } from '@/components/auth/openLogin'
import { Logo } from './Logo'
import { NAV_ITEMS } from './nav'
import { ThemeToggle } from './ThemeToggle'
import { QuickSearch } from './QuickSearch'
import { useStore } from '@/lib/store'
import { heroSearchVisible } from '@/lib/heroSearch'
import { AskButton } from '@/components/chat/AskButton'

// Only signed-in visitors have it, and the avatar's placeholder is already there while the session is restored.
const UserMenu = lazy(() => import('./UserMenu').then((m) => ({ default: m.UserMenu })))
const avatarPlaceholder = <div className="skeleton size-9 rounded-full" aria-hidden />

export function Navbar() {
  const { user, isAdmin, initializing } = useAuth()
  const { pathname } = useLocation()
  const onSearchPage = pathname.startsWith('/search')
  // On the home page the hero has the search box; the navbar's own box appears once that one scrolls away.
  const heroSearch = useStore(heroSearchVisible)

  const items = NAV_ITEMS.filter((i) => !i.admin || isAdmin)

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-paper">
      <div className="mx-auto flex h-16 max-w-[1600px] items-center gap-3 px-4 sm:px-6 lg:gap-6 lg:px-8">
        <Logo />

        <nav className="hidden items-center gap-0.5 md:flex" aria-label="Main">
          {items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onMouseEnter={item.preload}
              onFocus={item.preload}
              onClick={(e) => {
                item.onOpen?.()
                if (item.auth && !user) {
                  e.preventDefault()
                  openLogin(`Sign in to open ${item.label}.`)
                }
              }}
              className={({ isActive }) =>
                cn(
                  'relative rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'text-ink' : 'text-muted hover:text-ink',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span className="hidden lg:inline">{item.label}</span>
                  <span className="lg:hidden">{item.to === '/ask' ? item.label : item.short}</span>
                  {isActive && <span className="absolute inset-x-3 -bottom-[13px] h-0.5 rounded-full bg-accent" />}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {!onSearchPage && (
            <div
              inert={heroSearch}
              className={cn(
                'hidden transition-opacity duration-200 ease-out lg:block',
                heroSearch && 'pointer-events-none opacity-0',
              )}
            >
              <QuickSearch className="lg:w-60 xl:w-80" />
            </div>
          )}
          <AskButton />
          <ThemeToggle />
          {initializing ? (
            avatarPlaceholder
          ) : user ? (
            <Suspense fallback={avatarPlaceholder}>
              <UserMenu />
            </Suspense>
          ) : (
            <Button size="sm" onClick={() => openLogin()} className="h-9 px-4">
              Log in
            </Button>
          )}
        </div>
      </div>
    </header>
  )
}
