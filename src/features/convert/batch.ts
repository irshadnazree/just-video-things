import { EngineError, savingOutput, toFailure } from '../../engine/errors'
import type { EngineFailure } from '../../engine/errors'
import { computeResizeDimensions } from '../../engine/plan'
import type { VideoMeta } from '../../engine/protocol'
import { autoJobCount } from '../../engine/runner'
import type { VideoRunner } from '../../engine/runner'
import {
  FORMAT_BY_ID,
  isAudioOutput,
  resolveOutputContainer,
  sniffContainer,
} from '../../shared/lib/formats'
import type { AudioCodec, OutputContainer, VideoCodec } from '../../shared/lib/formats'
import { outputPath, renderName, reservePath } from '../../shared/lib/naming'
import type { Settings } from '../../shared/lib/settings'
import type { Sink } from '../../shared/lib/sinks'
import { commonRoot } from './intake'

export interface BatchInput {
  /** Path relative to whatever was dropped or picked, e.g. `trip/day1/clip.mov`. */
  relPath: string
  /** File name with extension. */
  name: string
  /** The source bytes. */
  file: Blob
  /** Probed metadata when available; used for the streaming path's predicted output path. */
  meta?: VideoMeta
}

export interface BatchOutput {
  path: string
  size: number
  container: OutputContainer
  videoCodec?: VideoCodec
  audioCodec?: AudioCodec
  width: number
  height: number
  durationSec: number
  remuxed: boolean
  kept: boolean
  skipped: boolean
  usedSoftwareFallback: boolean
  targetMissBytes?: number
  /** Present when the output was buffered in memory (not streamed straight to disk). */
  bytes?: ArrayBuffer
}

export interface BatchHandlers {
  onStart?(index: number): void
  onProgress?(index: number, progress: number, processedSeconds: number): void
  onDone?(index: number, out: BatchOutput): void
  onError?(index: number, failure: EngineFailure): void
  /** Called for each file that was running or still queued when the batch was cancelled. */
  onCancelled?(index: number): void
}

export interface BatchRun {
  done: Promise<{ cancelled: boolean }>
  cancel: () => void
}

const CODEC_TOKENS: Record<string, string> = {
  avc: 'h264',
}

function codecToken(codec: string | undefined): string | undefined {
  if (!codec) {
    return undefined
  }
  return CODEC_TOKENS[codec] ?? codec
}

function plannedCodec(settings: Settings, meta: VideoMeta): string | undefined {
  if (settings.audio.mode === 'remove') {
    return settings.videoCodec !== 'auto' ? settings.videoCodec : (meta.video?.codec ?? undefined)
  }
  if (settings.videoCodec !== 'auto') {
    return settings.videoCodec
  }
  return (
    meta.video?.codec ??
    (settings.audio.codec !== 'auto' ? settings.audio.codec : meta.audio?.codec) ??
    undefined
  )
}

function outputFps(settings: Settings, meta: VideoMeta): number | undefined {
  const sourceFps = meta.video?.fps
  if (settings.frameRate === 'keep') {
    return sourceFps
  }
  if (typeof settings.frameRate !== 'number') {
    return sourceFps
  }
  return sourceFps === undefined ? settings.frameRate : Math.min(settings.frameRate, sourceFps)
}

function namingCodec(
  settings: Settings,
  container: OutputContainer,
  meta: VideoMeta,
): string | undefined {
  const info = FORMAT_BY_ID[container]
  if (info.kind === 'audio') {
    const codec = settings.audio.codec !== 'auto' ? settings.audio.codec : meta.audio?.codec
    return codecToken(codec ?? undefined)
  }
  if (container === 'gif') {
    return 'gif'
  }
  return codecToken(plannedCodec(settings, meta))
}

function outputDimensions(
  meta: VideoMeta,
  settings: Settings,
  container: OutputContainer,
): { width: number; height: number } {
  if (!meta.video || isAudioOutput(container)) {
    return { width: 0, height: 0 }
  }
  if (container === 'gif') {
    return computeResizeDimensions(meta.video.width, meta.video.height, {
      ...settings.resize,
      mode: 'longEdge',
      longEdge: settings.gif.longEdge,
      allowUpscale: false,
    })
  }
  return computeResizeDimensions(meta.video.width, meta.video.height, settings.resize)
}

function isStreamable(settings: Settings, sink: Sink): boolean {
  if (typeof sink.open !== 'function') {
    return false
  }
  if (settings.format === 'original' && settings.output.skipIfLarger) {
    return false
  }
  return true
}

/**
 * Process a batch through the video runner into a sink. Streams straight to disk when the
 * sink supports it and the keep-original fallback isn't needed; everything else buffers.
 */
export function runBatch(
  inputs: Array<BatchInput>,
  settings: Settings,
  runner: VideoRunner,
  sink: Sink,
  handlers: BatchHandlers = {},
): BatchRun {
  const taken = new Set<string>()
  const stripRoot = commonRoot(inputs.map((i) => i.relPath)) !== null
  const date = new Date()
  const desiredJobs = settings.jobs > 0 ? settings.jobs : autoJobCount()
  const poolLimit = Math.max(1, Math.min(3, Math.floor(desiredJobs)))
  const lanes = Math.min(Math.max(1, inputs.length), poolLimit)
  let nextPos = 0
  let cancelled = false

  const resolvePath = (
    input: BatchInput,
    index: number,
    container: OutputContainer,
    width: number,
    height: number,
    durationSec: number,
    fps: number | undefined,
    codec: string | undefined,
  ): string => {
    const ext = FORMAT_BY_ID[container].ext
    const base = renderName(settings.rename.template, {
      original: input.name,
      n: settings.rename.startAt + index,
      width,
      height,
      format: ext,
      date,
      durationSec,
      fps,
      codec,
    })
    return reservePath(
      outputPath(input.relPath, base, ext, settings.output.keepStructure, stripRoot),
      taken,
    )
  }

  const processOne = async (input: BatchInput, index: number) => {
    handlers.onStart?.(index)
    let openedPath: string | null = null
    try {
      let meta = input.meta
      if (!meta) {
        meta = await runner.probe(input.file, input.name).catch(() => undefined)
      }
      if (cancelled) {
        handlers.onCancelled?.(index)
        return
      }
      const container = resolveOutputContainer(
        settings.format,
        meta?.container ?? sniffContainer(input.name),
      )
      const onProgress = (progress: number, processedSeconds: number) =>
        handlers.onProgress?.(index, progress, processedSeconds)

      if (meta && isStreamable(settings, sink) && sink.open) {
        const dims = outputDimensions(meta, settings, container)
        const predictedPath = resolvePath(
          input,
          index,
          container,
          dims.width,
          dims.height,
          meta.durationSec,
          outputFps(settings, meta),
          namingCodec(settings, container, meta),
        )
        const open = sink.open.bind(sink)
        const opened = await savingOutput('create output', () => open(predictedPath))
        if (opened.skipped) {
          handlers.onDone?.(index, {
            path: opened.path,
            size: 0,
            container,
            width: dims.width,
            height: dims.height,
            durationSec: meta.durationSec,
            remuxed: false,
            kept: false,
            skipped: true,
            usedSoftwareFallback: false,
          })
          return
        }
        if (opened.handle) {
          const res = await runner.convert(
            input.file,
            input.name,
            settings,
            { kind: 'stream', handle: opened.handle },
            { onProgress },
          )
          handlers.onDone?.(index, {
            path: opened.path,
            size: res.size,
            container: res.container,
            videoCodec: res.videoCodec,
            audioCodec: res.audioCodec,
            width: res.width,
            height: res.height,
            durationSec: res.durationSec,
            remuxed: res.remuxed,
            kept: res.keptOriginal,
            skipped: false,
            usedSoftwareFallback: res.usedSoftwareFallback ?? false,
            targetMissBytes: res.targetMissBytes,
          })
          return
        }
        openedPath = opened.path
      }

      const res = await runner.convert(
        input.file,
        input.name,
        settings,
        { kind: 'buffer' },
        { onProgress },
      )
      const bytes = res.bytes ?? new ArrayBuffer(0)
      const path =
        openedPath ??
        resolvePath(
          input,
          index,
          res.container,
          res.width,
          res.height,
          res.durationSec,
          meta ? outputFps(settings, meta) : undefined,
          codecToken(res.videoCodec ?? res.audioCodec),
        )
      const outcome = await savingOutput(`save to ${sink.kind}`, () => sink.write(path, bytes))
      handlers.onDone?.(index, {
        path: outcome.path,
        size: bytes.byteLength,
        container: res.container,
        videoCodec: res.videoCodec,
        audioCodec: res.audioCodec,
        width: res.width,
        height: res.height,
        durationSec: res.durationSec,
        remuxed: res.remuxed,
        kept: res.keptOriginal,
        skipped: outcome.skipped,
        usedSoftwareFallback: res.usedSoftwareFallback ?? false,
        targetMissBytes: res.targetMissBytes,
        bytes,
      })
    } catch (error) {
      if (error instanceof EngineError && error.code === 'cancelled') {
        handlers.onCancelled?.(index)
        return
      }
      if (cancelled) {
        handlers.onCancelled?.(index)
        return
      }
      handlers.onError?.(index, toFailure(error))
    }
  }

  const lane = async () => {
    while (!cancelled) {
      const index = nextPos
      if (index >= inputs.length) {
        return
      }
      nextPos += 1
      await processOne(inputs[index], index)
    }
  }

  const done = Promise.all(Array.from({ length: lanes }, lane)).then(() => ({ cancelled }))

  return {
    done,
    cancel() {
      if (cancelled) {
        return
      }
      cancelled = true
      for (let i = nextPos; i < inputs.length; i++) {
        handlers.onCancelled?.(i)
      }
      nextPos = inputs.length
    },
  }
}
