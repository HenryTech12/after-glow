// Generates the original placeholder media the mock API serves for every title until real
// uploads exist (Increment 6-8). Nothing here is third-party footage: the picture is made from
// this repository's own procedural artwork (public/art), the text is set in Inter (OFL, the UI
// font), the sound is a synthesised chord, and the subtitles are written for this clip.
//
//   node scripts/make-sample-media.mjs        needs ffmpeg with libx264, libsvtav1, libopus
//
// Output (committed, so builds and previews need no ffmpeg), under public/media/:
//   sample/h264/master.m3u8   H.264 baseline ladder 240p-720p + AAC (every device, spec 7.1)
//   sample/av1/master.m3u8    AV1 ladder 360p-1080p + Opus (served when the device decodes AV1
//                             smoothly; see lib/player/source.ts)
//   sample/thumbs.webp        seek-preview sprite, one frame every THUMB_EVERY seconds
//   sample/subs/*.vtt         subtitles: English original, fr/es/pt/de standing in for auto-translation
//   trailer/{h264,av1}/       15 s silent trailer for the title page preview
// and mocks/data/sample-media.ts: timeline markers and measured rendition bitrates (mock API).
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import sharp from 'sharp'

const ROOT = resolve(import.meta.dirname, '..')
const OUT = join(ROOT, 'public/media')
const WORK = join(tmpdir(), `afterglow-media-${process.pid}`)
const FONT_DIR = process.env.INTER_DIR ?? '/usr/share/fonts/opentype/inter'
const FONT_LIGHT = join(FONT_DIR, 'Inter-Light.otf')
const FONT_BOLD = join(FONT_DIR, 'Inter-SemiBold.otf')

const FPS = 24
const SEGMENT = 4
const W = 1920
const H = 1080
// Timeline (seconds). Each section is labelled on screen so markers are easy to verify.
const INTRO = [0, 8]
const RECAP = [8, 16]
const SCENE = [16, 50]
const CREDITS = [50, 60]
const DURATION = CREDITS[1]
const THUMB_EVERY = 2
const THUMB_W = 160
const THUMB_H = 90
const THUMB_COLS = 10

const ARTS = ['okada-kings', 'harmattan-letters', 'eko-nights']

// The H.264 ladder stops at 720p for this placeholder: baseline-profile 1080p would be most of
// the committed size. The AV1 ladder carries 1080p (D-038). Real titles get the full ladder.
const H264_LADDER = [
  { height: 240, maxrate: 250, level: '3.0' },
  { height: 360, maxrate: 450, level: '3.0' },
  { height: 480, maxrate: 800, level: '3.1' },
  { height: 720, maxrate: 1600, level: '3.1' },
]
const AV1_LADDER = [
  { height: 360, maxrate: 300 },
  { height: 720, maxrate: 900 },
  { height: 1080, maxrate: 1800 },
]

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: 'inherit',
  })
}

const esc = (text) => text.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, '\u2019')

function text(
  t,
  {
    font = FONT_LIGHT,
    size = 48,
    y = '(h-text_h)/2',
    x = '(w-text_w)/2',
    color = 'F4F1EB',
    alpha = 1,
  } = {},
) {
  return `drawtext=fontfile='${font}':text='${esc(t)}':fontsize=${size}:fontcolor=0x${color}@${alpha}:x=${x}:y=${y}`
}

async function stills() {
  mkdirSync(WORK, { recursive: true })
  for (const slug of ARTS) {
    await sharp(join(ROOT, 'public/art', slug, 'backdrop-1920.webp'))
      .resize(W, H, { fit: 'cover' })
      .png()
      .toFile(join(WORK, `${slug}.png`))
  }
}

/** One continuous 1080p master with all four sections, plus the synthesised soundtrack. */
function master() {
  const len = (r) => r[1] - r[0]
  const zoom = (seconds, from, to) =>
    `zoompan=z='${from}+(${to}-${from})*on/${seconds * FPS}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${seconds * FPS}:s=${W}x${H}:fps=${FPS}`
  const timecode = text('%{pts\\:hms}', {
    size: 30,
    x: 'w-text_w-48',
    y: '48',
    alpha: 0.7,
  }).replace(`text='${esc('%{pts\\:hms}')}'`, "text='%{pts\\:hms}'")
  const filters = [
    // Intro: darkened art, wordmark and the tagline.
    `[0:v]${zoom(len(INTRO), 1.0, 1.06)},eq=brightness=-0.25,${text('AFTERGLOW', { size: 96, y: '(h/2)-120' })},${text('Watch it. Feel it. Together.', { size: 44, y: '(h/2)+10', color: 'E6CFA0' })},${text('Intro', { size: 28, x: '48', y: '48', alpha: 0.6 })},fade=in:0:12[intro]`,
    // Recap card.
    `[1:v]${zoom(len(RECAP), 1.04, 1.0)},eq=brightness=-0.2,${text('Previously', { font: FONT_BOLD, size: 84 })},${text('Recap', { size: 28, x: '48', y: '48', alpha: 0.6 })}[recap]`,
    // The scene: two artworks, slow push-ins, crossfaded.
    `[2:v]${zoom(18, 1.0, 1.12)}[s1]`,
    `[3:v]${zoom(17, 1.12, 1.0)}[s2]`,
    `[s1][s2]xfade=transition=fade:duration=1:offset=17,${text('Sample scene', { size: 28, x: '48', y: '48', alpha: 0.6 })},${text('Placeholder media for Afterglow previews', { size: 34, y: 'h-140', alpha: 0.85 })}[scene]`,
    // Credits roll on black.
    `color=c=0x090909:s=${W}x${H}:r=${FPS}:d=${len(CREDITS)},${text('Credits', { size: 28, x: '48', y: '48', alpha: 0.6 })},${text('Made from original procedural artwork', { size: 44, y: 'h-(t*90)' })},${text('Set in Inter (SIL Open Font License)', { size: 36, y: 'h+90-(t*90)', color: 'ADA79D' })},${text('AFTERGLOW', { size: 64, y: 'h+260-(t*90)', color: 'E6CFA0' })}[credits]`,
    `[intro][recap][scene][credits]concat=n=4:v=1:a=0,${timecode},format=yuv420p[v]`,
    // A soft A-minor pad that breathes slowly; quiet, faded in and out.
    `aevalsrc='0.05*(sin(2*PI*220*t)+sin(2*PI*261.63*t)+sin(2*PI*329.63*t))*(0.75+0.25*sin(2*PI*0.2*t))|0.05*(sin(2*PI*220.5*t)+sin(2*PI*262*t)+sin(2*PI*330*t))*(0.75+0.25*sin(2*PI*0.2*t+1))':s=48000:d=${DURATION},afade=in:0:d=2,afade=out:st=${DURATION - 3}:d=3[a]`,
  ]
  ffmpeg([
    // One single-frame input per zoompan: zoompan emits d frames for every input frame, so a
    // looped (endless) input would never end its section.
    ...[ARTS[0], ARTS[1], ARTS[2], ARTS[0]].flatMap((slug) => ['-i', join(WORK, `${slug}.png`)]),
    '-filter_complex',
    filters.join(';'),
    ...['-map', '[v]', '-map', '[a]', '-t', String(DURATION)],
    ...['-c:v', 'libx264', '-crf', '12', '-preset', 'medium', '-c:a', 'pcm_s16le'],
    join(WORK, 'master.mov'),
  ])
}

function hlsArgs(dir, streamMap) {
  return [
    ...['-f', 'hls', '-hls_time', String(SEGMENT), '-hls_playlist_type', 'vod'],
    ...['-hls_segment_type', 'fmp4', '-hls_flags', 'independent_segments'],
    ...['-hls_fmp4_init_filename', 'init.mp4'],
    ...['-hls_segment_filename', join(dir, '%v/seg_%03d.m4s')],
    ...['-master_pl_name', 'master.m3u8', '-var_stream_map', streamMap],
    join(dir, '%v/index.m3u8'),
  ]
}

/** One ladder: every video rung plus one shared audio rendition, as fMP4 HLS. */
function ladder({
  input,
  dir,
  rungs,
  video,
  audio,
  start = 0,
  duration = DURATION,
  withAudio = true,
}) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const split = `[0:v]split=${rungs.length}${rungs.map((_, i) => `[v${i}]`).join('')};${rungs
    .map((r, i) => `[v${i}]scale=-2:${r.height}:flags=lanczos[o${i}]`)
    .join(';')}`
  const args = ['-ss', String(start), '-t', String(duration), '-i', input, '-filter_complex', split]
  rungs.forEach((r, i) => {
    args.push('-map', `[o${i}]`, ...video(r, i))
  })
  const names = rungs.map((r, i) => `v:${i},name:${r.height}p${withAudio ? ',agroup:audio' : ''}`)
  if (withAudio) {
    args.push('-map', '0:a', ...audio)
    names.unshift('a:0,name:audio,agroup:audio,default:yes')
  }
  ffmpeg([...args, ...hlsArgs(dir, names.join(' '))])
}

const gop = ['-g', String(FPS * SEGMENT), '-keyint_min', String(FPS * SEGMENT), '-r', String(FPS)]

function h264(r, i) {
  return [
    `-c:v:${i}`,
    'libx264',
    `-profile:v:${i}`,
    'baseline',
    `-level:v:${i}`,
    r.level,
    `-crf:v:${i}`,
    '27',
    `-maxrate:v:${i}`,
    `${r.maxrate}k`,
    `-bufsize:v:${i}`,
    `${r.maxrate * 2}k`,
    '-preset',
    'slow',
    '-sc_threshold',
    '0',
    ...gop,
  ]
}

function av1(r, i) {
  return [
    `-c:v:${i}`,
    'libsvtav1',
    `-crf:v:${i}`,
    '42',
    `-maxrate:v:${i}`,
    `${r.maxrate}k`,
    `-bufsize:v:${i}`,
    `${r.maxrate * 2}k`,
    '-preset',
    '8',
    '-svtav1-params',
    'scd=0',
    ...gop,
  ]
}

function sprite() {
  const count = Math.ceil(DURATION / THUMB_EVERY)
  const rows = Math.ceil(count / THUMB_COLS)
  const tmp = join(WORK, 'thumbs.png')
  ffmpeg([
    '-i',
    join(WORK, 'master.mov'),
    '-vf',
    `fps=1/${THUMB_EVERY},scale=${THUMB_W}:${THUMB_H},tile=${THUMB_COLS}x${rows}`,
    '-frames:v',
    '1',
    tmp,
  ])
  return sharp(tmp)
    .webp({ quality: 70 })
    .toFile(join(OUT, 'sample/thumbs.webp'))
    .then(() => ({
      url: '/media/sample/thumbs.webp',
      interval_sec: THUMB_EVERY,
      columns: THUMB_COLS,
      count,
      width: THUMB_W,
      height: THUMB_H,
    }))
}

/**
 * ffmpeg writes no CODECS attribute for AV1 variants; players need it to pick a ladder before
 * downloading media. Reads each rung's profile and level with ffprobe and adds it.
 */
function addAv1Codecs(dir, withAudio) {
  const path = join(dir, 'master.m3u8')
  const lines = readFileSync(path, 'utf8').split('\n')
  const out = lines.map((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF') || line.includes('CODECS=')) return line
    const rung = lines[i + 1].split('/')[0]
    const init = readdirSync(join(dir, rung)).find((f) => f.startsWith('init'))
    const media = Buffer.concat([
      readFileSync(join(dir, rung, init)),
      readFileSync(join(dir, rung, 'seg_000.m4s')),
    ])
    const probe = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'stream=level', '-of', 'csv=p=0', '-i', 'pipe:0'],
      { input: media },
    )
    const level = String(Number(String(probe).trim())).padStart(2, '0')
    const codecs = `av01.0.${level}M.08${withAudio ? ',opus' : ''}`
    return line.replace('#EXT-X-STREAM-INF:', `#EXT-X-STREAM-INF:CODECS="${codecs}",`)
  })
  writeFileSync(path, out.join('\n'))
}

const dirBytes = (dir) => readdirSync(dir).reduce((sum, f) => sum + statSync(join(dir, f)).size, 0)

/**
 * Each rung's actual average bitrate (video plus the shared audio), measured from the files, for
 * the "GB per hour" estimates in the player (spec 6). BANDWIDTH in the playlist is the peak.
 */
function renditions(dir) {
  const masterText = readFileSync(join(dir, 'master.m3u8'), 'utf8')
  const audioBytes = masterText.includes('TYPE=AUDIO') ? dirBytes(join(dir, 'audio')) : 0
  return [...masterText.matchAll(/BANDWIDTH=(\d+),RESOLUTION=\d+x(\d+)/g)].map((m) => {
    const height = Number(m[2])
    const bytes = dirBytes(join(dir, `${height}p`)) + audioBytes
    return { height, peak_bps: Number(m[1]), average_bps: Math.round((bytes * 8) / DURATION) }
  })
}

// Subtitles written for this clip. English is the original track; the others stand in for
// machine translations (the mock API labels them auto-generated) until the translation
// provider lands in Phase B.
const SUB_LANGS = ['en', 'fr', 'es', 'pt', 'de']
const CUES = [
  [
    1.0,
    5.5,
    {
      en: 'Every film hits harder when you are not alone.',
      fr: 'Chaque film frappe plus fort quand on n’est pas seul.',
      es: 'Cada película impacta más cuando no estás solo.',
      pt: 'Todo filme marca mais quando você não está sozinho.',
      de: 'Jeder Film wirkt stärker, wenn man nicht allein ist.',
    },
  ],
  [
    9.0,
    14.5,
    {
      en: 'Previously: the lights went down and the room went quiet.',
      fr: 'Précédemment : les lumières se sont éteintes et la salle s’est tue.',
      es: 'Anteriormente: las luces se apagaron y la sala quedó en silencio.',
      pt: 'Anteriormente: as luzes se apagaram e a sala ficou em silêncio.',
      de: 'Bisher: Das Licht ging aus und der Saal wurde still.',
    },
  ],
  [
    17.0,
    22.0,
    {
      en: 'This is a sample stream, made from Afterglow’s own artwork.',
      fr: 'Ceci est un flux d’exemple, créé à partir des illustrations d’Afterglow.',
      es: 'Esta es una transmisión de muestra, hecha con las ilustraciones de Afterglow.',
      pt: 'Esta é uma transmissão de exemplo, feita com as ilustrações do Afterglow.',
      de: 'Dies ist ein Beispielstream aus Afterglows eigenen Illustrationen.',
    },
  ],
  [
    23.0,
    28.5,
    {
      en: 'It plays in place of every title until real films are uploaded.',
      fr: 'Il remplace chaque titre jusqu’à l’arrivée des vrais films.',
      es: 'Sustituye a cada título hasta que se suban las películas reales.',
      pt: 'Ele substitui cada título até que os filmes reais sejam enviados.',
      de: 'Er ersetzt jeden Titel, bis echte Filme hochgeladen sind.',
    },
  ],
  [
    30.0,
    35.0,
    {
      en: 'Try the quality menu: it lists the data each setting uses per hour.',
      fr: 'Essayez le menu qualité : il indique les données utilisées par heure.',
      es: 'Prueba el menú de calidad: muestra los datos que usa cada opción por hora.',
      pt: 'Experimente o menu de qualidade: ele mostra os dados que cada opção usa por hora.',
      de: 'Probier das Qualitätsmenü: Es zeigt, wie viele Daten jede Stufe pro Stunde braucht.',
    },
  ],
  [
    37.0,
    42.0,
    {
      en: 'Seek along the bar to see a preview of each moment.',
      fr: 'Parcourez la barre pour voir un aperçu de chaque moment.',
      es: 'Recorre la barra para ver una vista previa de cada momento.',
      pt: 'Percorra a barra para ver uma prévia de cada momento.',
      de: 'Fahr über die Leiste, um eine Vorschau jedes Moments zu sehen.',
    },
  ],
  [
    43.5,
    48.5,
    {
      en: 'When the credits roll, the next episode is one tap away.',
      fr: 'Quand le générique défile, l’épisode suivant est à portée de main.',
      es: 'Cuando empiezan los créditos, el siguiente episodio está a un toque.',
      pt: 'Quando os créditos começam, o próximo episódio está a um toque.',
      de: 'Wenn der Abspann läuft, ist die nächste Folge nur einen Tipp entfernt.',
    },
  ],
]

function vtt(lang) {
  const ts = (s) => {
    const hh = String(Math.floor(s / 3600)).padStart(2, '0')
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
    const ss = (s % 60).toFixed(3).padStart(6, '0')
    return `${hh}:${mm}:${ss}`
  }
  return `WEBVTT\n\n${CUES.map(([a, b, t], i) => `${i + 1}\n${ts(a)} --> ${ts(b)}\n${t[lang]}\n`).join('\n')}`
}

await stills()
master()
const input = join(WORK, 'master.mov')
ladder({
  input,
  dir: join(OUT, 'sample/h264'),
  rungs: H264_LADDER,
  video: h264,
  audio: ['-c:a', 'aac', '-b:a', '48k', '-ac', '2'],
})
ladder({
  input,
  dir: join(OUT, 'sample/av1'),
  rungs: AV1_LADDER,
  video: av1,
  audio: ['-c:a', 'libopus', '-b:a', '48k', '-ac', '2'],
})
addAv1Codecs(join(OUT, 'sample/av1'), true)
// Trailer: 15 s of the scene, silent (it autoplays muted on the title page).
const at = (rs, ...heights) => rs.filter((r) => heights.includes(r.height))
ladder({
  input,
  dir: join(OUT, 'trailer/h264'),
  rungs: at(H264_LADDER, 360),
  video: h264,
  start: SCENE[0],
  duration: 15,
  withAudio: false,
})
ladder({
  input,
  dir: join(OUT, 'trailer/av1'),
  rungs: at(AV1_LADDER, 360, 720),
  video: av1,
  start: SCENE[0],
  duration: 15,
  withAudio: false,
})
addAv1Codecs(join(OUT, 'trailer/av1'), false)

mkdirSync(join(OUT, 'sample/subs'), { recursive: true })
for (const lang of SUB_LANGS) writeFileSync(join(OUT, 'sample/subs', `${lang}.vtt`), vtt(lang))
const thumbnails = await sprite()

const meta = {
  duration_sec: DURATION,
  markers: { intro: INTRO, recap: RECAP, credits_start: CREDITS[0] },
  thumbnails,
  renditions: {
    h264: renditions(join(OUT, 'sample/h264')),
    av1: renditions(join(OUT, 'sample/av1')),
  },
}
const metaFile = join(ROOT, 'mocks/data/sample-media.ts')
writeFileSync(
  metaFile,
  `// Generated by scripts/make-sample-media.mjs from the files in public/media. Do not edit.\n` +
    `export const SAMPLE_MEDIA = ${JSON.stringify(meta, null, 2)} as const\n`,
)
execFileSync('pnpm', ['exec', 'prettier', '--write', metaFile], { cwd: ROOT, stdio: 'ignore' })
rmSync(WORK, { recursive: true, force: true })
process.stdout.write('Sample media written to public/media\n')
