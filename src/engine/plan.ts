import { Quality } from 'mediabunny'
import type { ConversionAudioOptions, ConversionOptions, ConversionVideoOptions } from 'mediabunny'

import type { AudioCodec, OutputContainer, VideoCodec } from '../shared/lib/formats'
import {
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  isAudioOutput,
  isVideoOutput,
  resolveOutputContainer,
} from '../shared/lib/formats'
import type { Settings } from '../shared/lib/settings'
import { pickAudioCodec } from './audio'
import type { CapabilityMatrix, EngineErrorCode, VideoMeta } from './protocol'

/**
 * Error thrown by the video engine with a stable machine-readable code.
 */
export class EngineError extends Error {
  readonly code: EngineErrorCode

  constructor(code: EngineErrorCode, message: string) {
    super(message)
    this.name = 'EngineError'
    this.code = code
  }
}

const VIDEO_AUTO_ORDER: Partial<Record<OutputContainer, ReadonlyArray<VideoCodec>>> = {
  mp4: ['avc', 'hevc', 'av1'],
  mov: ['avc', 'hevc', 'av1'],
  webm: ['vp9', 'av1', 'vp8'],
  mkv: ['avc', 'vp9', 'av1', 'hevc', 'vp8'],
}

const VIDEO_CODECS: ReadonlyArray<VideoCodec> = ['avc', 'hevc', 'vp9', 'av1', 'vp8']
const AUDIO_CODECS: ReadonlyArray<AudioCodec> = ['aac', 'opus', 'vorbis', 'mp3', 'pcm-s16']

const QUALITY_BPP: Record<Settings['rate']['quality'], number> = {
  'very-low': 0.02,
  low: 0.04,
  medium: 0.075,
  high: 0.12,
  'very-high': 0.18,
}

const CODEC_QUALITY_FACTOR: Record<VideoCodec, number> = {
  avc: 1,
  hevc: 0.8,
  vp9: 0.8,
  av1: 0.65,
  vp8: 1.15,
}

function allSupportedCapabilities(): CapabilityMatrix {
  const video = Object.fromEntries(
    VIDEO_CODECS.map((codec) => [codec, { supported: true }]),
  ) as CapabilityMatrix['video']
  const audio = Object.fromEntries(
    AUDIO_CODECS.map((codec) => [codec, { supported: true }]),
  ) as CapabilityMatrix['audio']
  return { video, audio }
}

const ASSUMED_CAPABILITIES = allSupportedCapabilities()

function asVideoCodec(codec: string | null | undefined): VideoCodec | null {
  return codec && (VIDEO_CODECS as ReadonlyArray<string>).includes(codec)
    ? (codec as VideoCodec)
    : null
}

function asAudioCodec(codec: string | null | undefined): AudioCodec | null {
  return codec && (AUDIO_CODECS as ReadonlyArray<string>).includes(codec)
    ? (codec as AudioCodec)
    : null
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2)
}

function clampSource(value: number): number {
  return Number.isFinite(value) ? Math.max(2, Math.floor(value)) : 2
}

function gifDimensions(
  width: number,
  height: number,
  longEdge: number,
): { width: number; height: number } {
  const srcW = clampSource(width)
  const srcH = clampSource(height)
  const maxEdge = Math.max(srcW, srcH)
  const limit = Number.isFinite(longEdge) && longEdge > 0 ? longEdge : maxEdge
  const scale = Math.min(1, limit / maxEdge)
  return {
    width: evenFloor(srcW * scale),
    height: evenFloor(srcH * scale),
  }
}

/**
 * Computes output video dimensions for a resize mode, rounding down to even
 * dimensions at least 2 pixels wide for 4:2:0 encoders.
 */
export function computeResizeDimensions(
  srcW: number,
  srcH: number,
  resize: Settings['resize'],
): { width: number; height: number; resized: boolean } {
  const sourceWidth = clampSource(srcW)
  const sourceHeight = clampSource(srcH)
  if (resize.mode === 'none') {
    return { width: sourceWidth, height: sourceHeight, resized: false }
  }

  const maxEdge = Math.max(sourceWidth, sourceHeight)
  let rawWidth = sourceWidth
  let rawHeight = sourceHeight
  let apply = false

  switch (resize.mode) {
    case 'longEdge': {
      const limit = resize.longEdge
      if (Number.isFinite(limit) && limit > 0) {
        const scale = limit / maxEdge
        if (scale < 1 || resize.allowUpscale) {
          rawWidth = sourceWidth * scale
          rawHeight = sourceHeight * scale
          apply = true
        }
      }
      break
    }
    case 'maxWidth': {
      const limit = resize.width
      if (Number.isFinite(limit) && limit > 0) {
        const scale = limit / sourceWidth
        if (scale < 1 || resize.allowUpscale) {
          rawWidth = sourceWidth * scale
          rawHeight = sourceHeight * scale
          apply = true
        }
      }
      break
    }
    case 'maxHeight': {
      const limit = resize.height
      if (Number.isFinite(limit) && limit > 0) {
        const scale = limit / sourceHeight
        if (scale < 1 || resize.allowUpscale) {
          rawWidth = sourceWidth * scale
          rawHeight = sourceHeight * scale
          apply = true
        }
      }
      break
    }
    case 'fit': {
      const limitW = resize.width
      const limitH = resize.height
      if (Number.isFinite(limitW) && limitW > 0 && Number.isFinite(limitH) && limitH > 0) {
        const scale = Math.min(limitW / sourceWidth, limitH / sourceHeight)
        if (scale < 1 || resize.allowUpscale) {
          rawWidth = sourceWidth * scale
          rawHeight = sourceHeight * scale
          apply = true
        }
      }
      break
    }
    case 'percent': {
      const percent = resize.percent
      if (Number.isFinite(percent) && percent > 0) {
        const scale = percent / 100
        rawWidth = sourceWidth * scale
        rawHeight = sourceHeight * scale
        apply = true
      }
      break
    }
  }

  if (!apply) {
    return { width: sourceWidth, height: sourceHeight, resized: false }
  }
  const width = evenFloor(rawWidth)
  const height = evenFloor(rawHeight)
  return {
    width,
    height,
    resized: width !== sourceWidth || height !== sourceHeight,
  }
}

/**
 * Chooses a video codec supported by the output container and this browser.
 */
export function pickVideoCodec(
  container: OutputContainer,
  requested: Settings['videoCodec'],
  caps: CapabilityMatrix,
): VideoCodec | null {
  if (container === 'gif' || isAudioOutput(container)) {
    return null
  }
  const allowed = CONTAINER_VIDEO_CODECS[container]
  if (requested !== 'auto') {
    if (allowed.includes(requested) && caps.video[requested]?.supported) {
      return requested
    }
  }
  const order = VIDEO_AUTO_ORDER[container] ?? []
  for (const codec of order) {
    if (allowed.includes(codec) && caps.video[codec]?.supported) {
      return codec
    }
  }
  return null
}

/**
 * Returns true when the settings can copy all media tracks into the output
 * container without re-encoding.
 */
export function isRemuxLikely(meta: VideoMeta, settings: Settings): boolean {
  const container = resolveOutputContainer(settings.format, meta.container)
  if (!isVideoOutput(container) || container === 'gif' || !meta.video) {
    return false
  }
  if (settings.resize.mode !== 'none') {
    return false
  }
  if (settings.frameRate !== 'keep') {
    return false
  }
  if (settings.rate.mode !== 'quality' || !settings.rate.keepOriginalQuality) {
    return false
  }
  if (settings.audio.mode === 'reencode') {
    return false
  }
  const sourceVideo = asVideoCodec(meta.video.codec)
  if (!sourceVideo || !CONTAINER_VIDEO_CODECS[container].includes(sourceVideo)) {
    return false
  }
  if (settings.videoCodec !== 'auto' && settings.videoCodec !== sourceVideo) {
    return false
  }
  if (settings.audio.mode !== 'remove' && meta.audio) {
    const sourceAudio = asAudioCodec(meta.audio.codec)
    if (!sourceAudio || !CONTAINER_AUDIO_CODECS[container].includes(sourceAudio)) {
      return false
    }
  }
  return true
}

/**
 * Computes a target video bitrate leaving room for audio inside a target file size.
 */
export function computeTargetVideoBitrateBps(
  targetMB: number,
  durationSec: number,
  audioBitrateBps: number,
): number {
  const targetBytes = Number.isFinite(targetMB) && targetMB > 0 ? targetMB * 1024 * 1024 : 0
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1
  const available = (targetBytes * 8 * 0.96) / duration - Math.max(0, audioBitrateBps)
  return Math.max(100_000, Math.floor(available))
}

function effectiveFps(meta: VideoMeta, settings: Settings): number {
  const sourceFps = meta.video && meta.video.fps > 0 ? meta.video.fps : 30
  if (settings.frameRate === 'keep') {
    return sourceFps
  }
  return Math.max(1, Math.min(settings.frameRate, sourceFps))
}

function audioBitrateForEstimate(
  meta: VideoMeta,
  settings: Settings,
  audioCodec: AudioCodec | null,
): number {
  if (!audioCodec || settings.audio.mode === 'remove' || !meta.audio) {
    return 0
  }
  if (audioCodec === 'pcm-s16') {
    const channels = settings.audio.mono ? 1 : meta.audio.channels || 2
    return (meta.audio.sampleRate || 48_000) * channels * 16
  }
  if (settings.audio.mode === 'keep' && meta.audio.bitrate && meta.audio.codec === audioCodec) {
    return meta.audio.bitrate
  }
  const kbps = Number.isFinite(settings.audio.bitrateKbps) ? settings.audio.bitrateKbps : 128
  return Math.max(1, kbps) * 1000
}

function estimateGifBytes(meta: VideoMeta, settings: Settings): number | null {
  if (!meta.video || !(meta.durationSec > 0)) {
    return null
  }
  const dims = gifDimensions(meta.video.width, meta.video.height, settings.gif.longEdge)
  const sourceFps = meta.video.fps > 0 ? meta.video.fps : settings.gif.fps
  const fps = Math.max(1, Math.min(settings.gif.fps > 0 ? settings.gif.fps : 15, sourceFps || 15))
  const colors = Math.max(2, Math.min(256, settings.gif.colors || 256))
  const bytesPerPixel = 0.05 + 0.18 * (colors / 256)
  const bytes = meta.durationSec * fps * dims.width * dims.height * bytesPerPixel * 1.05
  return Math.max(1024, Math.round(bytes))
}

function resolveEffectiveAudioCodec(
  meta: VideoMeta,
  settings: Settings,
  container: OutputContainer,
  caps: CapabilityMatrix,
): AudioCodec | null {
  if (!meta.audio || settings.audio.mode === 'remove') {
    return null
  }
  const source = asAudioCodec(meta.audio.codec)
  if (
    settings.audio.mode === 'keep' &&
    !settings.audio.mono &&
    source &&
    CONTAINER_AUDIO_CODECS[container].includes(source)
  ) {
    return source
  }
  return pickAudioCodec(container, settings.audio.codec, caps)
}

/**
 * Estimates the output file size in bytes from source metadata and settings, or
 * returns null when a size cannot be estimated.
 */
export function estimateOutputBytes(
  meta: VideoMeta,
  settings: Settings,
  caps?: CapabilityMatrix | null,
): number | null {
  const container = resolveOutputContainer(settings.format, meta.container)
  const matrix = caps ?? ASSUMED_CAPABILITIES

  if (container === 'gif') {
    return estimateGifBytes(meta, settings)
  }

  if (isAudioOutput(container)) {
    if (!meta.audio || !(meta.durationSec > 0)) {
      return null
    }
    const audioCodec = pickAudioCodec(container, settings.audio.codec, matrix)
    if (!audioCodec) {
      return null
    }
    const audioBps = audioBitrateForEstimate(meta, settings, audioCodec)
    return Math.max(1024, Math.round((meta.durationSec * audioBps) / 8 + 1024))
  }

  if (!meta.video) {
    return null
  }

  if (isRemuxLikely(meta, settings)) {
    return meta.sizeBytes > 0 ? meta.sizeBytes : null
  }

  if (settings.rate.mode === 'size') {
    const targetMB = settings.rate.targetMB
    if (!Number.isFinite(targetMB) || targetMB <= 0) {
      return null
    }
    return Math.round(targetMB * 1024 * 1024)
  }

  if (!(meta.durationSec > 0)) {
    return null
  }

  const videoCodec = pickVideoCodec(container, settings.videoCodec, matrix)
  if (!videoCodec) {
    return null
  }
  const dims = computeResizeDimensions(meta.video.width, meta.video.height, settings.resize)

  let videoBps: number
  if (settings.rate.mode === 'bitrate') {
    videoBps = Math.max(1, settings.rate.bitrateKbps) * 1000
  } else if (settings.rate.keepOriginalQuality && meta.video.bitrate) {
    videoBps = meta.video.bitrate
  } else {
    const bpp = QUALITY_BPP[settings.rate.quality] ?? QUALITY_BPP.medium
    const fps = effectiveFps(meta, settings)
    videoBps = dims.width * dims.height * fps * bpp * (CODEC_QUALITY_FACTOR[videoCodec] ?? 1)
  }

  const audioCodec = resolveEffectiveAudioCodec(meta, settings, container, matrix)
  if (meta.audio && settings.audio.mode !== 'remove' && !audioCodec) {
    return null
  }
  const audioBps = audioBitrateForEstimate(meta, settings, audioCodec)
  const bytes = ((videoBps + audioBps) * meta.durationSec * 1.02) / 8
  return Math.max(1024, Math.round(bytes))
}

function audioQualityFor(codec: AudioCodec, bitrateKbps: number): Quality | undefined {
  if (codec === 'pcm-s16') {
    return undefined
  }
  const kbps = Number.isFinite(bitrateKbps) && bitrateKbps > 0 ? bitrateKbps : 128
  return new Quality({ bitrate: Math.round(kbps * 1000), bitrateMode: 'variable' })
}

function audioBitrateBpsForTargetSize(
  meta: VideoMeta,
  settings: Settings,
  audioCodec: AudioCodec | null,
): number {
  if (!audioCodec || !meta.audio || settings.audio.mode === 'remove') {
    return 0
  }
  if (audioCodec === 'pcm-s16') {
    const channels = settings.audio.mono ? 1 : meta.audio.channels || 2
    return (meta.audio.sampleRate || 48_000) * channels * 16
  }
  if (settings.audio.mode === 'keep' && meta.audio.bitrate && meta.audio.codec === audioCodec) {
    return meta.audio.bitrate
  }
  const kbps =
    Number.isFinite(settings.audio.bitrateKbps) && settings.audio.bitrateKbps > 0
      ? settings.audio.bitrateKbps
      : 128
  return kbps * 1000
}

export interface BuildConversionOverrides {
  container?: OutputContainer
  trim?: { start?: number; end?: number }
  videoBitrateBps?: number
  hardwareAcceleration?: ConversionVideoOptions['hardwareAcceleration']
}

export interface ConversionPlan {
  container: OutputContainer
  video?: ConversionVideoOptions
  audio?: ConversionAudioOptions
  tags?: ConversionOptions['tags']
  copy?: ConversionOptions['copy']
  trim?: ConversionOptions['trim']
  videoCodec: VideoCodec | null
  audioCodec: AudioCodec | null
  width: number
  height: number
  remuxed: boolean
  targetBytes: number | null
  videoBitrateBps: number | null
}

/**
 * Maps engine settings and probed metadata to Mediabunny conversion options,
 * codec selections, output dimensions and target size information.
 */
export function buildConversionOptions(
  meta: VideoMeta,
  settings: Settings,
  caps: CapabilityMatrix,
  overrides: BuildConversionOverrides = {},
): ConversionPlan {
  const container = overrides.container ?? resolveOutputContainer(settings.format, meta.container)
  const tags: ConversionOptions['tags'] = settings.metadata.keep ? undefined : () => ({})
  const copy: ConversionOptions['copy'] = { mode: 'preferred' }
  const trim = overrides.trim

  if (container === 'gif') {
    const dims = gifDimensions(
      meta.video?.width ?? 2,
      meta.video?.height ?? 2,
      settings.gif.longEdge,
    )
    return {
      container,
      tags,
      copy,
      trim,
      videoCodec: null,
      audioCodec: null,
      width: dims.width,
      height: dims.height,
      remuxed: false,
      targetBytes: null,
      videoBitrateBps: null,
    }
  }

  if (isAudioOutput(container)) {
    if (!meta.audio) {
      throw new EngineError('no-audio', 'No audio track to extract')
    }
    const sourceAudio = asAudioCodec(meta.audio.codec)
    const audioCodec = pickAudioCodec(container, settings.audio.codec, caps)
    if (!audioCodec) {
      throw new EngineError(
        'no-encoder',
        `No ${container.toUpperCase()} audio encoder is available in this browser.`,
      )
    }
    const copyAudio =
      settings.audio.mode === 'keep' && !settings.audio.mono && sourceAudio === audioCodec
    const audio: ConversionAudioOptions = { codec: audioCodec }
    if (!copyAudio) {
      audio.forceTranscode = true
      const quality = audioQualityFor(audioCodec, settings.audio.bitrateKbps)
      if (quality) {
        audio.quality = quality
      }
      if (settings.audio.mono) {
        audio.numberOfChannels = 1
      }
    }
    return {
      container,
      video: { discard: true },
      audio,
      tags,
      copy,
      trim,
      videoCodec: null,
      audioCodec,
      width: 0,
      height: 0,
      remuxed: copyAudio,
      targetBytes: null,
      videoBitrateBps: null,
    }
  }

  if (!meta.video) {
    throw new EngineError('unsupported-input', 'This input has no video track.')
  }

  const remuxed = isRemuxLikely(meta, settings)
  const dims = computeResizeDimensions(meta.video.width, meta.video.height, settings.resize)
  const sourceVideo = asVideoCodec(meta.video.codec)
  let videoCodec = pickVideoCodec(container, settings.videoCodec, caps)
  if (remuxed && sourceVideo && CONTAINER_VIDEO_CODECS[container].includes(sourceVideo)) {
    videoCodec = sourceVideo
  }
  if (!videoCodec) {
    throw new EngineError(
      'no-encoder',
      `No ${container.toUpperCase()} video encoder is available in this browser.`,
    )
  }

  const video: ConversionVideoOptions = { codec: videoCodec }
  if (dims.resized) {
    video.width = dims.width
    video.height = dims.height
    video.fit = 'fill'
  }
  if (settings.frameRate !== 'keep') {
    const sourceFps = meta.video.fps
    video.frameRate = sourceFps > 0 ? Math.min(settings.frameRate, sourceFps) : settings.frameRate
  }
  if (!remuxed) {
    video.allowTransformationMetadata = false
    if (settings.advanced.keyframeSec > 0) {
      video.keyFrameInterval = settings.advanced.keyframeSec
    }
  }
  const hardware = overrides.hardwareAcceleration ?? settings.advanced.hardware
  if (hardware && hardware !== 'no-preference') {
    video.hardwareAcceleration = hardware
  }

  let audio: ConversionAudioOptions | undefined
  let audioCodec: AudioCodec | null = null
  if (settings.audio.mode === 'remove' || !meta.audio) {
    if (settings.audio.mode === 'remove') {
      audio = { discard: true }
    }
  } else {
    const sourceAudio = asAudioCodec(meta.audio.codec)
    let copyAudio = false
    if (
      settings.audio.mode === 'keep' &&
      !settings.audio.mono &&
      sourceAudio &&
      CONTAINER_AUDIO_CODECS[container].includes(sourceAudio)
    ) {
      audioCodec = sourceAudio
      copyAudio = true
    } else {
      audioCodec = pickAudioCodec(container, settings.audio.codec, caps)
    }
    if (!audioCodec) {
      throw new EngineError(
        'no-encoder',
        `No ${container.toUpperCase()} audio encoder is available in this browser.`,
      )
    }
    audio = { codec: audioCodec }
    if (!copyAudio) {
      audio.forceTranscode = true
      const quality = audioQualityFor(audioCodec, settings.audio.bitrateKbps)
      if (quality) {
        audio.quality = quality
      }
      if (settings.audio.mono) {
        audio.numberOfChannels = 1
      }
    }
  }

  let targetBytes: number | null = null
  let videoBitrateBps: number | null = null
  if (settings.rate.mode === 'size') {
    const targetMB = settings.rate.targetMB
    targetBytes =
      Number.isFinite(targetMB) && targetMB > 0 ? Math.round(targetMB * 1024 * 1024) : null
    const audioBps = audioBitrateBpsForTargetSize(meta, settings, audioCodec)
    const computed =
      targetBytes !== null
        ? computeTargetVideoBitrateBps(settings.rate.targetMB, meta.durationSec, audioBps)
        : 100_000
    videoBitrateBps =
      overrides.videoBitrateBps !== undefined
        ? Math.max(100_000, Math.round(overrides.videoBitrateBps))
        : Math.max(100_000, Math.round(computed))
    video.quality = new Quality({ bitrate: videoBitrateBps, bitrateMode: 'variable' })
  } else if (settings.rate.mode === 'bitrate') {
    const kbps =
      Number.isFinite(settings.rate.bitrateKbps) && settings.rate.bitrateKbps > 0
        ? settings.rate.bitrateKbps
        : 2500
    videoBitrateBps = Math.max(1000, Math.round(kbps * 1000))
    video.quality = new Quality({ bitrate: videoBitrateBps, bitrateMode: 'variable' })
  } else if (!settings.rate.keepOriginalQuality) {
    video.quality = new Quality(settings.rate.quality)
  }

  return {
    container,
    video,
    audio,
    tags,
    copy,
    trim,
    videoCodec,
    audioCodec,
    width: dims.width,
    height: dims.height,
    remuxed,
    targetBytes,
    videoBitrateBps,
  }
}
