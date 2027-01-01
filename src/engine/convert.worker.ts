import {
  ALL_FORMATS,
  BlobSource,
  Conversion,
  ConversionCanceledError,
  Input,
  Output,
  UnsupportedInputFormatError,
} from 'mediabunny'
import type { ConversionOptions, DiscardedTrack } from 'mediabunny'

import { FORMAT_BY_ID, resolveOutputContainer } from '../shared/lib/formats'
import type { AudioCodec, OutputContainer, VideoCodec } from '../shared/lib/formats'
import type { Settings } from '../shared/lib/settings'
import { writeFile } from '../shared/lib/write-file'
import { ensureMp3Encoder, makeOutputFormat } from './audio'
import { detectCapabilities } from './capabilities'
import { describeError, EngineError, savingOutput, toFailure } from './errors'
import { encodeGif } from './gif'
import { buildConversionOptions } from './plan'
import type { ConversionPlan } from './plan'
import { probeInput } from './probe'
import type {
  CapabilityMatrix,
  EngineRequest,
  EngineResponse,
  PreviewResult,
  TargetSpec,
  VideoMeta,
} from './protocol'
import { makeTarget } from './target'
import type { TargetHandle } from './target'

interface WorkerScope {
  postMessage: (message: EngineResponse, transfer?: Array<Transferable>) => void
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<EngineRequest>) => void,
  ) => void
}

interface ActiveTask {
  cancelled: boolean
  cancelPosted: boolean
  cancel: () => void
}

interface RunConversionArgs {
  id: number
  file: Blob
  settings: Settings
  meta: VideoMeta
  caps: CapabilityMatrix
  container: OutputContainer
  targetSpec: TargetSpec
  trim?: { start?: number; end?: number }
  task: ActiveTask
  onProgress: (progress: number, processedSeconds: number) => void
  videoBitrateBps?: number
  startSoftwareFallback?: boolean
}

interface RunOutcome {
  bytes: ArrayBuffer | null
  size: number
  plan: ConversionPlan
  usedSoftwareFallback: boolean
}

type ProbeRequest = Extract<EngineRequest, { type: 'probe' }>
type ConvertRequest = Extract<EngineRequest, { type: 'convert' }>
type PreviewRequest = Extract<EngineRequest, { type: 'preview' }>
type CapabilitiesRequest = Extract<EngineRequest, { type: 'capabilities' }>

const scope = self as unknown as WorkerScope
const activeTasks = new Map<number, ActiveTask>()
const OUTPUT_VIDEO_CODECS = new Set<string>(['avc', 'hevc', 'vp9', 'av1', 'vp8'])
const OUTPUT_AUDIO_CODECS = new Set<string>(['aac', 'opus', 'vorbis', 'mp3', 'pcm-s16'])

function post(message: EngineResponse, transfer?: Array<Transferable>): void {
  if (transfer && transfer.length > 0) {
    scope.postMessage(message, transfer)
  } else {
    scope.postMessage(message)
  }
}

function createTask(): ActiveTask {
  const task: ActiveTask = {
    cancelled: false,
    cancelPosted: false,
    cancel: () => {
      task.cancelled = true
    },
  }
  return task
}

function createInput(file: Blob): Input {
  return new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return String((error as { name?: unknown }).name ?? '')
  }
  return ''
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  return ''
}

function isHardwareFailure(error: unknown): boolean {
  const name = errorName(error)
  return name === 'EncodingError' || name === 'OperationError'
}

function toEngineError(error: unknown): EngineError {
  if (error instanceof EngineError) {
    return error
  }
  if (error instanceof ConversionCanceledError) {
    return new EngineError('cancelled', 'Cancelled')
  }
  const name = errorName(error)
  const message = errorMessage(error)
  if (name === 'AbortError' || name === 'ConversionCanceledError') {
    return new EngineError('cancelled', 'Cancelled')
  }
  const detail = describeError(error)
  if (
    error instanceof UnsupportedInputFormatError ||
    name === 'UnsupportedInputFormatError' ||
    /unsupported|unrecogni[sz]able format/i.test(message)
  ) {
    return new EngineError(
      'unsupported-input',
      'This doesn’t look like a supported video or audio file. It may also be incomplete or damaged.',
      detail,
    )
  }
  if (
    name === 'QuotaExceededError' ||
    /out of memory|allocation failed|array buffer allocation/i.test(message)
  ) {
    return new EngineError(
      'out-of-memory',
      'The browser ran out of memory. Close other tabs, convert fewer videos at once, or choose a smaller size.',
      detail,
    )
  }
  if (name === 'OperationError') {
    return new EngineError(
      'decode-failed',
      'The browser stopped while processing this video. The file may be damaged, or the browser may not support its codec.',
      detail,
    )
  }
  if (name === 'NotSupportedError') {
    return new EngineError(
      'no-encoder',
      'This browser can’t convert with these settings. Try another format or video codec.',
      detail,
    )
  }
  return new EngineError(
    'encode-failed',
    'Something went wrong while converting this video. Try another format or video codec.',
    detail,
  )
}

async function diagnoseError(file: Blob, error: unknown): Promise<EngineError> {
  const engineError = toEngineError(error)
  if (['cancelled', 'write-failed', 'disk-full'].includes(engineError.code)) {
    return engineError
  }
  try {
    await file.slice(0, 1).arrayBuffer()
  } catch (readError) {
    return new EngineError(
      'read-failed',
      'The original file changed, moved or was deleted after you added it. Remove it and add it again.',
      `read source: ${describeError(readError)}`,
    )
  }
  return engineError
}

async function postTaskError(
  id: number,
  file: Blob,
  task: ActiveTask,
  error: unknown,
): Promise<void> {
  const engineError = await diagnoseError(file, error)
  if (task.cancelPosted) {
    return
  }
  post({ type: 'error', id, ...toFailure(engineError) })
}

function mapDiscardedError(discarded: Array<DiscardedTrack>): EngineError {
  const reasons = new Set(discarded.map((item) => item.reason))
  if (reasons.has('no_encodable_target_codec')) {
    return new EngineError(
      'no-encoder',
      'No compatible encoder is available in this browser for the selected format.',
    )
  }
  if (reasons.has('undecodable_source_codec')) {
    return new EngineError('decode-failed', 'This browser cannot decode the input codec.')
  }
  if (reasons.has('unknown_source_codec')) {
    return new EngineError('unsupported-input', 'The input uses a codec that is not supported.')
  }
  if (reasons.has('cannot_copy')) {
    return new EngineError(
      'encode-failed',
      'A track could not be copied into the selected output format.',
    )
  }
  if (reasons.has('max_track_count_reached') || reasons.has('max_track_count_of_type_reached')) {
    return new EngineError(
      'unsupported-input',
      'The selected output format cannot store all of these tracks.',
    )
  }
  if (reasons.has('unknown_maximum_packet_count')) {
    return new EngineError(
      'encode-failed',
      'The output format could not reserve space for this media.',
    )
  }
  return new EngineError(
    'unsupported-input',
    'The conversion could not use any tracks from this file.',
  )
}

function validateConversion(conversion: Conversion, plan: ConversionPlan): void {
  if (!conversion.isValid) {
    throw mapDiscardedError(conversion.discardedTracks)
  }
  const expectsVideo = plan.videoCodec !== null && !(plan.video && plan.video.discard === true)
  const expectsAudio = plan.audioCodec !== null && !(plan.audio && plan.audio.discard === true)

  if (expectsVideo && !conversion.utilizedTracks.some((track) => track.isVideoTrack())) {
    const discarded = conversion.discardedTracks.filter((item) => item.track.isVideoTrack())
    throw mapDiscardedError(discarded.length > 0 ? discarded : conversion.discardedTracks)
  }
  if (expectsAudio && !conversion.utilizedTracks.some((track) => track.isAudioTrack())) {
    const discarded = conversion.discardedTracks.filter((item) => item.track.isAudioTrack())
    throw mapDiscardedError(discarded.length > 0 ? discarded : conversion.discardedTracks)
  }
}

function makeProgressReporter(
  id: number,
  task: ActiveTask,
): (progress: number, processedSeconds: number) => void {
  let last = 0
  return (progress, processedSeconds) => {
    if (task.cancelled) {
      return
    }
    const now = performance.now()
    const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0))
    if (clamped >= 1 || now - last >= 100) {
      last = now
      post({
        type: 'progress',
        id,
        progress: clamped,
        processedSeconds: Number.isFinite(processedSeconds) ? Math.max(0, processedSeconds) : 0,
      })
    }
  }
}

function asOutputVideoCodec(codec: string | null | undefined): VideoCodec | null {
  if (codec && OUTPUT_VIDEO_CODECS.has(codec)) {
    return codec as VideoCodec
  }
  return null
}

function asOutputAudioCodec(codec: string | null | undefined): AudioCodec | null {
  if (codec && OUTPUT_AUDIO_CODECS.has(codec)) {
    return codec as AudioCodec
  }
  return null
}

function clampTrim(
  durationSec: number,
  at: number,
  seconds: number,
): { start: number; end: number } {
  const safeAt = Number.isFinite(at) ? at : 0
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 1
  if (Number.isFinite(durationSec) && durationSec > 0) {
    let start = Math.max(0, Math.min(safeAt, durationSec))
    let end = Math.min(durationSec, start + safeSeconds)
    if (end <= start) {
      start = Math.max(0, durationSec - Math.min(safeSeconds, durationSec))
      end = durationSec
    }
    if (end <= start) {
      start = 0
      end = durationSec
    }
    return { start, end }
  }
  const start = Math.max(0, safeAt)
  return { start, end: start + safeSeconds }
}

async function runConversion(args: RunConversionArgs): Promise<RunOutcome> {
  let usedFallback = args.startSoftwareFallback ?? false
  let retriedHardware = false
  let activeConversion: Conversion | null = null

  args.task.cancel = () => {
    args.task.cancelled = true
    if (activeConversion) {
      void activeConversion.cancel().catch((error: unknown) => error)
    }
  }

  while (true) {
    if (args.task.cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    const input = createInput(args.file)
    let handle: TargetHandle | null = null
    let conversion: Conversion | null = null
    let wrote = false
    let maxEnd = 0
    let outcome: RunOutcome | null = null
    let failure: unknown = null

    try {
      const plan = buildConversionOptions(args.meta, args.settings, args.caps, {
        container: args.container,
        trim: args.trim,
        videoBitrateBps: args.videoBitrateBps,
        hardwareAcceleration: usedFallback ? 'prefer-software' : undefined,
      })
      if (plan.audioCodec === 'mp3') {
        await ensureMp3Encoder()
      }
      if (args.task.cancelled) {
        throw new EngineError('cancelled', 'Cancelled')
      }

      handle = await makeTarget(args.targetSpec, {
        sourceBytes: args.file.size,
        isCancelled: () => args.task.cancelled,
      })
      handle.target.on('write', ({ end }) => {
        wrote = true
        maxEnd = Math.max(maxEnd, end)
      })
      const fastStart = args.targetSpec.kind === 'stream' ? 'reserve' : 'in-memory'
      const output = new Output({
        format: makeOutputFormat(args.container, fastStart),
        target: handle.target,
      })
      const options: ConversionOptions = { input, output, showWarnings: false }
      if (plan.video) {
        options.video = plan.video
      }
      if (plan.audio) {
        options.audio = plan.audio
      }
      if (plan.tags) {
        options.tags = plan.tags
      }
      if (plan.copy) {
        options.copy = plan.copy
      }
      if (plan.trim) {
        options.trim = plan.trim
      }

      conversion = await Conversion.init(options)
      activeConversion = conversion
      if (args.task.cancelled) {
        throw new EngineError('cancelled', 'Cancelled')
      }
      validateConversion(conversion, plan)
      conversion.onProgress = (progress, processedSeconds) => {
        args.onProgress(progress, processedSeconds)
      }
      await conversion.execute()
      if (args.task.cancelled) {
        throw new EngineError('cancelled', 'Cancelled')
      }
      await handle.commit()
      const buffer = handle.getBuffer()
      if (args.targetSpec.kind === 'buffer' && !buffer) {
        throw new EngineError('encode-failed', 'The conversion produced no output.')
      }
      outcome = {
        bytes: buffer,
        size: buffer ? buffer.byteLength : maxEnd,
        plan,
        usedSoftwareFallback: usedFallback,
      }
    } catch (error) {
      failure = error
    }

    activeConversion = null
    if (outcome) {
      input.dispose()
      if (handle) {
        await handle.close().catch(() => undefined)
      }
      return outcome
    }

    const cancelled = args.task.cancelled || failure instanceof ConversionCanceledError
    const canRetry =
      !cancelled &&
      !retriedHardware &&
      !usedFallback &&
      args.settings.advanced.hardware !== 'prefer-software' &&
      isHardwareFailure(failure) &&
      (args.targetSpec.kind === 'buffer' || !wrote)

    if (canRetry) {
      retriedHardware = true
      usedFallback = true
      if (conversion && (conversion.state === 'idle' || conversion.state === 'executing')) {
        await conversion.cancel().catch(() => undefined)
      }
      input.dispose()
      if (handle) {
        await handle.close().catch(() => undefined)
      }
      continue
    }

    if (conversion && (conversion.state === 'idle' || conversion.state === 'executing')) {
      await conversion.cancel().catch(() => undefined)
    }
    input.dispose()
    if (handle) {
      await handle.close().catch(() => undefined)
    }
    if (cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    throw failure instanceof Error
      ? failure
      : new EngineError('encode-failed', 'Conversion failed.')
  }
}

async function handleProbe(request: ProbeRequest): Promise<void> {
  const input = createInput(request.file)
  try {
    const meta = await probeInput(input, request.file.size, request.name)
    post({ type: 'probe', id: request.id, meta })
  } catch (error) {
    const engineError = await diagnoseError(request.file, error)
    post({ type: 'error', id: request.id, ...toFailure(engineError) })
  } finally {
    input.dispose()
  }
}

async function handleCapabilities(request: CapabilitiesRequest): Promise<void> {
  try {
    const matrix = await detectCapabilities()
    post({ type: 'capabilities', id: request.id, matrix })
  } catch (error) {
    const engineError = toEngineError(error)
    post({ type: 'error', id: request.id, ...toFailure(engineError) })
  }
}

async function handleConvert(request: ConvertRequest): Promise<void> {
  const task = createTask()
  activeTasks.set(request.id, task)
  try {
    const caps = await detectCapabilities()
    const probeIn = createInput(request.file)
    let meta: VideoMeta
    try {
      meta = await probeInput(probeIn, request.file.size, request.name)
    } finally {
      probeIn.dispose()
    }
    if (task.cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    const container = resolveOutputContainer(request.settings.format, meta.container)
    const onProgress = makeProgressReporter(request.id, task)

    if (container === 'gif') {
      const gifInput = createInput(request.file)
      let gif
      try {
        gif = await encodeGif(gifInput, request.settings, meta, {
          onProgress,
          isCancelled: () => task.cancelled,
        })
      } finally {
        gifInput.dispose()
      }
      if (task.cancelled) {
        throw new EngineError('cancelled', 'Cancelled')
      }
      const resultBase = {
        container: 'gif' as const,
        width: gif.width,
        height: gif.height,
        durationSec: meta.durationSec > 0 ? meta.durationSec : gif.durationSec,
        remuxed: false,
        keptOriginal: false,
      }
      if (request.target.kind === 'stream') {
        const { handle } = request.target
        await savingOutput('copy to output', () =>
          writeFile(handle, gif.bytes, () => task.cancelled),
        )
        post({
          type: 'done',
          id: request.id,
          result: { ...resultBase, size: gif.bytes.byteLength },
        })
      } else {
        post(
          {
            type: 'done',
            id: request.id,
            result: { ...resultBase, bytes: gif.bytes, size: gif.bytes.byteLength },
          },
          [gif.bytes],
        )
      }
      return
    }

    let outcome = await runConversion({
      id: request.id,
      file: request.file,
      settings: request.settings,
      meta,
      caps,
      container,
      targetSpec: request.target,
      task,
      onProgress,
    })
    if (task.cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }

    let targetMissBytes: number | undefined
    if (
      request.settings.rate.mode === 'size' &&
      request.target.kind === 'buffer' &&
      outcome.plan.targetBytes !== null &&
      outcome.plan.targetBytes > 0 &&
      outcome.plan.videoCodec !== null &&
      outcome.plan.videoBitrateBps !== null
    ) {
      const targetBytes = outcome.plan.targetBytes
      if (Math.abs(outcome.size - targetBytes) / targetBytes > 0.08) {
        const corrected = Math.max(
          100_000,
          Math.round(outcome.plan.videoBitrateBps * (targetBytes / outcome.size) * 0.96),
        )
        outcome = await runConversion({
          id: request.id,
          file: request.file,
          settings: request.settings,
          meta,
          caps,
          container,
          targetSpec: request.target,
          task,
          onProgress,
          videoBitrateBps: corrected,
          startSoftwareFallback: outcome.usedSoftwareFallback,
        })
        if (task.cancelled) {
          throw new EngineError('cancelled', 'Cancelled')
        }
        const diff = outcome.size - targetBytes
        if (Math.abs(diff) / targetBytes > 0.08) {
          targetMissBytes = diff
        }
      }
    }

    if (
      request.settings.format === 'original' &&
      request.settings.output.skipIfLarger &&
      request.target.kind === 'buffer' &&
      outcome.size >= request.file.size
    ) {
      const original = await request.file.arrayBuffer()
      const sourceVideoCodec = asOutputVideoCodec(meta.video?.codec)
      const sourceAudioCodec = asOutputAudioCodec(meta.audio?.codec)
      if (outcome.plan.targetBytes !== null && outcome.plan.targetBytes > 0) {
        const diff = original.byteLength - outcome.plan.targetBytes
        if (Math.abs(diff) / outcome.plan.targetBytes > 0.08) {
          targetMissBytes = diff
        }
      }
      const response: EngineResponse = {
        type: 'done',
        id: request.id,
        result: {
          bytes: original,
          size: original.byteLength,
          container: outcome.plan.container,
          videoCodec: sourceVideoCodec ?? outcome.plan.videoCodec ?? undefined,
          audioCodec: sourceAudioCodec ?? outcome.plan.audioCodec ?? undefined,
          width: meta.video?.width ?? outcome.plan.width,
          height: meta.video?.height ?? outcome.plan.height,
          durationSec: meta.durationSec,
          remuxed: outcome.plan.remuxed,
          keptOriginal: true,
          targetMissBytes,
        },
      }
      post(response, [original])
      return
    }

    const result = {
      size: outcome.size,
      container: outcome.plan.container,
      videoCodec: outcome.plan.videoCodec ?? undefined,
      audioCodec: outcome.plan.audioCodec ?? undefined,
      width: outcome.plan.width,
      height: outcome.plan.height,
      durationSec: meta.durationSec,
      remuxed: outcome.plan.remuxed,
      keptOriginal: false,
      targetMissBytes,
      usedSoftwareFallback: outcome.usedSoftwareFallback ? true : undefined,
    }
    if (outcome.bytes) {
      const response: EngineResponse = {
        type: 'done',
        id: request.id,
        result: { ...result, bytes: outcome.bytes },
      }
      post(response, [outcome.bytes])
    } else {
      post({ type: 'done', id: request.id, result })
    }
  } catch (error) {
    await postTaskError(request.id, request.file, task, error)
  } finally {
    activeTasks.delete(request.id)
  }
}

async function handlePreview(request: PreviewRequest): Promise<void> {
  const task = createTask()
  activeTasks.set(request.id, task)
  const started = performance.now()
  try {
    const caps = await detectCapabilities()
    const probeIn = createInput(request.file)
    let meta: VideoMeta
    try {
      meta = await probeInput(probeIn, request.file.size, request.name)
    } finally {
      probeIn.dispose()
    }
    if (task.cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    const container = resolveOutputContainer(request.settings.format, meta.container)
    const onProgress = makeProgressReporter(request.id, task)
    const { start, end } = clampTrim(meta.durationSec, request.at, request.seconds)
    const sampleDurationSec = Math.max(0, end - start)

    if (container === 'gif') {
      const gifInput = createInput(request.file)
      let gif
      try {
        gif = await encodeGif(gifInput, request.settings, meta, {
          trim: { start, end },
          onProgress,
          isCancelled: () => task.cancelled,
        })
      } finally {
        gifInput.dispose()
      }
      if (task.cancelled) {
        throw new EngineError('cancelled', 'Cancelled')
      }
      const actual = gif.durationSec > 0 ? gif.durationSec : sampleDurationSec
      const estimatedTotalBytes =
        meta.durationSec > 0 && actual > 0
          ? Math.round((gif.bytes.byteLength / actual) * meta.durationSec)
          : gif.bytes.byteLength
      const result: PreviewResult = {
        bytes: gif.bytes,
        mime: FORMAT_BY_ID.gif.mime,
        container: 'gif',
        width: gif.width,
        height: gif.height,
        sampleDurationSec: actual,
        estimatedTotalBytes,
        remuxed: false,
        ms: Math.round(performance.now() - started),
      }
      post({ type: 'preview', id: request.id, result }, [gif.bytes])
      return
    }

    const outcome = await runConversion({
      id: request.id,
      file: request.file,
      settings: request.settings,
      meta,
      caps,
      container,
      targetSpec: { kind: 'buffer' },
      trim: { start, end },
      task,
      onProgress,
    })
    if (task.cancelled) {
      throw new EngineError('cancelled', 'Cancelled')
    }
    const bytes = outcome.bytes ?? new ArrayBuffer(0)
    const actual = sampleDurationSec > 0 ? sampleDurationSec : end - start
    const estimatedTotalBytes =
      meta.durationSec > 0 && actual > 0
        ? Math.round((bytes.byteLength / actual) * meta.durationSec)
        : bytes.byteLength
    const result: PreviewResult = {
      bytes,
      mime: FORMAT_BY_ID[container].mime,
      container,
      videoCodec: outcome.plan.videoCodec ?? undefined,
      audioCodec: outcome.plan.audioCodec ?? undefined,
      width: outcome.plan.width,
      height: outcome.plan.height,
      sampleDurationSec: actual,
      estimatedTotalBytes,
      remuxed: outcome.plan.remuxed,
      ms: Math.round(performance.now() - started),
    }
    post({ type: 'preview', id: request.id, result }, [bytes])
  } catch (error) {
    await postTaskError(request.id, request.file, task, error)
  } finally {
    activeTasks.delete(request.id)
  }
}

function handleCancel(id: number): void {
  const task = activeTasks.get(id)
  if (task) {
    task.cancelled = true
    task.cancelPosted = true
    task.cancel()
  }
  post({ type: 'error', id, code: 'cancelled', message: 'Cancelled' })
}

scope.addEventListener('message', (event) => {
  const request = event.data
  switch (request.type) {
    case 'probe':
      void handleProbe(request)
      break
    case 'convert':
      void handleConvert(request)
      break
    case 'preview':
      void handlePreview(request)
      break
    case 'capabilities':
      void handleCapabilities(request)
      break
    case 'cancel':
      handleCancel(request.id)
      break
  }
})
