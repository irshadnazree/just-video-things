import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Button,
  ChipGroup,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
  Field,
  Input,
  NumberField,
  SegmentedControl,
  Select,
  Slider,
  Surface,
  Switch,
  Tooltip,
} from '@irshadnazree/just-things-ui'
import type { ChipOption, SegmentedOption } from '@irshadnazree/just-things-ui'
import { useMemo, useRef, useState } from 'react'

import { autoJobCount } from '../../../engine/runner'
import { Section } from '../../../shared/components/controls'
import { INTEGER_FORMAT, onInteger } from '../../../shared/components/number-field'
import { useIsPhone } from '../../../shared/components/use-media-query'
import {
  AUDIO_CODEC_LABELS,
  AUDIO_FORMAT_ORDER,
  CONTAINER_AUDIO_CODECS,
  CONTAINER_VIDEO_CODECS,
  FORMAT_BY_ID,
  VIDEO_CODEC_LABELS,
  VIDEO_FORMAT_ORDER,
  isAudioOutput,
} from '../../../shared/lib/formats'
import type { AudioContainer, VideoCodec, VideoContainer } from '../../../shared/lib/formats'
import { NAME_TOKENS, renderName } from '../../../shared/lib/naming'
import {
  AUDIO_BITRATE_OPTIONS,
  BUILTIN_PRESETS,
  FRAME_RATE_OPTIONS,
  GIF_COLOR_OPTIONS,
  QUALITY_LEVELS,
  QUICK_RESIZE_PRESETS,
} from '../../../shared/lib/settings'
import type {
  AudioMode,
  FrameRateOption,
  HardwarePreference,
  RateMode,
  ResizeMode,
  Settings,
} from '../../../shared/lib/settings'
import { supportsFolderOutput } from '../../../shared/lib/sinks'
import { useStore } from '../store'

const ORIGINAL_VIDEO_CODECS: ReadonlyArray<VideoCodec> = ['avc', 'hevc', 'vp9', 'av1']
const SELECTABLE_AUDIO_CODECS = ['aac', 'opus'] as const
const TOKEN_SEPARATOR = /[-_.\s]/

const VIDEO_FORMAT_OPTIONS: ReadonlyArray<ChipOption<VideoContainer | 'original'>> = [
  ...VIDEO_FORMAT_ORDER.map((id) => ({ value: id, label: FORMAT_BY_ID[id].label })),
  { value: 'original', label: 'Same as input', span: 2 },
]

const AUDIO_FORMAT_OPTIONS: ReadonlyArray<ChipOption<AudioContainer>> = AUDIO_FORMAT_ORDER.map(
  (id) => ({ value: id, label: FORMAT_BY_ID[id].label }),
)

const RATE_MODE_OPTIONS: ReadonlyArray<SegmentedOption<RateMode>> = [
  { value: 'quality', label: 'Quality' },
  { value: 'bitrate', label: 'Bitrate' },
  { value: 'size', label: 'File size' },
]

const RESIZE_MODES: ReadonlyArray<{ value: ResizeMode; label: string }> = [
  { value: 'none', label: 'Keep original size' },
  { value: 'longEdge', label: 'Longest edge' },
  { value: 'maxWidth', label: 'Max width' },
  { value: 'maxHeight', label: 'Max height' },
  { value: 'fit', label: 'Fit inside box' },
  { value: 'percent', label: 'Scale by percent' },
]

const AUDIO_MODE_OPTIONS: ReadonlyArray<SegmentedOption<AudioMode>> = [
  { value: 'keep', label: 'Keep' },
  { value: 'reencode', label: 'Re-encode' },
  { value: 'remove', label: 'Remove' },
]

const HARDWARE_ITEMS: Array<{ value: HardwarePreference; label: string }> = [
  { value: 'no-preference', label: 'No preference' },
  { value: 'prefer-hardware', label: 'Prefer hardware' },
  { value: 'prefer-software', label: 'Prefer software' },
]

const EXAMPLE_DATE = new Date()
const DEFAULT_WIDTH = 1920
const DEFAULT_HEIGHT = 1080
const DEFAULT_DURATION = 42
const DEFAULT_FPS = 30
const DEFAULT_CODEC = 'h264'

const useRunLocksControls = () => useStore((st) => st.running)

function videoContainerOf(format: Settings['format']): VideoContainer | null {
  if (format === 'original' || isAudioOutput(format)) {
    return null
  }
  return format
}

function SavePresetDialog({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (name: string) => void
}) {
  const [name, setName] = useState('')
  const trimmed = name.trim()
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next)
        if (!next) {
          setName('')
        }
      }}
    >
      <DialogContent>
        <DialogTitle>Save preset</DialogTitle>
        <form
          className="dialog-form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!trimmed) {
              return
            }
            onSave(trimmed)
            onOpenChange(false)
            setName('')
          }}
        >
          <DialogBody>
            <Field label="Name" description="Saves the current settings on this device.">
              <Input
                value={name}
                placeholder="Web video"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          </DialogBody>
          <DialogFooter>
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button type="submit" variant="primary" disabled={!trimmed}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function PresetBar() {
  const presets = useStore((s) => s.presets)
  const applyPreset = useStore((s) => s.applyPreset)
  const savePreset = useStore((s) => s.savePreset)
  const deletePreset = useStore((s) => s.deletePreset)
  const caps = useStore((s) => s.caps)
  const [value, setValue] = useState('')
  const [naming, setNaming] = useState(false)
  const all = [...BUILTIN_PRESETS, ...presets]
  const selected = all.find((p) => p.id === value)
  const av1Unavailable = selected?.id === 'smallest' && caps !== null && !caps.video.av1.supported

  return (
    <>
      <div className="preset-bar">
        <Select
          className="preset-select"
          aria-label="Presets"
          placeholder="Presets…"
          value={value || null}
          items={[
            {
              type: 'group',
              label: 'Built-in',
              items: BUILTIN_PRESETS.map((p) => ({ value: p.id, label: p.name })),
            },
            ...(presets.length > 0
              ? [
                  {
                    type: 'group' as const,
                    label: 'Yours',
                    items: presets.map((p) => ({ value: p.id, label: p.name })),
                  },
                ]
              : []),
          ]}
          onValueChange={(id) => {
            setValue(id ?? '')
            const preset = all.find((p) => p.id === id)
            if (preset) {
              applyPreset(preset)
            }
          }}
        />
        {selected && !selected.builtin ? (
          <Button
            variant="ghost"
            onClick={() => {
              deletePreset(selected.id)
              setValue('')
            }}
          >
            Delete preset
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => setNaming(true)}>
            Save preset
          </Button>
        )}
        <SavePresetDialog open={naming} onOpenChange={setNaming} onSave={savePreset} />
      </div>
      {av1Unavailable && (
        <p className="note">
          AV1 encoding isn’t available in this browser, so this preset will fall back to H.264 or
          VP9.
        </p>
      )}
    </>
  )
}

function FormatSection() {
  const s = useStore((st) => st.settings)
  const caps = useStore((st) => st.caps)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  const f = s.format
  const info = f === 'original' ? null : FORMAT_BY_ID[f]
  const container = videoContainerOf(f)
  const videoLike = f === 'original' || (container !== null && container !== 'gif')
  const videoValue: VideoContainer | 'original' | undefined =
    f === 'original' ? 'original' : isAudioOutput(f) ? undefined : f
  const audioValue: AudioContainer | undefined = isAudioOutput(f) ? f : undefined

  const codecs: ReadonlyArray<VideoCodec> =
    f === 'original'
      ? ORIGINAL_VIDEO_CODECS
      : container !== null && container !== 'gif'
        ? CONTAINER_VIDEO_CODECS[container]
        : []

  const codecOptions: Array<ChipOption<'auto' | VideoCodec>> = [
    { value: 'auto', label: 'Auto' },
    ...codecs.map((codec) => {
      const cap = caps?.video[codec]
      const disabled = cap ? !cap.supported : false
      return {
        value: codec,
        label: VIDEO_CODEC_LABELS[codec],
        disabled,
        title: disabled
          ? (cap?.reason ?? `${VIDEO_CODEC_LABELS[codec]} encoding isn't available in this browser`)
          : undefined,
      }
    }),
  ]

  let codecNote: string | null = null
  if (s.videoCodec !== 'auto') {
    const codec = s.videoCodec
    const label = VIDEO_CODEC_LABELS[codec]
    if (!codecs.includes(codec)) {
      const formatLabel = f === 'original' ? 'this format' : FORMAT_BY_ID[f].label
      codecNote = `${label} isn't supported in ${formatLabel}. Choose another codec.`
    } else {
      const cap = caps?.video[codec]
      if (cap && !cap.supported) {
        codecNote = cap.reason
          ? `${label} encoding isn't available in this browser (${cap.reason})`
          : `${label} encoding isn't available in this browser.`
      }
    }
  }

  const qualityIndex = Math.max(
    0,
    QUALITY_LEVELS.findIndex((q) => q.value === s.rate.quality),
  )
  const qualityLabel = QUALITY_LEVELS[qualityIndex]?.label ?? ''

  return (
    <Section title="Format">
      <Field label="Video">
        <ChipGroup
          aria-label="Video format"
          options={VIDEO_FORMAT_OPTIONS}
          value={videoValue}
          disabled={locked}
          onValueChange={(id) => update((d) => void (d.format = id))}
        />
      </Field>
      <Field label="Audio only">
        <ChipGroup
          aria-label="Audio format"
          options={AUDIO_FORMAT_OPTIONS}
          value={audioValue}
          disabled={locked}
          onValueChange={(id) => update((d) => void (d.format = id))}
        />
      </Field>
      {f === 'original' && (
        <p className="note">Each file keeps its format when possible; other inputs become MP4.</p>
      )}
      {info?.note && <p className="note">{info.note}</p>}
      {videoLike && (
        <>
          <Field label="Codec">
            <ChipGroup
              aria-label="Video codec"
              options={codecOptions}
              value={s.videoCodec}
              disabled={locked}
              onValueChange={(id) => update((d) => void (d.videoCodec = id))}
            />
          </Field>
          {codecNote && <p className="note">{codecNote}</p>}
          <Field label="Compression">
            <SegmentedControl<RateMode>
              aria-label="Compression"
              disabled={locked}
              value={s.rate.mode}
              options={RATE_MODE_OPTIONS}
              onValueChange={(v) => update((d) => void (d.rate.mode = v))}
            />
          </Field>
          {s.rate.mode === 'quality' && (
            <>
              <Switch
                label="Keep original quality (remux when possible)"
                description="Copies streams without re-encoding when the format allows it"
                checked={s.rate.keepOriginalQuality}
                disabled={locked}
                onCheckedChange={(v) => update((d) => void (d.rate.keepOriginalQuality = v))}
              />
              {!s.rate.keepOriginalQuality && (
                <Field description={qualityLabel}>
                  <Slider
                    label="Quality"
                    value={qualityIndex}
                    min={0}
                    max={QUALITY_LEVELS.length - 1}
                    step={1}
                    showValue={false}
                    disabled={locked}
                    onValueChange={(v) =>
                      update((d) => void (d.rate.quality = QUALITY_LEVELS[v]?.value ?? 'medium'))
                    }
                  />
                </Field>
              )}
            </>
          )}
          {s.rate.mode === 'bitrate' && (
            <Field label="Bitrate">
              <NumberField
                value={s.rate.bitrateKbps}
                min={100}
                max={100_000}
                format={INTEGER_FORMAT}
                suffix="kbps"
                disabled={locked}
                onValueChange={onInteger((v) => update((d) => void (d.rate.bitrateKbps = v)))}
              />
            </Field>
          )}
          {s.rate.mode === 'size' && (
            <Field label="Target size" description="Approximate final file size">
              <NumberField
                value={s.rate.targetMB}
                min={0.5}
                max={4000}
                step={0.5}
                suffix="MB"
                disabled={locked}
                onValueChange={(v) => {
                  if (v !== null) {
                    update((d) => void (d.rate.targetMB = v))
                  }
                }}
              />
            </Field>
          )}
        </>
      )}
    </Section>
  )
}

function ResizeSection() {
  const format = useStore((st) => st.settings.format)
  const r = useStore((st) => st.settings.resize)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()

  if (isAudioOutput(format) || format === 'gif') {
    return null
  }

  const set = <K extends keyof Settings['resize']>(key: K, v: Settings['resize'][K]) =>
    update((d) => void (d.resize[key] = v))

  return (
    <Section title="Resize">
      <Select<ResizeMode>
        aria-label="Resize mode"
        value={r.mode}
        disabled={locked}
        items={RESIZE_MODES.map((m) => ({ value: m.value, label: m.label }))}
        onValueChange={(v) => v && set('mode', v)}
      />
      <Field label="Quick size">
        <ChipGroup<number>
          aria-label="Quick size"
          columns={5}
          size="sm"
          options={QUICK_RESIZE_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
          value={r.mode === 'longEdge' ? r.longEdge : undefined}
          disabled={locked}
          onValueChange={(v) =>
            update((d) => {
              d.resize.mode = 'longEdge'
              d.resize.longEdge = v
            })
          }
        />
      </Field>
      {r.mode !== 'none' && (
        <>
          <div className="inline-fields">
            {r.mode === 'longEdge' && (
              <NumberField
                aria-label="Longest edge"
                value={r.longEdge}
                min={1}
                max={100_000}
                format={INTEGER_FORMAT}
                suffix="px"
                disabled={locked}
                onValueChange={onInteger((v) => set('longEdge', v))}
              />
            )}
            {(r.mode === 'maxWidth' || r.mode === 'fit') && (
              <NumberField
                aria-label="Width"
                value={r.width}
                min={1}
                max={100_000}
                format={INTEGER_FORMAT}
                suffix="px wide"
                disabled={locked}
                onValueChange={onInteger((v) => set('width', v))}
              />
            )}
            {r.mode === 'fit' && <span className="times">×</span>}
            {(r.mode === 'maxHeight' || r.mode === 'fit') && (
              <NumberField
                aria-label="Height"
                value={r.height}
                min={1}
                max={100_000}
                format={INTEGER_FORMAT}
                suffix="px tall"
                disabled={locked}
                onValueChange={onInteger((v) => set('height', v))}
              />
            )}
            {r.mode === 'percent' && (
              <NumberField
                aria-label="Percent"
                value={r.percent}
                min={1}
                max={1000}
                format={INTEGER_FORMAT}
                suffix="%"
                disabled={locked}
                onValueChange={onInteger((v) => set('percent', v))}
              />
            )}
          </div>
          <p className="note">Width and height are rounded to even numbers.</p>
        </>
      )}
      {r.mode !== 'none' && r.mode !== 'percent' && (
        <Switch
          label="Allow upscaling"
          description="Off: smaller videos are left alone"
          checked={r.allowUpscale}
          disabled={locked}
          onCheckedChange={(v) => set('allowUpscale', v)}
        />
      )}
    </Section>
  )
}

function FrameRateSection() {
  const format = useStore((st) => st.settings.format)
  const frameRate = useStore((st) => st.settings.frameRate)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()

  if (isAudioOutput(format) || format === 'gif') {
    return null
  }

  const options: Array<ChipOption<FrameRateOption>> = FRAME_RATE_OPTIONS.map((fps) => ({
    value: fps,
    label: fps === 'keep' ? 'Keep' : String(fps),
  }))

  return (
    <Section title="Frame rate">
      <ChipGroup<FrameRateOption>
        aria-label="Frame rate"
        options={options}
        value={frameRate}
        disabled={locked}
        onValueChange={(v) => update((d) => void (d.frameRate = v))}
      />
    </Section>
  )
}

function AudioSection() {
  const format = useStore((st) => st.settings.format)
  const s = useStore((st) => st.settings)
  const caps = useStore((st) => st.caps)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()

  if (format === 'gif') {
    return null
  }

  if (isAudioOutput(format)) {
    const wav = format === 'wav'
    return (
      <Section title="Audio">
        {wav ? (
          <p className="note">Uncompressed 16-bit PCM audio.</p>
        ) : (
          <Field label="Bitrate">
            <Select
              value={String(s.audio.bitrateKbps)}
              disabled={locked}
              items={AUDIO_BITRATE_OPTIONS.map((kbps) => ({
                value: String(kbps),
                label: `${kbps} kbps`,
              }))}
              onValueChange={(v) =>
                v !== null && update((d) => void (d.audio.bitrateKbps = Number(v)))
              }
            />
          </Field>
        )}
        <Switch
          label="Mono"
          checked={s.audio.mono}
          disabled={locked}
          onCheckedChange={(v) => update((d) => void (d.audio.mono = v))}
        />
      </Section>
    )
  }

  const container = format === 'original' ? null : format
  const codecOptions: Array<ChipOption<Settings['audio']['codec']>> = [
    { value: 'auto', label: 'Auto' },
    ...SELECTABLE_AUDIO_CODECS.map((codec) => {
      const allowedByContainer =
        container === null || CONTAINER_AUDIO_CODECS[container].includes(codec)
      const cap = caps?.audio[codec]
      const supported = !cap || cap.supported
      const disabled = !allowedByContainer || !supported
      const label = AUDIO_CODEC_LABELS[codec]
      let title: string | undefined
      if (!allowedByContainer && container) {
        title = `${FORMAT_BY_ID[container].label} can't hold ${label} audio`
      } else if (!supported) {
        title = cap?.reason ?? `${label} encoding isn't available in this browser`
      }
      return { value: codec, label, disabled, title }
    }),
  ]

  let audioCodecNote: string | null = null
  if (s.audio.mode === 'reencode' && s.audio.codec !== 'auto') {
    const codec = s.audio.codec
    const label = AUDIO_CODEC_LABELS[codec]
    const allowedByContainer =
      container === null || CONTAINER_AUDIO_CODECS[container].includes(codec)
    const cap = caps?.audio[codec]
    if (!allowedByContainer && container) {
      audioCodecNote = `${label} audio isn't supported in ${FORMAT_BY_ID[container].label}. Auto will pick a compatible codec.`
    } else if (cap && !cap.supported) {
      audioCodecNote = cap.reason
        ? `${label} encoding isn't available in this browser (${cap.reason})`
        : `${label} encoding isn't available in this browser.`
    }
  }

  return (
    <Section title="Audio">
      <SegmentedControl<AudioMode>
        aria-label="Audio"
        disabled={locked}
        value={s.audio.mode}
        options={AUDIO_MODE_OPTIONS}
        onValueChange={(v) => update((d) => void (d.audio.mode = v))}
      />
      {s.audio.mode === 'reencode' && (
        <>
          <Field label="Audio codec">
            <ChipGroup
              aria-label="Audio codec"
              options={codecOptions}
              value={s.audio.codec}
              disabled={locked}
              onValueChange={(v) => update((d) => void (d.audio.codec = v))}
            />
          </Field>
          {audioCodecNote && <p className="note">{audioCodecNote}</p>}
          <Field label="Bitrate">
            <Select
              value={String(s.audio.bitrateKbps)}
              disabled={locked}
              items={AUDIO_BITRATE_OPTIONS.map((kbps) => ({
                value: String(kbps),
                label: `${kbps} kbps`,
              }))}
              onValueChange={(v) =>
                v !== null && update((d) => void (d.audio.bitrateKbps = Number(v)))
              }
            />
          </Field>
          <Switch
            label="Mono"
            checked={s.audio.mono}
            disabled={locked}
            onCheckedChange={(v) => update((d) => void (d.audio.mono = v))}
          />
        </>
      )}
    </Section>
  )
}

function GifSection() {
  const format = useStore((st) => st.settings.format)
  const g = useStore((st) => st.settings.gif)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()

  if (format !== 'gif') {
    return null
  }

  return (
    <Section title="GIF">
      <Field label="Frame rate">
        <NumberField
          value={g.fps}
          min={1}
          max={30}
          format={INTEGER_FORMAT}
          suffix="fps"
          disabled={locked}
          onValueChange={onInteger((v) => update((d) => void (d.gif.fps = v)))}
        />
      </Field>
      <Field label="Longest edge">
        <NumberField
          value={g.longEdge}
          min={120}
          max={1920}
          format={INTEGER_FORMAT}
          suffix="px"
          disabled={locked}
          onValueChange={onInteger((v) => update((d) => void (d.gif.longEdge = v)))}
        />
      </Field>
      <Field label="Colours">
        <Select
          value={String(g.colors)}
          disabled={locked}
          items={GIF_COLOR_OPTIONS.map((n) => ({ value: String(n), label: String(n) }))}
          onValueChange={(v) => v !== null && update((d) => void (d.gif.colors = Number(v)))}
        />
      </Field>
      <Switch
        label="Loop forever"
        checked={g.loop}
        disabled={locked}
        onCheckedChange={(v) => update((d) => void (d.gif.loop = v))}
      />
    </Section>
  )
}

function RenameSection() {
  const rename = useStore((st) => st.settings.rename)
  const format = useStore((st) => st.settings.format)
  const sample = useStore((st) => st.items.find((i) => i.id === st.selectedId) ?? st.items[0])
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  const inputRef = useRef<HTMLInputElement>(null)

  const example = useMemo(() => {
    const original = sample?.file.name ?? 'clip.mp4'
    const ext =
      format === 'original'
        ? (original.split('.').at(-1) ?? '').toLowerCase()
        : FORMAT_BY_ID[format].ext
    const video = sample?.meta?.video
    const name = renderName(rename.template, {
      original,
      n: rename.startAt,
      width: video?.width ?? DEFAULT_WIDTH,
      height: video?.height ?? DEFAULT_HEIGHT,
      format: ext,
      date: EXAMPLE_DATE,
      durationSec: sample?.meta?.durationSec ?? DEFAULT_DURATION,
      fps: video?.fps ?? DEFAULT_FPS,
      codec: video?.codec ?? DEFAULT_CODEC,
    })
    return { original, result: `${name}.${ext}` }
  }, [sample, rename, format])

  const insert = (token: string) => {
    const el = inputRef.current
    const t = rename.template
    const start = el?.selectionStart ?? t.length
    const end = el?.selectionEnd ?? t.length
    const before = t.slice(0, start)
    const after = t.slice(end)
    const lead = before && !TOKEN_SEPARATOR.test(before.at(-1) ?? '') ? '-' : ''
    const trail = after && !TOKEN_SEPARATOR.test(after[0] ?? '') ? '-' : ''
    const piece = lead + token + trail
    const caret = start + lead.length + token.length
    update((d) => void (d.rename.template = before + piece + after))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(caret, caret)
    })
  }

  return (
    <Section title="Rename">
      <Input
        ref={inputRef}
        aria-label="Name template"
        value={rename.template}
        spellCheck={false}
        onChange={(e) => update((d) => void (d.rename.template = e.target.value))}
      />
      <div className="chip-row">
        {NAME_TOKENS.map((t) => (
          <Tooltip key={t.token} content={t.label}>
            <Button size="sm" onClick={() => insert(t.token)}>
              <code>{t.token}</code>
            </Button>
          </Tooltip>
        ))}
      </div>
      {/\{n(:\d+)?\}/.test(rename.template) && (
        <Field label="Start at">
          <NumberField
            value={rename.startAt}
            min={0}
            max={100_000}
            format={INTEGER_FORMAT}
            disabled={locked}
            onValueChange={onInteger((v) => update((d) => void (d.rename.startAt = v)))}
          />
        </Field>
      )}
      <p className="example">
        <code className="jt-muted">{example.original}</code>
        <span aria-hidden> → </span>
        <code>{example.result}</code>
      </p>
    </Section>
  )
}

/** Where files go. Wide screens show it beside the run button; phones show it in the settings sheet. */
export function DestinationPicker() {
  const o = useStore((st) => st.settings.output)
  const count = useStore((st) => st.items.length)
  const folder = useStore((st) => st.outputFolder)
  const chooseFolder = useStore((st) => st.chooseFolder)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  const set = (v: Settings['output']['destination']) =>
    update((d) => void (d.output.destination = v))

  return (
    <div className="destination">
      <span className="destination-label">Save to</span>
      <SegmentedControl
        aria-label="Save to"
        disabled={locked}
        value={o.destination}
        options={[
          {
            value: 'folder',
            label: 'Folder',
            disabled: !supportsFolderOutput,
            title: supportsFolderOutput
              ? undefined
              : 'Saving to a folder needs Chrome, Edge or another Chromium browser',
          },
          { value: 'zip', label: 'ZIP' },
          { value: 'files', label: 'Downloads' },
        ]}
        onValueChange={set}
      />
      {o.destination === 'folder' ? (
        <div className="folder-row">
          <span className={folder ? undefined : 'jt-muted'}>
            {folder ? `Into “${folder.name}”` : 'Asks when you convert'}
          </span>
          <Button size="sm" variant="ghost" onClick={() => void chooseFolder()}>
            {folder ? 'Change' : 'Choose now'}
          </Button>
        </div>
      ) : (
        <p className="note">
          {o.destination === 'zip' && count !== 1
            ? 'Downloads as one ZIP file'
            : 'Each video downloads on its own'}
        </p>
      )}
    </div>
  )
}

function OutputSection() {
  const o = useStore((st) => st.settings.output)
  const update = useStore((st) => st.update)
  const isPhone = useIsPhone()
  if (!isPhone && o.destination !== 'folder') {
    return null
  }

  return (
    <Section title="Saving">
      <div className="dest-in-panel">
        <DestinationPicker />
      </div>
      {o.destination === 'folder' && (
        <Field label="If a file already exists">
          <Select<Settings['output']['conflict']>
            value={o.conflict}
            items={[
              { value: 'rename', label: 'Add a number' },
              { value: 'overwrite', label: 'Overwrite it' },
              { value: 'skip', label: 'Skip' },
            ]}
            onValueChange={(v) => v && update((d) => void (d.output.conflict = v))}
          />
        </Field>
      )}
    </Section>
  )
}

function MetadataSection() {
  const m = useStore((st) => st.settings.metadata)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  return (
    <Section title="Metadata" level={3}>
      <Switch
        label="Keep metadata"
        description="Stripped by default for privacy"
        checked={m.keep}
        disabled={locked}
        onCheckedChange={(v) => update((d) => void (d.metadata.keep = v))}
      />
    </Section>
  )
}

function FilesSection() {
  const o = useStore((st) => st.settings.output)
  const format = useStore((st) => st.settings.format)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  return (
    <Section title="Files" level={3}>
      {o.destination !== 'files' && (
        <Switch
          label="Keep subfolders"
          checked={o.keepStructure}
          disabled={locked}
          onCheckedChange={(v) => update((d) => void (d.output.keepStructure = v))}
        />
      )}
      {format === 'original' && (
        <Switch
          label="Keep original if smaller"
          description="Same format, same size, and re-encoding didn't help"
          checked={o.skipIfLarger}
          disabled={locked}
          onCheckedChange={(v) => update((d) => void (d.output.skipIfLarger = v))}
        />
      )}
    </Section>
  )
}

function EncodingSection() {
  const a = useStore((st) => st.settings.advanced)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  return (
    <Section title="Encoding" level={3}>
      <Field label="Hardware acceleration">
        <Select<HardwarePreference>
          value={a.hardware}
          disabled={locked}
          items={HARDWARE_ITEMS}
          onValueChange={(v) => v && update((d) => void (d.advanced.hardware = v))}
        />
      </Field>
      <Field label="Keyframe interval" description="Seconds between keyframes">
        <NumberField
          value={a.keyframeSec}
          min={0.5}
          max={10}
          step={0.5}
          suffix="s"
          disabled={locked}
          onValueChange={(v) => {
            if (v !== null) {
              update((d) => void (d.advanced.keyframeSec = v))
            }
          }}
        />
      </Field>
    </Section>
  )
}

function PerformanceSection() {
  const jobs = useStore((st) => st.settings.jobs)
  const update = useStore((st) => st.update)
  const locked = useRunLocksControls()
  const auto = autoJobCount()

  return (
    <Section title="Performance" level={3}>
      <Field label="Parallel jobs" description="Hardware encoders are scarce, so 1 job is safest.">
        <Select
          value={String(jobs)}
          disabled={locked}
          items={[
            { value: '0', label: `Auto (${auto})` },
            { value: '1', label: '1' },
            { value: '2', label: '2' },
            { value: '3', label: '3' },
          ]}
          onValueChange={(v) => v !== null && update((d) => void (d.jobs = Number(v)))}
        />
      </Field>
    </Section>
  )
}

function followWhileOpening(item: HTMLElement | null) {
  if (!item) {
    return
  }
  let scroller = item.parentElement
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
    scroller = scroller.parentElement
  }
  const panel = item.querySelector('.jt-accordion__panel')
  if (!scroller || !panel) {
    return
  }
  const pad = Number.parseFloat(getComputedStyle(scroller).scrollPaddingBottom) || 0
  const startedAt = performance.now()
  const step = () => {
    if (!item.hasAttribute('data-open')) {
      return
    }
    const box = scroller.getBoundingClientRect()
    const rect = item.getBoundingClientRect()
    const by = Math.min(rect.bottom - (box.bottom - pad), rect.top - box.top)
    if (by > 0) {
      scroller.scrollTop += by
    }
    const elapsed = performance.now() - startedAt
    if (elapsed < 1000 && (elapsed < 100 || panel.getAnimations().length > 0)) {
      requestAnimationFrame(step)
    }
  }
  requestAnimationFrame(step)
}

function AdvancedSection() {
  const itemRef = useRef<HTMLDivElement>(null)
  return (
    <Surface padding="none" className="advanced">
      <Accordion
        hiddenUntilFound
        onValueChange={(value, details) => {
          if (value.includes('advanced') && details.reason !== 'find-in-page') {
            followWhileOpening(itemRef.current)
          }
        }}
      >
        <AccordionItem value="advanced" ref={itemRef}>
          <AccordionHeader render={({ children, ...props }) => <h2 {...props}>{children}</h2>}>
            <AccordionTrigger>Advanced</AccordionTrigger>
          </AccordionHeader>
          <AccordionPanel className="advanced-body">
            <MetadataSection />
            <FilesSection />
            <EncodingSection />
            <PerformanceSection />
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
    </Surface>
  )
}

/** Video conversion settings sidebar, with presets above a fieldset locked while converting. */
export function SettingsPanel() {
  const running = useStore((s) => s.running)
  return (
    <>
      {running && <p className="note locked-note">Settings are locked while converting.</p>}
      <PresetBar />
      <fieldset disabled={running} className="settings-fields">
        <FormatSection />
        <ResizeSection />
        <FrameRateSection />
        <AudioSection />
        <GifSection />
        <RenameSection />
        <OutputSection />
        <AdvancedSection />
      </fieldset>
    </>
  )
}
