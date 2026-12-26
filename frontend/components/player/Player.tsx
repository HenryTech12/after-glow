'use client'

import Link from 'next/link'
import {
  Suspense,
  lazy,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react'

import { afterLoad } from '@/lib/afterLoad'
import { api } from '@/lib/api/client'
import type { PlaybackSession, SubtitleTrack } from '@/lib/api/types'
import { useNetworkSaverHint } from '@/lib/hooks/useMotionPolicy'
import { heightCap } from '@/lib/player/quality'
import { withToken } from '@/lib/player/token'
import { formatClock } from '@/lib/player/time'
import { rehydratePreferences, usePreferences } from '@/lib/store/preferences'
import { captionClasses, rehydrateSettings, useSettings } from '@/lib/store/settings'

import { PlayerIcon, type PlayerIconName } from './PlayerIcon'
import { SeekBar } from './SeekBar'
import { usePlaybackSession } from './usePlaybackSession'
import { useStream } from './useStream'

// The captions/audio and quality menus open on demand, so they load after the player is up:
// fetched in idle time after `load`, or on first open (D-052).
const loadMenus = () => import('./PlayerMenus')
const CaptionsPanel = lazy(() => loadMenus().then((m) => ({ default: m.CaptionsPanel })))
const SettingsPanel = lazy(() => loadMenus().then((m) => ({ default: m.SettingsPanel })))

const HIDE_AFTER_MS = 3000
const SEEK_STEP = 10
const NEXT_COUNTDOWN_SEC = 10
const DOUBLE_TAP_MS = 300
const PROGRESS_EVERY_MS = 5000

export interface PlayerProps {
  session: PlaybackSession
  startAt: number
  heading: string
  subheading: string | null
  backHref: string
  onProgress: (position: number, duration: number) => void
  onExpired: (position: number) => void
  /** The viewer picked a subtitle language (null: off), to remember for this profile. */
  onSubtitleChoice?: (language: string | null) => void
  /** Plays the next episode; null when there is none. */
  onNext: (() => void) | null
  /** Extra buttons in the control bar (Movie Circle, Clip, reactions); they get the time. */
  extraControls?: (current: number) => ReactNode
  /** Layers over the video (reactions, panels); they get the time, duration and a seek. */
  overlay?: (current: number, duration: number, seek: (t: number) => void) => ReactNode
  /** Hands the video element to a party room, which keeps it in sync. */
  onVideoElement?: (video: HTMLVideoElement | null) => void
  /** In a party where the host controls playback: play, pause and seeking are disabled. */
  playbackLocked?: boolean
  /** "screen" fills the viewport (the watch page); "fill" fills its container (party room). */
  layout?: 'screen' | 'fill'
  /** Closes the player in place (offline downloads) instead of following backHref. */
  onBack?: () => void
}

type Menu = 'captions' | 'settings' | null

function ControlButton({
  icon,
  label,
  onClick,
  pressed,
  expanded,
  className = '',
}: {
  icon: PlayerIconName
  label: string
  onClick: () => void
  pressed?: boolean
  expanded?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      onClick={onClick}
      className={`focus-visible:outline-accent grid size-11 shrink-0 place-items-center rounded-full text-white transition-colors duration-(--dur-fast) hover:bg-white/15 ${className}`}
    >
      <PlayerIcon name={icon} />
    </button>
  )
}

/** End of the buffered range that holds the playhead. */
function bufferedEnd(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime + 0.5 && buffered.end(i) >= currentTime) {
      return buffered.end(i)
    }
  }
  return currentTime
}

/**
 * The player (spec 8.7): HLS with adaptive quality, keyboard and touch controls that hide after
 * 3 s, thumbnail seeking, Skip intro/recap, next-episode countdown, subtitles with on-demand
 * translation, data modes with GB/h, speed, PiP, fullscreen (landscape on phones), resume and
 * network-drop recovery.
 */
export function Player({
  session,
  startAt,
  heading,
  subheading,
  backHref,
  onBack,
  onProgress,
  onExpired,
  onSubtitleChoice,
  onNext,
  extraControls,
  overlay,
  onVideoElement,
  playbackLocked = false,
  layout = 'screen',
}: PlayerProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const captionsButtonRef = useRef<HTMLButtonElement>(null)
  const settingsButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(rehydratePreferences, [])
  useEffect(rehydrateSettings, [])
  const autoplayNext = useSettings((s) => s.autoplayNext)
  const captionSize = useSettings((s) => s.captionSize)
  const captionBackground = useSettings((s) => s.captionBackground)
  const dataMode = usePreferences((s) => s.dataMode)
  const setDataMode = usePreferences((s) => s.setDataMode)
  const saverHint = useNetworkSaverHint()
  const live = usePlaybackSession(session, videoRef)
  const stream = useStream(
    videoRef,
    session,
    live,
    startAt,
    heightCap(dataMode, saverHint),
    onExpired,
  )
  // A frame of the film from the first render, so nothing is blank while segments load.
  const poster = useMemo(
    () => (session.poster_url ? withToken(session.poster_url, session.token) : undefined),
    [session],
  )
  const thumbnails = useMemo(
    () =>
      session.thumbnails && {
        ...session.thumbnails,
        url: withToken(session.thumbnails.url, live.token),
        sheets: session.thumbnails.sheets?.map((u) => withToken(u, live.token)),
      },
    [session, live.token],
  )

  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [current, setCurrent] = useState(startAt)
  const [duration, setDuration] = useState(session.duration_sec)
  const [buffered, setBuffered] = useState(0)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [chrome, setChrome] = useState(true)
  const [menu, setMenu] = useState<Menu>(null)
  const [scrubbing, setScrubbing] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [pipAvailable, setPipAvailable] = useState(false)
  const [ended, setEnded] = useState(false)
  const [autoplayBlocked, setAutoplayBlocked] = useState(false)
  const [nextDismissed, setNextDismissed] = useState(false)
  // Subtitles start in the profile's language (remembered on the server), else the device's
  // default from Settings, when this title has it.
  const [captionLang, setCaptionLang] = useState<string | null>(() => {
    const saved = session.preferences.subtitle_language
    if (saved === 'off') return null
    const preferred = saved ?? useSettings.getState().subtitleLanguage
    return preferred && session.subtitles.some((t) => t.language === preferred) ? preferred : null
  })
  // The token each subtitle file was first loaded with: a track keeps its URL, so renewing
  // the token never makes the browser load the file again (D-075).
  // A stream the server ended (stream limit, rights withdrawn) stops at once.
  useEffect(() => {
    if (live.stopped) videoRef.current?.pause()
  }, [live.stopped])
  const [trackTokens, setTrackTokens] = useState<Record<string, string>>(() =>
    captionLang ? { [captionLang]: session.token } : {},
  )
  const pinTrack = (lang: string | null) => {
    if (lang) setTrackTokens((m) => (m[lang] ? m : { ...m, [lang]: live.token }))
  }
  const [lastCaption, setLastCaption] = useState<string | null>(captionLang)
  const [cueText, setCueText] = useState('')
  const [extraTracks, setExtraTracks] = useState<SubtitleTrack[]>([])
  const [preparing, setPreparing] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const [tapFeedback, setTapFeedback] = useState<{ side: 'left' | 'right'; key: number } | null>(
    null,
  )

  const tracks = useMemo(() => [...session.subtitles, ...extraTracks], [session, extraTracks])
  const translatable = session.translatable_languages.filter(
    (l) => !extraTracks.some((t) => t.language === l.language),
  )

  // --- Controls visibility -------------------------------------------------------------------
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const keepChrome = !playing || menu !== null || scrubbing || autoplayBlocked || ended
  const poke = useCallback(() => {
    setChrome(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setChrome(false), HIDE_AFTER_MS)
  }, [])
  // Once nothing holds them up, the controls hide after 3 s without input.
  // Menus: fetched once the page is idle, so the first open does not wait.
  useEffect(() => {
    let idle = 0
    void afterLoad().then(() => {
      const run = () => void loadMenus().catch(() => undefined)
      idle = window.requestIdleCallback?.(run, { timeout: 3000 }) ?? window.setTimeout(run, 1)
    })
    return () => {
      if (idle && window.cancelIdleCallback) window.cancelIdleCallback(idle)
    }
  }, [])

  useEffect(() => {
    if (keepChrome) return
    const t = setTimeout(() => setChrome(false), HIDE_AFTER_MS)
    return () => clearTimeout(t)
  }, [keepChrome])
  useEffect(
    () => () => {
      if (hideTimer.current) clearTimeout(hideTimer.current)
    },
    [],
  )
  const chromeShown = chrome || keepChrome

  // --- Media element events ------------------------------------------------------------------
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const ac = new AbortController()
    const on = (type: string, fn: () => void) => v.addEventListener(type, fn, { signal: ac.signal })
    on('play', () => {
      setPlaying(true)
      setEnded(false)
      setAutoplayBlocked(false)
    })
    on('pause', () => setPlaying(false))
    on('waiting', () => setWaiting(true))
    on('playing', () => setWaiting(false))
    on('canplay', () => setWaiting(false))
    on('timeupdate', () => {
      setCurrent(v.currentTime)
      setBuffered(bufferedEnd(v))
    })
    on('progress', () => setBuffered(bufferedEnd(v)))
    on('durationchange', () => {
      if (Number.isFinite(v.duration) && v.duration > 0) setDuration(v.duration)
    })
    on('volumechange', () => {
      setVolume(v.volume)
      setMuted(v.muted)
    })
    on('ratechange', () => setRate(v.playbackRate))
    on('ended', () => {
      setPlaying(false)
      setEnded(true)
    })
    setPipAvailable(
      typeof document !== 'undefined' &&
        'pictureInPictureEnabled' in document &&
        document.pictureInPictureEnabled &&
        !v.disablePictureInPicture,
    )
    return () => ac.abort()
  }, [])

  const handVideo = useEffectEvent((v: HTMLVideoElement | null) => onVideoElement?.(v))
  useEffect(() => {
    handVideo(videoRef.current)
    return () => handVideo(null)
  }, [])

  // Start playing once the stream is attached; a browser that blocks autoplay shows Play.
  const autoplayTried = useRef(false)
  useEffect(() => {
    const v = videoRef.current
    if (!v || stream.status !== 'ready' || autoplayTried.current) return
    autoplayTried.current = true
    v.play().catch(() => setAutoplayBlocked(true))
  }, [stream.status])

  // --- Progress ------------------------------------------------------------------------------
  const report = useCallback(() => {
    const v = videoRef.current
    if (!v || !Number.isFinite(v.currentTime) || v.currentTime <= 0) return
    onProgress(v.currentTime, Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration)
  }, [onProgress, duration])
  const save = useEffectEvent(report)
  useEffect(() => {
    if (!playing) {
      save()
      return
    }
    const id = setInterval(save, PROGRESS_EVERY_MS)
    return () => clearInterval(id)
  }, [playing])
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save()
    }
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      save()
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // --- Subtitles: rendered by us (track mode "hidden") so they sit above the controls --------
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    const ac = new AbortController()
    setCueText('')
    for (const track of Array.from(v.textTracks)) {
      if (track.language === captionLang) {
        track.mode = 'hidden'
        const show = () => {
          const cues = track.activeCues ? Array.from(track.activeCues) : []
          setCueText(cues.map((c) => (c as VTTCue).text).join('\n'))
        }
        track.addEventListener('cuechange', show, { signal: ac.signal })
        show()
      } else {
        track.mode = 'disabled'
      }
    }
    return () => ac.abort()
  }, [captionLang, extraTracks.length])

  const selectCaption = (lang: string | null) => {
    pinTrack(lang)
    setCaptionLang(lang)
    if (lang) setLastCaption(lang)
    // The choice becomes the default for the next title, as in Settings, and the profile's.
    useSettings.getState().set({ subtitleLanguage: lang })
    onSubtitleChoice?.(lang)
  }

  const translating = useRef<AbortController | null>(null)
  useEffect(() => () => translating.current?.abort(), [])
  const translate = async (language: string) => {
    translating.current?.abort()
    const ac = new AbortController()
    translating.current = ac
    const label = session.translatable_languages.find((l) => l.language === language)?.label
    setPreparing(language)
    setAnnouncement(`Preparing ${label ?? language} subtitles.`)
    try {
      for (;;) {
        const res = await api.translateSubtitles(session.title_id, language, ac.signal)
        if (res.status === 'ready' && res.track) {
          const track = res.track
          setExtraTracks((t) => [...t.filter((x) => x.language !== language), track])
          setCaptionLang(language)
          setLastCaption(language)
          setAnnouncement(`${track.label} subtitles are ready.`)
          break
        }
        await new Promise((r) => setTimeout(r, (res.retry_after_sec ?? 2) * 1000))
        if (ac.signal.aborted) return
      }
    } catch {
      if (!ac.signal.aborted) setAnnouncement('Could not prepare those subtitles. Try again.')
    } finally {
      if (translating.current === ac) setPreparing(null)
    }
  }

  // --- Actions -------------------------------------------------------------------------------
  const lockedNotice = useCallback(() => setAnnouncement('The host controls playback.'), [])
  const seek = useCallback(
    (t: number) => {
      const v = videoRef.current
      if (!v) return
      if (playbackLocked) {
        lockedNotice()
        return
      }
      v.currentTime = Math.min(Math.max(0, t), duration || v.duration || 0)
      setCurrent(v.currentTime)
      setEnded(false)
    },
    [duration, playbackLocked, lockedNotice],
  )

  const toggleFullscreen = useCallback(async () => {
    const root = rootRef.current
    const v = videoRef.current
    if (!root || !v) return
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined)
      return
    }
    try {
      await root.requestFullscreen({ navigationUI: 'hide' })
      const orientation = screen.orientation as ScreenOrientation & {
        lock?: (o: 'landscape') => Promise<void>
      }
      await orientation.lock?.('landscape').catch(() => undefined)
    } catch {
      // iPhone Safari only allows the video element itself to go fullscreen.
      const iosVideo = v as HTMLVideoElement & { webkitEnterFullscreen?: () => void }
      iosVideo.webkitEnterFullscreen?.()
    }
  }, [])
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement !== null)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Phones open fullscreen in landscape on the first play they start (spec 8.7); the
  // fullscreen button minimises again.
  const fullscreenOffered = useRef(false)
  const play = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (v.ended) v.currentTime = 0
    void v.play().catch(() => setAutoplayBlocked(true))
    const coarse = window.matchMedia('(pointer: coarse)').matches
    if (coarse && !fullscreenOffered.current && !document.fullscreenElement) {
      fullscreenOffered.current = true
      void toggleFullscreen()
    }
  }, [toggleFullscreen])
  const togglePlay = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (playbackLocked) {
      lockedNotice()
      return
    }
    if (v.paused || v.ended) play()
    else v.pause()
  }, [play, playbackLocked, lockedNotice])

  const toggleMute = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    v.muted = !v.muted
    if (!v.muted && v.volume === 0) v.volume = 0.5
  }, [])
  const changeVolume = useCallback((value: number) => {
    const v = videoRef.current
    if (!v) return
    v.volume = Math.min(1, Math.max(0, value))
    v.muted = v.volume === 0
  }, [])
  const changeRate = (value: number) => {
    const v = videoRef.current
    if (v) v.playbackRate = value
  }
  const togglePip = async () => {
    const v = videoRef.current
    if (!v) return
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture()
      else await v.requestPictureInPicture()
    } catch {
      setAnnouncement('Picture in picture is not available right now.')
    }
  }
  const toggleCaptions = useCallback(() => {
    const lang = captionLang ? null : (lastCaption ?? tracks[0]?.language ?? null)
    if (lang) setTrackTokens((m) => (m[lang] ? m : { ...m, [lang]: live.token }))
    setCaptionLang(lang)
    useSettings.getState().set({ subtitleLanguage: lang })
    onSubtitleChoice?.(lang)
  }, [captionLang, lastCaption, tracks, live.token, onSubtitleChoice])

  const closeMenu = (restoreFocus: boolean) => {
    const which = menu
    setMenu(null)
    if (restoreFocus) {
      ;(which === 'captions' ? captionsButtonRef : settingsButtonRef).current?.focus()
    }
  }

  // --- Keyboard shortcuts --------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const inField = target?.closest('input, textarea, select, [role="slider"]')
      const onButton = target?.closest('button, a')
      poke()
      // Typing in a panel (circle comments, clip captions) is text, not shortcuts.
      if (target?.closest('input:not([type="range"]), textarea, select') && e.key.length === 1)
        return
      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
          if (onButton || inField) return
          e.preventDefault()
          togglePlay()
          break
        case 'ArrowLeft':
        case 'j':
        case 'J':
          if (inField && e.key === 'ArrowLeft') return
          e.preventDefault()
          seek((videoRef.current?.currentTime ?? 0) - SEEK_STEP)
          break
        case 'ArrowRight':
        case 'l':
        case 'L':
          if (inField && e.key === 'ArrowRight') return
          e.preventDefault()
          seek((videoRef.current?.currentTime ?? 0) + SEEK_STEP)
          break
        case 'ArrowUp':
        case 'ArrowDown':
          if (inField) return
          e.preventDefault()
          changeVolume((videoRef.current?.volume ?? 1) + (e.key === 'ArrowUp' ? 0.1 : -0.1))
          break
        case 'm':
        case 'M':
          toggleMute()
          break
        case 'f':
        case 'F':
          void toggleFullscreen()
          break
        case 'c':
        case 'C':
          toggleCaptions()
          break
        case 'Escape':
          if (menu) closeMenu(true)
          break
        default:
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // --- Touch: single tap toggles the controls, double tap on a side seeks ±10 s -------------
  const lastTap = useRef<{ at: number; side: 'left' | 'right' | 'center' } | null>(null)
  const onSurfacePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (menu) {
      closeMenu(false)
      return
    }
    if (e.pointerType === 'mouse') {
      togglePlay()
      poke()
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width
    const side = x < 0.35 ? 'left' : x > 0.65 ? 'right' : 'center'
    const now = performance.now()
    const prev = lastTap.current
    if (prev && now - prev.at < DOUBLE_TAP_MS && prev.side === side && side !== 'center') {
      seek((videoRef.current?.currentTime ?? 0) + (side === 'left' ? -SEEK_STEP : SEEK_STEP))
      setTapFeedback({ side, key: now })
      lastTap.current = null
      poke()
      return
    }
    lastTap.current = { at: now, side }
    if (chromeShown && !keepChrome) setChrome(false)
    else poke()
  }
  useEffect(() => {
    if (!tapFeedback) return
    const t = setTimeout(() => setTapFeedback(null), 600)
    return () => clearTimeout(t)
  }, [tapFeedback])

  // --- Markers -------------------------------------------------------------------------------
  const { intro, recap, credits_start: creditsStart } = session.markers
  const skip =
    intro && current >= intro[0] && current < intro[1] - 1
      ? { label: 'Skip intro', to: intro[1] }
      : recap && current >= recap[0] && current < recap[1] - 1
        ? { label: 'Skip recap', to: recap[1] }
        : null
  const nextAt = creditsStart ?? duration
  const nextRemaining = Math.ceil(nextAt + NEXT_COUNTDOWN_SEC - current)
  const showNext =
    onNext !== null && !nextDismissed && (current >= nextAt || ended) && session.next_episode
  useEffect(() => {
    if (!showNext || !onNext || !autoplayNext) return
    if (ended || nextRemaining <= 0) onNext()
  }, [showNext, ended, nextRemaining, onNext, autoplayNext])

  const marks = [intro, recap].filter((m): m is [number, number] => m !== null)
  const volumeIcon: PlayerIconName =
    muted || volume === 0 ? 'mute' : volume < 0.5 ? 'volume-low' : 'volume'

  return (
    <div
      ref={rootRef}
      data-testid="player"
      data-chrome={chromeShown ? 'shown' : 'hidden'}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse') poke()
      }}
      onFocus={poke}
      className={`relative ${layout === 'screen' ? 'h-dvh' : 'h-full'} w-full overflow-hidden bg-black text-white select-none ${chromeShown ? '' : 'cursor-none'}`}
    >
      <video
        ref={videoRef}
        className="absolute inset-0 size-full object-contain"
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        poster={poster}
        aria-label={heading}
      >
        {tracks.map((t) => (
          <track
            key={t.language}
            kind="subtitles"
            src={withToken(t.url, trackTokens[t.language] ?? live.token)}
            srcLang={t.language}
            label={t.label}
          />
        ))}
      </video>

      {/* Tap/click surface under the controls. */}
      <div
        aria-hidden="true"
        data-testid="player-surface"
        className="absolute inset-0"
        onPointerUp={onSurfacePointerUp}
        onDoubleClick={(e) => {
          if (!window.matchMedia('(pointer: coarse)').matches) {
            e.preventDefault()
            void toggleFullscreen()
          }
        }}
      />

      {tapFeedback && (
        <div
          key={tapFeedback.key}
          aria-hidden="true"
          className={`pointer-events-none absolute top-1/2 grid size-24 -translate-y-1/2 place-items-center rounded-full bg-white/15 text-sm font-semibold ${tapFeedback.side === 'left' ? 'left-[12%]' : 'right-[12%]'}`}
        >
          {tapFeedback.side === 'left' ? '−10 s' : '+10 s'}
        </div>
      )}

      {(waiting || stream.status === 'loading' || stream.status === 'reconnecting') &&
        !autoplayBlocked &&
        stream.status !== 'failed' && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 grid place-items-center"
            data-testid="player-buffering"
          >
            <span className="border-accent size-14 animate-spin rounded-full border-4 border-t-transparent motion-reduce:animate-none" />
          </div>
        )}

      {/* Captions sit above the controls when they show. */}
      {cueText && (
        <div
          className={`pointer-events-none absolute inset-x-0 flex justify-center px-6 transition-[bottom] duration-(--dur-base) ${chromeShown ? 'bottom-32' : 'bottom-10'}`}
        >
          <p
            data-testid="player-caption"
            className={`rounded-md px-3 py-1.5 text-center leading-snug font-medium whitespace-pre-line ${captionClasses(captionSize, captionBackground)}`}
          >
            {cueText}
          </p>
        </div>
      )}

      {/* Top and bottom scrims with the controls. */}
      <div
        ref={controlsRef}
        className={`pointer-events-none absolute inset-0 transition-opacity duration-(--dur-base) ${chromeShown ? 'opacity-100' : 'opacity-0'}`}
      >
        <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/80 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-black/90 to-transparent" />

        <div
          className={`absolute inset-x-0 top-0 flex items-center gap-3 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6 ${chromeShown ? 'pointer-events-auto' : ''}`}
        >
          {onBack ? (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back"
              title="Back"
              className="focus-visible:outline-accent grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15"
            >
              <PlayerIcon name="back" />
            </button>
          ) : (
            <Link
              href={backHref}
              aria-label="Back"
              title="Back"
              className="focus-visible:outline-accent grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15"
            >
              <PlayerIcon name="back" />
            </Link>
          )}
          <div className="min-w-0">
            <h1 className="font-display truncate text-lg font-semibold sm:text-xl">{heading}</h1>
            {subheading && <p className="text-text-2 truncate text-sm">{subheading}</p>}
          </div>
        </div>

        <div
          className={`absolute inset-x-0 bottom-0 flex flex-col gap-1 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 ${chromeShown ? 'pointer-events-auto' : ''}`}
        >
          <SeekBar
            current={current}
            duration={duration}
            buffered={buffered}
            thumbnails={thumbnails}
            marks={marks}
            onSeek={seek}
            onScrub={setScrubbing}
          />
          <div className="flex items-center gap-1 sm:gap-2">
            {!playbackLocked && (
              <>
                <ControlButton
                  icon={playing ? 'pause' : 'play'}
                  label={playing ? 'Pause' : 'Play'}
                  onClick={togglePlay}
                />
                <ControlButton
                  icon="back10"
                  label="Back 10 seconds"
                  onClick={() => seek(current - SEEK_STEP)}
                />
                <ControlButton
                  icon="forward10"
                  label="Forward 10 seconds"
                  onClick={() => seek(current + SEEK_STEP)}
                />
              </>
            )}
            <div className="group/volume flex items-center">
              <ControlButton
                icon={volumeIcon}
                label={muted ? 'Unmute' : 'Mute'}
                onClick={toggleMute}
                pressed={muted}
              />
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => changeVolume(Number(e.target.value))}
                aria-label="Volume"
                className="accent-accent hidden w-24 pointer-fine:block"
              />
            </div>
            <p className="ml-1 text-sm font-medium tabular-nums" aria-live="off">
              {formatClock(current)}
              <span className="text-text-2"> / {formatClock(duration)}</span>
            </p>
            <div className="ml-auto flex items-center gap-1 sm:gap-2">
              {extraControls?.(current)}
              {onNext && session.next_episode && (
                <ControlButton icon="next" label="Next episode" onClick={onNext} />
              )}
              <button
                ref={captionsButtonRef}
                type="button"
                aria-label="Subtitles and audio"
                title="Subtitles and audio"
                aria-expanded={menu === 'captions'}
                aria-pressed={captionLang !== null}
                onClick={() => setMenu((m) => (m === 'captions' ? null : 'captions'))}
                className={`focus-visible:outline-accent relative grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15 ${captionLang ? 'text-white' : 'text-white/80'}`}
              >
                <PlayerIcon name="captions" />
                {captionLang && (
                  <span
                    aria-hidden="true"
                    className="bg-accent absolute bottom-1.5 h-0.5 w-5 rounded-full"
                  />
                )}
              </button>
              <button
                ref={settingsButtonRef}
                type="button"
                aria-label="Quality and speed"
                title="Quality and speed"
                aria-expanded={menu === 'settings'}
                onClick={() => setMenu((m) => (m === 'settings' ? null : 'settings'))}
                className="focus-visible:outline-accent grid size-11 shrink-0 place-items-center rounded-full hover:bg-white/15"
              >
                <PlayerIcon name="settings" />
              </button>
              {pipAvailable && (
                <ControlButton
                  icon="pip"
                  label="Picture in picture"
                  onClick={togglePip}
                  className="hidden sm:grid"
                />
              )}
              <ControlButton
                icon={fullscreen ? 'exit-fullscreen' : 'fullscreen'}
                label={fullscreen ? 'Exit full screen' : 'Full screen'}
                onClick={() => void toggleFullscreen()}
              />
            </div>
          </div>
        </div>
      </div>

      {skip && !showNext && !playbackLocked && (
        <button
          type="button"
          onClick={() => {
            seek(skip.to)
            setAnnouncement(`${skip.label === 'Skip intro' ? 'Intro' : 'Recap'} skipped.`)
          }}
          className={`focus-visible:outline-accent absolute right-4 rounded-full border border-white/40 bg-black/60 px-5 py-3 text-sm font-semibold backdrop-blur transition-[bottom] duration-(--dur-base) hover:bg-white hover:text-black sm:right-8 ${chromeShown ? 'bottom-32' : 'bottom-8'}`}
        >
          {skip.label}
        </button>
      )}

      {showNext && session.next_episode && onNext && (
        <section
          aria-label="Next episode"
          className="bg-surface/95 border-border absolute right-4 bottom-32 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border p-4 shadow-2xl backdrop-blur sm:right-8"
        >
          <p className="text-muted text-xs font-semibold tracking-wide uppercase">Next episode</p>
          <p className="mt-1 font-semibold">
            S{session.next_episode.season}:E{session.next_episode.number} ·{' '}
            {session.next_episode.title}
          </p>
          <p className="text-text-2 mt-1 text-sm" aria-live="polite">
            {!autoplayNext
              ? 'Autoplay is off'
              : playing
                ? `Playing in ${Math.max(0, nextRemaining)} s`
                : 'Paused'}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={onNext}
              className="bg-accent hover:bg-accent-hover min-h-11 flex-1 rounded-full px-4 text-sm font-semibold"
            >
              Play now
            </button>
            <button
              type="button"
              onClick={() => setNextDismissed(true)}
              className="border-border min-h-11 rounded-full border px-4 text-sm font-medium hover:bg-white/10"
            >
              Watch credits
            </button>
          </div>
        </section>
      )}

      {overlay?.(current, duration, seek)}

      {(autoplayBlocked ||
        (!playing && !waiting && stream.status === 'ready' && !ended && !playbackLocked)) &&
        !menu && (
          <button
            type="button"
            onClick={play}
            aria-label="Play"
            className="bg-accent/90 hover:bg-accent absolute top-1/2 left-1/2 grid size-20 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full shadow-2xl"
          >
            <PlayerIcon name="play" className="size-9" />
          </button>
        )}

      {ended && !showNext && (
        <div className="absolute inset-0 grid place-items-center bg-black/70">
          <div className="flex flex-col items-center gap-4 px-6 text-center">
            <p className="font-display text-2xl font-semibold">{heading}</p>
            <div className="flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={play}
                className="bg-accent hover:bg-accent-hover inline-flex min-h-12 items-center gap-2 rounded-full px-6 font-semibold"
              >
                <PlayerIcon name="replay" className="size-5" />
                Watch again
              </button>
              {onBack ? (
                <button
                  type="button"
                  onClick={onBack}
                  className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10"
                >
                  Back to downloads
                </button>
              ) : (
                <Link
                  href={backHref}
                  className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10"
                >
                  Back to title
                </Link>
              )}
            </div>
          </div>
        </div>
      )}

      {live.stopped && (
        <div role="alert" className="absolute inset-0 grid place-items-center bg-black/85">
          <div className="flex max-w-md flex-col items-center gap-4 px-6 text-center">
            <p className="text-xl font-semibold">
              {live.stopped.code === 'STREAM_LIMIT' ? 'Too many screens' : 'Playback stopped'}
            </p>
            <p className="text-text-2">{live.stopped.message}</p>
            <div className="flex flex-wrap justify-center gap-3">
              {live.stopped.code === 'STREAM_LIMIT' && (
                <button
                  type="button"
                  onClick={() => onExpired(videoRef.current?.currentTime ?? current)}
                  className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold"
                >
                  Try again
                </button>
              )}
              <Link
                href={backHref}
                className="border-border inline-flex min-h-12 items-center rounded-full border px-6 font-medium hover:bg-white/10"
              >
                Back
              </Link>
            </div>
          </div>
        </div>
      )}

      {stream.status === 'failed' && !live.stopped && (
        <div role="alert" className="absolute inset-0 grid place-items-center bg-black/80">
          <div className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
            <p className="text-xl font-semibold">Playback stopped</p>
            <p className="text-text-2">
              {typeof navigator !== 'undefined' && !navigator.onLine
                ? 'You are offline. We will pick up where you stopped once you reconnect.'
                : 'We could not load the video. Your place is saved.'}
            </p>
            <button
              type="button"
              onClick={stream.retry}
              className="bg-accent hover:bg-accent-hover min-h-12 rounded-full px-6 font-semibold"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {menu === 'captions' && (
        <Suspense fallback={null}>
          <CaptionsPanel
            tracks={tracks}
            selected={captionLang}
            onSelect={selectCaption}
            translatable={translatable}
            preparing={preparing}
            onTranslate={(l) => void translate(l)}
            audioTracks={stream.audioTracks}
            audioTrack={stream.audioTrack}
            onAudio={stream.setAudioTrack}
            onClose={() => closeMenu(true)}
          />
        </Suspense>
      )}
      {menu === 'settings' && (
        <Suspense fallback={null}>
          <SettingsPanel
            mode={dataMode}
            onMode={setDataMode}
            saverHint={saverHint}
            renditions={session.renditions}
            codec={stream.codec}
            playingHeight={stream.playingHeight}
            nativeEngine={stream.engine === 'native'}
            rate={rate}
            onRate={changeRate}
            onClose={() => closeMenu(true)}
          />
        </Suspense>
      )}

      <p className="sr-only" role="status" aria-live="polite">
        {stream.status === 'reconnecting' ? 'Connection lost. Reconnecting…' : announcement}
      </p>
    </div>
  )
}
