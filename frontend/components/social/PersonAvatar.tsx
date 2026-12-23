import type { AvatarKey } from '@/lib/api/types'

const SIZES = { xs: 'size-7 text-xs', sm: 'size-9 text-sm', md: 'size-12 text-base' } as const

/** A person's initial on their avatar colour. Decorative when the name is shown beside it. */
export function PersonAvatar({
  person,
  size = 'sm',
  decorative = true,
  ring = false,
}: {
  person: { name: string; avatar: AvatarKey }
  size?: keyof typeof SIZES
  decorative?: boolean
  ring?: boolean
}) {
  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : person.name}
      className={`avatar-${person.avatar} inline-flex shrink-0 items-center justify-center rounded-full font-bold ${SIZES[size]} ${ring ? 'ring-bg ring-2' : ''}`}
    >
      {(person.name.trim()[0] ?? '?').toUpperCase()}
    </span>
  )
}

/** Overlapping avatars with a "+N" for the rest. */
export function AvatarStack({
  people,
  max = 4,
  label,
}: {
  people: { id: string; name: string; avatar: AvatarKey }[]
  max?: number
  label: string
}) {
  const shown = people.slice(0, max)
  const rest = people.length - shown.length
  return (
    <span className="flex items-center" role="img" aria-label={label}>
      {shown.map((p, i) => (
        <span key={p.id} className={i ? '-ml-2' : ''}>
          <PersonAvatar person={p} size="xs" ring />
        </span>
      ))}
      {rest > 0 && (
        <span className="bg-surface-2 ring-bg -ml-2 inline-flex size-7 items-center justify-center rounded-full text-[11px] font-semibold ring-2">
          +{rest}
        </span>
      )}
    </span>
  )
}
