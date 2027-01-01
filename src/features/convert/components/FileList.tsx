import {
  Button,
  CheckIcon,
  InfoIcon,
  MinusIcon,
  Progress,
  Spinner,
  Tag,
  XIcon,
} from '@irshadnazree/just-things-ui'
import { useEffect, useRef, useState } from 'react'

import { shortErrorLabel } from '../../../engine/errors'
import {
  formatBytes,
  formatDelta,
  formatDuration,
  formatTimecode,
} from '../../../shared/lib/format-bytes'
import { FORMAT_BY_ID } from '../../../shared/lib/formats'
import { useFreshStats, useStore } from '../store'
import type { Item } from '../store'
import { AddButtons } from './Intake'

const ROW_HEIGHT = 40
const OVERSCAN = 8
const BYTES_PER_MB = 1024 * 1024

const STATUS_LABEL: Record<Item['status'], string> = {
  idle: 'Ready',
  queued: 'Queued',
  processing: 'Working',
  done: 'Done',
  skipped: 'Skipped',
  error: 'Failed',
}

function StatusIcon({ status }: { status: Item['status'] }) {
  if (status === 'processing') {
    return <Spinner />
  }
  if (status === 'done') {
    return <CheckIcon size={14} />
  }
  if (status === 'error') {
    return <XIcon size={14} />
  }
  if (status === 'skipped') {
    return <MinusIcon size={14} />
  }
  return <span className="status-ring" />
}

function rowTitle(item: Item, targetMB: number): string {
  const failure = item.failure ?? item.probeFailure
  if (failure) {
    return [failure.message, failure.detail].filter(Boolean).join('\n\n')
  }
  const detail =
    item.status === 'skipped'
      ? 'A file with this name already exists'
      : (item.outPath ?? item.relPath)
  if (item.targetMissBytes !== undefined && item.outSize !== undefined) {
    return `Target ${formatBytes(targetMB * BYTES_PER_MB)} → got ${formatBytes(item.outSize)}\n${detail}`
  }
  return detail
}

function Row({
  item,
  selected,
  onSelect,
  onRemove,
  running,
  showFormat,
  stale,
  targetMB,
}: {
  item: Item
  selected: boolean
  onSelect: () => void
  onRemove: () => void
  running: boolean
  showFormat: boolean
  stale: boolean
  targetMB: number
}) {
  const slash = item.relPath.lastIndexOf('/')
  const dir = slash >= 0 ? item.relPath.slice(0, slash + 1) : ''
  const name = item.relPath.slice(slash + 1)
  const meta = item.meta
  const duration = meta ? formatTimecode(meta.durationSec) : '—'
  const resolution = meta
    ? meta.video
      ? `${meta.video.width}×${meta.video.height}`
      : 'Audio'
    : '—'
  const outSize = item.status === 'done' ? item.outSize : undefined
  const smaller = outSize !== undefined && outSize < item.file.size
  const outdated = stale && item.status !== 'idle'

  return (
    <div
      role="row"
      aria-selected={selected}
      className={`row status-${item.status} ${selected ? 'is-selected' : ''} ${outdated ? 'is-outdated' : ''}`}
      onClick={onSelect}
      title={rowTitle(item, targetMB)}
    >
      <span
        className="status"
        role="img"
        aria-label={`${STATUS_LABEL[item.status]}${outdated ? ', from the last run' : ''}`}
      >
        <StatusIcon status={item.status} />
      </span>
      <span className="row-name">
        {dir && <span className="jt-muted">{dir}</span>}
        {name}
      </span>
      <span className="row-dur jt-num">{duration}</span>
      <span className="row-res jt-num">{resolution}</span>
      <span className="row-size jt-num">{formatBytes(item.file.size)}</span>
      <span className="row-out jt-num">
        {item.status === 'error' ? (
          <span className="error-text">
            {shortErrorLabel(item.failure?.code ?? 'encode-failed')}
          </span>
        ) : item.status === 'skipped' ? (
          <span className="jt-muted">Skipped, already exists</span>
        ) : outSize !== undefined ? (
          <>
            {showFormat && item.outContainer && <Tag>{FORMAT_BY_ID[item.outContainer].label}</Tag>}
            {item.remuxed && <Tag>remux</Tag>}
            {formatBytes(outSize)}
            <span className={`delta ${item.kept ? 'jt-muted' : smaller ? 'good' : 'bad'}`}>
              {item.kept ? 'kept' : formatDelta(item.file.size, outSize)}
            </span>
          </>
        ) : item.status === 'processing' ? (
          <Progress
            aria-label={`Converting ${name}`}
            value={item.progress !== undefined ? Math.round(item.progress * 100) : null}
            max={100}
            className="row-progress"
          />
        ) : item.status === 'queued' ? (
          <span className="jt-muted">Queued</span>
        ) : item.probeFailure ? (
          <span className="error-text">{shortErrorLabel(item.probeFailure.code)}</span>
        ) : (
          <span className="jt-muted">Ready</span>
        )}
      </span>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        className="row-remove"
        aria-label={`Remove ${name}`}
        disabled={running}
        onClick={(e) => {
          e.stopPropagation()
          onRemove()
        }}
      >
        ×
      </Button>
    </div>
  )
}

function ResultBand() {
  const stats = useFreshStats()
  const last = useStore((s) => s.stats)
  const running = useStore((s) => s.running)
  const notice = useStore((s) => s.notice)
  const destination = useStore((s) => s.settings.output.destination)
  if (!stats) {
    if (running || !last?.finishedAt || last.cancelled) {
      return null
    }
    return (
      <div className="stale-band" role="status">
        <InfoIcon />
        <span>
          <strong>Settings changed.</strong> The sizes below are from the last run
          {last.settings.format === 'original'
            ? ''
            : ` (${FORMAT_BY_ID[last.settings.format].label})`}
          . Convert again to apply the new settings.
        </span>
      </div>
    )
  }

  const smaller = stats.bytesOut < stats.bytesIn
  const where =
    notice ?? (destination === 'files' || stats.total === 1 ? 'Sent to your downloads' : null)

  return (
    <div className="result-band jt-num" role="status">
      {stats.bytesIn > 0 && (
        <span className={`result-big ${smaller ? 'good' : 'bad'}`}>
          {formatDelta(stats.bytesIn, stats.bytesOut)}
        </span>
      )}
      <span className="result-text">
        <span>
          <strong>
            {stats.done.toLocaleString()} {stats.done === 1 ? 'video' : 'videos'}
          </strong>{' '}
          {formatBytes(stats.bytesIn)} → {formatBytes(stats.bytesOut)}
          {stats.failed > 0 && <span className="error-text"> · {stats.failed} failed</span>}
        </span>
        <span className="jt-muted">
          {stats.finishedAt !== undefined && formatDuration(stats.finishedAt - stats.startedAt)}
          {where && ` · ${where}`}
        </span>
      </span>
    </div>
  )
}

export function FileList() {
  const items = useStore((s) => s.items)
  const selectedId = useStore((s) => s.selectedId)
  const running = useStore((s) => s.running)
  const select = useStore((s) => s.select)
  const removeItem = useStore((s) => s.removeItem)
  const clear = useStore((s) => s.clear)
  const showFormat = useStore((s) => (s.stats?.settings ?? s.settings).format === 'original')
  const targetMB = useStore((s) => (s.stats?.settings ?? s.settings).rate.targetMB)
  const fresh = useFreshStats()
  const lastRun = useStore((s) => s.stats)
  const stale = !running && !fresh && !!lastRun?.finishedAt && !lastRun.cancelled
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(400)

  useEffect(() => {
    const el = scroller.current
    if (!el) {
      return
    }
    const ro = new ResizeObserver(() => setHeight(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const totalSize = items.reduce((n, i) => n + i.file.size, 0)
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(items.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN)

  const move = (delta: number) => {
    const idx = items.findIndex((i) => i.id === selectedId)
    const next = items[Math.min(items.length - 1, Math.max(0, idx + delta))]
    if (!next) {
      return
    }
    select(next.id)
    const el = scroller.current
    const pos = items.indexOf(next) * ROW_HEIGHT
    if (el && (pos < el.scrollTop || pos + ROW_HEIGHT > el.scrollTop + el.clientHeight)) {
      el.scrollTop = pos - el.clientHeight / 2
    }
  }

  return (
    <div className="file-list">
      <ResultBand />
      <div className="list-toolbar">
        <span className="jt-num list-count">
          <strong>{items.length.toLocaleString()}</strong> {items.length === 1 ? 'video' : 'videos'}
          <span className="jt-muted"> · {formatBytes(totalSize)}</span>
        </span>
        <span className="spacer" />
        <AddButtons compact disabled={running} />
        <Button size="sm" variant="ghost" onClick={clear} disabled={running}>
          Clear
        </Button>
      </div>
      <div
        ref={scroller}
        className="list-scroll"
        role="grid"
        aria-label="Videos"
        tabIndex={0}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            move(1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            move(-1)
          }
        }}
      >
        <div style={{ height: items.length * ROW_HEIGHT, position: 'relative' }}>
          <div style={{ transform: `translateY(${first * ROW_HEIGHT}px)` }}>
            {items.slice(first, last).map((item) => (
              <Row
                key={item.id}
                item={item}
                running={running}
                selected={item.id === selectedId}
                onSelect={() => select(item.id)}
                onRemove={() => removeItem(item.id)}
                showFormat={showFormat}
                stale={stale}
                targetMB={targetMB}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
