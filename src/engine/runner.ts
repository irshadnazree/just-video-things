import type { Settings } from '../shared/lib/settings'
import { EngineError } from './plan'
import type {
  CapabilityMatrix,
  ConvertResult,
  EngineRequest,
  EngineResponse,
  PreviewResult,
  TargetSpec,
  VideoMeta,
} from './protocol'

export { EngineError }

export interface VideoRunnerOptions {
  jobs?: number
  onLimitChange?: (jobs: number) => void
}

export interface ConvertOptions {
  onProgress?: (progress: number, processedSeconds: number) => void
  signal?: AbortSignal
}

export interface ConvertRequestOptions extends ConvertOptions {
  file: Blob
  name: string
  settings: Settings
  target: TargetSpec
}

export interface PreviewRequestOptions {
  file: Blob
  name: string
  settings: Settings
  at: number
  seconds: number
  signal?: AbortSignal
}

interface Slot {
  index: number
  worker: Worker | null
  current: Job | null
  retiring: boolean
}

interface Job {
  id: number
  request: EngineRequest
  transfer: Array<Transferable>
  retried: boolean
  settled: boolean
  slot: Slot | null
  onProgress?: (progress: number, processedSeconds: number) => void
  cleanup: (() => void) | null
  resolve: (value: unknown) => void
  reject: (reason: EngineError) => void
}

const MAX_LANES = 3

function clampLanes(jobs: number | undefined): number {
  const requested =
    typeof jobs === 'number' && Number.isFinite(jobs) && jobs > 0
      ? Math.floor(jobs)
      : autoJobCount()
  return Math.max(1, Math.min(MAX_LANES, requested))
}

/**
 * Returns the automatic worker lane count. Browsers currently default to one
 * lane so memory stays predictable.
 */
export function autoJobCount(): number {
  return 1
}

/**
 * Manages a small pool of long-lived video engine workers with a FIFO queue,
 * cancellation and crash recovery.
 */
export class VideoRunner {
  private readonly slots: Array<Slot>
  private readonly queue: Array<Job> = []
  private readonly onLimitChange?: (jobs: number) => void
  private activeLimit: number
  private nextId = 1
  private disposed = false
  private capabilitiesPromise: Promise<CapabilityMatrix> | null = null

  constructor(options: VideoRunnerOptions | number = {}) {
    const opts = typeof options === 'number' ? { jobs: options } : options
    this.activeLimit = clampLanes(opts.jobs)
    this.onLimitChange = opts.onLimitChange
    this.slots = Array.from({ length: MAX_LANES }, (_, index) => ({
      index,
      worker: null,
      current: null,
      retiring: false,
    }))
  }

  /**
   * The maximum number of lanes currently allowed to run jobs.
   */
  get limit(): number {
    return this.activeLimit
  }

  /**
   * Changes how many worker lanes may run concurrently, clamped to 1-3.
   */
  setJobs(jobs: number): void {
    const next = clampLanes(jobs)
    this.activeLimit = next
    for (const slot of this.slots) {
      if (slot.index >= next) {
        if (slot.current) {
          slot.retiring = true
        } else {
          slot.retiring = false
          this.terminateSlot(slot)
        }
      } else {
        slot.retiring = false
      }
    }
    this.dispatch()
  }

  /**
   * Queries the browser's encoder capabilities, cached across calls.
   */
  capabilities(): Promise<CapabilityMatrix> {
    if (!this.capabilitiesPromise) {
      const id = this.nextId++
      this.capabilitiesPromise = this.enqueue<CapabilityMatrix>({ type: 'capabilities', id }).catch(
        (error: unknown) => {
          this.capabilitiesPromise = null
          throw error
        },
      )
    }
    return this.capabilitiesPromise
  }

  /**
   * Probes a media file's metadata.
   */
  probe(file: Blob, name: string, signal?: AbortSignal): Promise<VideoMeta> {
    const id = this.nextId++
    return this.enqueue<VideoMeta>({ type: 'probe', id, file, name }, { signal })
  }

  /**
   * Converts a media file using the given settings and output target.
   */
  convert(options: ConvertRequestOptions): Promise<ConvertResult>
  convert(
    file: Blob,
    name: string,
    settings: Settings,
    target: TargetSpec,
    opts?: ConvertOptions,
  ): Promise<ConvertResult>
  convert(
    fileOrOptions: Blob | ConvertRequestOptions,
    name?: string,
    settings?: Settings,
    target?: TargetSpec,
    opts: ConvertOptions = {},
  ): Promise<ConvertResult> {
    let file: Blob
    let fileName: string
    let conversionSettings: Settings
    let conversionTarget: TargetSpec
    let options: ConvertOptions
    if ('file' in fileOrOptions) {
      file = fileOrOptions.file
      fileName = fileOrOptions.name
      conversionSettings = fileOrOptions.settings
      conversionTarget = fileOrOptions.target
      options = { onProgress: fileOrOptions.onProgress, signal: fileOrOptions.signal }
    } else {
      if (!name || !settings || !target) {
        return Promise.reject(new EngineError('encode-failed', 'Invalid convert arguments.'))
      }
      file = fileOrOptions
      fileName = name
      conversionSettings = settings
      conversionTarget = target
      options = opts
    }
    const id = this.nextId++
    const transfer: Array<Transferable> =
      conversionTarget.kind === 'stream' ? [conversionTarget.stream] : []
    return this.enqueue<ConvertResult>(
      {
        type: 'convert',
        id,
        file,
        name: fileName,
        settings: conversionSettings,
        target: conversionTarget,
      },
      { transfer, onProgress: options.onProgress, signal: options.signal },
    )
  }

  /**
   * Produces a short preview clip at the requested timestamp.
   */
  preview(options: PreviewRequestOptions): Promise<PreviewResult>
  preview(
    file: Blob,
    name: string,
    settings: Settings,
    at: number,
    seconds: number,
    signal?: AbortSignal,
  ): Promise<PreviewResult>
  preview(
    fileOrOptions: Blob | PreviewRequestOptions,
    name?: string,
    settings?: Settings,
    at?: number,
    seconds?: number,
    signal?: AbortSignal,
  ): Promise<PreviewResult> {
    let file: Blob
    let fileName: string
    let previewSettings: Settings
    let previewAt: number
    let previewSeconds: number
    let previewSignal: AbortSignal | undefined
    if ('file' in fileOrOptions) {
      file = fileOrOptions.file
      fileName = fileOrOptions.name
      previewSettings = fileOrOptions.settings
      previewAt = fileOrOptions.at
      previewSeconds = fileOrOptions.seconds
      previewSignal = fileOrOptions.signal
    } else {
      if (!name || !settings || at === undefined || seconds === undefined) {
        return Promise.reject(new EngineError('encode-failed', 'Invalid preview arguments.'))
      }
      file = fileOrOptions
      fileName = name
      previewSettings = settings
      previewAt = at
      previewSeconds = seconds
      previewSignal = signal
    }
    const id = this.nextId++
    return this.enqueue<PreviewResult>(
      {
        type: 'preview',
        id,
        file,
        name: fileName,
        settings: previewSettings,
        at: previewAt,
        seconds: previewSeconds,
      },
      { signal: previewSignal },
    )
  }

  /**
   * Cancels every active and queued job while keeping the runner usable.
   */
  cancelAll(): void {
    const cancelled = new EngineError('cancelled', 'Cancelled')
    const queued = this.queue.splice(0)
    for (const job of queued) {
      this.failJob(job, cancelled)
    }
    for (const slot of this.slots) {
      const job = slot.current
      if (!job || job.settled) {
        continue
      }
      job.settled = true
      job.cleanup?.()
      job.cleanup = null
      job.reject(cancelled)
      if (slot.worker) {
        slot.worker.postMessage({ type: 'cancel', id: job.id } satisfies EngineRequest)
      }
    }
  }

  /**
   * Terminates all workers and rejects pending work. The runner is unusable
   * afterwards.
   */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.capabilitiesPromise = null
    const error = new EngineError('cancelled', 'The video engine has been disposed.')
    const queued = this.queue.splice(0)
    for (const job of queued) {
      this.failJob(job, error)
    }
    for (const slot of this.slots) {
      if (slot.current) {
        this.failJob(slot.current, error)
        slot.current = null
      }
      this.terminateSlot(slot)
    }
  }

  private enqueue<T>(
    request: EngineRequest,
    opts: {
      transfer?: Array<Transferable>
      onProgress?: (progress: number, processedSeconds: number) => void
      signal?: AbortSignal
    } = {},
  ): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new EngineError('cancelled', 'The video engine has been disposed.'))
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new EngineError('cancelled', 'Cancelled'))
    }
    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        id: request.id,
        request,
        transfer: opts.transfer ?? [],
        retried: false,
        settled: false,
        slot: null,
        onProgress: opts.onProgress,
        cleanup: null,
        resolve: resolve as (value: unknown) => void,
        reject,
      }
      const signal = opts.signal
      if (signal) {
        const onAbort = () => {
          this.cancelJob(job)
        }
        signal.addEventListener('abort', onAbort, { once: true })
        job.cleanup = () => {
          signal.removeEventListener('abort', onAbort)
        }
      }
      this.queue.push(job)
      this.dispatch()
    })
  }

  private failJob(job: Job, error: EngineError): void {
    if (job.settled) {
      return
    }
    job.settled = true
    job.cleanup?.()
    job.cleanup = null
    job.reject(error)
  }

  private cancelJob(job: Job): void {
    if (job.settled) {
      return
    }
    const queuedIndex = this.queue.indexOf(job)
    if (queuedIndex >= 0) {
      this.queue.splice(queuedIndex, 1)
      this.failJob(job, new EngineError('cancelled', 'Cancelled'))
      return
    }
    const slot = job.slot
    job.settled = true
    job.cleanup?.()
    job.cleanup = null
    job.reject(new EngineError('cancelled', 'Cancelled'))
    if (slot && slot.current === job && slot.worker) {
      slot.worker.postMessage({ type: 'cancel', id: job.id } satisfies EngineRequest)
    }
  }

  private createWorker(slot: Slot): Worker {
    const worker = new Worker(new URL('./convert.worker.ts', import.meta.url), {
      type: 'module',
      name: `video-engine-${slot.index + 1}`,
    })
    worker.onmessage = (event: MessageEvent<EngineResponse>) => {
      if (slot.worker === worker) {
        this.handleMessage(slot, event.data)
      }
    }
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault()
      if (slot.worker === worker) {
        this.handleWorkerFailure(slot, 'error')
      }
    }
    worker.onmessageerror = () => {
      if (slot.worker === worker) {
        this.handleWorkerFailure(slot, 'message')
      }
    }
    return worker
  }

  private terminateSlot(slot: Slot): void {
    const worker = slot.worker
    slot.worker = null
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
    }
  }

  private dispatch(): void {
    if (this.disposed) {
      return
    }
    while (this.queue.length > 0) {
      let targetSlot: Slot | null = null
      for (const slot of this.slots) {
        if (slot.index >= this.activeLimit || slot.retiring || slot.current) {
          continue
        }
        targetSlot = slot
        break
      }
      if (!targetSlot) {
        return
      }
      const job = this.queue.shift()
      if (!job) {
        return
      }
      if (!targetSlot.worker) {
        try {
          targetSlot.worker = this.createWorker(targetSlot)
        } catch (error) {
          this.failJob(
            job,
            new EngineError(
              'encode-failed',
              error instanceof Error ? error.message : 'Could not start the video worker.',
            ),
          )
          continue
        }
      }
      targetSlot.current = job
      job.slot = targetSlot
      try {
        targetSlot.worker.postMessage(job.request, job.transfer)
        job.transfer = []
      } catch (error) {
        targetSlot.current = null
        job.slot = null
        this.terminateSlot(targetSlot)
        this.failJob(
          job,
          new EngineError(
            'encode-failed',
            error instanceof Error ? error.message : 'Could not send the job to the video worker.',
          ),
        )
      }
    }
  }

  private completeSlotJob(
    slot: Slot,
    job: Job,
    outcome: { ok: true; value: unknown } | { ok: false; error: EngineError },
  ): void {
    if (slot.current === job) {
      slot.current = null
    }
    job.slot = null
    if (!job.settled) {
      job.settled = true
      job.cleanup?.()
      job.cleanup = null
      if (outcome.ok) {
        job.resolve(outcome.value)
      } else {
        job.reject(outcome.error)
      }
    }
    if (slot.retiring) {
      this.terminateSlot(slot)
    }
    this.dispatch()
  }

  private handleMessage(slot: Slot, response: EngineResponse): void {
    const job = slot.current
    if (!job || response.id !== job.id) {
      return
    }
    if (response.type === 'progress') {
      if (!job.settled) {
        job.onProgress?.(response.progress, response.processedSeconds)
      }
      return
    }
    if (job.settled) {
      this.completeSlotJob(slot, job, { ok: true, value: undefined })
      return
    }
    switch (response.type) {
      case 'probe':
        this.completeSlotJob(slot, job, { ok: true, value: response.meta })
        return
      case 'done':
        this.completeSlotJob(slot, job, { ok: true, value: response.result })
        return
      case 'preview':
        this.completeSlotJob(slot, job, { ok: true, value: response.result })
        return
      case 'capabilities':
        this.completeSlotJob(slot, job, { ok: true, value: response.matrix })
        return
      case 'error':
        this.completeSlotJob(slot, job, {
          ok: false,
          error: new EngineError(response.code, response.message),
        })
        return
    }
  }

  private isJobRetryable(job: Job): boolean {
    if (job.request.type !== 'convert') {
      return true
    }
    return job.request.target.kind === 'buffer'
  }

  private handleWorkerFailure(slot: Slot, kind: 'error' | 'message'): void {
    const job = slot.current
    slot.current = null
    if (job) {
      job.slot = null
    }
    this.terminateSlot(slot)
    this.activeLimit = 1
    this.onLimitChange?.(1)
    slot.retiring = slot.index !== 0
    for (const other of this.slots) {
      if (other === slot || other.index === 0) {
        continue
      }
      other.retiring = true
      if (!other.current) {
        this.terminateSlot(other)
      }
    }
    const primary = this.slots[0]
    if (primary) {
      primary.retiring = false
      if (!primary.worker) {
        primary.worker = this.createWorker(primary)
      }
    }
    if (job && !job.settled) {
      if (!job.retried && this.isJobRetryable(job)) {
        job.retried = true
        this.queue.unshift(job)
      } else {
        const error =
          kind === 'message'
            ? new EngineError('encode-failed', 'The conversion worker sent an unreadable message.')
            : new EngineError(
                'out-of-memory',
                'The browser ran out of memory while converting this file.',
              )
        this.failJob(job, error)
      }
    }
    this.dispatch()
  }
}
