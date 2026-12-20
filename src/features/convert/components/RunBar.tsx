import { Button, Glass, Progress } from '@irshadnazree/just-things-ui'
import { useEffect, useMemo, useState } from 'react'

import { estimateOutputBytes, isRemuxLikely } from '../../../engine/plan'
import type { VideoMeta } from '../../../engine/protocol'
import { formatBytes, formatDuration, formatTimecode } from '../../../shared/lib/format-bytes'
import {
  FORMAT_BY_ID,
  VIDEO_CODEC_LABELS,
  isAudioOutput,
  resolveOutputContainer,
} from '../../../shared/lib/formats'
import type { Settings } from '../../../shared/lib/settings'
import { useFreshStats, useStore } from '../store'
import { DestinationPicker } from './SettingsPanel'

function useNow(active: boolean) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!active) {
      return
    }
    const t = setInterval(() => setNow(performance.now()), 500)
    return () => clearInterval(t)
  }, [active])
  return now
}

function outputMemoryLimit(): number {
  const base = 1.5 * 1024 ** 3
  const memory =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined
  return typeof memory === 'number' ? Math.min(base, memory * 1024 ** 3 * 0.4) : base
}

function settingsSummary(s: Settings, count: number, meta?: VideoMeta): string {
  const parts: Array<string> = []
  const f = s.format
  if (isAudioOutput(f)) {
    const audioParts = [`Extract ${FORMAT_BY_ID[f].label}`]
    if (f !== 'wav') {
      audioParts.push(`${s.audio.bitrateKbps} kbps`)
    }
    return audioParts.join(' · ')
  }
  if (f === 'gif') {
    parts.push('GIF', `${s.gif.fps} fps`, `${s.gif.longEdge} px`)
  } else if (meta && isRemuxLikely(meta, s)) {
    const target = f === 'original' ? resolveOutputContainer('original', meta.container) : f
    parts.push(`Remux to ${FORMAT_BY_ID[target].label}`)
  } else {
    if (f === 'original') {
      parts.push('Same format')
    } else {
      parts.push(FORMAT_BY_ID[f].label)
      if (s.videoCodec !== 'auto') {
        parts.push(VIDEO_CODEC_LABELS[s.videoCodec])
      }
    }
    if (s.rate.mode === 'quality') {
      parts.push(s.rate.keepOriginalQuality ? 'original quality' : `quality ${s.rate.quality}`)
    } else if (s.rate.mode === 'bitrate') {
      parts.push(`${s.rate.bitrateKbps} kbps`)
    } else {
      parts.push(`target ${s.rate.targetMB} MB`)
    }
    const r = s.resize
    if (r.mode === 'longEdge') {
      parts.push(`${r.longEdge}p`)
    } else if (r.mode === 'maxWidth') {
      parts.push(`≤ ${r.width}px wide`)
    } else if (r.mode === 'maxHeight') {
      parts.push(`≤ ${r.height}px tall`)
    } else if (r.mode === 'fit') {
      parts.push(`${r.width}×${r.height}`)
    } else if (r.mode === 'percent') {
      parts.push(`${r.percent}%`)
    }
    if (s.frameRate !== 'keep') {
      parts.push(`${s.frameRate} fps`)
    }
  }
  const dest = s.output.destination
  parts.push(
    dest === 'folder' ? 'to a folder' : dest === 'zip' && count > 1 ? 'as ZIP' : 'as downloads',
  )
  return parts.join(' · ')
}

/** Bottom action bar: summary, destination, large-batch warning, run progress and cancel. */
export function RunBar() {
  const items = useStore((s) => s.items)
  const count = items.length
  const selectedId = useStore((s) => s.selectedId)
  const running = useStore((s) => s.running)
  const stats = useStore((s) => s.stats)
  const notice = useStore((s) => s.notice)
  const settings = useStore((s) => s.settings)
  const caps = useStore((s) => s.caps)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const start = useStore((s) => s.start)
  const cancel = useStore((s) => s.cancel)
  const fresh = useFreshStats()
  const now = useNow(running)

  const sample = items.find((i) => i.id === selectedId) ?? items[0]

  const totalEstimate = useMemo(
    () =>
      items.reduce((sum, item) => {
        const estimate = item.meta ? estimateOutputBytes(item.meta, settings, caps) : null
        return sum + (estimate ?? item.file.size)
      }, 0),
    [items, settings, caps],
  )
  const largeOutput =
    count > 0 && settings.output.destination !== 'folder' && totalEstimate > outputMemoryLimit()

  const total = stats?.total ?? 0
  const finished = stats ? stats.done + stats.failed : 0
  const processedSec = stats?.processedSec ?? 0
  const durationTotalSec = stats?.durationTotalSec ?? 0

  let progress: number | null = null
  if (stats && (processedSec > 0 || finished > 0)) {
    if (durationTotalSec > 0) {
      progress = Math.min(1, Math.max(0, processedSec / durationTotalSec))
    } else if (total > 0) {
      progress = Math.min(1, finished / total)
    }
  }

  const elapsed = stats ? (stats.finishedAt ?? now) - stats.startedAt : 0
  const elapsedSec = elapsed / 1000
  let remainingMs = 0
  if (stats && elapsedSec > 0) {
    if (durationTotalSec > 0 && processedSec > 0) {
      const mediaRate = processedSec / elapsedSec
      remainingMs = Math.max(0, (durationTotalSec - processedSec) / mediaRate) * 1000
    } else if (finished > 0) {
      const fileRate = finished / elapsedSec
      remainingMs = Math.max(0, (stats.total - finished) / fileRate) * 1000
    }
  }
  const timeLeft =
    !stats || (finished === 0 && processedSec === 0)
      ? 'Starting…'
      : elapsed < 1000
        ? 'Working…'
        : remainingMs < 1500
          ? 'Almost done'
          : `About ${formatDuration(remainingMs)} left`

  const { format } = settings
  const videos = `${count.toLocaleString()} ${count === 1 ? 'video' : 'videos'}`
  const label = !count
    ? 'Add videos to start'
    : fresh
      ? `Convert ${videos} again`
      : format === 'original'
        ? `Compress ${videos}`
        : `Convert ${videos} to ${FORMAT_BY_ID[format].label}`

  return (
    <Glass level="chrome" className={`run-bar ${count ? '' : 'is-empty'}`}>
      {running ? (
        <>
          <Progress aria-label="Converting videos" value={progress} max={1} />
          <div className="run-stats jt-num" role="status" aria-live="polite">
            {stats ? (
              <span>
                <strong>{finished.toLocaleString()}</strong> of {stats.total.toLocaleString()}{' '}
                converted
                {stats.failed > 0 && <span className="error-text"> · {stats.failed} failed</span>}
                {durationTotalSec > 0 && (
                  <>
                    {' · '}
                    {formatTimecode(processedSec)} of {formatTimecode(durationTotalSec)} processed
                  </>
                )}
              </span>
            ) : (
              <span className="jt-muted">Starting…</span>
            )}
            {stats && <span className="jt-muted">{timeLeft}</span>}
          </div>
          <Button className="run-button" onClick={cancel}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          {count > 0 && (
            <div className="run-settings">
              <span className="run-settings-text">
                {settingsSummary(settings, count, sample?.meta)}
              </span>
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                Settings
              </Button>
            </div>
          )}
          {count > 0 && (
            <div className="run-destination">
              <DestinationPicker />
            </div>
          )}
          {largeOutput && (
            <p className="notice">
              Output may be about {formatBytes(totalEstimate)}. Save to a folder in Chrome or Edge
              so the browser doesn’t run out of memory.
            </p>
          )}
          {notice && !fresh && <p className="notice">{notice}</p>}
          <Button
            className="run-button"
            variant={fresh ? 'secondary' : 'primary'}
            disabled={!count}
            onClick={() => void start()}
          >
            {label}
          </Button>
        </>
      )}
    </Glass>
  )
}
