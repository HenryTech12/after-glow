'use client'

import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'

import { ArtImage } from '@/components/art/ArtImage'
import { Dialog } from '@/components/ui/Dialog'
import { studioApi } from '@/lib/api/studio'
import type { TitleStatus } from '@/lib/api/types'
import { artSeed } from '@/lib/catalogue'

import {
  errorText,
  Field,
  input,
  isStaff,
  LoadError,
  Loading,
  Notice,
  PageHeader,
  primary,
  STATUS_LABEL,
  StatusBadge,
  useLoad,
  useRoles,
} from './kit'

function NewTitle({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<'movie' | 'series'>('movie')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open onClose={onClose} title="New title">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            const t = await studioApi.create({ title, kind })
            router.push(`/studio/titles/${t.id}`)
          } catch (err) {
            setError(errorText(err))
            setBusy(false)
          }
        }}
      >
        <Field label="Title">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            minLength={2}
            maxLength={120}
            className={input}
          />
        </Field>
        <fieldset className="flex gap-4 text-sm">
          <legend className="mb-1 font-medium">Type</legend>
          {(['movie', 'series'] as const).map((k) => (
            <label key={k} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name="kind"
                checked={kind === k}
                onChange={() => setKind(k)}
                className="accent-accent size-5"
              />
              {k === 'movie' ? 'Film' : 'Series'}
            </label>
          ))}
        </fieldset>
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" disabled={busy} className={primary}>
          Create draft
        </button>
      </form>
    </Dialog>
  )
}

export function StudioTitles() {
  const roles = useRoles()
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<TitleStatus | ''>('')
  const list = useLoad(() => studioApi.titles({ q, status }), `${q}|${status}`)
  const staff = isStaff(roles)
  return (
    <>
      <PageHeader
        title={staff ? 'Titles' : 'Submissions'}
        description={
          staff ? 'Every title, its status and its rights.' : 'Your films, from draft to published.'
        }
        actions={
          <Link href={`${pathname}?new=1`} className={primary}>
            {staff ? 'New title' : 'New submission'}
          </Link>
        }
      />
      <div className="flex flex-wrap gap-3">
        <label className="min-w-56 flex-1">
          <span className="sr-only">Search titles</span>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search titles"
            className={input}
          />
        </label>
        <label>
          <span className="sr-only">Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as TitleStatus | '')}
            className={input}
          >
            <option value="">Every status</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>
      {list.error ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Loading />
      ) : list.data.items.length === 0 ? (
        <p className="bg-surface text-text-2 rounded-2xl p-6">
          {staff ? 'No titles match.' : 'No submissions yet. Start one with New submission.'}
        </p>
      ) : (
        <ul aria-label="Titles" className="flex flex-col gap-2">
          {list.data.items.map((t) => (
            <li key={t.id}>
              <Link
                href={`/studio/titles/${t.id}`}
                className="bg-surface flex items-center gap-3 rounded-2xl p-2 pr-4 hover:bg-white/5"
              >
                <div className="w-20 shrink-0 overflow-hidden rounded-lg">
                  <ArtImage
                    seed={artSeed(t)}
                    aspect="backdrop"
                    sizes="80px"
                    decorative
                    className="h-auto w-full"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{t.title}</p>
                  <p className="text-text-2 text-sm">
                    {t.kind === 'series' ? 'Series' : 'Film'} · {t.year} · {t.age_rating}
                  </p>
                </div>
                <StatusBadge status={t.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {params.get('new') && <NewTitle onClose={() => router.replace(pathname)} />}
    </>
  )
}
