# just video things

Batch convert, compress, resize, and remux videos locally in your browser using WebCodecs (`mediabunny`). Nothing is uploaded.

## Formats

| Category   | Formats                               |
| ---------- | ------------------------------------- |
| Video      | MP4, WebM, MKV, MOV, Animated GIF     |
| Audio only | M4A (AAC), MP3, WAV (PCM), Opus (Ogg) |

## Features

- Hardware-accelerated WebCodecs transcoding inside a dedicated Web Worker
- Remux fast path when copying compatible streams without re-encoding
- Rate control by quality level, target bitrate, or target file size (with one corrective pass)
- Resize presets (2160p, 1440p, 1080p, 720p, 480p, or custom even dimensions), frame rate cap, and audio options
- Streaming folder output on Chromium, plus ZIP and individual downloads
- Built-in and custom presets, batch rename templates, and metadata stripping by default

## Development

```sh
bun install
bun run dev
bun run check
bun run build
```

Dev server runs on `http://localhost:5503` with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
