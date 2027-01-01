import { applyPalette, GIFEncoder, quantize } from 'gifenc'
import { VideoSampleSink } from 'mediabunny'
import type { Input } from 'mediabunny'

import type { Settings } from '../shared/lib/settings'
import { EngineError } from './errors'
import type { VideoMeta } from './protocol'

export interface EncodeGifOptions {
  trim?: { start?: number; end?: number }
  onProgress?: (progress: number, processedSeconds: number) => void
  isCancelled?: () => boolean
}

export interface EncodeGifResult {
  bytes: ArrayBuffer
  width: number
  height: number
  durationSec: number
}

function evenFloor(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2)
}

function gifDimensions(
  srcW: number,
  srcH: number,
  longEdge: number,
): { width: number; height: number } {
  const width = Number.isFinite(srcW) ? Math.max(2, Math.floor(srcW)) : 2
  const height = Number.isFinite(srcH) ? Math.max(2, Math.floor(srcH)) : 2
  const maxEdge = Math.max(width, height)
  const limit = Number.isFinite(longEdge) && longEdge > 0 ? longEdge : maxEdge
  const scale = Math.min(1, limit / maxEdge)
  return {
    width: evenFloor(width * scale),
    height: evenFloor(height * scale),
  }
}

function* frameTimestamps(start: number, end: number, step: number): Generator<number> {
  const count = Math.max(1, Math.ceil((end - start) / step - 1e-6))
  for (let i = 0; i < count; i++) {
    const timestamp = start + i * step
    if (timestamp >= end - 1e-6) {
      break
    }
    yield timestamp
  }
}

/**
 * Renders a video input to an animated GIF using Mediabunny decoding, an
 * OffscreenCanvas and the gifenc quantizer and encoder.
 */
export async function encodeGif(
  input: Input,
  settings: Settings,
  meta: VideoMeta,
  options: EncodeGifOptions = {},
): Promise<EncodeGifResult> {
  if (!meta.video) {
    throw new EngineError('unsupported-input', 'GIF output requires a video track.')
  }
  const track = await input.getPrimaryVideoTrack()
  if (!track) {
    throw new EngineError('unsupported-input', 'GIF output requires a video track.')
  }
  if (!(await track.canDecode().catch(() => false))) {
    throw new EngineError('decode-failed', 'This browser cannot decode the video track.')
  }

  const dims = gifDimensions(meta.video.width, meta.video.height, settings.gif.longEdge)
  const sourceFps = meta.video.fps > 0 ? meta.video.fps : settings.gif.fps
  const requestedFps = settings.gif.fps > 0 ? settings.gif.fps : 15
  const fps = Math.max(1, Math.min(requestedFps, sourceFps > 0 ? sourceFps : requestedFps))
  const step = 1 / fps

  let totalDuration = meta.durationSec
  if (!(totalDuration > 0)) {
    totalDuration = await track.computeDuration().catch(() => 0)
  }
  const start = Math.max(
    0,
    Math.min(options.trim?.start ?? 0, totalDuration > 0 ? totalDuration : 0),
  )
  let end = options.trim?.end ?? totalDuration
  if (totalDuration > 0) {
    end = Math.min(end, totalDuration)
  }
  if (!(end > start)) {
    end = totalDuration > start ? totalDuration : start + step
  }
  const durationSec = Math.max(0, end - start)

  const canvas = new OffscreenCanvas(dims.width, dims.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) {
    throw new EngineError('encode-failed', 'Could not create a 2D canvas for GIF encoding.')
  }

  const hardware = settings.advanced.hardware
  const sink = new VideoSampleSink(
    track,
    hardware === 'no-preference' ? undefined : { hardwareAcceleration: hardware },
  )
  const colors = Math.max(2, Math.min(256, Math.round(settings.gif.colors || 256)))
  const delay = Math.round(1000 / fps)
  const repeat = settings.gif.loop ? 0 : -1
  const encoder = GIFEncoder()
  let written = 0
  let frameIndex = 0

  for await (const sample of sink.samplesAtTimestamps(frameTimestamps(start, end, step))) {
    if (options.isCancelled?.()) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    const frameTime = start + frameIndex * step
    frameIndex += 1
    if (sample) {
      try {
        sample.draw(context, 0, 0, dims.width, dims.height)
        const imageData = context.getImageData(0, 0, dims.width, dims.height)
        const rgba = imageData.data
        const palette = quantize(rgba, colors, { format: 'rgb565' })
        const index = applyPalette(rgba, palette, 'rgb565')
        encoder.writeFrame(index, dims.width, dims.height, {
          palette,
          delay,
          repeat,
        })
        written += 1
      } finally {
        sample.close()
      }
    }
    const processed = Math.min(durationSec, Math.max(0, frameTime + step - start))
    options.onProgress?.(durationSec > 0 ? Math.min(1, processed / durationSec) : 1, processed)
  }

  if (written === 0) {
    throw new EngineError('decode-failed', 'No video frames could be decoded for GIF output.')
  }

  encoder.finish()
  const output = encoder.bytes()
  const bytes = output.buffer as ArrayBuffer
  return {
    bytes,
    width: dims.width,
    height: dims.height,
    durationSec,
  }
}
