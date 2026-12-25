'use client'

import Link from 'next/link'

import { studioApi } from '@/lib/api/studio'

import {
  isStaff,
  LoadError,
  Loading,
  PageHeader,
  primary,
  StatusBadge,
  useLoad,
  useRoles,
} from './kit'

export function StudioOverview() {
  const roles = useRoles()
  const o = useLoad(() => studioApi.overview(), 'overview')
  const ending = useLoad(() => studioApi.expiring(30), 'expiring')
  const staff = isStaff(roles)
  if (o.error) return <LoadError message={o.error} onRetry={o.reload} />
  if (!o.data) return <Loading />
  const d = o.data
  const stats = staff
    ? [
        ['Titles', d.titles],
        ['Published', d.published],
        ['In review', d.in_review],
        ['Processing', d.processing],
        ['Open reports', d.open_reports],
        ['Users', d.users],
      ]
    : [
        ['Submissions', d.titles],
        ['In review', d.in_review],
        ['Published', d.published],
        ['Processing', d.processing],
      ]
  return (
    <>
      <PageHeader
        title={staff ? 'Overview' : 'Your submissions'}
        description={
          staff
            ? 'The catalogue, processing and moderation at a glance.'
            : 'Submit your films for review. You can edit a submission until it is published.'
        }
        actions={
          <Link href="/studio/titles?new=1" className={primary}>
            {staff ? 'New title' : 'New submission'}
          </Link>
        }
      />
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map(([label, value]) => (
          <div key={label} className="bg-surface rounded-2xl p-4">
            <dt className="text-text-2 text-sm">{label}</dt>
            <dd className="font-display mt-1 text-3xl font-extrabold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-labelledby="expiring" className="bg-surface rounded-3xl p-4">
        <h2 id="expiring" className="font-display text-lg font-semibold">
          Licences ending within 30 days
        </h2>
        <p className="text-text-2 mb-3 text-xs">
          A title disappears from browse, search and playback when its licence ends.
        </p>
        {ending.error ? (
          <LoadError message={ending.error} onRetry={ending.reload} />
        ) : !ending.data ? (
          <Loading />
        ) : ending.data.items.length === 0 ? (
          <p className="text-text-2 text-sm">No licence ends in the next 30 days.</p>
        ) : (
          <ul className="flex flex-col">
            {ending.data.items.map((l) => (
              <li
                key={l.title_id}
                className="border-border flex min-h-11 flex-wrap items-center gap-3 border-t py-2 text-sm first:border-t-0"
              >
                <Link href={`/studio/titles/${l.title_id}`} className="font-medium hover:underline">
                  {l.title}
                </Link>
                <StatusBadge status={l.status} />
                <span className="text-text-2 ml-auto tabular-nums">
                  {l.days_left === 0
                    ? 'Ends today'
                    : `Ends in ${l.days_left} ${l.days_left === 1 ? 'day' : 'days'}`}{' '}
                  ({new Date(l.ends_at).toLocaleDateString('en-GB', { timeZone: 'UTC' })})
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="analytics" className="bg-surface rounded-3xl p-4">
        <h2 id="analytics" className="font-display text-lg font-semibold">
          {staff ? 'Top titles, last 7 days' : 'Analytics, last 7 days'}
        </h2>
        <p className="text-text-2 mb-3 text-xs">
          Preview figures: real numbers come from watch history once playback is live.
        </p>
        {d.analytics.length === 0 ? (
          <p className="text-text-2 text-sm">
            Nothing yet. Analytics start when a title is published.
          </p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="text-text-2">
              <tr>
                <th scope="col" className="py-2 font-medium">
                  Title
                </th>
                <th scope="col" className="py-2 font-medium">
                  Status
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Plays
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Average watched
                </th>
              </tr>
            </thead>
            <tbody>
              {d.analytics.map((a) => (
                <tr key={a.title_id} className="border-border border-t">
                  <td className="py-2">
                    <Link href={`/studio/titles/${a.title_id}`} className="hover:underline">
                      {a.title}
                    </Link>
                  </td>
                  <td className="py-2">
                    <StatusBadge status={a.status} />
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {a.plays_7d.toLocaleString('en')}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {Math.round(a.avg_completion * 100)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  )
}
