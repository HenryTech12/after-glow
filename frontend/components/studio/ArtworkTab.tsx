'use client'

import { useMemo, useState } from 'react'

import type { StudioTitle } from '@/lib/api/types'
import {
  describeArt,
  PALETTE_NAMES,
  renderSvg,
  SCENE_KINDS,
  SCENE_LAYERS,
  SUBJECT_KINDS,
} from '@/lib/art'
import { artSeed } from '@/lib/catalogue'

import { EpisodeStills } from './EpisodeStills'
import { Field, input, primary } from './kit'
import type { Save } from './TitleEditor'

/** Artwork choices with a live preview of the generated (original) artwork. */
export default function Artwork({
  t,
  editable,
  save,
  reload,
}: {
  t: StudioTitle
  editable: boolean
  save: Save
  /** Fetches the title again (an episode still is made by a worker). */
  reload: () => void
}) {
  const [art, setArt] = useState(t.artwork)
  const svg = useMemo(() => {
    const d = describeArt(artSeed({ title: t.title, artwork: art }))
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSvg(d, 'poster', SCENE_LAYERS))}`
  }, [art, t.title])
  return (
    <>
      <form
        className="bg-surface grid gap-4 rounded-3xl p-4 sm:grid-cols-[14rem_1fr]"
        onSubmit={(e) => {
          e.preventDefault()
          void save({ artwork: art })
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a live preview of generated SVG */}
        <img
          src={svg}
          alt={`${t.title} artwork preview`}
          width={224}
          height={336}
          className="h-auto w-full rounded-2xl"
        />
        <fieldset disabled={!editable} className="flex flex-col gap-3">
          <p className="text-text-2 text-sm">
            Artwork is original and generated from these choices (no real posters or stills).
          </p>
          <Field label="Scene">
            <select
              value={art.scene ?? ''}
              onChange={(e) =>
                setArt({ ...art, scene: (e.target.value || undefined) as typeof art.scene })
              }
              className={input}
            >
              <option value="">Chosen from the title</option>
              {SCENE_KINDS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Subject">
            <select
              value={art.subject ?? ''}
              onChange={(e) =>
                setArt({ ...art, subject: (e.target.value || undefined) as typeof art.subject })
              }
              className={input}
            >
              <option value="">Chosen from the title</option>
              {SUBJECT_KINDS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Palette">
            <select
              value={art.palette ?? ''}
              onChange={(e) => setArt({ ...art, palette: e.target.value || undefined })}
              className={input}
            >
              <option value="">Chosen from the title</option>
              {PALETTE_NAMES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Kicker" hint="A short badge above the title, such as “New season”.">
            <input
              value={art.kicker ?? ''}
              maxLength={24}
              onChange={(e) => setArt({ ...art, kicker: e.target.value || undefined })}
              className={input}
            />
          </Field>
          {editable && (
            <button type="submit" className={`${primary} self-start`}>
              Save artwork
            </button>
          )}
          <p className="text-text-2 text-xs">
            The AVIF/WebP sizes are exported at build time; until then, the title’s colours stand
            in.
          </p>
        </fieldset>
      </form>
      {t.kind === 'series' && <EpisodeStills t={t} editable={editable} onChanged={reload} />}
    </>
  )
}
