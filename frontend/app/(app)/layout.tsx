import type { ReactNode } from 'react'

import { BottomNav } from '@/components/nav/BottomNav'
import { TopNav } from '@/components/nav/TopNav'

/** Authenticated-app shell: top bar everywhere, bottom bar on phones. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <TopNav />
      <main
        id="main"
        tabIndex={-1}
        className="min-h-dvh pb-[calc(var(--bottom-nav-height)+env(safe-area-inset-bottom))] outline-none md:pb-0"
      >
        {children}
      </main>
      <BottomNav />
    </>
  )
}
