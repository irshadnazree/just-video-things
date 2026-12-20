# just video things: implementation plan (batch 1: Convert page)

`just-image-things` (image.ruxera.com) rebuilt for video. It keeps the same UI, layout, file structure, `just-things-ui` usage, oxc tooling and Cloudflare setup. Batch 1 ships only the home page (`/`): batch **compress and convert** videos locally in the browser.

Reference checkout: `~/code-things/just-image-things` (`main` @ `bb0d8c3`). In this doc, "image-things" means that repo, and a path like `image:src/...` points into it.

---

## 1. Scope

| In batch 1 | Out of batch 1 (deferred) |
|---|---|
| `/` Convert page: intake, settings dock, preview, file list, run bar | WebMCP (`src/agent/webmcp.ts`), `window.justVideoThings` API, `agent.html` |
| Video engine on WebCodecs (`mediabunny`) in a worker | `llms.txt` / `llms-full.txt` / AGENTS "agent guide" section |
| Containers: MP4, WebM, MKV, MOV, plus animated GIF output and audio-only outputs (M4A, MP3, WAV, Opus) | SEO: JSON-LD, OG/Twitter tags, `seo.ts`, `sitemap.xml`, `robots.txt`, `og-image.png`, `<noscript>` copy |
| Compress: quality level, bitrate, or target file size; resize; frame rate; audio options | Test suite: vitest, `__tests__/`, `vitest.config.ts` |
| Remux fast path (copy streams when no re-encode is needed) | Headless CLI (`cli/`), URL link settings (`flags.ts`; image-things parses these in `agent-api.ts`) |
| Presets (built-in plus user-saved), rename templates, output to folder, ZIP or downloads | Other tool pages (trim/cut, frames, GIF maker, etc.) and the "Tools" menu entries |
| 404 page + `not-found` feature (tiny, keeps router parity) | ffmpeg.wasm fallback for codecs WebCodecs can't decode (AVI/WMV/FLV/ProRes) |
| Cloudflare Workers static-assets deploy (`cf` CLI) at `video.ruxera.com` | Custom icons in just-things-ui (batch 1 uses inline SVG + native `<video controls>`) |

---

## 2. Parity contract (must match image-things)

| Area | Rule | Source of truth |
|---|---|---|
| File structure | Feature-first: `src/features/<feature>/`, shared codec engine in `src/engine/`, cross-feature code in `src/shared/{components,lib}/`; `main.tsx`, `Router.tsx`, `index.css` at `src/` root | `image:AGENTS.md` "Workflow & architecture" |
| Dependency direction | `features/*` → `engine/`, `shared/`; `engine/` → `shared/`; `shared/` imports neither; features never import each other | same |
| UI kit | Every control comes from `@irshadnazree/just-things-ui`. No local primitives. If something is missing, **stop and ask** so it gets added to just-things-ui first | `image:AGENTS.md` "UI components" |
| CSS | `src/index.css` only arranges the page and uses `--jt-*` tokens, with no restyling of kit internals | same |
| Theme | **Signal Index** (just-things-ui default): **no `data-jt-palette` attribute** on `<html>`, so Signal Index neutrals with the Liquid Sapphire accent. `theme-color` `#1845cd`, manifest `background_color` `#0d0e11` | `just-things-ui/README.md` "Palettes", `src/styles/tokens.css` |
| Lint | `oxlint.config.ts` copied **verbatim** from image-things (`@cloudflare/oxlint-config` + `@interfere/landmines` + jsx-a11y; `landmines/no-comments: error`) | `image:oxlint.config.ts` |
| Format | `.oxfmtrc.json` from `just-frame-things`, which matches image-things' code style: single quotes, no semis, width 100, trailing commas, sorted imports. Drop `docs` from its ignore list only if we want docs formatted (keep it) | `~/code-things/just-frame-things/.oxfmtrc.json` |
| TS | `tsconfig.json` / `tsconfig.app.json` / `tsconfig.node.json` verbatim (node project includes `vite.config.ts`, `cloudflare.config.ts`; drop `cli`) | image-things |
| Package manager | bun (`packageManager: bun@1.4.2`), `.npmrc` for GitHub Packages, `bunfig.toml` min-release-age with the kit exempt | image-things + frame-things |
| Comments | JSDoc on exports, `// WARNING:` only for real footguns, no casual `//` | `landmines/no-comments` |
| Hosting | Cloudflare Workers static assets via `cf` CLI (`cf build` / `cf deploy --prebuilt`), COOP/COEP isolation headers, `404-page` not-found handling | `image:cloudflare.config.ts`, `vite.config.ts`, `public/_headers` |

---

## 3. Key technical decisions

| # | Decision | Why | Rejected alternative |
|---|---|---|---|
| D1 | **Engine = `mediabunny` `Conversion` API (WebCodecs)**, run inside a dedicated Worker | Already a dependency in image-things (`video-frames`). Hardware-accelerated decode and encode, demux/mux for MP4/MOV/WebM/MKV, built-in resize/fps/bitrate/trim, `onProgress`, `cancel()`, automatic stream copy when no transcode is needed. ~100 KB, no WASM | **ffmpeg.wasm**: ~30 MB core, roughly 10–50× slower (software only), needs SharedArrayBuffer for MT. Keep it as a deferred fallback for inputs WebCodecs can't decode |
| D2 | **Concurrency = 1 file at a time by default** (setting: 1–3) | HW encoders are a shared, scarce resource (often 1–2 sessions). Parallel jobs usually slow down or get reclaimed (`QuotaExceededError`). image-things already copes with codec reclaim in `video-decode.ts` | Porting `WarmWorkerPool` sized to cores, which is right for WASM images and wrong for video |
| D3 | **Stream output to its destination** (`StreamTarget`) for folder output; `BufferTarget` (in-memory) for ZIP/downloads with a size guard | Videos can be GBs. Folder output on Chromium writes straight to `FileSystemWritableFileStream`, so memory stays flat | Buffering everything as image-things does (`sink.write(path, ArrayBuffer)`), which OOMs on large files |
| D4 | **MP4/MOV use `fastStart: 'in-memory'` when buffered, `'reserve'` when streamed**; WebM/MKV stream natively | Output plays progressively and stays seekable on the web | `fastStart: false` (moov at end, no progressive play) |
| D5 | **Remux fast path**: if the target container accepts the source codecs and no resize/fps/quality/bitrate change is requested, copy packets (no `forceTranscode`). The UI shows a "Remux · no re-encode" tag | MKV→MP4 or MOV→MP4 becomes near-instant and lossless | Always re-encoding |
| D6 | **Target-size mode** = bitrate from `(targetBytes·8·0.96 / duration) − audioBitrate`, one pass, plus at most **1 corrective re-run** if the result misses by more than 8% (mirrors `image:src/engine/target-size.ts` in spirit) | WebCodecs has no 2-pass. One correction lands most files within ±5% | Binary search (too slow for video) |
| D7 | **Even dimensions** (round down to /2) on every resize; never upscale unless asked | H.264/HEVC 4:2:0 needs even sizes. Same no-upscale rule as image-things | n/a |
| D8 | **Animated GIF output** = mediabunny `VideoSampleSink` → canvas resize → `gifenc` (already in image-things deps) inside the same worker; fps cap 15 by default, long-edge cap 480 by default | WebCodecs can't encode GIF; `gifenc` is tiny and proven in image-things | ffmpeg palettegen |
| D9 | **Codec availability is detected at runtime** (`canEncodeVideo`/`canEncodeAudio` + `OutputFormat#getSupportedVideoCodecs()`), and unsupported chips are disabled with a `Tooltip` reason | Browser and OS support varies (HEVC encode on Safari/macOS but rarely on Linux Chrome; AV1 encode is patchy) | Hard-coded tables |
| D10 | **Metadata stripped by default** (`tags: () => ({})`), with an opt-in "Keep metadata" switch. Rotation is applied (`allowRotationMetadata: false` when re-encoding) | Same privacy default as image-things (EXIF/GPS strip); phone videos stay upright | n/a |
| D11 | **"Keep original if larger"** (`skipIfLarger`) applies only when format = "Same as input", same as image-things semantics | Compressing must never make a file bigger | n/a |

Version pins: `mediabunny ^1.66.8`, `@irshadnazree/just-things-ui ^1.11.0`, `client-zip`, `gifenc`, `zustand`, `react ^19`; dev deps from frame-things (newer `cf ^1.0.0-rc.4`, `@cloudflare/vite-plugin ^2.0.0-rc.3`, `oxfmt ^0.83.0`, `oxlint ^1.97.0`, `typescript ~7.0.2`, `vite ^8.4.3`, `tsrs`). Check each is at least 1 day old (`bunfig.toml`).

---

## 4. Target file tree

Legend: **=** copy verbatim, **~** copy then adapt, **+** new, **-** not ported this batch.

```
just-video-things/
├── .gitignore                  = image-things
├── .npmrc                      = image-things (@irshadnazree → GitHub Packages, NODE_AUTH_TOKEN)
├── .oxfmtrc.json               = just-frame-things
├── .vscode/settings.json       ~ title/status bar recoloured to Sapphire (#1845cd / #12349a / #0d1f5c)
├── bunfig.toml                 = just-frame-things (minimumReleaseAge, kit exempt)
├── AGENTS.md                   + "Working on the code" section only (adapted from image-things; no agent guide yet)
├── README.md                   + short: what it is, formats table, features, dev commands
├── docs/PLAN.md                + this file
├── index.html                  ~ minimal head (title, description, theme-color, favicon, manifest, theme script), no SEO block
├── 404.html                    ~ minimal
├── cloudflare.config.ts        ~ name just-video-things, domain video.ruxera.com
├── vite.config.ts              ~ inputs: main + notFound; no agent mode; isolation headers; optimizeDeps exclude none
├── oxlint.config.ts            = image-things
├── package.json                ~ see §5.1
├── tsconfig.json               =
├── tsconfig.app.json           =
├── tsconfig.node.json          ~ drop "cli" from include
├── public/
│   ├── _headers                ~ assets cache + security/isolation headers (no llms Link headers)
│   ├── favicon.svg             + film-frame mark in Signal Index/Sapphire
│   └── manifest.webmanifest    ~ name, description, colours
└── src/
    ├── main.tsx                ~ no installAgentApi()
    ├── Router.tsx              ~ home + not-found only (no SEO, no WebMCP sync)
    ├── index.css               ~ same layout CSS; drop image-only bits (checker, compare-on-canvas), add video stage rules
    ├── vendor.d.ts             ~ keep only `gifenc` module decl
    ├── engine/                 # shared video engine (as image-things' engine/ is the shared image engine)
    │   ├── protocol.ts         + worker request/response types (probe, convert, preview, cancel, progress)
    │   ├── convert.worker.ts   + mediabunny Conversion runner + GIF path
    │   ├── runner.ts           + main-thread worker bridge: one job queue, N lanes (1–3), cancel, crash recovery
    │   ├── probe.ts            + read metadata (duration, dims, rotation, fps, codecs, bitrates, audio) via Input
    │   ├── plan.ts             + settings + probe → ConversionOptions (codec pick, size math, remux detection, even dims)
    │   ├── capabilities.ts     + cached canEncode* matrix per container/codec/resolution
    │   ├── target.ts           + output targets: BufferTarget vs StreamTarget(FileSystemWritableFileStream)
    │   ├── gif.ts              + VideoSampleSink → gifenc encoder
    │   └── audio.ts            + audio-only output formats; registers @mediabunny/mp3-encoder lazily
    ├── features/
    │   ├── convert/
    │   │   ├── ConvertPage.tsx     ~ same shell; Preview + FileList in workspace Surface
    │   │   ├── store.ts            ~ same zustand shape (items, settings, presets, run, stats, notice, settingsOpen); per-item progress %
    │   │   ├── batch.ts            ~ runBatch over engine/runner; naming, output paths, sinks
    │   │   ├── intake.ts           ~ same walkers/pickers; video extensions and MIME
    │   │   ├── preview.ts          + PreviewRunner: probe cache + optional N-second sample encode for size estimate
    │   │   └── components/
    │   │       ├── Intake.tsx       ~ AddButtons, DropOverlay, IntakeEmpty (video copy + icon)
    │   │       ├── FileList.tsx     ~ adds duration and resolution columns, per-row progress
    │   │       ├── Preview.tsx      ~ <video> before/after with compare slider + meta + estimate
    │   │       ├── RunBar.tsx       ~ progress by seconds processed, ETA, current file
    │   │       └── SettingsPanel.tsx ~ sections in §7
    │   └── not-found/
    │       └── NotFoundPage.tsx    ~ text tweaks
    └── shared/
        ├── components/
        │   ├── SiteHeader.tsx      ~ app="video", nav: Convert only, Source link → https://github.com/irshadnazree/just-video-things (repo to be created)
        │   ├── SettingsDock.tsx    =
        │   ├── controls.tsx        = (Section)
        │   ├── number-field.ts     = (INTEGER_FORMAT, onInteger)
        │   └── use-media-query.ts  =
        └── lib/
            ├── formats.ts          + containers, codecs, extensions, sniffing, MIME, resolveOutput()
            ├── settings.ts         + Settings, DEFAULT_SETTINGS, BUILTIN_PRESETS, mergeSettings (same merge fn)
            ├── naming.ts           ~ add {dur} {fps} {codec} tokens; rest identical
            ├── sinks.ts            ~ add streaming `open(path)` to the Sink interface (§6.4)
            ├── format-bytes.ts     ~ add formatBitrate, formatTimecode
            └── router.ts           ~ isHomePath, navigate, handleNavClick, usePathname (drop generate/video-frames)
```

Not ported: `src/agent/**`, `cli/**`, `agent.html`, `generate.html`, `video-frames.html`, `src/shared/lib/{flags,seo,agent-io}.ts`, `src/features/{generate,video-frames}/**`, all `__tests__/`, image `engine/` codecs, `svg.ts`, `public/{llms*.txt,robots.txt,sitemap.xml,og-image.png,_redirects}`.

---

## 5. Config files (Phase 0 detail)

### 5.1 `package.json`

```jsonc
{
  "name": "just-video-things",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "packageManager": "bun@1.4.2",
  "engines": { "node": "^22.23.0 || ^24.22.0 || ^26.12.0" },
  "scripts": {
    "dev": "vite --port 5503",            // 5502 = image, 5504 = frame; confirm free
    "build": "tsc -b && cf build --mode production",
    "preview": "vite preview",
    "deploy": "bun run build && cf deploy --prebuilt --mode production",
    "typecheck": "tsc -b",
    "lint": "oxlint .",
    "lint:fix": "oxlint . --fix",
    "format": "oxfmt --write .",
    "format:check": "oxfmt --check .",
    "check": "bun run lint && bun run format:check && bun run typecheck",
    "fix": "bun run lint:fix && bun run format"
  },
  "dependencies": {
    "@irshadnazree/just-things-ui": "^1.11.0",
    "@ui-sdk/core": "^0.1.0-beta.16",
    "@ui-sdk/react": "^0.1.0-beta.16",
    "client-zip": "^2.5.1",
    "gifenc": "^1.0.3",
    "@mediabunny/mp3-encoder": "^1.66.8",
    "mediabunny": "^1.66.8",
    "react": "^19.3.1",
    "react-dom": "^19.3.1",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "@cloudflare/oxlint-config": "^0.2.0",
    "@cloudflare/vite-plugin": "^2.0.0-rc.3",
    "@interfere/landmines": "^0.3.1",
    "@types/node": "^24.13.3",
    "@types/react": "^19.3.3",
    "@types/react-dom": "^19.3.0",
    "@vitejs/plugin-react": "^6.3.1",
    "cf": "^1.0.0-rc.4",
    "oxfmt": "^0.83.0",
    "oxlint": "^1.97.0",
    "tsrs": "7.1.0-beta.tsrs5",
    "typescript": "~7.0.2",
    "vite": "^8.4.3"
  }
}
```
No `test` script and no vitest this batch. The `check` script runs without tests (add `&& bun run test` when the suite lands). The pre-commit hook (`simple-git-hooks`) is deferred until the repo has git and tests.

### 5.2 `cloudflare.config.ts`

```ts
import { defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'just-video-things',
    compatibilityDate: '2026-12-01',
    assets: { notFoundHandling: '404-page' },
    domains: ['video.ruxera.com'],
  },
})
```
- Domain `video.ruxera.com` (confirmed). The `ruxera.com` zone already serves `image.`, so `cf deploy` can attach the custom domain.
- No bindings: the app is static, with zero server code.
- First deploy: `bun run deploy`. Check that `.cloudflare/output/v0/workers/default/assets/` holds `index.html`, `404.html`, `_headers`, then `curl -I https://video.ruxera.com/` should show COOP/COEP.

### 5.3 `vite.config.ts`

```ts
import { resolve } from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

export default defineConfig({
  plugins: [react(), cloudflare()],
  build: {
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        notFound: resolve(import.meta.dirname, '404.html'),
      },
    },
  },
  server: { headers: ISOLATION_HEADERS },
  preview: { headers: ISOLATION_HEADERS },
  worker: { format: 'es' },
})
```
Isolation headers are kept for parity, for `performance.measureUserAgentSpecificMemory`, and for a future MT ffmpeg.wasm fallback. They cost nothing because every asset is same-origin.

### 5.4 `public/_headers`

```
/assets/*
  Cache-Control: public, max-age=31536000, immutable

/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
```

### 5.5 `index.html` (minimal, no SEO this batch)
- `<html lang="en">` with **no `data-jt-palette`** (Signal Index).
- `<title>just video things: Batch Video Converter & Compressor</title>`, one `description`, `theme-color #1845cd`, favicon, manifest.
- The no-flash theme script, byte-for-byte from image-things (the `themeScript` string from just-things-ui).
- `<div id="root">` + `<script type="module" src="/src/main.tsx">`.

### 5.6 `oxlint.config.ts`, `.oxfmtrc.json`, tsconfigs
Copy as described in §2. After copying, run `bun run format` once so every ported file matches oxfmt. Image-things was never oxfmt-formatted: its one-line `if (x) { return }` blocks will expand, which is expected.

---

## 6. Engine design (`src/engine/`)

### 6.1 Protocol (`protocol.ts`)
```ts
type EngineRequest =
  | { type: 'probe'; id: number; file: Blob }
  | { type: 'convert'; id: number; file: Blob; name: string; settings: Settings; target: TargetSpec }
  | { type: 'preview'; id: number; file: Blob; settings: Settings; at: number; seconds: number }
  | { type: 'cancel'; id: number }
  | { type: 'capabilities' }

type EngineResponse =
  | { type: 'probe'; id: number; meta: VideoMeta }
  | { type: 'progress'; id: number; progress: number; processedSeconds: number }
  | { type: 'done'; id: number; result: ConvertResult }          // bytes (transferred) unless streamed
  | { type: 'preview'; id: number; result: PreviewResult }
  | { type: 'capabilities'; matrix: CapabilityMatrix }
  | { type: 'error'; id: number; message: string; code: EngineErrorCode }

interface VideoMeta {
  container: InputContainer; durationSec: number; sizeBytes: number
  video?: { codec: string | null; width: number; height: number; rotation: 0 | 90 | 180 | 270; fps: number; bitrate?: number; hdr?: boolean; decodable: boolean }
  audio?: { codec: string | null; channels: number; sampleRate: number; bitrate?: number; decodable: boolean }
}
interface ConvertResult {
  bytes?: ArrayBuffer; size: number; container: OutputContainer
  videoCodec?: VideoCodec; audioCodec?: AudioCodec
  width: number; height: number; durationSec: number
  remuxed: boolean; keptOriginal: boolean
}
type EngineErrorCode = 'unsupported-input' | 'no-encoder' | 'decode-failed' | 'encode-failed' | 'out-of-memory' | 'cancelled'
```

### 6.2 Worker (`convert.worker.ts`)
1. `Input({ source: new BlobSource(file), formats: ALL_FORMATS })`, then probe and `plan(settings, meta, caps)` → `ConversionOptions | GifPlan`.
2. `Output({ format: makeOutputFormat(container, fastStart), target })`, then `Conversion.init(...)`. If `!isValid`, map `discardedTracks[].reason` to a human message (e.g. "This browser can't decode HEVC").
3. `conversion.onProgress = (p, t) => post({ type: 'progress', ... })`, throttled to about 10 Hz.
4. Cancel calls `conversion.cancel()` and the worker posts `cancelled`; the main side marks the item `idle`.
5. HW failure: on `EncodingError`/`OperationError`, retry once with `hardwareAcceleration: 'prefer-software'` (reuse the image-things `decideDecodeRetry` idea from `image:src/features/video-frames/worker/video-decode.ts`, simplified).
6. Keep-original: when format = original and `skipIfLarger` and output ≥ input, return the original bytes with `keptOriginal: true`.

### 6.3 Runner (`runner.ts`)
- Replaces image-things' `WorkerPool`/`WarmWorkerPool`. It keeps one long-lived worker per lane (default 1 lane), a FIFO queue, and `cancelAll()`.
- Worker crash or OOM: respawn, reduce lanes to 1, and retry the job once (same "pool shrinks itself" behaviour as image-things).
- `capabilities()` is computed once per session, cached in memory, and drives the UI chip states.

### 6.4 Sinks (`shared/lib/sinks.ts`)
Extend the image-things `Sink` interface without breaking it:
```ts
interface Sink {
  readonly kind: 'folder' | 'zip' | 'files' | 'none'
  write(path: string, data: ArrayBuffer): Promise<WriteOutcome>
  /** Optional streaming write; FolderSink implements it so large videos never sit in memory. */
  open?(path: string): Promise<{ path: string; skipped: boolean; stream?: WritableStream<Uint8Array> }>
  finish(): Promise<void>
  abort(): void
}
```
- **FolderSink**: `open()` resolves conflicts (rename/overwrite/skip), creates the file handle, and returns `createWritable()`. The worker receives the `WritableStream` (transferable) and the `StreamTarget` writes into it, so the main thread is never involved.
- **ZipSink / FilesSink**: buffered (`write`). Guard: if the estimated output exceeds about 1.5 GB (or 40% of `deviceMemory` when known), warn in the RunBar notice and suggest folder output.
- `MemorySink` is kept only if the agent batch needs it. Drop it now.

### 6.5 Planning rules (`plan.ts`)
- **Container → allowed codecs**: `new XOutputFormat().getSupportedVideoCodecs()` ∩ `caps.video`. Preference order for Auto: MP4/MOV `avc → hevc → av1`; WebM `vp9 → av1 → vp8`; MKV `avc → vp9 → av1`. Audio Auto: MP4/MOV `aac → opus`; WebM `opus → vorbis`; MKV `opus → aac`.
- **Resize**: same modes and the same math as image-things (`none | longEdge | maxWidth | maxHeight | fit | percent`, `allowUpscale`), applied to the rotation-corrected size, then rounded to even.
- **Frame rate**: `keep | 60 | 30 | 24 | 15`, never raised above the source.
- **Rate control**: `quality` → `QUALITY_VERY_LOW…VERY_HIGH`; `bitrate` → kbps × 1000; `size` → D6.
- **Remux detection** (D5): when container differs or is equal, every source codec is in the target's supported list, resize = none, fps = keep, rate mode = quality at "Keep" (a sentinel), and audio = keep, then `forceTranscode` stays unset and `remuxed: true`.
- **Audio-only outputs**: `discard: true` on video. M4A = `Mp4OutputFormat` (AAC, `.m4a`, MIME `audio/mp4`); MP3 = `Mp3OutputFormat` + `registerEncoder(Mp3Encoder)` from `@mediabunny/mp3-encoder` (loaded with dynamic `import()` only when needed, since no browser encodes MP3 natively); WAV = `WavOutputFormat` (`pcm-s16`); Opus = `OggOutputFormat` (`opus`, `.opus`). Copy the audio stream when it's already the target codec (e.g. AAC→M4A). Files with no audio track fail with "No audio track to extract". Resize, frame rate, codec and GIF settings are hidden.
- **Audio**: `keep` (copy if compatible, else transcode at 128 kbps), `reencode` (codec + bitrate 64–320 + mono switch), or `remove` (`discard: true`).
- **Metadata** (D10) and **rotation** (bake in when transcoding).

---

## 7. Feature: Convert page (`src/features/convert/`)

### 7.1 Layout (identical skeleton to `image:ConvertPage.tsx`)
```
.app
├── SiteHeader(current="/", badge "Runs locally", title "Videos are processed with WebCodecs in your browser")
├── SettingsDock(open, onOpenChange, footer=<RunBar/>)  → SettingsPanel
├── main.main
│   ├── hasItems ? Surface.workspace[ Preview, FileList ] : IntakeEmpty
└── DropOverlay
```
Phones (≤720px) get the right-hand `Sheet` plus a sticky RunBar, exactly as in image-things (`SettingsDock`, `useIsPhone`).

### 7.2 Settings model (`shared/lib/settings.ts`)
```ts
type VideoContainer = 'mp4' | 'webm' | 'mkv' | 'mov' | 'gif'
type AudioContainer = 'm4a' | 'mp3' | 'wav' | 'opus'
type OutputContainer = VideoContainer | AudioContainer
type QualityLevel = 'very-low' | 'low' | 'medium' | 'high' | 'very-high'

interface Settings {
  format: OutputContainer | 'original'
  videoCodec: 'auto' | 'avc' | 'hevc' | 'vp9' | 'av1' | 'vp8'
  rate: { mode: 'quality' | 'bitrate' | 'size'; quality: QualityLevel; bitrateKbps: number; targetMB: number }
  resize: { mode: ResizeMode; width: number; height: number; longEdge: number; percent: number; allowUpscale: boolean }
  frameRate: 'keep' | 60 | 30 | 24 | 15
  audio: { mode: 'keep' | 'reencode' | 'remove'; codec: 'auto' | 'aac' | 'opus'; bitrateKbps: number; mono: boolean }
  gif: { fps: number; longEdge: number; colors: number; loop: boolean }
  rename: { template: string; startAt: number }
  metadata: { keep: boolean }
  advanced: { hardware: 'no-preference' | 'prefer-hardware' | 'prefer-software'; keyframeSec: number }
  output: { destination: Destination; keepStructure: boolean; skipIfLarger: boolean; conflict: ConflictPolicy }
  /** 0 = automatic (1). */
  jobs: number
}
```
Defaults: `mp4`, `auto` codec, quality `medium`, resize none, fps keep, audio keep, GIF 15 fps / 480 px / 256 colours, `{name}`, metadata stripped, hardware no-preference, keyframe 2 s, destination folder if supported else zip.

**Built-in presets** (`BUILTIN_PRESETS`, same `Preset` type and `mergeSettings` as image-things):

| id | Name | Settings |
|---|---|---|
| `web` | Web: MP4 H.264, 1080p | mp4 · avc · quality medium · longEdge 1920 |
| `compress` | Compress, keep format | original · quality medium · skipIfLarger |
| `discord` | Under 10 MB (Discord) | mp4 · avc · size 9.5 MB · audio aac 96 kbps · longEdge 1280 |
| `iphone` | iPhone MOV to MP4 | mp4 · remux when possible (no resize, rate "keep") |
| `smallest` | Smallest: AV1 WebM | webm · av1 · quality low (disabled with a reason if AV1 encode is unavailable) |
| `gif` | Animated GIF | gif · 15 fps · 480 px |
| `mute` | Remove audio | original · audio remove · remux |
| `audio` | Extract audio (M4A) | m4a · copy AAC when possible, else AAC 192 kbps |
| `mp3` | Extract audio (MP3) | mp3 · 192 kbps |

### 7.3 Settings panel sections (mirrors `image:SettingsPanel.tsx` order)

| image-things section | video section | just-things-ui controls |
|---|---|---|
| PresetBar | PresetBar (same, incl. SavePresetDialog) | `Select`, `Button`, `Dialog*`, `Field`, `Input` |
| Format (chips + quality slider + lossless/effort) | **Format**: container `ChipGroup` in two groups: **Video** (MP4, WebM, MKV, MOV, GIF, Same as input) and **Audio only** (M4A, MP3, WAV, Opus); **Codec** `ChipGroup` (Auto, H.264, HEVC, VP9, AV1) with disabled+`Tooltip` for unsupported; **Compression** `SegmentedControl` (Quality / Bitrate / File size) → `Slider` (5 stops) · `NumberField` kbps · `NumberField` MB | `ChipGroup`, `SegmentedControl`, `Slider`, `NumberField`, `Tooltip`, `Field` |
| Resize | **Resize**: same modes plus quick chips 2160/1440/1080/720/480 (longEdge), `allowUpscale` switch, no filter select | `Select`, `NumberField`, `ChipGroup`, `Switch` |
| (n/a) | **Frame rate** `ChipGroup` (Keep, 60, 30, 24, 15) | `ChipGroup` |
| (n/a) | **Audio** `SegmentedControl` (Keep / Re-encode / Remove) → codec `ChipGroup`, bitrate `Select` (64/96/128/192/256/320), Mono `Switch` | |
| GIF/ICO-specific blocks | **GIF** (only when format = gif): fps, long edge, colours, loop. **Audio only** (when an audio format is picked): bitrate `Select` (not for WAV), Mono `Switch`; Codec/Resize/Frame rate/GIF sections hide | `NumberField`, `Select`, `Switch` |
| Rename | Rename (same component; tokens + `{dur}` `{fps}` `{codec}`) | `Input`, `Button`, `NumberField` |
| Output | Output (same: destination picker, conflict) | `SegmentedControl`, `Select` |
| Advanced (Accordion): Metadata, Output options, Performance | Advanced: Metadata (`Switch` keep), Output options (keep structure, keep original if larger), **Encoding** (hardware preference `Select`, keyframe interval `NumberField`), **Performance** (parallel jobs 1–3) | `Accordion*`, `Switch`, `Select` |

The locked-while-running fieldset, the "Settings are locked while converting." note, and the `followWhileOpening` accordion scroll are all ported unchanged.

### 7.4 Intake (`intake.ts`, `components/Intake.tsx`)
- Same walkers (DataTransfer entries, `showOpenFilePicker`/`showDirectoryPicker`, `webkitdirectory` fallback, `sourceHandle`), with the filter switched to video extensions: `mp4 m4v mov qt webm mkv mka ogv ogg avi wmv flv 3gp 3g2 ts mts m2ts mpg mpeg`. Non-demuxable inputs are accepted and then fail in probe with a clear "Not supported in the browser yet" row error.
- Paste: accept `video/*` clipboard files.
- Empty state: `EmptyState` with an inline-SVG film icon (same pattern as the image one), the title "Drop videos or whole folders", the description "Convert and compress in bulk. Everything runs on this device; nothing is uploaded.", and a footer listing `MP4 · MOV · WebM · MKV · M4V · 3GP · OGV`.

### 7.5 File list (`components/FileList.tsx`)
- Same virtualised rows (`ROW_HEIGHT 40`, overscan), status icons (`Spinner`, `CheckIcon`, `XIcon`, `MinusIcon`), remove button, stale/outdated state, list toolbar with AddButtons (compact) and Clear.
- Columns: status · name · **duration** · **resolution** · input size · output (size + delta, or a `Tag` of container/codec, or a "remux" `Tag`).
- While processing, the row shows `Progress` (per-file %) instead of the output cell.
- Probe runs lazily (on add, queued, max 2 concurrent) to fill duration/resolution and flag undecodable files early.

### 7.6 Preview (`preview.ts`, `components/Preview.tsx`)
- **v1 (Phase 3)**: a source `<video controls muted playsInline>` from `URL.createObjectURL` (revoked on change), plus a meta bar: container · codecs · W×H · fps · duration · bitrate · audio, and the **planned output** line (e.g. "→ MP4 · H.264 · 1280×720 · ~38 MB est." using the bitrate estimate). After a run, a Before/After `SegmentedControl` switches the player to the output blob when it's in memory.
- **v1.1 (Phase 5)**: "Sample" button (and auto when idle, debounced like `CONTINUOUS_DEBOUNCE_MS`) encodes a 3 s clip from the current playhead with the current settings (`trim`, `execute()`), giving (a) a measured size estimate extrapolated to the full duration and (b) a side-by-side/compare-slider of that frame range using two synced `<video>` elements in the existing `.compare-handle` UI.
- Collapse/expand, `useFadePresence` and the loader/spinner are ported from image-things.
- `jsx-a11y/media-has-caption` is on: add an empty `<track kind="captions" />` for user media (same approach the video-frames page uses; check `image:VideoFramesPage.tsx`).

### 7.7 Run bar (`components/RunBar.tsx`)
- Same structure: summary text + Settings button, DestinationPicker, notice, primary button.
- Summary example: `MP4 · H.264 · quality medium · 720p · as ZIP`, or `Remux to MP4 · to a folder`.
- Button: `Convert 3 videos to MP4` / `Compress 3 videos` (format original) / `Convert 3 videos again`.
- Running: `Progress` value = Σ processedSeconds / Σ duration (time-weighted, not file count), with stats "**2** of 5 converted · 01:12 of 08:40 processed" and an ETA from the media-seconds rate. Cancel stops the current file and drops the queue.

### 7.8 Store (`store.ts`)
Keep the image-things store shape and behaviour: rAF-batched `patchItem`, the `persist` key `just-video-things` (settings + presets only), `useFreshStats`, picker-before-await (user-activation `// WARNING:`), and `clear` blocked while running. The `RunReport` is still produced because it costs nothing and the agent batch will need it. Additions: `item.meta?: VideoMeta`, `item.progress?: number`, and a `caps: CapabilityMatrix | null` loaded on mount.

---

## 8. UI and component gaps (just-things-ui 1.11.0)

| Need | Available? | Plan |
|---|---|---|
| Play/Pause/Film/Video icons | No (`ImageIcon` exists, no video icons) | **Decided:** the empty state uses an inline SVG (same as image-things' `IntakeEmpty`), and playback uses native `<video controls>` / `<audio controls>` for audio outputs. No kit changes this batch, and no local icon components beyond that one inline empty-state SVG |
| Per-row inline progress | `Progress` yes | Use it as-is (check it fits a 40 px row; size it from `index.css` layout only) |
| Video player chrome | No | Native controls. A custom player is out of scope |
| Disabled chip with reason | `ChipGroup` + `Tooltip` | Confirm `ChipGroup` supports per-option `disabled`. If not, **stop and request it in just-things-ui** |

---

## 9. Phases, tasks and acceptance

Each phase ends with: `bun run lint && bun run format:check && bun run typecheck && bun run build`, then a browser check of `bun run dev` at 1440 px and 390 px, dark and light. Record what was actually verified.

### Phase 0: Scaffold and tooling (0.5 day)
1. `git init`, `.gitignore`, `.npmrc`, `bunfig.toml`, `.vscode/settings.json`.
2. Config files from §5 (`package.json`, oxlint, oxfmt, tsconfigs, vite, cloudflare, `_headers`, `manifest.webmanifest`, `favicon.svg`, `index.html`, `404.html`).
3. `bun install` (needs `NODE_AUTH_TOKEN` for GitHub Packages).
4. `src/main.tsx`, `Router.tsx`, `index.css` (copied whole and pruned later), `shared/**` copied (SiteHeader adapted, router trimmed), `features/not-found`, and a placeholder `ConvertPage` that renders header + dock + empty state.
5. `AGENTS.md` (code section) + `README.md` stub.

**Accept:** the dev server shows "just **video** things" in Signal Index colours, the theme toggle works, `/nope` renders the 404, and lint/format/typecheck/build are green. `bun run build` produces `.cloudflare/output/...` with `_headers`.

### Phase 1: Domain model (0.5 day)
`shared/lib/formats.ts` (containers, codecs, extensions, MIME, sniff via mediabunny `Input.getFormat()` with extension fallback), `settings.ts` (types, defaults, presets, `mergeSettings`), `naming.ts` (+ tokens), `format-bytes.ts` (+ bitrate/timecode).

**Accept:** typecheck green, with no UI change yet.

### Phase 2: Engine spike, then the real engine (2–3 days)
1. **Spike (½ day, throwaway page)**: convert one MOV(HEVC)→MP4(H.264) 720p, one MKV→MP4 remux, one MP4→WebM(VP9) in Chrome, Safari and Firefox. Log the capability matrix, speed (×realtime) and output validity (plays in `<video>`). Write the results to `docs/engine-spike.md`.
2. `protocol.ts`, `capabilities.ts`, `probe.ts`, `plan.ts`, `target.ts`, `convert.worker.ts`, `runner.ts`, `gif.ts`.
3. HW→SW retry, cancel, keep-original, and target-size correction pass.

**Accept:** from the dev console, `runner.convert(file, settings)` produces playable files for the spike matrix; cancel stops within 1 s; a 1 GB+ file to folder output keeps the tab under about 500 MB of memory (Chrome task manager).

### Phase 3: Convert page MVP (2–3 days)
1. `intake.ts` + `Intake.tsx` (pickers, drop, paste, empty state).
2. `store.ts` + `batch.ts` (runBatch over runner, naming, conflicts, sinks incl. streaming FolderSink).
3. `FileList.tsx` (probe columns, progress rows), `RunBar.tsx`, `SettingsPanel.tsx` (all §7.3 sections), `Preview.tsx` v1.
4. `index.css`: drop image-only rules (`.checker`, canvas-specific preview rules, `.frame-*`, `.video-setup*`) and add `.preview-video` stage rules (aspect-ratio box, `object-fit: contain`). Layout breakpoints stay the same (720 / 1100 / 480).

**Accept** (manual, both widths, both themes):
- Add 3 mixed files + 1 folder; rows show duration and resolution; an unsupported AVI shows an error row.
- Each preset runs end to end; ZIP, folder and downloads all work; folder conflict rename/skip/overwrite behave like image-things.
- Remux shows the tag and finishes in under 2 s for a 200 MB MKV.
- Settings persist across reloads; user presets save and delete.
- Phone: the settings sheet opens from the RunBar, and the sticky RunBar never covers list rows.

### Phase 4: Compression polish, GIF and audio-only (2–2.5 days)
- Target-size mode with the correction pass; show "Target 9.5 MB → got 9.31 MB" in the row tooltip.
- GIF output path.
- Audio-only outputs (M4A, MP3, WAV, Opus) incl. lazy MP3 encoder load; the Preview shows `<audio controls>` for audio results.
- Large-output guard for ZIP/downloads.
- Disabled codec chips with reasons; "Smallest" preset falls back with a notice when AV1 is unavailable.

**Accept:** the Discord preset lands 10 test clips (10 s–3 min) within 9–10 MB; a GIF from a 10 s clip is under 5 MB at defaults; M4A/MP3/WAV/Opus extracts play in Chrome and Safari, and M4A from an AAC source is a stream copy (finishes in under 1 s for a 10 min clip).

### Phase 5: Preview v1.1 (1–2 days)
Sample encode, estimate, compare slider with synced videos.

**Accept:** changing quality updates the estimate within about 2 s on a 1080p clip; scrubbing stays responsive.

### Phase 6: Hardening and deploy (1 day)
- Error copy for every `EngineErrorCode`; HDR source note ("HDR is tone-mapped to SDR" if that turns out true in the spike); rotation correctness (portrait iPhone clip).
- Run the `fix-layout-shift` and `break-ui` passes (long names, 500 files, zero-duration files).
- Single review pass on the full diff (Opus high), one fix pass.
- `bun run deploy` → verify `https://video.ruxera.com/` headers (COOP/COEP, nosniff, asset caching), 404 handling, and a real conversion on the live site.

**Total: about 8.5–12.5 working days.**

---

## 10. Execution and delegation (for whoever runs this)
- One orchestrator, one worktree. The orchestrator owns `package.json`, the lockfile, `index.css`, `settings.ts`, `formats.ts`, `protocol.ts` and `AGENTS.md`.
- After Phase 1 freezes types (`Settings`, `VideoMeta`, `EngineRequest/Response`, `Sink`), Phase 2 (engine) and Phase 3 UI components can fan out to 2–3 workers with exclusive file lists:
  - W1: `src/engine/**`
  - W2: `intake.ts`, `Intake.tsx`, `FileList.tsx`
  - W3: `SettingsPanel.tsx`, `RunBar.tsx`, `Preview.tsx`
  - The orchestrator does `store.ts`, `batch.ts`, `sinks.ts`.
- Workers run only lint and typecheck on their own files; the orchestrator runs the full check and the browser pass.

---

## 11. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Firefox/Safari WebCodecs encoder gaps (HEVC/AV1 encode, Firefox HEVC decode) | Some formats unavailable per browser | Runtime capability matrix (D9), disabled chips with reasons, H.264 always the default |
| Large files OOM with ZIP/download outputs | Tab crash | Stream to folder (D3), size guard, recommend folder on Chromium |
| HW encoder reclaimed or failing mid-batch | File fails | Single lane by default, one SW retry, then a row error and continue |
| Target-size accuracy | Over-limit uploads | 4% headroom + one correction pass; show the actual size |
| Codecs WebCodecs can't decode (ProRes, AVI/WMV/FLV) | Unsupported inputs | Clear error now; ffmpeg.wasm fallback in a later batch |
| VFR sources / audio drift after fps change | A/V sync | Spike checks VFR phone clips; keep fps "Keep" by default |
| HDR (HLG/PQ) iPhone video | Washed-out output | Spike verifies; note in UI or force SDR tone-map if mediabunny supports it |
| Formatting churn from first oxfmt run over ported code | Noisy diffs | Run `bun run format` once in Phase 0 before any logic changes |

---

## 12. Decisions (answered 2026-12-21)
1. **Domain**: `video.ruxera.com`.
2. **Repo**: `irshadnazree/just-video-things` on GitHub. It doesn't exist yet: `git init` locally in Phase 0, and create the remote before the first push or deploy. The SiteHeader Source link points there from the start.
3. **Audio-only outputs**: in batch 1 (M4A, MP3, WAV, Opus), Phase 4.
4. **GIF output**: in batch 1, Phase 4.
5. **Icons**: inline SVG for the empty state + native media controls. No just-things-ui changes this batch.

---

## 13. Deferred to later batches
WebMCP + `window.justVideoThings` + llms docs · SEO (JSON-LD, OG, sitemap, noscript, `seo.ts`) · vitest suite (`batch`, `plan`, `naming`, `formats`, `sinks`, runner) + pre-commit hook · headless CLI · URL link settings (`flags.ts`) · ffmpeg.wasm fallback · Tools menu pages (trim/cut, merge, frames, GIF maker, subtitles burn-in) · per-file trim in the preview.
