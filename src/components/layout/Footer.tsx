import { Logo } from './Logo'

/** Credit asked for by MangaUpdates' acceptable-use policy: some hidden search names come from there. Change it here only. */
const SEARCH_NAMES_CREDIT = {
  before: 'Alternative titles for search include data from ',
  label: 'MangaUpdates (mangaupdates.com)',
  href: 'https://www.mangaupdates.com/',
  after: '.',
}

function SearchNamesCredit() {
  const c = SEARCH_NAMES_CREDIT
  return (
    <p className="text-xs text-muted">
      {c.before}
      <a href={c.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-accent">
        {c.label}
      </a>
      {c.after}
    </p>
  )
}

export function Footer() {
  return (
    <footer className="mt-16 hidden border-t border-line md:block">
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4 px-8 py-6 text-sm text-muted">
        <Logo className="text-xl" />
        <div className="space-y-1 text-right">
          <p>Covers and descriptions belong to their publishers.</p>
          <SearchNamesCredit />
        </div>
      </div>
    </footer>
  )
}
