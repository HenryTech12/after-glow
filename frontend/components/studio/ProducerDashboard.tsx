'use client'

import Link from 'next/link'
import { useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { ProducerDashboard as Dashboard } from '@/lib/api/types'

import { btn, LoadError, Loading, PageHeader, StatusBadge, toClock, useLoad } from './kit'

const PERIODS = [7, 28, 90] as const
type Period = (typeof PERIODS)[number]

const count = (n: number) => n.toLocaleString('en')

/** Qualified watch time as hours and minutes. */
export function hours(sec: number) {
  const m = Math.floor(sec / 60)
  const h = Math.floor(m / 60)
  return h > 0 ? `${count(h)} h ${m % 60} min` : `${m} min`
}

export const naira = (kobo: number) =>
  `₦${(kobo / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const shortDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })

/** Views per day: one series, one axis, a tooltip per bar and the same figures as a table. */
function DailyViews({ daily, timezone }: { daily: Dashboard['daily']; timezone: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...daily.map((d) => d.views))
  const W = 600
  const H = 160
  const step = W / daily.length
  const gap = Math.min(2, step / 4)
  const shown = hover === null ? null : daily[hover]
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-text-2 text-xs">
        Views per day ({timezone}), most {count(max)}
      </figcaption>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-40 w-full"
          role="img"
          aria-label={`Views per day from ${shortDay(daily[0]?.day ?? '')} to ${shortDay(daily.at(-1)?.day ?? '')}. The table below has every day.`}
          onMouseLeave={() => setHover(null)}
        >
          <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="stroke-border" />
          {daily.map((d, i) => {
            const h = d.views === 0 ? 0 : Math.max(2, (d.views / max) * (H - 8))
            return (
              <g key={d.day} onMouseEnter={() => setHover(i)}>
                {/* The hit target is the whole column, wider than the bar. */}
                <rect x={i * step} y={0} width={step} height={H} fill="transparent" />
                <rect
                  x={i * step + gap / 2}
                  y={H - h}
                  width={Math.max(1, step - gap)}
                  height={h}
                  rx={Math.min(4, (step - gap) / 2)}
                  className={hover === i ? 'fill-accent-text' : 'fill-live'}
                />
              </g>
            )
          })}
        </svg>
        {shown && hover !== null && (
          <div
            role="status"
            className="bg-surface-2 border-border pointer-events-none absolute top-0 rounded-xl border px-3 py-2 text-xs shadow-lg"
            style={{
              left: `${Math.min(80, Math.max(0, ((hover + 0.5) / daily.length) * 100 - 10))}%`,
            }}
          >
            <p className="font-semibold">{shortDay(shown.day)}</p>
            <p className="tabular-nums">
              {count(shown.views)} views · {hours(shown.watch_seconds)}
            </p>
          </div>
        )}
      </div>
      <details className="text-sm">
        <summary className="text-text-2 min-h-11 cursor-pointer py-2">Show as a table</summary>
        <table className="w-full text-left text-sm">
          <thead className="text-text-2">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Day
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Views
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Qualified watch time
              </th>
            </tr>
          </thead>
          <tbody>
            {daily.map((d) => (
              <tr key={d.day} className="border-border border-t">
                <td className="py-1">{shortDay(d.day)}</td>
                <td className="py-1 text-right tabular-nums">{count(d.views)}</td>
                <td className="py-1 text-right tabular-nums">{hours(d.watch_seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}

const percent = (share: number) => `${Math.round(share * 100)}%`

/** Retention for one title: the share of views still watching at each twentieth of the film.
 * One series on one axis (0-100%), a crosshair tooltip and the same figures as a table. */
export function Retention({ titles }: { titles: Dashboard['titles'] }) {
  const watched = titles.filter((t) => t.views > 0)
  const [picked, setPicked] = useState<string | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const title = watched.find((t) => t.title_id === picked) ?? watched[0]
  if (!title) return <p className="text-text-2 text-sm">No views in this period yet.</p>
  const W = 600
  const H = 160
  const n = title.retention.length
  const x = (i: number) => ((i + 0.5) / n) * W
  const y = (share: number) => 4 + (1 - share) * (H - 8)
  const line = title.retention.map((s, i) => `${i ? 'L' : 'M'}${x(i)},${y(s)}`).join(' ')
  const shown = hover === null ? undefined : title.retention[hover]
  return (
    <figure className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-text-2 flex items-center gap-2 text-sm">
          Title
          <select
            value={title.title_id}
            onChange={(e) => setPicked(e.target.value)}
            className="bg-surface-2 border-border min-h-11 rounded-xl border px-3"
          >
            {watched.map((t) => (
              <option key={t.title_id} value={t.title_id}>
                {t.title}
              </option>
            ))}
          </select>
        </label>
        <figcaption className="text-text-2 text-xs">
          Share of views still watching, from the start of the film to the end
        </figcaption>
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-40 w-full"
          role="img"
          aria-label={`Retention for ${title.title}: ${percent(title.retention[0] ?? 0)} at the start, ${percent(title.retention.at(-1) ?? 0)} at the end. The table below has every point.`}
          onMouseLeave={() => setHover(null)}
        >
          {[0.5, 1].map((g) => (
            <line key={g} x1={0} x2={W} y1={y(g)} y2={y(g)} className="stroke-border" />
          ))}
          <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="stroke-border" />
          <path d={`${line} L${x(n - 1)},${H} L${x(0)},${H} Z`} className="fill-live/15" />
          <path
            d={line}
            fill="none"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            className="stroke-live"
          />
          {hover !== null && shown !== undefined && (
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={0}
              y2={H}
              vectorEffect="non-scaling-stroke"
              className="stroke-text-2"
            />
          )}
          {title.retention.map((_, i) => (
            <rect
              key={i}
              x={(i / n) * W}
              y={0}
              width={W / n}
              height={H}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
            />
          ))}
        </svg>
        <div className="text-text-2 flex justify-between text-xs" aria-hidden="true">
          <span>Start</span>
          <span>Middle</span>
          <span>End</span>
        </div>
        {hover !== null && shown !== undefined && (
          <div
            role="status"
            className="bg-surface-2 border-border pointer-events-none absolute top-0 rounded-xl border px-3 py-2 text-xs shadow-lg"
            style={{ left: `${Math.min(75, Math.max(0, ((hover + 0.5) / n) * 100 - 12))}%` }}
          >
            <p className="font-semibold">
              {hover * 5}–{hover * 5 + 5}% of the film
            </p>
            <p className="tabular-nums">{percent(shown)} still watching</p>
          </div>
        )}
      </div>
      <details className="text-sm">
        <summary className="text-text-2 min-h-11 cursor-pointer py-2">Show as a table</summary>
        <table className="w-full text-left text-sm">
          <thead className="text-text-2">
            <tr>
              <th scope="col" className="py-1 font-medium">
                Part of the film
              </th>
              <th scope="col" className="py-1 text-right font-medium">
                Still watching
              </th>
            </tr>
          </thead>
          <tbody>
            {title.retention.map((s, i) => (
              <tr key={i} className="border-border border-t">
                <td className="py-1">
                  {i * 5}–{i * 5 + 5}%
                </td>
                <td className="py-1 text-right tabular-nums">{percent(s)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  )
}

/** A ranked list with a bar per row (one hue, magnitude only); the figure is always printed. */
function Ranked({ rows }: { rows: { key: string; label: string; views: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.views))
  return (
    <ol className="flex flex-col gap-2">
      {rows.map((r) => (
        <li key={r.key} className="text-sm">
          <div className="flex justify-between gap-3">
            <span>{r.label}</span>
            <span className="tabular-nums">{count(r.views)}</span>
          </div>
          <div className="bg-surface-2 mt-1 h-1.5 rounded-full" aria-hidden="true">
            <div
              className="bg-live h-1.5 rounded-full"
              style={{ width: `${Math.max(2, (r.views / max) * 100)}%` }}
            />
          </div>
        </li>
      ))}
    </ol>
  )
}

/** The producer dashboard (D-090, D-091): plays, views, qualified watch time, earnings,
 * completion and retention, places, and the scenes that drew the most reactions in the period.
 * Demo figures are always labelled as demo. */
export function ProducerDashboard() {
  const [days, setDays] = useState<Period>(28)
  const load = useLoad(() => studioApi.dashboard(days), `dashboard:${days}`)
  const d = load.data
  return (
    <>
      <PageHeader
        title="Dashboard"
        description={
          d?.scope === 'all'
            ? 'Views, watch time and reactions across every title.'
            : 'How your films are doing: views, watch time, earnings and the scenes people react to.'
        }
        actions={
          <div role="group" aria-label="Period" className="flex gap-2">
            {PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={days === p}
                onClick={() => setDays(p)}
                className={`${btn} ${days === p ? 'border-text-2 bg-white/10' : ''}`}
              >
                {p} days
              </button>
            ))}
          </div>
        }
      />
      {load.error ? (
        <LoadError message={load.error} onRetry={load.reload} />
      ) : !d || d.days !== days ? (
        <Loading />
      ) : (
        <>
          {d.source === 'demo' && (
            <p
              role="note"
              className="border-gold/40 bg-gold/10 text-gold-text rounded-2xl border p-3 text-sm"
            >
              <strong>Demo figures.</strong> These numbers are made up for previews and demos. They
              are not real viewing and not real earnings.
            </p>
          )}
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="bg-surface rounded-2xl p-4">
              <dt className="text-text-2 text-sm">Plays</dt>
              <dd className="font-display mt-1 text-3xl font-extrabold tabular-nums">
                {count(d.totals.plays)}
              </dd>
            </div>
            <div className="bg-surface rounded-2xl p-4">
              <dt className="text-text-2 text-sm">Views</dt>
              <dd className="font-display mt-1 text-3xl font-extrabold tabular-nums">
                {count(d.totals.views)}
              </dd>
            </div>
            <div className="bg-surface rounded-2xl p-4">
              <dt className="text-text-2 text-sm">Qualified watch time</dt>
              <dd className="font-display mt-1 text-3xl font-extrabold tabular-nums">
                {hours(d.totals.watch_seconds)}
              </dd>
            </div>
            <div className="bg-surface rounded-2xl p-4">
              <dt className="text-text-2 text-sm">
                Earnings{d.source === 'demo' && d.earnings ? ' (demo)' : ''}
              </dt>
              <dd className="font-display mt-1 text-3xl font-extrabold tabular-nums">
                {d.earnings ? naira(d.earnings.amount_kobo) : 'No earnings yet'}
              </dd>
            </div>
          </dl>
          <p className="text-text-2 text-xs">
            A view is a play that reached 2 minutes, or 10% of a film shorter than 20 minutes.
            Qualified watch time counts only those views, on streams we authorised; paused and
            skipped time never counts. {shortDay(d.since)} to {shortDay(d.until)}.
          </p>
          <section aria-labelledby="daily" className="bg-surface rounded-3xl p-4">
            <h2 id="daily" className="font-display mb-2 text-lg font-semibold">
              Views
            </h2>
            {d.totals.views === 0 ? (
              <p className="text-text-2 text-sm">
                No views in this period yet. Views appear once people watch your published films.
              </p>
            ) : (
              <DailyViews daily={d.daily} timezone={d.timezone} />
            )}
          </section>
          <section aria-labelledby="by-title" className="bg-surface rounded-3xl p-4">
            <h2 id="by-title" className="font-display mb-2 text-lg font-semibold">
              By title
            </h2>
            {d.titles.length === 0 ? (
              <p className="text-text-2 text-sm">
                Nothing yet. Figures start when a title is published and played.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-left text-sm">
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
                        Views
                      </th>
                      <th scope="col" className="py-2 text-right font-medium">
                        Qualified watch time
                      </th>
                      <th scope="col" className="py-2 text-right font-medium">
                        Completion
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.titles.map((t) => (
                      <tr key={t.title_id} className="border-border border-t">
                        <td className="py-2">
                          <Link href={`/studio/titles/${t.title_id}`} className="hover:underline">
                            {t.title}
                          </Link>
                        </td>
                        <td className="py-2">
                          {t.status === 'draft' ||
                          t.status === 'in_review' ||
                          t.status === 'scheduled' ||
                          t.status === 'published' ? (
                            <StatusBadge status={t.status} />
                          ) : (
                            t.status
                          )}
                        </td>
                        <td className="py-2 text-right tabular-nums">{count(t.plays)}</td>
                        <td className="py-2 text-right tabular-nums">{count(t.views)}</td>
                        <td className="py-2 text-right tabular-nums">{hours(t.watch_seconds)}</td>
                        <td className="py-2 text-right tabular-nums">
                          {t.completion_rate === null ? '–' : percent(t.completion_rate)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section aria-labelledby="retention" className="bg-surface rounded-3xl p-4">
            <h2 id="retention" className="font-display text-lg font-semibold">
              Audience retention
            </h2>
            <p className="text-text-2 mb-3 text-xs">
              Completion is the share of views that played the stretch from 90% to 95% of the film.
              Skipped parts don’t count as watched.
            </p>
            <Retention key={d.days} titles={d.titles} />
          </section>
          <section aria-labelledby="places" className="bg-surface rounded-3xl p-4">
            <h2 id="places" className="font-display mb-3 text-lg font-semibold">
              Where people watch
            </h2>
            {d.places.countries.length === 0 ? (
              <p className="text-text-2 text-sm">No views in this period yet.</p>
            ) : (
              <div className="grid gap-6 md:grid-cols-2">
                <div>
                  <h3 className="text-text-2 mb-2 text-sm font-medium">Countries</h3>
                  <Ranked
                    rows={d.places.countries.map((c) => ({
                      key: c.country,
                      label: c.name,
                      views: c.views,
                    }))}
                  />
                </div>
                <div>
                  <h3 className="text-text-2 mb-2 text-sm font-medium">Cities</h3>
                  {d.places.cities.length > 0 && (
                    <Ranked
                      rows={d.places.cities.map((c) => ({
                        key: `${c.country}:${c.city}`,
                        label: `${c.city}, ${c.country}`,
                        views: c.views,
                      }))}
                    />
                  )}
                  {d.places.other_city_views > 0 && (
                    <p className="text-text-2 mt-2 text-xs">
                      {count(d.places.other_city_views)} views from other or unknown cities. A city
                      is named once it has 5 views.
                    </p>
                  )}
                </div>
              </div>
            )}
          </section>
          <section aria-labelledby="scenes" className="bg-surface rounded-3xl p-4">
            <h2 id="scenes" className="font-display text-lg font-semibold">
              Most-reacted scenes
            </h2>
            <p className="text-text-2 mb-3 text-xs">
              The 10-second moments with the most reactions in Movie Circles in this period.
            </p>
            {d.scenes.length === 0 ? (
              <p className="text-text-2 text-sm">No reactions yet.</p>
            ) : (
              <ol className="flex flex-col">
                {d.scenes.map((s) => (
                  <li
                    key={`${s.title_id}:${s.episode_id ?? ''}:${s.start_sec}`}
                    className="border-border flex min-h-11 flex-wrap items-center gap-3 border-t py-2 text-sm first:border-t-0"
                  >
                    <span aria-hidden="true" className="text-xl">
                      {s.emoji}
                    </span>
                    <span className="font-medium">
                      {s.title}
                      {s.episode_label ? ` · ${s.episode_label}` : ''}
                    </span>
                    <span className="text-text-2 tabular-nums">
                      {toClock(s.start_sec)}–{toClock(s.end_sec)}
                    </span>
                    <span className="ml-auto tabular-nums">{count(s.reactions)} reactions</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </>
  )
}
