import { Logo } from './Logo'

export function Footer() {
  return (
    <footer className="mt-16 hidden border-t border-line md:block">
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4 px-4 py-6 sm:px-6 lg:px-8 text-sm text-muted">
        <Logo className="text-xl" />
        <p>Covers and descriptions belong to their publishers.</p>
      </div>
    </footer>
  )
}
