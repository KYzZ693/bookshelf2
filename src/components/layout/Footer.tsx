import { Logo } from './Logo'

/**
 * Credit for the hidden search names: MangaUpdates' acceptable-use policy asks for it, and names taken
 * from Thai Wikipedia are CC BY-SA. Change it here only.
 */
const SEARCH_NAMES_SOURCES = [
  { label: 'MangaUpdates (mangaupdates.com)', href: 'https://www.mangaupdates.com/' },
  { label: 'Wikipedia', href: 'https://th.wikipedia.org/', license: { label: 'CC BY-SA', href: 'https://creativecommons.org/licenses/by-sa/4.0/' } },
]
const linkClass = 'underline underline-offset-2 hover:text-accent'

function SearchNamesCredit() {
  return (
    <p className="text-xs text-muted">
      Alternative titles for search include data from{' '}
      {SEARCH_NAMES_SOURCES.map((s, i) => (
        <span key={s.href}>
          {i > 0 && ' and '}
          <a href={s.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {s.label}
          </a>
          {s.license && (
            <>
              {' ('}
              <a href={s.license.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {s.license.label}
              </a>
              {')'}
            </>
          )}
        </span>
      ))}
      .
    </p>
  )
}

export function Footer() {
  return (
    <footer className="mt-16 hidden border-t border-line md:block">
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4 px-4 py-6 sm:px-6 lg:px-8 text-sm text-muted">
        <Logo className="text-xl" />
        <div className="space-y-1 text-right">
          <p>Covers and descriptions belong to their publishers.</p>
          <SearchNamesCredit />
        </div>
      </div>
    </footer>
  )
}
