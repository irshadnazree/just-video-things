import type { Input } from 'mediabunny'

import type { InputContainer } from '../shared/lib/formats'
import { sniffContainer } from '../shared/lib/formats'
import type { AudioTrackMeta, VideoMeta, VideoTrackMeta } from './protocol'

const FORMAT_NAME_TO_CONTAINER: Record<string, InputContainer> = {
  MP4: 'mp4',
  'QuickTime File Format': 'mov',
  Matroska: 'mkv',
  WebM: 'webm',
  MP3: 'mp3',
  WAVE: 'wav',
  FLAC: 'flac',
  'MPEG Transport Stream': 'ts',
}

const HDR_TRANSFERS = new Set<string>(['smpte2084', 'pq', 'hlg', 'arib-std-b67'])

function finitePositive(value: number | null | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined
  }
  return value
}

function mapContainer(
  formatName: string,
  hasVideo: boolean,
  hasAudio: boolean,
  fileName: string,
): InputContainer | null {
  if (formatName === 'Ogg') {
    return hasVideo ? 'ogv' : 'opus'
  }
  if (formatName === 'ADTS') {
    return sniffContainer(fileName)
  }
  if (formatName === 'MP4' && !hasVideo && hasAudio) {
    const sniffed = sniffContainer(fileName)
    if (sniffed === 'm4a' || sniffed === '3gp') {
      return sniffed
    }
  }
  const mapped = FORMAT_NAME_TO_CONTAINER[formatName]
  if (mapped) {
    return mapped
  }
  return sniffContainer(fileName)
}

async function detectHdr(track: {
  getColorSpace: () => Promise<VideoColorSpaceInit>
  hasHighDynamicRange: () => Promise<boolean>
}): Promise<boolean> {
  const colorSpace = await track.getColorSpace().catch(() => null)
  const transfer: string | null = colorSpace?.transfer ?? null
  if (transfer && HDR_TRANSFERS.has(transfer)) {
    return true
  }
  return track.hasHighDynamicRange().catch(() => false)
}

/**
 * Reads container, track, codec, resolution, frame rate and duration metadata
 * from an opened Mediabunny input.
 */
export async function probeInput(
  input: Input,
  sizeBytes: number,
  fileName: string,
): Promise<VideoMeta> {
  const format = await input.getFormat()
  const videoTrack = await input.getPrimaryVideoTrack()
  const audioTrack = await input.getPrimaryAudioTrack()

  let durationSec: number
  try {
    durationSec = await input.computeDuration()
  } catch {
    const fromMetadata = await input.getDurationFromMetadata().catch(() => null)
    durationSec = fromMetadata ?? 0
  }
  if (!Number.isFinite(durationSec) || durationSec < 0) {
    durationSec = 0
  }

  let video: VideoTrackMeta | undefined
  if (videoTrack) {
    const width = await videoTrack.getDisplayWidth()
    const height = await videoTrack.getDisplayHeight()
    const rotation = await videoTrack.getRotation()
    const codec = await videoTrack.getCodec()
    const decodable = await videoTrack.canDecode().catch(() => false)
    const stats = await videoTrack.computePacketStats(100).catch(() => null)
    let fps = finitePositive(stats?.averagePacketRate) ?? 0
    if (fps <= 0) {
      const metrics = await videoTrack
        .computeFrameRateMetrics({ targetPacketCount: 100 })
        .catch(() => null)
      fps = finitePositive(metrics?.bestGuessFrameRate) ?? 0
    }
    let bitrate = finitePositive(stats?.averageBitrate)
    if (bitrate === undefined) {
      bitrate = finitePositive(await videoTrack.getAverageBitrate().catch(() => null))
    }
    const hdr = await detectHdr(videoTrack)
    video = {
      codec,
      width,
      height,
      rotation,
      fps,
      bitrate,
      hdr,
      decodable,
    }
  }

  let audio: AudioTrackMeta | undefined
  if (audioTrack) {
    const codec = await audioTrack.getCodec()
    const channels = await audioTrack.getNumberOfChannels()
    const sampleRate = await audioTrack.getSampleRate()
    const decodable = await audioTrack.canDecode().catch(() => false)
    const stats = await audioTrack.computePacketStats(100).catch(() => null)
    let bitrate = finitePositive(stats?.averageBitrate)
    if (bitrate === undefined) {
      bitrate = finitePositive(await audioTrack.getAverageBitrate().catch(() => null))
    }
    audio = {
      codec,
      channels,
      sampleRate,
      bitrate,
      decodable,
    }
  }

  return {
    container: mapContainer(format.name, Boolean(videoTrack), Boolean(audioTrack), fileName),
    durationSec,
    sizeBytes,
    video,
    audio,
  }
}
