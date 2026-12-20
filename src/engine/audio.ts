import {
  canEncodeAudio,
  MkvOutputFormat,
  MovOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  WavOutputFormat,
  WebMOutputFormat,
} from 'mediabunny'
import type { OutputFormat } from 'mediabunny'

import type { AudioCodec, OutputContainer } from '../shared/lib/formats'
import { CONTAINER_AUDIO_CODECS } from '../shared/lib/formats'
import type { Settings } from '../shared/lib/settings'
import type { CapabilityMatrix } from './protocol'

const AUDIO_AUTO_ORDER: Partial<Record<OutputContainer, ReadonlyArray<AudioCodec>>> = {
  mp4: ['aac', 'opus'],
  mov: ['aac', 'opus'],
  webm: ['opus', 'vorbis'],
  mkv: ['opus', 'aac', 'vorbis'],
  m4a: ['aac'],
  mp3: ['mp3'],
  wav: ['pcm-s16'],
  opus: ['opus'],
}

let mp3EncoderPromise: Promise<void> | null = null

/**
 * Lazily loads and registers the bundled LAME MP3 encoder when the browser has
 * no native MP3 encoder.
 */
export function ensureMp3Encoder(): Promise<void> {
  if (!mp3EncoderPromise) {
    mp3EncoderPromise = (async () => {
      const native = await canEncodeAudio('mp3').catch(() => false)
      if (native) {
        return
      }
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder')
      registerMp3Encoder()
    })().catch((error: unknown) => {
      mp3EncoderPromise = null
      throw error
    })
  }
  return mp3EncoderPromise
}

/**
 * Builds the Mediabunny output format for a target container.
 */
export function makeOutputFormat(
  container: OutputContainer,
  fastStartMode: 'in-memory' | 'reserve',
): OutputFormat {
  switch (container) {
    case 'mp4':
    case 'm4a':
      return new Mp4OutputFormat({ fastStart: fastStartMode })
    case 'mov':
      return new MovOutputFormat({ fastStart: fastStartMode })
    case 'webm':
      return new WebMOutputFormat()
    case 'mkv':
      return new MkvOutputFormat()
    case 'mp3':
      return new Mp3OutputFormat()
    case 'wav':
      return new WavOutputFormat()
    case 'opus':
      return new OggOutputFormat()
    case 'gif':
      throw new Error('GIF output is encoded by the dedicated GIF encoder.')
  }
}

/**
 * Chooses an audio codec compatible with the output container, preferring the
 * requested codec and otherwise following the container's automatic order.
 */
export function pickAudioCodec(
  container: OutputContainer,
  requested: Settings['audio']['codec'],
  caps: CapabilityMatrix,
): AudioCodec | null {
  if (container === 'gif') {
    return null
  }
  const allowed = CONTAINER_AUDIO_CODECS[container]
  if (requested !== 'auto') {
    if (allowed.includes(requested) && caps.audio[requested]?.supported) {
      return requested
    }
  }
  const order = AUDIO_AUTO_ORDER[container] ?? []
  for (const codec of order) {
    if (allowed.includes(codec) && caps.audio[codec]?.supported) {
      return codec
    }
  }
  return null
}
