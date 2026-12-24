import { AccountLinks } from '@/components/nav/AccountLinks'
import { BottomNav } from '@/components/nav/BottomNav'
import { TopNav } from '@/components/nav/TopNav'

/** App shell: top bar everywhere, bottom bar on phones, and the intercepted-route modal slot. */
export default function AppLayout({ children, modal }: LayoutProps<'/'>) {
  return (
    <>
      {/* Hold first paint until the whole top bar is parsed, so a half-parsed bar never grows
          on screen (Chrome paints when the parser pauses on slow phones; D-050). */}
      <link rel="expect" href="#nav-end" {...{ blocking: 'render' }} />
      <TopNav account={<AccountLinks />} />
      <span id="nav-end" hidden />
      {/* overflow-x-clip: the poster cards' 3D layers overflow their boxes, and at the right
          edge that would widen the page on phones. Clip, not hidden, keeps sticky working. */}
      <main
        id="main"
        tabIndex={-1}
        className="min-h-dvh overflow-x-clip pb-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom))] outline-none md:pb-0"
      >
        {children}
      </main>
      <BottomNav />
      {modal}
    </>
  )
}
