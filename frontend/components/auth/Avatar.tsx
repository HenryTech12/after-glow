import type { Profile } from '@/lib/api/types'

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase()

/** A profile's avatar: its initial on its colour (globals.css .avatar-*). */
export function Avatar({
  profile,
  size = 'lg',
}: {
  profile: Pick<Profile, 'name' | 'avatar'>
  size?: 'lg' | 'sm'
}) {
  return (
    <span
      aria-hidden="true"
      className={`avatar-${profile.avatar} inline-flex shrink-0 items-center justify-center rounded-2xl font-bold ${
        size === 'lg' ? 'font-display size-24 text-4xl sm:size-28' : 'size-10 text-lg'
      }`}
    >
      {initial(profile.name)}
    </span>
  )
}
