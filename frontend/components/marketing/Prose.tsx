import type { ReactNode } from 'react'

/** A readable text page for the footer links. */
export function Prose({
  title,
  intro,
  children,
}: {
  title: string
  intro?: string
  children: ReactNode
}) {
  return (
    <article className="page-gutter [&_h2]:font-display [&_p]:text-text-2 [&_ul]:text-text-2 mx-auto flex max-w-3xl flex-col gap-6 pt-28 pb-10 [&_a]:underline [&_h2]:mt-4 [&_h2]:text-2xl [&_h2]:font-bold [&_li]:ml-5 [&_li]:list-disc [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-2">
      <header>
        <h1 className="font-display text-4xl font-extrabold">{title}</h1>
        {intro && <p className="mt-3 text-lg">{intro}</p>}
      </header>
      {children}
    </article>
  )
}
