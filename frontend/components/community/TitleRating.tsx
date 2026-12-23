'use client'

import Link from 'next/link'
import { useEffect, useId, useState } from 'react'

import { ApiError } from '@/lib/api/client'
import { communityApi } from '@/lib/api/community'
import { getQueryClient, qk } from '@/lib/api/query'
import type { MyReview, TitleDetail } from '@/lib/api/types'
import { useSession } from '@/lib/session'

/** Rate a title and write a review (spec 8.6, 8.10): accounts only, spoilers flagged. */
export default function TitleRating({ title }: { title: TitleDetail }) {
  const { info } = useSession()
  const signedIn = !!info.user && !!info.profile
  const textId = useId()
  const [mine, setMine] = useState<MyReview | null>(null)
  const [hover, setHover] = useState(0)
  const [text, setText] = useState('')
  const [spoiler, setSpoiler] = useState(false)
  const [writing, setWriting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!signedIn) return
    const ac = new AbortController()
    communityApi
      .myReview(title.id, ac.signal)
      .then((m) => {
        setMine(m)
        setText(m.review?.body ?? '')
        setSpoiler(m.review?.spoiler ?? false)
      })
      .catch(() => undefined)
    return () => ac.abort()
  }, [signedIn, title.id])

  if (!signedIn) {
    return (
      <p className="text-text-2 text-sm">
        <Link
          href={`/login?next=${encodeURIComponent(`/title/${title.slug}`)}`}
          className="text-text font-semibold underline"
        >
          Sign in
        </Link>{' '}
        to rate and review {title.title}.
      </p>
    )
  }

  const run = async (fn: () => Promise<MyReview>, done?: string) => {
    setMessage(null)
    try {
      const m = await fn()
      setMine(m)
      if (done) setMessage(done)
      // The shared client (no provider needed here): refreshes the reviews section if loaded.
      await getQueryClient().invalidateQueries({ queryKey: qk.reviews(title.id) })
      return true
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'That did not save. Try again.')
      return false
    }
  }
  const rating = mine?.rating ?? 0
  const shown = hover || rating

  return (
    <section aria-labelledby="rate-heading" className="flex flex-col gap-3">
      <h3 id="rate-heading" className="text-text text-base font-semibold">
        Your rating
      </h3>
      <div
        role="radiogroup"
        aria-label="Rate from 1 to 5 stars"
        className="flex gap-1"
        onMouseLeave={() => setHover(0)}
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={rating === n}
            aria-label={`${n} star${n === 1 ? '' : 's'}`}
            onMouseEnter={() => setHover(n)}
            onClick={() => void run(() => communityApi.rate(title.id, n), 'Rating saved')}
            className={`grid size-11 place-items-center rounded-full text-2xl hover:bg-white/10 ${n <= shown ? 'text-gold' : 'text-muted'}`}
          >
            ★
          </button>
        ))}
      </div>
      {rating > 0 && !writing && (
        <button
          type="button"
          onClick={() => setWriting(true)}
          className="text-text-2 hover:text-text self-start text-sm underline"
        >
          {mine?.review ? 'Edit your review' : 'Write a review'}
        </button>
      )}
      {writing && (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (await run(() => communityApi.review(title.id, text, spoiler), 'Review posted'))
              setWriting(false)
          }}
          className="flex flex-col gap-2"
        >
          <label htmlFor={textId} className="text-sm font-medium">
            Your review
          </label>
          <textarea
            id={textId}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            maxLength={2000}
            className="bg-surface-2 border-border rounded-2xl border px-3 py-2 text-sm"
          />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={spoiler}
              onChange={(e) => setSpoiler(e.target.checked)}
              className="accent-accent size-5"
            />
            Contains spoilers
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              className="bg-accent hover:bg-accent-hover min-h-11 rounded-full px-5 text-sm font-semibold"
            >
              Post review
            </button>
            {mine?.review && (
              <button
                type="button"
                onClick={async () => {
                  if (await run(() => communityApi.deleteReview(title.id), 'Review deleted')) {
                    setText('')
                    setWriting(false)
                  }
                }}
                className="min-h-11 rounded-full px-4 text-sm hover:bg-white/10"
              >
                Delete review
              </button>
            )}
            <button
              type="button"
              onClick={() => setWriting(false)}
              className="min-h-11 rounded-full px-4 text-sm hover:bg-white/10"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {message && (
        <p role="status" className="text-text-2 text-sm">
          {message}
        </p>
      )}
    </section>
  )
}
