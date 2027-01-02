import { computeResizeDimensions, isRemuxLikely } from '../../engine/plan'
import type { VideoMeta } from '../../engine/protocol'
import { isAudioOutput, resolveOutputContainer } from '../../shared/lib/formats'
import type { Settings } from '../../shared/lib/settings'
import type { Item } from './store'

const WARMUP_MS = 5000
const RECENT_MS = 30_000
const MIN_RECENT_MS = 10_000
const PADDING = 1.3
const EASE_MS = 10_000
const RISE_RATIO = 1.25
const RISE_MIN_MS = 5000

const REMUX_COST = 0.02
const AUDIO_COST = 0.05
const DECODE_SHARE = 0.5

function conversionCost(meta: VideoMeta, settings: Settings): number {
  const seconds = Math.max(1, meta.durationSec)
  const container = resolveOutputContainer(settings.format, meta.container)
  if (!meta.video || isAudioOutput(container)) {
    return seconds * AUDIO_COST
  }
  if (isRemuxLikely(meta, settings)) {
    return seconds * REMUX_COST
  }
  const { width, height } = meta.video
  const gif = container === 'gif'
  const output = computeResizeDimensions(
    width,
    height,
    gif
      ? { ...settings.resize, mode: 'longEdge', longEdge: settings.gif.longEdge }
      : settings.resize,
  )
  const sourceFps = meta.video.fps > 0 ? meta.video.fps : 30
  const targetFps = gif ? settings.gif.fps : settings.frameRate
  const outputFps = targetFps === 'keep' ? sourceFps : Math.min(sourceFps, targetFps)
  const decoded = width * height * sourceFps * DECODE_SHARE
  const encoded = output.width * output.height * outputFps
  return (seconds * (decoded + encoded)) / (1920 * 1080 * 30)
}

function itemCosts(items: Array<Item>, settings: Settings): Map<number, number> | null {
  const costs = new Map<number, number>()
  let knownCost = 0
  let knownBytes = 0
  for (const item of items) {
    if (item.meta) {
      const cost = conversionCost(item.meta, settings)
      costs.set(item.id, cost)
      knownCost += cost
      knownBytes += item.file.size
    }
  }
  if (knownCost <= 0 || knownBytes <= 0) {
    return null
  }
  for (const item of items) {
    if (!item.meta) {
      costs.set(item.id, (item.file.size * knownCost) / knownBytes)
    }
  }
  return costs
}

/** What one run needs to know to estimate its time left. */
export interface EstimateRun {
  startedAt: number
  settings: Settings
  jobs: number
}

/**
 * Creates a time-left estimator for a single run. It leans late on purpose, and the value it
 * returns counts down steadily instead of following every change in encoding speed.
 *
 * `sample` takes the current `performance.now()` and returns milliseconds left, `0` when only
 * saving remains, or `null` while there is too little progress to tell.
 */
export function createTimeLeftEstimator({ startedAt, settings, jobs }: EstimateRun) {
  const seen = new Map<number, { progress: number; pass: number }>()
  const history: Array<{ at: number; work: number }> = []
  const plannedPasses =
    settings.rate.mode === 'size' && settings.output.destination !== 'folder' ? 2 : 1
  let work = 0
  let shown: number | null = null
  let shownAt = startedAt

  return {
    sample(now: number, items: Array<Item>): number | null {
      const batch = items.filter((item) => item.status !== 'idle')
      const costs = itemCosts(batch, settings)
      if (!costs) {
        return null
      }

      let remaining = 0
      let longest = 0
      for (const item of batch) {
        const cost = costs.get(item.id) ?? 0
        const progress = item.progress ?? 0
        const previous = seen.get(item.id) ?? { progress: 0, pass: 0 }
        const restarted = progress < previous.progress
        const pass = previous.pass + (restarted ? 1 : 0)
        if (item.status !== 'skipped') {
          work += (restarted ? progress : progress - previous.progress) * cost
        }
        seen.set(item.id, { progress, pass })

        if (item.status === 'queued' || item.status === 'processing') {
          const passesAfter = Math.max(0, plannedPasses - 1 - pass)
          const left = (passesAfter + 1 - progress) * cost
          remaining += left
          longest = Math.max(longest, left)
        }
      }

      history.push({ at: now, work })
      while (history.length > 1 && now - history[1].at >= RECENT_MS) {
        history.shift()
      }

      const elapsed = now - startedAt
      if (elapsed < WARMUP_MS || work <= 0) {
        return null
      }
      if (remaining <= 0) {
        return 0
      }

      const overall = work / elapsed
      const span = now - history[0].at
      const recent = span >= MIN_RECENT_MS ? (work - history[0].work) / span : overall
      const rate = Math.min(overall, Math.max(recent, overall / 2))
      const lanes = Math.max(1, Math.min(jobs, batch.length))
      const target = (Math.max(remaining, longest * lanes) / rate) * PADDING

      if (shown === null) {
        shown = target
      } else {
        const step = now - shownAt
        shown = Math.max(0, shown - step)
        if (target < shown || target > shown * RISE_RATIO + RISE_MIN_MS) {
          shown += (target - shown) * (1 - Math.exp(-step / EASE_MS))
        }
      }
      shownAt = now
      return Math.max(1, shown)
    },
  }
}

/** Words a `sample` result coarsely, rounding up so small changes don't show. */
export function formatTimeLeft(ms: number | null): string {
  if (ms === null) {
    return 'Estimating time left…'
  }
  if (ms === 0) {
    return 'Finishing up…'
  }
  if (ms < 60_000) {
    return 'Less than a minute left'
  }
  if (ms < 3_600_000) {
    return `About ${Math.ceil(ms / 60_000)} min left`
  }
  const minutes = Math.ceil(ms / 300_000) * 5
  const rest = minutes % 60
  return `About ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''} left`
}
