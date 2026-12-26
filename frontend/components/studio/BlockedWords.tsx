'use client'

import { type FormEvent, useMemo, useState } from 'react'

import { studioApi } from '@/lib/api/studio'
import type { BlockedWord, BlockedWordTest } from '@/lib/api/types'

import { btn, errorText, input, LoadError, Loading, Notice, primary, useLoad } from './kit'

const LANGUAGES = [
  { value: '', label: 'Any language' },
  { value: 'en', label: 'English' },
  { value: 'pcm', label: 'Nigerian Pidgin' },
  { value: 'yo', label: 'Yorùbá' },
  { value: 'ha', label: 'Hausa' },
  { value: 'ig', label: 'Igbo' },
]
const LANGUAGE_LABEL = Object.fromEntries(LANGUAGES.map((l) => [l.value, l.label]))
const SOURCE_LABEL: Record<BlockedWord['source'], string> = {
  built_in: 'Built in',
  configured: 'Server setting',
  starter: 'Starter list',
  studio: 'Added in Studio',
}

/**
 * The words and phrases Movie Circle comments may not contain (D-077). Moderators add and
 * remove them (every change is audit-logged by the API and applies to the next comment), and
 * try sample text against the list, optionally with a word before adding it. Built-in and
 * server-configured entries are shown but fixed.
 */
export function BlockedWords() {
  const list = useLoad(() => studioApi.blockedWords(), 'blocked-words')
  const [word, setWord] = useState('')
  const [language, setLanguage] = useState('')
  const [filter, setFilter] = useState('')
  const [sample, setSample] = useState('')
  const [result, setResult] = useState<BlockedWordTest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return (list.data?.items ?? []).filter((w) => !q || w.word.includes(q))
  }, [list.data, filter])

  const add = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setDone(null)
    try {
      const added = await studioApi.addBlockedWord(word, language)
      setWord('')
      list.reload()
      setDone(`“${added.word}” is blocked from the next comment on.`)
    } catch (err) {
      setError(errorText(err))
    }
  }
  const remove = async (w: BlockedWord) => {
    setError(null)
    setDone(null)
    try {
      await studioApi.removeBlockedWord(w.word)
      list.reload()
      setDone(`“${w.word}” removed.`)
    } catch (err) {
      setError(errorText(err))
    }
  }
  const test = async (e: FormEvent) => {
    e.preventDefault()
    setError(null)
    setResult(null)
    try {
      setResult(await studioApi.testBlockedWords(sample, word))
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <section aria-labelledby="blocked-words" className="flex flex-col gap-3">
      <h2 id="blocked-words" className="font-display text-lg font-bold">
        Blocked words
      </h2>
      <p className="text-text-2 text-sm">
        Comments containing these are refused. Spacing, punctuation, repeated letters, tone marks
        and look-alike digits are ignored when matching. A phrase (two or more words) is matched
        anywhere in a comment.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="ok">{done}</Notice>}

      <form
        aria-label="Add a blocked word"
        onSubmit={add}
        className="flex flex-wrap items-end gap-2"
      >
        <label className="flex flex-col gap-1 text-sm">
          Word or phrase
          <input
            value={word}
            onChange={(e) => setWord(e.target.value)}
            maxLength={60}
            required
            className={input}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Language
          <select value={language} onChange={(e) => setLanguage(e.target.value)} className={input}>
            {LANGUAGES.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={primary}>
          Add
        </button>
      </form>

      <form
        aria-label="Test sample text"
        onSubmit={test}
        className="bg-surface flex flex-col gap-2 rounded-2xl p-4"
      >
        <label className="flex flex-col gap-1 text-sm">
          Sample text
          <textarea
            value={sample}
            onChange={(e) => setSample(e.target.value)}
            maxLength={500}
            required
            rows={2}
            className={input}
          />
        </label>
        <p className="text-text-2 text-xs">
          A word typed above is tried as if it were on the list, without adding it.
        </p>
        <div>
          <button type="submit" className={btn}>
            Test
          </button>
        </div>
        {result && (
          <p role="status" className="text-sm">
            {result.refused
              ? `Refused: ${result.message ?? ''}${
                  result.matches.length ? ` Matched: ${result.matches.join(', ')}.` : ''
                }`
              : 'Allowed: nothing on the list matches.'}
          </p>
        )}
      </form>

      <label className="text-sm">
        <span className="sr-only">Find a word</span>
        <input
          type="search"
          placeholder="Find a word"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className={input}
        />
      </label>
      {list.error ? (
        <LoadError message={list.error} onRetry={list.reload} />
      ) : !list.data ? (
        <Loading />
      ) : shown.length === 0 ? (
        <p className="text-text-2 text-sm">No words match.</p>
      ) : (
        <ul aria-label="Blocked words" className="flex flex-col gap-1">
          {shown.map((w) => (
            <li
              key={w.word}
              className="bg-surface flex flex-wrap items-center gap-3 rounded-xl px-3 py-2"
            >
              <span className="font-medium">{w.word}</span>
              <span className="text-text-2 text-xs">
                {[
                  SOURCE_LABEL[w.source],
                  w.language ? (LANGUAGE_LABEL[w.language] ?? w.language) : null,
                  w.kind === 'phrase' ? 'phrase' : null,
                  w.added_by ? `by ${w.added_by}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {(w.source === 'studio' || w.source === 'starter') && (
                <button
                  type="button"
                  onClick={() => void remove(w)}
                  className={`${btn} ml-auto`}
                  aria-label={`Remove ${w.word}`}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
