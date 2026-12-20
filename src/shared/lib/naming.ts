import { stemOf } from './formats'

export interface NameContext {
  /** Original file name, with extension. */
  original: string
  /** 1-based position in the batch, after applying the start offset. */
  n: number
  width: number
  height: number
  format: string
  date: Date
  /** Duration in seconds, optional for preview examples. */
  durationSec?: number
  /** Frame rate in fps, optional for audio or unknown sources. */
  fps?: number
  /** Video or audio codec identifier, e.g. h264, vp9, aac. */
  codec?: string
}

export const NAME_TOKENS: Array<{ token: string; label: string }> = [
  { token: '{name}', label: 'original name' },
  { token: '{n}', label: 'number' },
  { token: '{n:3}', label: 'number, padded (001)' },
  { token: '{w}', label: 'width' },
  { token: '{h}', label: 'height' },
  { token: '{dur}', label: 'duration (e.g. 12s)' },
  { token: '{fps}', label: 'frame rate (e.g. 30fps)' },
  { token: '{codec}', label: 'output codec' },
  { token: '{date}', label: 'today (YYYY-MM-DD)' },
  { token: '{fmt}', label: 'output format' },
]

// oxlint-disable-next-line no-control-regex -- control characters are exactly what we strip
const INVALID_CHARS = /[/\\:*?"<>|\u0000-\u001f]/g

export function sanitizeName(name: string): string {
  const cleaned = name.replaceAll(INVALID_CHARS, '-').replaceAll(/^[\s.]+|[\s.]+$/g, '')
  return cleaned || 'video'
}

const pad = (v: number) => String(v).padStart(2, '0')

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function formatDurToken(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return ''
  }
  const total = Math.round(seconds)
  if (total < 60) {
    return `${total}s`
  }
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}m${pad(s)}s`
}

export function renderName(template: string, ctx: NameContext): string {
  const out = (template.trim() || '{name}').replaceAll(
    /\{(\w+)(?::(\d+))?\}/g,
    (match, key: string, padWidth?: string) => {
      switch (key) {
        case 'name':
          return stemOf(ctx.original)
        case 'n':
          return String(ctx.n).padStart(padWidth ? Number(padWidth) : 0, '0')
        case 'w':
          return String(ctx.width)
        case 'h':
          return String(ctx.height)
        case 'dur':
          return formatDurToken(ctx.durationSec)
        case 'fps':
          return ctx.fps !== undefined && ctx.fps > 0 ? `${Math.round(ctx.fps)}fps` : ''
        case 'codec':
          return ctx.codec ?? ''
        case 'date':
          return isoDate(ctx.date)
        case 'fmt':
          return ctx.format
        default:
          return match
      }
    },
  )
  return sanitizeName(out)
}

export function joinPath(...parts: Array<string>): string {
  return parts.filter(Boolean).join('/')
}

export function dirOf(relPath: string): string {
  const slash = relPath.lastIndexOf('/')
  return slash >= 0 ? relPath.slice(0, slash) : ''
}

/**
 * Relative output path for a file. When a whole folder is dropped, its top-level
 * name is dropped too, so `trip/day1/a.mov` lands at `day1/a.mp4`.
 */
export function outputPath(
  relPath: string,
  baseName: string,
  ext: string,
  keepStructure: boolean,
  stripRoot: boolean,
): string {
  let dir = keepStructure ? dirOf(relPath) : ''
  if (dir && stripRoot) {
    const slash = dir.indexOf('/')
    dir = slash >= 0 ? dir.slice(slash + 1) : ''
  }
  return joinPath(dir, `${baseName}.${ext}`)
}

/** Reserve a path, appending -2, -3… when it is already taken. Case-insensitive, like most file systems. */
export function reservePath(path: string, taken: Set<string>): string {
  const dot = path.lastIndexOf('.')
  const base = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path
  const ext = dot > path.lastIndexOf('/') ? path.slice(dot) : ''
  let candidate = path
  for (let i = 2; taken.has(candidate.toLowerCase()); i++) {
    candidate = `${base}-${i}${ext}`
  }
  taken.add(candidate.toLowerCase())
  return candidate
}
