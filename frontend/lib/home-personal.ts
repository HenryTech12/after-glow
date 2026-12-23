// Whether Home shows the personal rows, decided from the raw saved progress (the zustand
// persist JSON under PROGRESS_KEY). Self-contained on purpose: Home inlines this function's
// source as a pre-paint script that reserves the rows' space (no layout shift), and the client
// calls the same function after hydration. It mirrors continueWatching() in lib/store/progress
// (a test keeps the two in step) without importing it, so the store stays off the first route.

export const PROGRESS_KEY = 'afterglow:progress'
export const PERSONAL_CONTINUE = 1
export const PERSONAL_BECAUSE = 2

/** Bit flags: 1 = Continue watching has items, 2 = Because you watched has a title. */
export function personalFlags(raw: string | null): number {
  try {
    const entries = (raw ? JSON.parse(raw)?.state?.entries : null) ?? []
    if (!Array.isArray(entries) || entries.length === 0) return 0
    let flags = 2
    for (const e of entries) {
      if (e && (e.finished ? Boolean(e.next_episode) : e.position_sec >= 10)) flags |= 1
    }
    return flags
  } catch {
    return 0
  }
}

/** The pre-paint script: sets html[data-cw] / html[data-byw] so the placeholders show. */
export const personalRowsScript = `(function(){try{var f=(${personalFlags.toString()})(localStorage.getItem(${JSON.stringify(PROGRESS_KEY)}));var d=document.documentElement;if(f&1)d.setAttribute('data-cw','');if(f&2)d.setAttribute('data-byw','')}catch(_){}})()`
