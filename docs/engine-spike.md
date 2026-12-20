# Engine spike results (Phase 2)

Measured on 2026-12-21 in the T3 Code embedded Chromium browser (macOS arm64, Apple Silicon) served from `http://localhost:5503/` with COOP/COEP cross-origin isolation enabled. Test clips were generated with `ffmpeg 9.1` (`testsrc2` + 48 kHz `sine`).

Safari and Firefox were not tested in this local environment.

## Runtime capability matrix

| Type | Codec | Supported | Notes |
|---|---|---|---|
| Video | H.264 (`avc`) | Yes | Tested at 1280×720 |
| Video | HEVC (`hevc`) | Yes | Tested at 1280×720 |
| Video | VP9 (`vp9`) | Yes | Tested at 1280×720 |
| Video | AV1 (`av1`) | Yes | Tested at 1280×720 |
| Video | VP8 (`vp8`) | Yes | Tested at 1280×720 |
| Audio | AAC (`aac`) | Yes | Native WebCodecs |
| Audio | Opus (`opus`) | Yes | Native WebCodecs |
| Audio | Vorbis (`vorbis`) | No | `Vorbis audio encoding is not available in this browser.` |
| Audio | MP3 (`mp3`) | Yes | Lazy `@mediabunny/mp3-encoder` (LAME) fallback chunk |
| Audio | PCM 16-bit (`pcm-s16`) | Yes | Built-in WAV mux |

## Conversion matrix

| Case | Input | Output | Time | Speed | Result / Playability |
|---|---|---|---|---|---|
| MOV(HEVC) → MP4(H.264) 720p | 961 KB | 1.27 MB | 554 ms | 7.24× | Playable (`4.01s 1280×720`) |
| MKV(H.264) → MP4 remux | 3.82 MB | 3.82 MB | 14 ms | 285.71× | `remuxed: true`, playable (`4.00s 1280×720`) |
| MP4(1080p) → WebM(VP9) 720p | 8.34 MB | 875 KB | 377 ms | 10.64× | Playable (`4.02s 1280×720`) |
| MKV → GIF (15 fps, 480 px) | 3.82 MB | 801 KB | 1,061 ms | 3.77× | Valid `GIF89a` (`480×270`) |
| MOV → M4A (AAC copy) | 961 KB | 65 KB | 4 ms | 1,002.67× | `remuxed: true`, playable (`4.01s`) |
| MOV → MP3 (lazy LAME) | 961 KB | 98 KB | 42 ms | 95.49× | Playable (`4.03s`) |
| MOV → WAV (PCM) | 961 KB | 385 KB | 11 ms | 364.61× | Playable (`4.01s`) |
| MOV → Opus (Ogg) | 961 KB | 66 KB | 17 ms | 235.92× | Playable (`4.02s`) |
| MP4(1080p) → Target 1.0 MB | 8.34 MB | 987 KB | 392 ms | 10.23× | Hit −5.9% of 1 MiB, playable (`4.03s 1280×720`) |
| Portrait 90° → MP4(H.264) | 2.83 MB | 920 KB | 365 ms | 8.24× | Rotation baked in, playable (`3.01s 720×1280`) |
| AVI unsupported | 392 KB | — | 3 ms | — | `unsupported-input`: `This file format is not supported.` |

## Preview sample & cancel

- **Sample encode** (2 s segment from 1080p MP4 → 720p H.264): `262 ms`, `436 KB` sample, extrapolated `874 KB`.
- **Cancel latency** (abort signal fired at 80 ms during VP9 1080p encode): returned `cancelled` at `82 ms` (2 ms worker cancel latency).

## Findings & fixes

1. **`options.video.fit` required with both dimensions:** `mediabunny` 1.66.8 throws `"When both options.video.width and options.video.height are provided, options.video.fit must also be provided."` Fixed in `src/engine/plan.ts` by setting `video.fit = 'fill'` alongside our already aspect-ratio-preserving even dimensions.
2. **Audio stream-copy remux flag:** `isRemux` flag for audio-only copy (`AAC → M4A`) was hardcoded to `false`. Fixed in `src/engine/plan.ts` to `remuxed: copyAudio`.
3. **StreamTarget chunk type:** `mediabunny` `StreamTarget` expects `WritableStream<StreamTargetChunk>` (`{ type: 'write', position, data }`) rather than `WritableStream<Uint8Array>`. `src/engine/target.ts` wraps the transferable stream and detects `FileSystemWritableFileStream` via `.seek`.
4. **Rotation handling:** `ffmpeg` 9.1 requires `-display_rotation` (not legacy `-metadata rotate`) to write display-matrix rotation. On a rotated clip (`rotation=270`), `probe` returned `720×1280` display dimensions and `allowTransformationMetadata: false` baked the rotation cleanly into `720×1280` upright output.
5. **HDR sources:** Not yet tested with a real iPhone HLG/PQ clip in this environment. `probe.ts` reads color space metadata (`smpte2084` / `arib-std-b67`) to flag HDR tracks.
6. **Memory on 1 GB+ streaming output:** Not yet benchmarked with a 1 GB+ real file; `FolderSink.open()` streams via `StreamTarget` without buffering in JS memory.
