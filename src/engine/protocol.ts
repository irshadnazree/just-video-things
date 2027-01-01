import type { AudioCodec, InputContainer, OutputContainer, VideoCodec } from '../shared/lib/formats'
import type { Settings } from '../shared/lib/settings'

export type TargetSpec = { kind: 'buffer' } | { kind: 'stream'; handle: FileSystemFileHandle }

export type EngineRequest =
  | { type: 'probe'; id: number; file: Blob; name: string }
  | {
      type: 'convert'
      id: number
      file: Blob
      name: string
      settings: Settings
      target: TargetSpec
    }
  | {
      type: 'preview'
      id: number
      file: Blob
      name: string
      settings: Settings
      at: number
      seconds: number
    }
  | { type: 'cancel'; id: number }
  | { type: 'capabilities'; id: number }

export type EngineErrorCode =
  | 'unsupported-input'
  | 'no-encoder'
  | 'no-audio'
  | 'decode-failed'
  | 'encode-failed'
  | 'out-of-memory'
  | 'read-failed'
  | 'write-failed'
  | 'disk-full'
  | 'cancelled'

export interface VideoTrackMeta {
  codec: string | null
  width: number
  height: number
  rotation: 0 | 90 | 180 | 270
  fps: number
  bitrate?: number
  hdr?: boolean
  decodable: boolean
}

export interface AudioTrackMeta {
  codec: string | null
  channels: number
  sampleRate: number
  bitrate?: number
  decodable: boolean
}

export interface VideoMeta {
  container: InputContainer | null
  durationSec: number
  sizeBytes: number
  video?: VideoTrackMeta
  audio?: AudioTrackMeta
}

export interface CapabilityMatrix {
  video: Record<VideoCodec, { supported: boolean; reason?: string }>
  audio: Record<AudioCodec, { supported: boolean; reason?: string }>
}

export interface ConvertResult {
  bytes?: ArrayBuffer
  size: number
  container: OutputContainer
  videoCodec?: VideoCodec
  audioCodec?: AudioCodec
  width: number
  height: number
  durationSec: number
  remuxed: boolean
  keptOriginal: boolean
  targetMissBytes?: number
  usedSoftwareFallback?: boolean
}

export interface PreviewResult {
  bytes: ArrayBuffer
  mime: string
  container: OutputContainer
  videoCodec?: VideoCodec
  audioCodec?: AudioCodec
  width: number
  height: number
  sampleDurationSec: number
  estimatedTotalBytes: number
  remuxed: boolean
  ms: number
}

export type EngineResponse =
  | { type: 'probe'; id: number; meta: VideoMeta }
  | { type: 'progress'; id: number; progress: number; processedSeconds: number }
  | { type: 'done'; id: number; result: ConvertResult }
  | { type: 'preview'; id: number; result: PreviewResult }
  | { type: 'capabilities'; id: number; matrix: CapabilityMatrix }
  | { type: 'error'; id: number; message: string; code: EngineErrorCode; detail?: string }
