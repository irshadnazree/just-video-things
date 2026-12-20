export type VideoContainer = 'mp4' | 'webm' | 'mkv' | 'mov' | 'gif'
export type AudioContainer = 'm4a' | 'mp3' | 'wav' | 'opus'
export type OutputContainer = VideoContainer | AudioContainer

export type InputContainer =
  | 'mp4'
  | 'mov'
  | 'webm'
  | 'mkv'
  | 'ogv'
  | 'ts'
  | 'avi'
  | 'wmv'
  | 'flv'
  | '3gp'
  | 'mpg'
  | 'm4a'
  | 'mp3'
  | 'wav'
  | 'opus'
  | 'flac'

export type VideoCodec = 'avc' | 'hevc' | 'vp9' | 'av1' | 'vp8'
export type AudioCodec = 'aac' | 'opus' | 'vorbis' | 'mp3' | 'pcm-s16'

export interface FormatInfo {
  id: OutputContainer
  label: string
  ext: string
  mime: string
  kind: 'video' | 'audio'
  note?: string
}

export const FORMAT_BY_ID: Record<OutputContainer, FormatInfo> = {
  mp4: { id: 'mp4', label: 'MP4', ext: 'mp4', mime: 'video/mp4', kind: 'video' },
  webm: { id: 'webm', label: 'WebM', ext: 'webm', mime: 'video/webm', kind: 'video' },
  mkv: { id: 'mkv', label: 'MKV', ext: 'mkv', mime: 'video/x-matroska', kind: 'video' },
  mov: { id: 'mov', label: 'MOV', ext: 'mov', mime: 'video/quicktime', kind: 'video' },
  gif: {
    id: 'gif',
    label: 'GIF',
    ext: 'gif',
    mime: 'image/gif',
    kind: 'video',
    note: 'Animated GIFs have no audio and are capped to keep file sizes manageable.',
  },
  m4a: { id: 'm4a', label: 'M4A', ext: 'm4a', mime: 'audio/mp4', kind: 'audio' },
  mp3: {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    mime: 'audio/mpeg',
    kind: 'audio',
    note: 'Encoded locally with a lazy-loaded LAME encoder.',
  },
  wav: { id: 'wav', label: 'WAV', ext: 'wav', mime: 'audio/wav', kind: 'audio' },
  opus: { id: 'opus', label: 'Opus', ext: 'opus', mime: 'audio/ogg', kind: 'audio' },
}

export const VIDEO_FORMAT_ORDER: ReadonlyArray<VideoContainer> = [
  'mp4',
  'webm',
  'mkv',
  'mov',
  'gif',
]
export const AUDIO_FORMAT_ORDER: ReadonlyArray<AudioContainer> = ['m4a', 'mp3', 'wav', 'opus']

export const CONTAINER_VIDEO_CODECS: Record<VideoContainer, ReadonlyArray<VideoCodec>> = {
  mp4: ['avc', 'hevc', 'av1'],
  mov: ['avc', 'hevc', 'av1'],
  webm: ['vp9', 'av1', 'vp8'],
  mkv: ['avc', 'vp9', 'av1', 'hevc', 'vp8'],
  gif: [],
}

export const CONTAINER_AUDIO_CODECS: Record<OutputContainer, ReadonlyArray<AudioCodec>> = {
  mp4: ['aac', 'opus'],
  mov: ['aac', 'opus'],
  webm: ['opus', 'vorbis'],
  mkv: ['opus', 'aac', 'vorbis', 'mp3'],
  gif: [],
  m4a: ['aac'],
  mp3: ['mp3'],
  wav: ['pcm-s16'],
  opus: ['opus'],
}

export const VIDEO_CODEC_LABELS: Record<VideoCodec, string> = {
  avc: 'H.264',
  hevc: 'HEVC',
  vp9: 'VP9',
  av1: 'AV1',
  vp8: 'VP8',
}

export const AUDIO_CODEC_LABELS: Record<AudioCodec, string> = {
  aac: 'AAC',
  opus: 'Opus',
  vorbis: 'Vorbis',
  mp3: 'MP3',
  'pcm-s16': 'PCM 16-bit',
}

export const INPUT_LABELS: Record<InputContainer, string> = {
  mp4: 'MP4',
  mov: 'MOV',
  webm: 'WebM',
  mkv: 'MKV',
  ogv: 'OGV',
  ts: 'TS',
  avi: 'AVI',
  wmv: 'WMV',
  flv: 'FLV',
  '3gp': '3GP',
  mpg: 'MPEG',
  m4a: 'M4A',
  mp3: 'MP3',
  wav: 'WAV',
  opus: 'Opus',
  flac: 'FLAC',
}

export const EXTENSION_MAP: Record<string, InputContainer> = {
  mp4: 'mp4',
  m4v: 'mp4',
  mov: 'mov',
  qt: 'mov',
  webm: 'webm',
  mkv: 'mkv',
  mka: 'mkv',
  ogv: 'ogv',
  ogg: 'ogv',
  ts: 'ts',
  mts: 'ts',
  m2ts: 'ts',
  avi: 'avi',
  wmv: 'wmv',
  flv: 'flv',
  '3gp': '3gp',
  '3g2': '3gp',
  mpg: 'mpg',
  mpeg: 'mpg',
  m4a: 'm4a',
  mp3: 'mp3',
  wav: 'wav',
  opus: 'opus',
  flac: 'flac',
}

export const ACCEPT_ATTR = [
  'video/*',
  'audio/*',
  ...Object.keys(EXTENSION_MAP).map((ext) => `.${ext}`),
].join(',')

export function stemOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function formatFromName(name: string): InputContainer | null {
  return EXTENSION_MAP[extOf(name)] ?? null
}

export function isSupportedName(name: string): boolean {
  return formatFromName(name) !== null
}

export function isAudioOutput(format: OutputContainer | 'original'): format is AudioContainer {
  return format !== 'original' && FORMAT_BY_ID[format].kind === 'audio'
}

export function isVideoOutput(format: OutputContainer | 'original'): format is VideoContainer {
  return format !== 'original' && FORMAT_BY_ID[format].kind === 'video'
}

export function resolveOutputContainer(
  requested: OutputContainer | 'original',
  input: InputContainer | null,
): OutputContainer {
  if (requested !== 'original') {
    return requested
  }
  switch (input) {
    case 'mp4':
    case 'mov':
    case 'webm':
    case 'mkv':
    case 'm4a':
    case 'mp3':
    case 'wav':
    case 'opus':
      return input
    case '3gp':
    case 'ts':
    case 'mpg':
    case 'avi':
    case 'wmv':
    case 'flv':
    case 'ogv':
    case 'flac':
    case null:
      return 'mp4'
  }
}

export function sniffContainerFromMime(mime: string | undefined): InputContainer | null {
  if (!mime) {
    return null
  }
  const lower = mime.toLowerCase()
  if (lower.includes('mp4') || lower.includes('m4v')) {
    return lower.startsWith('audio/') ? 'm4a' : 'mp4'
  }
  if (lower.includes('quicktime')) {
    return 'mov'
  }
  if (lower.includes('webm')) {
    return 'webm'
  }
  if (lower.includes('matroska')) {
    return 'mkv'
  }
  if (lower.includes('ogg')) {
    return lower.startsWith('audio/') ? 'opus' : 'ogv'
  }
  if (lower.includes('mpeg')) {
    return lower.startsWith('audio/') ? 'mp3' : 'mpg'
  }
  if (lower.includes('wav')) {
    return 'wav'
  }
  if (lower.includes('flac')) {
    return 'flac'
  }
  if (lower.includes('avi') || lower.includes('msvideo')) {
    return 'avi'
  }
  if (lower.includes('3gpp')) {
    return '3gp'
  }
  if (lower.includes('mp2t')) {
    return 'ts'
  }
  return null
}

/**
 * Best-effort container sniff from the file header bytes with MIME and extension fallback.
 * Detailed demux detection happens inside the engine via mediabunny `Input.getFormat()`.
 */
export function sniffContainer(
  name: string,
  mime?: string,
  header?: Uint8Array,
): InputContainer | null {
  if (header && header.length >= 12) {
    const ascii = (start: number, end: number) =>
      String.fromCharCode(...header.subarray(start, end))
    const box = ascii(4, 8)
    if (box === 'ftyp') {
      const brand = ascii(8, 12).toLowerCase()
      if (brand === 'qt  ') {
        return 'mov'
      }
      if (brand.startsWith('m4a')) {
        return 'm4a'
      }
      if (brand.startsWith('3g')) {
        return '3gp'
      }
      return 'mp4'
    }
    if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
      const probe = String.fromCharCode(
        ...header.subarray(0, Math.min(header.length, 64)),
      ).toLowerCase()
      return probe.includes('webm') ? 'webm' : 'mkv'
    }
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') {
      return 'avi'
    }
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') {
      return 'wav'
    }
    if (ascii(0, 4) === 'OggS') {
      return 'ogv'
    }
    if (ascii(0, 4) === 'fLaC') {
      return 'flac'
    }
    if (ascii(0, 3) === 'FLV') {
      return 'flv'
    }
    if (ascii(0, 3) === 'ID3' || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0)) {
      return 'mp3'
    }
  }
  return formatFromName(name) ?? sniffContainerFromMime(mime)
}
