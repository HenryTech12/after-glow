import { BRAND_NAME, BRAND_TAGLINE } from '@/lib/brand'

/** Shown before paint on a first visit each session (spec 8.1); the next line sets it up. */
export const splashScript = `(function(){try{if(sessionStorage.getItem('afterglow:splash'))return;sessionStorage.setItem('afterglow:splash','1');if(!matchMedia('(prefers-reduced-motion: reduce)').matches)document.documentElement.setAttribute('data-splash','')}catch(_){}})()`

/**
 * The orb over a dark horizon with its reflection in the water, the wordmark, the tagline and
 * a loading bar. Pure CSS, gone after 1.8 s; it never blocks input (it fades to hidden).
 */
export function Splash() {
  return (
    <div
      aria-hidden="true"
      className="splash bg-bg fixed inset-0 z-(--z-toast) flex-col items-center justify-center overflow-hidden"
    >
      <svg
        viewBox="0 0 1200 600"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-0 size-full"
      >
        <defs>
          <linearGradient id="sp-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#090909" />
            <stop offset=".55" stopColor="#1B0A0C" />
            <stop offset=".62" stopColor="#3A0A10" />
          </linearGradient>
          <linearGradient id="sp-water" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2A0A0E" />
            <stop offset="1" stopColor="#090909" />
          </linearGradient>
          <radialGradient id="sp-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#D4AF75" stopOpacity=".45" />
            <stop offset="1" stopColor="#B51224" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="1200" height="372" fill="url(#sp-sky)" />
        <circle cx="600" cy="300" r="190" fill="url(#sp-glow)" />
        <path
          d="M0,372 L160,300 L300,340 L470,270 L620,330 L780,280 L960,336 L1080,300 L1200,330 L1200,372Z"
          fill="#0E0B0B"
        />
        <rect y="372" width="1200" height="228" fill="url(#sp-water)" />
        <ellipse cx="600" cy="430" rx="80" ry="10" fill="#D4AF75" opacity=".25" />
        <ellipse cx="600" cy="462" rx="50" ry="6" fill="#B5523A" opacity=".25" />
        <ellipse cx="600" cy="490" rx="28" ry="4" fill="#B51224" opacity=".25" />
      </svg>
      <div
        className="splash-orb relative -mt-24 size-28 rounded-full shadow-[0_0_80px_20px_rgba(212,175,117,0.25)]"
        style={{
          background:
            'radial-gradient(circle at 42% 38%, #FFF3E2, #F1D7A8 18%, #D4AF75 38%, #B5523A 60%, #B51224 82%, #3A0A10)',
        }}
      />
      <p className="splash-word relative mt-10 text-2xl font-light tracking-[0.38em] uppercase">
        {BRAND_NAME}
      </p>
      <p className="splash-tag text-text-2 relative mt-3">{BRAND_TAGLINE}</p>
      <div className="splash-bar relative mt-8 h-0.5 w-40 overflow-hidden rounded-full bg-white/10">
        <span className="bg-accent block h-full w-full" />
      </div>
    </div>
  )
}
