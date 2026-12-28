import Link from 'next/link'

import { EmptyState } from '@/components/ui/States'
import type { Blocked } from '@/lib/api/server'

const COPY: Record<Blocked['code'], { title: string; description: string }> = {
  TITLE_NOT_AVAILABLE_IN_REGION: {
    title: 'Not available in your region',
    description:
      'The rights to this title don’t cover the country you’re watching from yet. Ask for it, and we’ll tell you when it arrives.',
  },
  TITLE_AGE_RESTRICTED: {
    title: 'Not available on this profile',
    description: 'This title is above the age limit set for this profile.',
  },
}

/** A title that exists but this viewer may not watch (checked on the server, D-067). */
export function TitleUnavailable({ blocked, titleId }: { blocked: Blocked; titleId: string }) {
  const copy = COPY[blocked.code]
  const region = blocked.code === 'TITLE_NOT_AVAILABLE_IN_REGION'
  return (
    <div className="page-gutter flex min-h-[70dvh] flex-col justify-center pt-(--nav-height)">
      <EmptyState
        title={copy.title}
        description={copy.description}
        action={
          <div className="flex flex-col items-center gap-4">
            {region ? (
              <Link
                href={`/requests?title=${encodeURIComponent(titleId)}`}
                className="bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-6 font-semibold"
              >
                Request it here
              </Link>
            ) : null}
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href="/home"
                className={
                  region
                    ? 'border-border inline-flex min-h-11 items-center rounded-full border px-6 font-semibold hover:bg-white/10'
                    : 'bg-accent text-text hover:bg-accent-hover inline-flex min-h-11 items-center rounded-full px-6 font-semibold'
                }
              >
                Back to home
              </Link>
              {blocked.code === 'TITLE_AGE_RESTRICTED' && (
                <Link
                  href="/profiles"
                  className="border-border inline-flex min-h-11 items-center rounded-full border px-6 font-semibold hover:bg-white/10"
                >
                  Switch profile
                </Link>
              )}
            </div>
          </div>
        }
      />
    </div>
  )
}

export const unavailableTitle = (blocked: Blocked) => COPY[blocked.code].title
