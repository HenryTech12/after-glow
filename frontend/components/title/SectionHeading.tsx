'use client'

import { createContext, type ReactNode, useContext } from 'react'

// The title body's section headings sit one level under the title: h3 in the modal (title h2),
// h2 on the full page (title h1), so the outline never skips a level.
const Level = createContext<2 | 3>(3)

export function SectionLevel({ level, children }: { level: 2 | 3; children: ReactNode }) {
  return <Level value={level}>{children}</Level>
}

export function SectionHeading({ id, children }: { id: string; children: ReactNode }) {
  const Tag = useContext(Level) === 2 ? 'h2' : 'h3'
  return (
    <Tag id={id} className="text-text text-base font-semibold">
      {children}
    </Tag>
  )
}
