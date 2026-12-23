import { AccountLinks } from '@/components/nav/AccountLinks'
import { BottomNav } from '@/components/nav/BottomNav'
import { TopNav } from '@/components/nav/TopNav'

/** App shell: top bar everywhere, bottom bar on phones, and the intercepted-route modal slot. */
export default function AppLayout({ children, modal }: LayoutProps<'/'>) {
  return (
    <>
      <TopNav account={<AccountLinks />} />
      <main
        id="main"
        tabIndex={-1}
        className="min-h-dvh pb-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom))] outline-none md:pb-0"
      >
        {children}
      </main>
      <BottomNav />
      {modal}
    </>
  )
}
