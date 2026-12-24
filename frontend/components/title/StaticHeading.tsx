import type { ReactNode } from 'react'

export type HeadingLevel = 2 | 3

/**
 * The same heading for server-rendered sections, which cannot read the level from context:
 * the caller passes it.
 */
export function StaticHeading({
  id,
  level,
  children,
}: {
  id: string
  level: HeadingLevel
  children: ReactNode
}) {
  const Tag = level === 2 ? 'h2' : 'h3'
  return (
    <Tag id={id} className="text-text text-base font-semibold">
      {children}
    </Tag>
  )
}
