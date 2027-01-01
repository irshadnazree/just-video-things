import { Button, Glass, Loader, SegmentedControl, Spinner, Tag } from '@irshadnazree/just-things-ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { computeResizeDimensions, estimateOutputBytes, isRemuxLikely } from '../../../engine/plan'
import type { PreviewResult, VideoMeta } from '../../../engine/protocol'
import { formatBitrate, formatBytes, formatTimecode } from '../../../shared/lib/format-bytes'
import {
  AUDIO_CODEC_LABELS,
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  FORMAT_BY_ID,
  INPUT_LABELS,
  VIDEO_CODEC_LABELS,
  isAudioOutput,
  resolveOutputContainer,
  sniffContainer,
} from '../../../shared/lib/formats'
import type { AudioCodec, OutputContainer, VideoCodec } from '../../../shared/lib/formats'
import type { Settings } from '../../../shared/lib/settings'
import { CONTINUOUS_DEBOUNCE_MS, PreviewRunner, previewSettingsKey } from '../preview'
import { useStore } from '../store'
import { FailureMessage } from './FailureMessage'

type Mode = 'source' | 'after' | 'compare'

interface SampleState {
  id: number
  at: number
  result: PreviewResult
}

const SAMPLE_SECONDS = 3
const FADE_EXIT_MS = 280

function useFadePresence(visible: boolean, exitMs = FADE_EXIT_MS) {
  const [rendered, setRendered] = useState(visible)
  if (visible && !rendered) {
    setRendered(true)
  }
  useEffect(() => {
    if (visible || !rendered) {
      return
    }
    const timer = setTimeout(() => setRendered(false), exitMs)
    return () => clearTimeout(timer)
  }, [visible, rendered, exitMs])
  return { mounted: visible || rendered, leaving: !visible && rendered }
}

function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!blob) {
      queueMicrotask(() => setUrl(null))
      return
    }
    const next = URL.createObjectURL(blob)
    queueMicrotask(() => setUrl(next))
    return () => URL.revokeObjectURL(next)
  }, [blob])
  return url
}

function codecLabel(codec: string | null | undefined): string {
  if (!codec) {
    return 'Unknown'
  }
  const key = codec.toLowerCase()
  if (Object.hasOwn(VIDEO_CODEC_LABELS, key)) {
    return VIDEO_CODEC_LABELS[key as VideoCodec]
  }
  if (Object.hasOwn(AUDIO_CODEC_LABELS, key)) {
    return AUDIO_CODEC_LABELS[key as AudioCodec]
  }
  if (key === 'h264' || key === 'avc1') {
    return VIDEO_CODEC_LABELS.avc
  }
  if (key === 'h265' || key === 'hvc1' || key === 'hev1') {
    return VIDEO_CODEC_LABELS.hevc
  }
  if (key === 'mp4a') {
    return AUDIO_CODEC_LABELS.aac
  }
  if (key === 'pcm_s16le') {
    return AUDIO_CODEC_LABELS['pcm-s16']
  }
  return codec.toUpperCase()
}

function plannedCodecLabel(container: OutputContainer, settings: Settings): string {
  if (isAudioOutput(container)) {
    const codecs = CONTAINER_AUDIO_CODECS[container]
    const codec =
      settings.audio.codec !== 'auto' && codecs.includes(settings.audio.codec)
        ? settings.audio.codec
        : codecs[0]
    return codec ? AUDIO_CODEC_LABELS[codec] : ''
  }
  if (container === 'gif') {
    return 'GIF'
  }
  const codecs = CONTAINER_VIDEO_CODECS[container]
  const codec =
    settings.videoCodec !== 'auto' && codecs.includes(settings.videoCodec)
      ? settings.videoCodec
      : codecs[0]
  return codec ? VIDEO_CODEC_LABELS[codec] : ''
}

function audioLabel(channels: number, sampleRate: number): string {
  const channelText = channels === 1 ? 'mono' : channels === 2 ? 'stereo' : `${channels}ch`
  const khz = sampleRate / 1000
  const rateText = Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`
  return `${channelText} · ${rateText}`
}

function sourceSummary(meta: VideoMeta): string {
  const parts: Array<string> = []
  if (meta.container) {
    parts.push(INPUT_LABELS[meta.container])
  }
  if (meta.video) {
    const rotated = meta.video.rotation === 90 || meta.video.rotation === 270
    const width = rotated ? meta.video.height : meta.video.width
    const height = rotated ? meta.video.width : meta.video.height
    parts.push(
      codecLabel(meta.video.codec),
      `${width}×${height}`,
      `${Math.round(meta.video.fps)} fps`,
    )
  } else if (meta.audio) {
    parts.push(codecLabel(meta.audio.codec))
  }
  parts.push(formatTimecode(meta.durationSec))
  const bitrate =
    meta.video?.bitrate ??
    meta.audio?.bitrate ??
    (meta.durationSec > 0 ? (meta.sizeBytes * 8) / meta.durationSec : undefined)
  const bitrateText = formatBitrate(bitrate)
  if (bitrateText) {
    parts.push(bitrateText)
  }
  if (meta.audio) {
    parts.push(
      `${codecLabel(meta.audio.codec)} ${audioLabel(meta.audio.channels, meta.audio.sampleRate)}`,
    )
  } else {
    parts.push('No audio')
  }
  return parts.join(' · ')
}

/**
 * Preview pane: source playback plus an optional 3-second sample encode for a
 * size estimate and a synced before/after compare slider.
 */
export function Preview({ runner: externalRunner }: { runner?: PreviewRunner } = {}) {
  const item = useStore((s) => s.items.find((i) => i.id === s.selectedId) ?? null)
  const settings = useStore((s) => s.settings)
  const caps = useStore((s) => s.caps)
  const runner = useMemo(() => externalRunner ?? new PreviewRunner(), [externalRunner])
  const ownsRunner = runner !== externalRunner

  const [collapsed, setCollapsed] = useState(false)
  const [mode, setMode] = useState<Mode>('source')
  const [pos, setPos] = useState(50)
  const [sample, setSample] = useState<SampleState | null>(null)
  const [sampling, setSampling] = useState(false)
  const [sampleError, setSampleError] = useState<string | null>(null)

  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const beforeRef = useRef<HTMLVideoElement | null>(null)
  const afterRef = useRef<HTMLVideoElement | null>(null)
  const sampleRef = useRef<SampleState | null>(null)
  const modeRef = useRef<Mode>('source')
  const sampleRequestRef = useRef(0)
  const sampleActionRef = useRef<(at?: number) => Promise<void>>(async () => {})
  const prevItemRef = useRef<number | undefined>(undefined)
  const prevSettingsKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (ownsRunner) {
      return () => runner.dispose()
    }
    return undefined
  }, [runner, ownsRunner])

  const itemId = item?.id
  const file = item?.file ?? null
  const meta = item?.meta ?? null
  const settingsKey = previewSettingsKey(settings)
  const sourceUrl = useObjectUrl(file)

  const sampleBlob = useMemo(
    () => (sample ? new Blob([sample.result.bytes], { type: sample.result.mime }) : null),
    [sample],
  )
  const sampleUrl = useObjectUrl(sampleBlob)

  const activeSample = sample && sample.id === itemId ? sample : null
  const afterUrl = activeSample ? sampleUrl : (item?.outBlobUrl ?? null)
  const container: OutputContainer | null = item
    ? resolveOutputContainer(
        settings.format,
        meta?.container ?? sniffContainer(item.file.name, item.file.type),
      )
    : null
  const afterContainer: OutputContainer | null = activeSample
    ? activeSample.result.container
    : item?.outBlobUrl
      ? (item.outContainer ?? container)
      : null
  const afterIsAudio = afterContainer ? isAudioOutput(afterContainer) : false
  const afterIsVideo = Boolean(afterUrl && afterContainer && !afterIsAudio)
  const sourceIsAudio = Boolean(meta && !meta.video)
  const dims =
    meta?.video && container
      ? isAudioOutput(container)
        ? null
        : container === 'gif'
          ? computeResizeDimensions(meta.video.width, meta.video.height, {
              ...settings.resize,
              mode: 'longEdge',
              longEdge: settings.gif.longEdge,
              allowUpscale: false,
            })
          : computeResizeDimensions(meta.video.width, meta.video.height, settings.resize)
      : null
  const plannedEstimate = meta ? estimateOutputBytes(meta, settings, caps) : null
  const remux = meta ? isRemuxLikely(meta, settings) : false

  const effectiveMode: Mode =
    mode === 'compare' && (!afterUrl || !afterIsVideo || !sourceUrl)
      ? 'source'
      : mode === 'after' && (!afterUrl || !item)
        ? 'source'
        : mode

  useEffect(() => {
    sampleRef.current = sample
  }, [sample])

  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  useEffect(() => {
    if (prevItemRef.current === itemId) {
      return
    }
    prevItemRef.current = itemId
    sampleRequestRef.current += 1
    runner.cancel()
    setSample(null)
    setSampleError(null)
    setSampling(false)
    setMode('source')
  }, [itemId, runner])

  const requestSample = useCallback(
    async (atOverride?: number) => {
      if (!item) {
        return
      }
      const at = atOverride ?? videoRef.current?.currentTime ?? beforeRef.current?.currentTime ?? 0
      const requestId = sampleRequestRef.current + 1
      sampleRequestRef.current = requestId
      setSampling(true)
      setSampleError(null)
      try {
        const result = await runner.sample({
          itemId: item.id,
          file: item.file,
          name: item.file.name,
          at,
          seconds: SAMPLE_SECONDS,
          settings,
        })
        if (requestId !== sampleRequestRef.current) {
          return
        }
        if (!result) {
          setSampling(false)
          return
        }
        setSample({ id: item.id, at, result })
        setSampling(false)
      } catch (error) {
        if (requestId !== sampleRequestRef.current) {
          return
        }
        setSampleError(error instanceof Error ? error.message : String(error))
        setSampling(false)
      }
    },
    [item, runner, settings],
  )

  useEffect(() => {
    sampleActionRef.current = requestSample
  }, [requestSample])

  useEffect(() => {
    if (prevSettingsKeyRef.current === null) {
      prevSettingsKeyRef.current = settingsKey
      return
    }
    if (prevSettingsKeyRef.current === settingsKey) {
      return
    }
    prevSettingsKeyRef.current = settingsKey
    if (itemId === undefined) {
      return
    }
    if (!sampleRef.current && modeRef.current !== 'compare') {
      return
    }
    const at = sampleRef.current?.at ?? 0
    const timer = setTimeout(() => {
      void sampleActionRef.current(at)
    }, CONTINUOUS_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [settingsKey, itemId])

  const setFromPointer = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) {
      return
    }
    setPos(Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100)))
  }

  const syncAfterFromSource = (source: HTMLVideoElement) => {
    const after = afterRef.current
    if (!after) {
      return
    }
    if (after.readyState > 0 && Math.abs(after.currentTime - source.currentTime) > 0.08) {
      after.currentTime = source.currentTime
    }
    if (source.paused) {
      if (!after.paused) {
        after.pause()
      }
    } else if (after.paused) {
      after.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return
        }
        after.pause()
      })
    }
  }

  const toggleCollapsed = () => {
    setCollapsed((value) => !value)
  }

  const failure = effectiveMode === 'source' ? (item?.failure ?? item?.probeFailure ?? null) : null

  const isLoading = sampling && !collapsed && item !== null
  const stageVisible = Boolean(
    item &&
    (effectiveMode === 'source'
      ? sourceUrl
      : effectiveMode === 'compare'
        ? sourceUrl && afterUrl
        : afterUrl),
  )
  const showSpinner = isLoading && !stageVisible
  const showOverlay = isLoading && stageVisible
  const spinner = useFadePresence(showSpinner)
  const overlay = useFadePresence(showOverlay)
  const overlayMounted = stageVisible && overlay.mounted

  const modeOptions: Array<{ value: Mode; label: string; disabled?: boolean }> = [
    { value: 'source', label: 'Source' },
    { value: 'after', label: 'After', disabled: !item || !afterUrl },
    {
      value: 'compare',
      label: 'Compare',
      disabled: !item || !afterUrl || !afterIsVideo || !sourceUrl,
    },
  ]

  const plannedParts: Array<string> = []
  if (container) {
    plannedParts.push(FORMAT_BY_ID[container].label)
    const codec = plannedCodecLabel(container, settings)
    if (codec) {
      plannedParts.push(codec)
    }
  }
  if (dims) {
    plannedParts.push(`${dims.width}×${dims.height}`)
  }
  const estimate =
    activeSample?.result.estimatedTotalBytes ??
    (typeof plannedEstimate === 'number' && Number.isFinite(plannedEstimate) && plannedEstimate > 0
      ? plannedEstimate
      : null)

  return (
    <div className={`preview ${collapsed ? 'is-collapsed' : ''}`}>
      <div className="preview-bar">
        <span className="preview-title">
          Preview
          {item && <span className="jt-muted"> · {item.file.name}</span>}
        </span>
        <span className="spacer" />
        {!collapsed && (
          <>
            <SegmentedControl
              size="sm"
              aria-label="Preview mode"
              value={effectiveMode}
              options={modeOptions}
              onValueChange={setMode}
            />
            <Button
              size="sm"
              variant="ghost"
              disabled={!item || sampling}
              onClick={() => requestSample()}
            >
              {sampling ? 'Sampling…' : `Sample (${SAMPLE_SECONDS}s)`}
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={toggleCollapsed} aria-expanded={!collapsed}>
          {collapsed ? 'Show' : 'Hide'}
        </Button>
      </div>

      {!collapsed && (
        <>
          <div className="preview-body">
            <div className="preview-viewport">
              {item ? (
                <div
                  key={itemId}
                  ref={stageRef}
                  className={`preview-stage ${stageVisible ? 'is-revealed' : 'is-pending'}`}
                  onPointerDown={(e) => {
                    if (effectiveMode !== 'compare' || !afterIsVideo) {
                      return
                    }
                    e.currentTarget.setPointerCapture(e.pointerId)
                    setFromPointer(e.clientX)
                  }}
                  onPointerMove={(e) => {
                    if (
                      effectiveMode === 'compare' &&
                      afterIsVideo &&
                      e.currentTarget.hasPointerCapture(e.pointerId)
                    ) {
                      setFromPointer(e.clientX)
                    }
                  }}
                >
                  {effectiveMode === 'compare' && sourceUrl && afterUrl && (
                    <>
                      <video
                        ref={(el) => {
                          videoRef.current = el
                          beforeRef.current = el
                        }}
                        className="preview-compare-video"
                        src={sourceUrl}
                        muted
                        playsInline
                        onPlay={(e) => syncAfterFromSource(e.currentTarget)}
                        onPause={(e) => syncAfterFromSource(e.currentTarget)}
                        onSeeked={(e) => syncAfterFromSource(e.currentTarget)}
                        onTimeUpdate={(e) => syncAfterFromSource(e.currentTarget)}
                        onEnded={(e) => syncAfterFromSource(e.currentTarget)}
                      >
                        <track kind="captions" />
                      </video>
                      <video
                        ref={afterRef}
                        className="preview-compare-video"
                        src={afterUrl}
                        muted
                        playsInline
                        style={{ clipPath: `inset(0 0 0 ${pos}%)` }}
                      >
                        <track kind="captions" />
                      </video>
                      <div
                        className="compare-handle"
                        style={{ left: `${pos}%` }}
                        role="slider"
                        tabIndex={0}
                        aria-label="Compare source and output"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(pos)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft') {
                            e.stopPropagation()
                            setPos((p) => Math.max(0, p - 5))
                          }
                          if (e.key === 'ArrowRight') {
                            e.stopPropagation()
                            setPos((p) => Math.min(100, p + 5))
                          }
                        }}
                      >
                        <span className="compare-knob" aria-hidden>
                          ⟷
                        </span>
                      </div>
                    </>
                  )}

                  {effectiveMode === 'after' &&
                    afterUrl &&
                    (afterIsAudio ? (
                      <div className="preview-audio-wrap">
                        <audio className="preview-audio" controls src={afterUrl}>
                          <track kind="captions" />
                        </audio>
                      </div>
                    ) : (
                      <video className="preview-video" src={afterUrl} controls playsInline>
                        <track kind="captions" />
                      </video>
                    ))}

                  {effectiveMode === 'source' &&
                    !failure &&
                    sourceUrl &&
                    (sourceIsAudio ? (
                      <div className="preview-audio-wrap">
                        <audio className="preview-audio" controls src={sourceUrl}>
                          <track kind="captions" />
                        </audio>
                      </div>
                    ) : (
                      <video
                        ref={(el) => {
                          videoRef.current = el
                          beforeRef.current = el
                        }}
                        className="preview-video"
                        src={sourceUrl}
                        controls
                        muted
                        playsInline
                      >
                        <track kind="captions" />
                      </video>
                    ))}

                  {overlayMounted && (
                    <div className={`preview-loader-track ${overlay.leaving ? 'is-leaving' : ''}`}>
                      <Loader
                        variant="overlay"
                        size="fill"
                        label={overlay.leaving ? undefined : 'Sampling clip'}
                        className="preview-loader"
                      />
                    </div>
                  )}

                  {stageVisible && effectiveMode === 'compare' && (
                    <>
                      <Glass level="overlay" render={<span />} className="corner corner-left">
                        Source
                      </Glass>
                      <Glass level="overlay" render={<span />} className="corner corner-right">
                        {activeSample ? 'Sample' : 'Output'}
                      </Glass>
                    </>
                  )}
                  {stageVisible && effectiveMode === 'after' && (
                    <Glass level="overlay" render={<span />} className="corner corner-right">
                      {activeSample ? 'Sample' : 'Output'}
                    </Glass>
                  )}
                </div>
              ) : (
                <div className="preview-message jt-muted">Select a video to preview</div>
              )}
            </div>
            {spinner.mounted && (
              <div className={`preview-spinner ${spinner.leaving ? 'is-leaving' : ''}`}>
                <Spinner size="lg" label={spinner.leaving ? undefined : 'Sampling clip'} />
              </div>
            )}
            {item && failure && <FailureMessage item={item} failure={failure} />}
          </div>

          <div className={`preview-stats jt-num ${sampling ? 'is-updating' : ''}`}>
            {item ? (
              <>
                <span>
                  <span className="jt-muted">Source </span>
                  {meta ? sourceSummary(meta) : `${formatBytes(item.file.size)} · reading…`}
                </span>
                <span className="arrow" aria-hidden>
                  →
                </span>
                <span>
                  <span className="jt-muted">Output </span>
                  {plannedParts.join(' · ')}
                  {estimate !== null && ` · ~${formatBytes(estimate)} est.`}
                </span>
                {remux && <Tag tone="neutral">Remux · no re-encode</Tag>}
                {activeSample && (
                  <Tag tone="accent">
                    Sample · {formatTimecode(activeSample.result.sampleDurationSec)}
                  </Tag>
                )}
                {item.status === 'done' && item.outSize !== undefined && (
                  <span className="jt-muted">Actual {formatBytes(item.outSize)}</span>
                )}
                {sampleError && <span className="error-text">Sample failed: {sampleError}</span>}
              </>
            ) : (
              <span className="jt-muted">Select a video to preview</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
