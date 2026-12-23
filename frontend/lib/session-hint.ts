// What the page shell shows about the viewer before any JavaScript runs: signed in or not, and
// the current profile's initial and avatar colour. The root layout inlines `sessionHintScript`,
// which copies the hint onto <html> (data-signed, data-avatar, --me-initial), and CSS swaps
// "Sign in" for the avatar, so the nav adds no client code and nothing shifts. The hint is
// only a display cache: every rule is enforced by the API (spec rule 8).

export const SESSION_HINT_KEY = 'afterglow:session-hint'

export interface SessionHint {
  /** Profile initial, or the account's when no profile is chosen yet. */
  i: string
  /** Avatar colour key (lib/api/types AVATARS). */
  a: string
}

/** Copies a hint onto <html>. Self-contained: inlined as source by the pre-paint script. */
export function applySessionHint(raw: string | null) {
  const d = document.documentElement
  let hint: { i?: unknown; a?: unknown } | null = null
  try {
    hint = raw ? JSON.parse(raw) : null
  } catch {
    hint = null
  }
  if (hint && typeof hint.i === 'string' && typeof hint.a === 'string') {
    d.setAttribute('data-signed', '')
    d.setAttribute('data-avatar', hint.a)
    d.style.setProperty('--me-initial', JSON.stringify(hint.i.slice(0, 2)))
  } else {
    d.removeAttribute('data-signed')
    d.removeAttribute('data-avatar')
    d.style.removeProperty('--me-initial')
  }
}

export const sessionHintScript = `(function(){try{(${applySessionHint.toString()})(localStorage.getItem(${JSON.stringify(SESSION_HINT_KEY)}))}catch(_){}})()`

/** Saves (or clears) the hint and applies it to the current page. */
export function writeSessionHint(hint: SessionHint | null) {
  try {
    if (hint) localStorage.setItem(SESSION_HINT_KEY, JSON.stringify(hint))
    else localStorage.removeItem(SESSION_HINT_KEY)
  } catch {
    // Storage blocked: the page still updates below.
  }
  applySessionHint(hint ? JSON.stringify(hint) : null)
}
