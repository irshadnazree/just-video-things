# Working on the code

`just video things` is a local-only batch video converter and compressor built with WebCodecs (`mediabunny`), React 19, Vite, `@irshadnazree/just-things-ui` (Signal Index default theme, no `data-jt-palette` attribute), and Cloudflare Workers static assets.

## Commands

- `bun run dev` — Vite dev server on port `5503` (COOP/COEP headers enabled)
- `bun run lint` — `oxlint .` (`@cloudflare/oxlint-config` + `@interfere/landmines` + `jsx-a11y`; `landmines/no-comments: error`)
- `bun run format:check` / `bun run format` — `oxfmt`
- `bun run typecheck` — `tsc -b`
- `bun run build` — `tsc -b && cf build --mode production` (outputs `.cloudflare/output/v0/workers/default/assets/`)
- `bun run check` — lint + format check + typecheck

## Architecture

- Feature-first layout: `src/features/<feature>/` (`convert`, `not-found`), shared video engine in `src/engine/`, cross-feature helpers and components in `src/shared/{components,lib}/`.
- Dependency direction: `features/*` → `engine/`, `shared/`; `engine/` → `shared/`; `shared/` imports neither. Features never import each other.
- Every UI control comes from `@irshadnazree/just-things-ui`. Do not build local primitives or restyle kit internals. Keep `src/index.css` limited to page layout and `--jt-*` tokens.
- Comments: use JSDoc on exports and `// WARNING:` only for genuine footguns. No casual `//` comments (`landmines/no-comments: error`).

## Decisions

- Domain: `video.ruxera.com` (Cloudflare Workers static assets via `cf` CLI, `404-page` handling).
- Repo: `irshadnazree/just-video-things` (public on GitHub, linked to Cloudflare Workers Builds for auto-deploy from `main`).
- Theme: Signal Index (default `just-things-ui` theme, no `data-jt-palette` on `<html>`), `theme-color: #1845cd`, manifest `background_color: #0d0e11`.
- Engine: `mediabunny` `Conversion` API in a dedicated Web Worker (`src/engine/`). Concurrency defaults to 1 lane (max 3). Folder output is staged in OPFS (`staging.ts`), then copied out with retries (`write-file.ts`), because virus scanners and sync apps on Windows can block a growing file; it streams directly only when OPFS may not have room.
- Errors: every failure is an `EngineError` from `src/engine/errors.ts` with a plain-language `message` and a raw `detail`. Never show raw browser text as the `message`.
- Scope (batch 1): MP4, WebM, MKV, MOV, animated GIF (`gifenc`), and audio-only outputs (M4A, MP3 via lazy `@mediabunny/mp3-encoder`, WAV, Opus). Inline SVG empty-state icon plus native `<video controls>` / `<audio controls>`.
- Deferred: WebMCP/agent API, `llms*.txt`, SEO tags, vitest test suite, headless CLI, URL flags, ffmpeg.wasm fallback, Tools subpages.
