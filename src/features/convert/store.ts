import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { EngineError, toFailure } from '../../engine/errors'
import type { EngineFailure } from '../../engine/errors'
import type { CapabilityMatrix, VideoMeta } from '../../engine/protocol'
import { VideoRunner, autoJobCount } from '../../engine/runner'
import { FORMAT_BY_ID } from '../../shared/lib/formats'
import type { AudioCodec, OutputContainer, VideoCodec } from '../../shared/lib/formats'
import { DEFAULT_SETTINGS, mergeSettings } from '../../shared/lib/settings'
import type { Preset, Settings } from '../../shared/lib/settings'
import {
  FilesSink,
  FolderSink,
  ZipSink,
  ensureWritable,
  pickOutputFolder,
  supportsFolderOutput,
} from '../../shared/lib/sinks'
import type { Sink } from '../../shared/lib/sinks'
import { runBatch } from './batch'
import { commonRoot } from './intake'
import type { IntakeFile } from './intake'

export type ItemStatus = 'idle' | 'queued' | 'processing' | 'done' | 'skipped' | 'error'

export interface Item {
  id: number
  file: File
  relPath: string
  status: ItemStatus
  meta?: VideoMeta
  probeFailure?: EngineFailure
  progress?: number
  processedSeconds?: number
  outSize?: number
  outPath?: string
  outContainer?: OutputContainer
  outVideoCodec?: VideoCodec
  outAudioCodec?: AudioCodec
  width?: number
  height?: number
  remuxed?: boolean
  kept?: boolean
  targetMissBytes?: number
  usedSoftwareFallback?: boolean
  failure?: EngineFailure
  outBlobUrl?: string
}

export interface RunReport {
  ok: boolean
  cancelled: boolean
  /** Where the results went: individual downloads, a downloaded zip, a picked folder, or nowhere. */
  saved: { to: 'downloads' | 'zip' | 'folder' | 'none'; name?: string }
  total: number
  failed: number
  bytesIn: number
  bytesOut: number
  ms: number
  files: Array<{
    input: string
    status: ItemStatus
    output?: string
    container?: OutputContainer
    videoCodec?: VideoCodec
    audioCodec?: AudioCodec
    width?: number
    height?: number
    durationSec?: number
    size?: number
    remuxed?: boolean
    keptOriginal?: boolean
    targetMissBytes?: number
    usedSoftwareFallback?: boolean
    error?: string
  }>
}

export const runKey = (items: Array<Item>) => items.map((i) => i.id).join(',')

export interface RunStats {
  total: number
  done: number
  failed: number
  bytesIn: number
  bytesOut: number
  durationTotalSec: number
  processedSec: number
  startedAt: number
  finishedAt?: number
  jobs: number
  cancelled?: boolean
  /** The settings and items the run used, so the UI can tell when a re-run would differ. */
  settings: Settings
  itemIds: string
}

interface State {
  items: Array<Item>
  selectedId: number | null
  settings: Settings
  presets: Array<Preset>
  outputFolder: FileSystemDirectoryHandle | null
  /** A handle to where the latest videos came from, so save dialogs can open beside them (Chromium only). */
  sourceHandle: FileSystemHandle | null
  caps: CapabilityMatrix | null
  running: boolean
  stats: RunStats | null
  /** Shown once after a run ends, e.g. "Saved videos_processed.zip". */
  notice: string | null
  /** Phones show the settings as a sheet over the page. */
  settingsOpen: boolean
  /**
   * Set while the page uses settings from its link (`?f=mp4&q=high`). Those apply to this
   * visit only: `saved` is what stays in storage, so a shared link never overwrites preferences.
   */
  linkSettings: { saved: Settings } | null

  addFiles: (files: Array<IntakeFile>, source?: FileSystemHandle | null) => void
  removeItem: (id: number) => void
  clear: () => void
  select: (id: number | null) => void
  update: (fn: (s: Settings) => void) => void
  applyPreset: (preset: Preset) => void
  savePreset: (name: string) => void
  deletePreset: (id: string) => void
  chooseFolder: () => Promise<void>
  /** Use these settings for this visit without saving them. */
  useLinkSettings: (settings: Settings) => void
  /** Fetch the codec capability matrix once and cache it. */
  loadCapabilities: () => Promise<void>
  /**
   * Run the batch. With `save`, scripted callers skip the folder and save pickers:
   * `files` downloads each video, `zip` downloads one archive. An aborted `signal` stops the
   * run before it starts (e.g. while the zip sink is being created) and resolves `null`.
   */
  start: (opts?: { save?: 'files' | 'zip'; signal?: AbortSignal }) => Promise<RunReport | null>
  setSettingsOpen: (open: boolean) => void
  cancel: () => void
}

let nextId = 1
let activeSink: Sink | null = null
let cancelHook: (() => void) | null = null
let capsRequest: Promise<CapabilityMatrix> | null = null

const PREVIEW_BLOB_LIMIT = 150 * 1024 * 1024
const PROBE_CONCURRENCY = 2

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const initialSettings: Settings = {
  ...DEFAULT_SETTINGS,
  output: {
    ...DEFAULT_SETTINGS.output,
    destination: supportsFolderOutput ? 'folder' : 'zip',
  },
}

const MAX_JOBS = 3

function jobCount(settings: Settings): number {
  const requested = settings.jobs > 0 ? settings.jobs : autoJobCount()
  if (!Number.isFinite(requested) || requested <= 0) {
    return 1
  }
  return Math.max(1, Math.min(MAX_JOBS, Math.floor(requested)))
}

let onRunnerLimitChange: ((jobs: number) => void) | null = null

let sharedRunnerLimit = jobCount(initialSettings)

function createRunner(jobs: number): VideoRunner {
  return new VideoRunner({
    jobs,
    onLimitChange: (next) => {
      sharedRunnerLimit = next
      onRunnerLimitChange?.(next)
    },
  })
}

let sharedRunnerJobs = sharedRunnerLimit
let sharedRunner = createRunner(sharedRunnerJobs)

function syncRunnerJobs(settings: Settings) {
  const jobs = jobCount(settings)
  if (jobs === sharedRunnerJobs) {
    return
  }
  const previous = sharedRunner
  sharedRunnerJobs = jobs
  sharedRunnerLimit = jobs
  sharedRunner = createRunner(jobs)
  previous.dispose()
}

const pendingPatches = new Map<number, Partial<Item>>()
let flushScheduled = false

function patchItem(id: number, patch: Partial<Item>) {
  pendingPatches.set(id, { ...pendingPatches.get(id), ...patch })
  if (flushScheduled) {
    return
  }
  flushScheduled = true
  requestAnimationFrame(flushPatches)
}

function flushPatches() {
  flushScheduled = false
  if (!pendingPatches.size) {
    return
  }
  const patches = new Map(pendingPatches)
  pendingPatches.clear()
  useStore.setState((s) => ({
    items: s.items.map((item) => {
      const p = patches.get(item.id)
      return p ? { ...item, ...p } : item
    }),
  }))
}

const itemBlobUrls = new Map<number, string>()

function setItemBlobUrl(id: number, url: string | undefined) {
  const previous = itemBlobUrls.get(id)
  if (previous && previous !== url) {
    URL.revokeObjectURL(previous)
  }
  if (url) {
    itemBlobUrls.set(id, url)
  } else {
    itemBlobUrls.delete(id)
  }
}

function revokeAllBlobUrls() {
  for (const url of itemBlobUrls.values()) {
    URL.revokeObjectURL(url)
  }
  itemBlobUrls.clear()
}

function itemExists(id: number): boolean {
  return useStore.getState().items.some((item) => item.id === id)
}

interface ProbeJob {
  id: number
  file: File
}

const probeQueue: Array<ProbeJob> = []
let probesActive = 0

function pumpProbes() {
  while (probesActive < PROBE_CONCURRENCY && probeQueue.length > 0) {
    const job = probeQueue.shift()
    if (!job) {
      return
    }
    if (!itemExists(job.id)) {
      continue
    }
    probesActive += 1
    sharedRunner
      .probe(job.file, job.file.name)
      .then((meta) => {
        patchItem(job.id, { meta, probeFailure: undefined })
      })
      .catch((error: unknown) => {
        if (error instanceof EngineError && error.code === 'cancelled') {
          if (itemExists(job.id)) {
            probeQueue.push(job)
          }
          return
        }
        if (!itemExists(job.id)) {
          return
        }
        patchItem(job.id, {
          probeFailure: toFailure(error),
        })
      })
      .finally(() => {
        probesActive -= 1
        pumpProbes()
      })
  }
}

function enqueueProbe(id: number, file: File) {
  probeQueue.push({ id, file })
  pumpProbes()
}

function zipName(items: Array<Item>): string {
  const root = commonRoot(items.map((i) => i.relPath))
  return `${root ?? 'videos'}_processed.zip`
}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      items: [],
      selectedId: null,
      settings: initialSettings,
      presets: [],
      outputFolder: null,
      sourceHandle: null,
      caps: null,
      running: false,
      stats: null,
      notice: null,
      settingsOpen: false,
      linkSettings: null,

      useLinkSettings(settings) {
        const saved = get().linkSettings?.saved ?? get().settings
        set({ settings, linkSettings: { saved } })
        syncRunnerJobs(settings)
      },

      setSettingsOpen(open) {
        set({ settingsOpen: open })
      },

      async loadCapabilities() {
        if (get().caps) {
          return
        }
        capsRequest ??= sharedRunner.capabilities()
        try {
          const caps = await capsRequest
          set({ caps })
        } catch {
          capsRequest = null
        }
      },

      addFiles(files, source) {
        const { items } = get()
        const seen = new Set(items.map((i) => `${i.relPath}|${i.file.size}|${i.file.lastModified}`))
        const added: Array<Item> = []
        for (const { file, relPath } of files) {
          const key = `${relPath}|${file.size}|${file.lastModified}`
          if (seen.has(key)) {
            continue
          }
          seen.add(key)
          added.push({ id: nextId++, file, relPath, status: 'idle' })
        }
        if (!added.length) {
          return
        }
        const merged = [...items, ...added].sort((a, b) => collator.compare(a.relPath, b.relPath))
        set({ items: merged, selectedId: get().selectedId ?? added[0].id, notice: null })
        if (source) {
          set({ sourceHandle: source })
        }
        for (const item of added) {
          enqueueProbe(item.id, item.file)
        }
      },

      removeItem(id) {
        setItemBlobUrl(id, undefined)
        for (let i = probeQueue.length - 1; i >= 0; i--) {
          if (probeQueue[i].id === id) {
            probeQueue.splice(i, 1)
          }
        }
        set((s) => ({
          items: s.items.filter((i) => i.id !== id),
          selectedId: s.selectedId === id ? null : s.selectedId,
        }))
      },

      clear() {
        if (get().running) {
          return
        }
        revokeAllBlobUrls()
        probeQueue.splice(0)
        pendingPatches.clear()
        set({ items: [], selectedId: null, stats: null, notice: null, sourceHandle: null })
      },

      select(id) {
        set({ selectedId: id })
      },

      update(fn) {
        const next = structuredClone(get().settings)
        fn(next)
        set({ settings: next })
        syncRunnerJobs(next)
      },

      applyPreset(preset) {
        const { output, jobs } = get().settings
        const next = { ...mergeSettings(DEFAULT_SETTINGS, preset.settings), output, jobs }
        set({ settings: next })
        syncRunnerJobs(next)
      },

      savePreset(name) {
        const { output: _output, jobs: _jobs, ...rest } = get().settings
        const preset: Preset = {
          id: crypto.randomUUID(),
          name,
          settings: structuredClone(rest),
        }
        set((s) => ({ presets: [...s.presets, preset] }))
      },

      deletePreset(id) {
        set((s) => ({ presets: s.presets.filter((p) => p.id !== id) }))
      },

      async chooseFolder() {
        const folder = await pickOutputFolder(get().sourceHandle).catch(() => null)
        if (folder) {
          set({ outputFolder: folder })
        }
      },

      async start(opts = {}) {
        const state = get()
        if (state.running || !state.items.length) {
          return null
        }
        const settings = structuredClone(state.settings)
        const items = state.items
        syncRunnerJobs(settings)

        // WARNING: pickers need the click's user activation, so they must run before anything else is awaited.
        let sink: Sink
        try {
          if (opts.save === 'files') {
            sink = new FilesSink()
          } else if (opts.save === 'zip') {
            sink = await ZipSink.create(zipName(items), false)
          } else if (settings.output.destination === 'folder' && supportsFolderOutput) {
            let folder = state.outputFolder
            if (!folder) {
              folder = await pickOutputFolder(state.sourceHandle)
              set({ outputFolder: folder })
            } else if (!(await ensureWritable(folder))) {
              return null
            }
            sink = new FolderSink(folder, settings.output.conflict)
          } else if (settings.output.destination === 'files' || items.length === 1) {
            sink = new FilesSink()
          } else {
            sink = await ZipSink.create(zipName(items), true, state.sourceHandle)
          }
        } catch {
          return null
        }
        if (opts.signal?.aborted) {
          sink.abort()
          return null
        }

        revokeAllBlobUrls()
        activeSink = sink
        const durationTotalSec = items.reduce((n, i) => n + (i.meta?.durationSec ?? 0), 0)
        const stats: RunStats = {
          total: items.length,
          done: 0,
          failed: 0,
          bytesIn: 0,
          bytesOut: 0,
          durationTotalSec,
          processedSec: 0,
          startedAt: performance.now(),
          jobs: sharedRunnerLimit,
          settings: state.settings,
          itemIds: runKey(items),
        }
        set({
          running: true,
          notice: null,
          stats,
          items: items.map((i) => ({
            ...i,
            status: 'queued',
            progress: undefined,
            processedSeconds: undefined,
            outSize: undefined,
            outPath: undefined,
            outContainer: undefined,
            outVideoCodec: undefined,
            outAudioCodec: undefined,
            width: undefined,
            height: undefined,
            remuxed: undefined,
            kept: undefined,
            targetMissBytes: undefined,
            usedSoftwareFallback: undefined,
            outBlobUrl: undefined,
            failure: undefined,
          })),
        })

        let lastStatsPush = 0
        const pushStats = (force = false) => {
          const now = performance.now()
          if (!force && now - lastStatsPush < 100) {
            return
          }
          lastStatsPush = now
          set({ stats: { ...stats } })
        }

        const lastProcessed = new Map<number, number>()
        const onProgress = (index: number, progress: number, processedSeconds: number) => {
          const item = items[index]
          const previous = lastProcessed.get(index) ?? 0
          if (processedSeconds > previous) {
            stats.processedSec += processedSeconds - previous
          } else if (processedSeconds < previous) {
            stats.processedSec = Math.max(0, stats.processedSec - (previous - processedSeconds))
          }
          lastProcessed.set(index, processedSeconds)
          patchItem(item.id, { progress, processedSeconds })
          pushStats()
        }

        let cancelled = false
        try {
          const batch = runBatch(
            items.map((i) => ({
              relPath: i.relPath,
              name: i.file.name,
              file: i.file,
              meta: i.meta,
            })),
            settings,
            sharedRunner,
            sink,
            {
              onStart: (index) => patchItem(items[index].id, { status: 'processing', progress: 0 }),
              onProgress,
              onDone: (index, out) => {
                const item = items[index]
                stats.done += 1
                stats.bytesIn += item.file.size
                stats.bytesOut += out.skipped ? item.file.size : out.size
                let outBlobUrl: string | undefined
                if (
                  !out.skipped &&
                  out.bytes &&
                  out.bytes.byteLength > 0 &&
                  out.bytes.byteLength <= PREVIEW_BLOB_LIMIT
                ) {
                  const mime = FORMAT_BY_ID[out.container].mime
                  outBlobUrl = URL.createObjectURL(new Blob([out.bytes], { type: mime }))
                  setItemBlobUrl(item.id, outBlobUrl)
                } else {
                  setItemBlobUrl(item.id, undefined)
                }
                patchItem(item.id, {
                  status: out.skipped ? 'skipped' : 'done',
                  progress: 1,
                  processedSeconds: item.meta?.durationSec ?? out.durationSec,
                  outSize: out.skipped ? undefined : out.size,
                  outPath: out.path,
                  outContainer: out.container,
                  outVideoCodec: out.videoCodec,
                  outAudioCodec: out.audioCodec,
                  width: out.width,
                  height: out.height,
                  remuxed: out.remuxed,
                  kept: out.kept,
                  targetMissBytes: out.targetMissBytes,
                  usedSoftwareFallback: out.usedSoftwareFallback,
                  outBlobUrl,
                })
                pushStats()
              },
              onError: (index, failure) => {
                stats.failed += 1
                patchItem(items[index].id, { status: 'error', failure })
                pushStats()
              },
              onCancelled: (index) => {
                patchItem(items[index].id, {
                  status: 'idle',
                  progress: undefined,
                  processedSeconds: undefined,
                })
              },
            },
          )
          cancelHook = batch.cancel
          cancelled = (await batch.done).cancelled
        } catch (error) {
          activeSink = null
          sink.abort()
          flushPatches()
          set({ running: false })
          throw error
        } finally {
          cancelHook = null
        }

        let notice: string | null = null
        if (cancelled) {
          sink.abort()
          notice = 'Cancelled.'
        } else {
          try {
            await sink.finish()
            if (stats.done === 0) {
              notice = 'Nothing was saved'
            } else if (sink.kind === 'zip') {
              notice = `Saved ${zipName(items)}`
            } else if (sink.kind === 'folder') {
              notice = `Saved to folder “${get().outputFolder?.name}”`
            }
          } catch (error) {
            notice = `Couldn't finish writing output: ${error instanceof Error ? error.message : error}`
          }
        }
        activeSink = null
        stats.finishedAt = performance.now()
        stats.cancelled = cancelled
        flushPatches()
        set({ running: false, stats: { ...stats }, notice })

        const finished = get().items
        const report: RunReport = {
          ok: !cancelled && stats.failed === 0,
          cancelled,
          saved:
            sink.kind === 'zip'
              ? { to: 'zip', name: zipName(items) }
              : sink.kind === 'folder'
                ? { to: 'folder', name: get().outputFolder?.name }
                : sink.kind === 'none'
                  ? { to: 'none' }
                  : { to: 'downloads' },
          total: stats.total,
          failed: stats.failed,
          bytesIn: stats.bytesIn,
          bytesOut: stats.bytesOut,
          ms: Math.round(stats.finishedAt - stats.startedAt),
          files: finished.map((i) => ({
            input: i.relPath,
            status: i.status,
            output: i.outPath,
            container: i.outContainer,
            videoCodec: i.outVideoCodec,
            audioCodec: i.outAudioCodec,
            width: i.width,
            height: i.height,
            size: i.outSize,
            remuxed: i.remuxed,
            keptOriginal: i.kept || undefined,
            targetMissBytes: i.targetMissBytes,
            usedSoftwareFallback: i.usedSoftwareFallback || undefined,
            error:
              i.status === 'skipped' ? 'A file with this name already exists' : i.failure?.message,
          })),
        }
        return report
      },

      cancel() {
        cancelHook?.()
        sharedRunner.cancelAll()
        if (activeSink && activeSink.kind !== 'none') {
          activeSink.abort()
        }
      },
    }),
    {
      name: 'just-video-things',
      version: 1,
      partialize: (s) => ({ settings: s.linkSettings?.saved ?? s.settings, presets: s.presets }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<State>
        const settings = p.settings ? mergeSettings(current.settings, p.settings) : current.settings
        if (settings.output.destination === 'folder' && !supportsFolderOutput) {
          settings.output.destination = 'zip'
        }
        return { ...current, settings, presets: p.presets ?? [] }
      },
    },
  ),
)

onRunnerLimitChange = (jobs) => {
  const stats = useStore.getState().stats
  if (stats && stats.jobs !== jobs) {
    useStore.setState({ stats: { ...stats, jobs } })
  }
}
syncRunnerJobs(useStore.getState().settings)

/** The last run's stats while the list and settings still match it, so its results are what's on screen. */
export function useFreshStats(): RunStats | null {
  const stats = useStore((s) => s.stats)
  const settings = useStore((s) => s.settings)
  const items = useStore((s) => s.items)
  const running = useStore((s) => s.running)
  if (running || !stats?.finishedAt || stats.cancelled) {
    return null
  }
  if (stats.settings !== settings || stats.itemIds !== runKey(items)) {
    return null
  }
  return stats
}
