import type { PreviewResult } from '../../engine/protocol'
import { EngineError, VideoRunner } from '../../engine/runner'
import type { Settings } from '../../shared/lib/settings'

/** Debounce for continuous (slider/typing) setting changes; discrete clicks sample immediately. */
export const CONTINUOUS_DEBOUNCE_MS = 450

const DEFAULT_SAMPLE_SECONDS = 3
const MAX_CACHE_ENTRIES = 6

/** Serialises every setting that affects the sample encode (everything but output, jobs and rename). */
export function previewSettingsKey(settings: Settings): string {
  const { output: _output, jobs: _jobs, rename: _rename, ...visual } = settings
  return JSON.stringify(visual)
}

export interface SampleRequest {
  itemId: number
  file: File
  name: string
  /** Playhead position in seconds where the sample starts. */
  at: number
  /** Clip length in seconds. Defaults to 3. */
  seconds?: number
  settings: Settings
}

interface PendingSample {
  resolve: (result: PreviewResult | null) => void
}

function sampleKey(req: SampleRequest): string {
  const atBucket = Math.floor(Math.max(0, req.at))
  return `${req.itemId}:${req.file.size}:${req.file.lastModified}:${atBucket}:${previewSettingsKey(req.settings)}`
}

/**
 * A dedicated runner for sample encodes so previews never wait behind a batch.
 * Only the newest request matters: a superseded request resolves to null, and
 * identical requests are served from a small LRU cache.
 */
export class PreviewRunner {
  private runner: VideoRunner
  private readonly ownsRunner: boolean
  private readonly cache = new Map<string, PreviewResult>()
  private current: PendingSample | null = null
  private disposed = false

  constructor(runner?: VideoRunner) {
    this.ownsRunner = !runner
    this.runner = runner ?? new VideoRunner(1)
  }

  /** Encode a short clip from `at` with the current settings, or return null when superseded. */
  sample(req: SampleRequest): Promise<PreviewResult | null> {
    if (this.disposed && this.ownsRunner) {
      this.disposed = false
      this.runner = new VideoRunner(1)
    }
    const seconds = req.seconds ?? DEFAULT_SAMPLE_SECONDS
    const key = sampleKey(req)
    const cached = this.cache.get(key)
    this.cancel()
    if (cached) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return Promise.resolve(cached)
    }
    return new Promise<PreviewResult | null>((resolve, reject) => {
      const pending: PendingSample = { resolve }
      this.current = pending
      this.runner
        .preview(req.file, req.name, req.settings, Math.max(0, req.at), seconds)
        .then((result) => {
          if (this.current !== pending) {
            resolve(null)
            return
          }
          this.current = null
          this.cache.set(key, result)
          if (this.cache.size > MAX_CACHE_ENTRIES) {
            const oldest = this.cache.keys().next().value
            if (oldest !== undefined) {
              this.cache.delete(oldest)
            }
          }
          resolve(result)
        })
        .catch((error: unknown) => {
          if (this.current !== pending) {
            resolve(null)
            return
          }
          this.current = null
          if (error instanceof EngineError && error.code === 'cancelled') {
            resolve(null)
            return
          }
          reject(error)
        })
    })
  }

  /** Cancel the in-flight sample and resolve it as superseded. */
  cancel() {
    const pending = this.current
    if (!pending) {
      return
    }
    this.current = null
    this.runner.cancelAll()
    pending.resolve(null)
  }

  dispose() {
    this.cancel()
    this.cache.clear()
    if (this.ownsRunner) {
      this.runner.dispose()
      this.disposed = true
    }
  }
}
