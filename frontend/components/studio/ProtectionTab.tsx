'use client'

import { useState } from 'react'

import { protectionApi } from '@/lib/api/protection'
import type { StudioTitle } from '@/lib/api/types'

import { errorText, LoadError, Loading, Notice, useLoad } from './kit'

/**
 * A title's session watermark (D-122): premieres always carry one; here its producer (or an
 * editor) can turn it on for every viewing. The code is random and holds no personal data.
 */
export default function ProtectionTab({ t }: { t: StudioTitle }) {
  const current = useLoad(() => protectionApi.titleProtection(t.id), t.id)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  if (current.error) return <LoadError message={current.error} onRetry={current.reload} />
  if (!current.data) return <Loading />
  const on = current.data.watermark_always

  const toggle = async () => {
    setBusy(true)
    setMsg(null)
    try {
      current.set(await protectionApi.setTitleProtection(t.id, !on))
      setMsg({
        kind: 'ok',
        text: !on ? 'Watermark on for every viewing.' : 'Watermark only during premieres.',
      })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="bg-surface flex flex-col gap-4 rounded-3xl p-5">
      <h2 className="font-display text-xl font-bold">Session watermark</h2>
      <p className="text-text-2 max-w-prose text-sm">
        During a premiere the player always shows a faint code that moves slowly over the picture.
        Each viewing gets its own code, so if a recording leaks, an admin can trace the code to the
        session and account. The code never contains a name, email or phone number.
      </p>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={on}
          disabled={busy}
          onChange={toggle}
          className="accent-accent size-5"
        />
        <span className="font-medium">
          Watermark every viewing of this title, not only premieres
        </span>
      </label>
      <p className="text-muted max-w-prose text-xs">
        Honest limit: a code drawn by the player can be cropped or blurred out of a recording by a
        determined pirate. It deters casual leaks and traces most of them; it isn’t proof against
        every copy.
      </p>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </section>
  )
}
