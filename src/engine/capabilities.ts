import { canEncodeAudio, canEncodeVideo } from 'mediabunny'

import type { AudioCodec, VideoCodec } from '../shared/lib/formats'
import { AUDIO_CODEC_LABELS, VIDEO_CODEC_LABELS } from '../shared/lib/formats'
import type { CapabilityMatrix } from './protocol'

const VIDEO_CODECS: ReadonlyArray<VideoCodec> = ['avc', 'hevc', 'vp9', 'av1', 'vp8']
const AUDIO_CODECS: ReadonlyArray<AudioCodec> = ['aac', 'opus', 'vorbis', 'mp3', 'pcm-s16']

let cached: CapabilityMatrix | null = null
let inFlight: Promise<CapabilityMatrix> | null = null

async function checkVideo(codec: VideoCodec): Promise<{ supported: boolean; reason?: string }> {
  try {
    const supported = await canEncodeVideo(codec, { width: 1280, height: 720 })
    return supported
      ? { supported: true }
      : {
          supported: false,
          reason: `${VIDEO_CODEC_LABELS[codec]} video encoding is not available in this browser.`,
        }
  } catch {
    return {
      supported: false,
      reason: `${VIDEO_CODEC_LABELS[codec]} video encoding is not available in this browser.`,
    }
  }
}

async function checkAudio(codec: AudioCodec): Promise<{ supported: boolean; reason?: string }> {
  if (codec === 'pcm-s16' || codec === 'mp3') {
    return { supported: true }
  }
  try {
    const supported = await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48_000 })
    return supported
      ? { supported: true }
      : {
          supported: false,
          reason: `${AUDIO_CODEC_LABELS[codec]} audio encoding is not available in this browser.`,
        }
  } catch {
    return {
      supported: false,
      reason: `${AUDIO_CODEC_LABELS[codec]} audio encoding is not available in this browser.`,
    }
  }
}

async function detect(): Promise<CapabilityMatrix> {
  const [videoEntries, audioEntries] = await Promise.all([
    Promise.all(VIDEO_CODECS.map(async (codec) => [codec, await checkVideo(codec)] as const)),
    Promise.all(AUDIO_CODECS.map(async (codec) => [codec, await checkAudio(codec)] as const)),
  ])
  const video = Object.fromEntries(videoEntries) as CapabilityMatrix['video']
  const audio = Object.fromEntries(audioEntries) as CapabilityMatrix['audio']
  return { video, audio }
}

/**
 * Detects which video and audio encoders are available in this browser, with the
 * result cached for the lifetime of the worker or page.
 */
export function detectCapabilities(): Promise<CapabilityMatrix> {
  if (cached) {
    return Promise.resolve(cached)
  }
  if (inFlight) {
    return inFlight
  }
  inFlight = detect()
    .then((matrix) => {
      cached = matrix
      inFlight = null
      return matrix
    })
    .catch((error: unknown) => {
      inFlight = null
      throw error
    })
  return inFlight
}
