import type { AudioCodec, OutputContainer, VideoCodec } from './formats'

export type QualityLevel = 'very-low' | 'low' | 'medium' | 'high' | 'very-high'
export type RateMode = 'quality' | 'bitrate' | 'size'
export type ResizeMode = 'none' | 'longEdge' | 'maxWidth' | 'maxHeight' | 'fit' | 'percent'
export type FrameRateOption = 'keep' | 60 | 30 | 24 | 15
export type AudioMode = 'keep' | 'reencode' | 'remove'
export type Destination = 'folder' | 'zip' | 'files'
export type ConflictPolicy = 'rename' | 'overwrite' | 'skip'
export type HardwarePreference = 'no-preference' | 'prefer-hardware' | 'prefer-software'

export interface Settings {
  format: OutputContainer | 'original'
  videoCodec: 'auto' | VideoCodec
  rate: {
    mode: RateMode
    quality: QualityLevel
    /** When true in quality mode, allow remux copy without re-encoding if codecs match. */
    keepOriginalQuality: boolean
    bitrateKbps: number
    targetMB: number
  }
  resize: {
    mode: ResizeMode
    width: number
    height: number
    longEdge: number
    percent: number
    allowUpscale: boolean
  }
  frameRate: FrameRateOption
  audio: {
    mode: AudioMode
    codec: 'auto' | Extract<AudioCodec, 'aac' | 'opus'>
    bitrateKbps: number
    mono: boolean
  }
  gif: {
    fps: number
    longEdge: number
    colors: number
    loop: boolean
  }
  rename: {
    template: string
    startAt: number
  }
  metadata: {
    keep: boolean
  }
  advanced: {
    hardware: HardwarePreference
    keyframeSec: number
  }
  output: {
    destination: Destination
    keepStructure: boolean
    skipIfLarger: boolean
    conflict: ConflictPolicy
  }
  /** 0 = automatic (1 lane). */
  jobs: number
}

export const QUALITY_LEVELS: ReadonlyArray<{ value: QualityLevel; label: string }> = [
  { value: 'very-low', label: 'Very low' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'very-high', label: 'Very high' },
]

export const QUICK_RESIZE_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 2160, label: '2160p' },
  { value: 1440, label: '1440p' },
  { value: 1080, label: '1080p' },
  { value: 720, label: '720p' },
  { value: 480, label: '480p' },
]

export const FRAME_RATE_OPTIONS: ReadonlyArray<FrameRateOption> = ['keep', 60, 30, 24, 15]
export const AUDIO_BITRATE_OPTIONS: ReadonlyArray<number> = [64, 96, 128, 192, 256, 320]
export const GIF_COLOR_OPTIONS: ReadonlyArray<number> = [256, 128, 64, 32, 16, 8]

export const DEFAULT_SETTINGS: Settings = {
  format: 'mp4',
  videoCodec: 'auto',
  rate: {
    mode: 'quality',
    quality: 'medium',
    keepOriginalQuality: false,
    bitrateKbps: 2500,
    targetMB: 9.5,
  },
  resize: {
    mode: 'none',
    width: 1920,
    height: 1080,
    longEdge: 1920,
    percent: 50,
    allowUpscale: false,
  },
  frameRate: 'keep',
  audio: {
    mode: 'keep',
    codec: 'auto',
    bitrateKbps: 128,
    mono: false,
  },
  gif: {
    fps: 15,
    longEdge: 480,
    colors: 256,
    loop: true,
  },
  rename: {
    template: '{name}',
    startAt: 1,
  },
  metadata: {
    keep: false,
  },
  advanced: {
    hardware: 'no-preference',
    keyframeSec: 2,
  },
  output: {
    destination: 'zip',
    keepStructure: true,
    skipIfLarger: true,
    conflict: 'rename',
  },
  jobs: 0,
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<unknown>
    ? T[K]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K]
}

export interface Preset {
  id: string
  name: string
  builtin?: boolean
  settings: DeepPartial<Settings>
}

export const BUILTIN_PRESETS: Array<Preset> = [
  {
    id: 'web',
    name: 'Web: MP4 H.264, 1080p',
    builtin: true,
    settings: {
      format: 'mp4',
      videoCodec: 'avc',
      rate: { mode: 'quality', quality: 'medium', keepOriginalQuality: false },
      resize: { mode: 'longEdge', longEdge: 1920, allowUpscale: false },
      frameRate: 'keep',
      audio: { mode: 'keep', codec: 'auto', bitrateKbps: 128, mono: false },
    },
  },
  {
    id: 'compress',
    name: 'Compress, keep format',
    builtin: true,
    settings: {
      format: 'original',
      videoCodec: 'auto',
      rate: { mode: 'quality', quality: 'medium', keepOriginalQuality: false },
      resize: { mode: 'none' },
      output: { skipIfLarger: true },
    },
  },
  {
    id: 'discord',
    name: 'Under 10 MB (Discord)',
    builtin: true,
    settings: {
      format: 'mp4',
      videoCodec: 'avc',
      rate: { mode: 'size', targetMB: 9.5, keepOriginalQuality: false },
      resize: { mode: 'longEdge', longEdge: 1280, allowUpscale: false },
      audio: { mode: 'reencode', codec: 'aac', bitrateKbps: 96, mono: false },
    },
  },
  {
    id: 'iphone',
    name: 'iPhone MOV to MP4',
    builtin: true,
    settings: {
      format: 'mp4',
      videoCodec: 'auto',
      rate: { mode: 'quality', keepOriginalQuality: true },
      resize: { mode: 'none' },
      frameRate: 'keep',
      audio: { mode: 'keep' },
    },
  },
  {
    id: 'smallest',
    name: 'Smallest: AV1 WebM',
    builtin: true,
    settings: {
      format: 'webm',
      videoCodec: 'av1',
      rate: { mode: 'quality', quality: 'low', keepOriginalQuality: false },
      resize: { mode: 'none' },
      audio: { mode: 'keep' },
    },
  },
  {
    id: 'gif',
    name: 'Animated GIF',
    builtin: true,
    settings: {
      format: 'gif',
      gif: { fps: 15, longEdge: 480, colors: 256, loop: true },
    },
  },
  {
    id: 'mute',
    name: 'Remove audio',
    builtin: true,
    settings: {
      format: 'original',
      rate: { mode: 'quality', keepOriginalQuality: true },
      resize: { mode: 'none' },
      frameRate: 'keep',
      audio: { mode: 'remove' },
    },
  },
  {
    id: 'audio',
    name: 'Extract audio (M4A)',
    builtin: true,
    settings: {
      format: 'm4a',
      audio: { mode: 'keep', codec: 'aac', bitrateKbps: 192, mono: false },
    },
  },
  {
    id: 'mp3',
    name: 'Extract audio (MP3)',
    builtin: true,
    settings: {
      format: 'mp3',
      audio: { mode: 'reencode', codec: 'auto', bitrateKbps: 192, mono: false },
    },
  },
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : patch) as T
  }
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue
    }
    const existing = out[key]
    out[key] = isPlainObject(existing) && isPlainObject(value) ? deepMerge(existing, value) : value
  }
  return out as T
}

export function mergeSettings(base: Settings, patch: DeepPartial<Settings>): Settings {
  return deepMerge(structuredClone(base), patch)
}
