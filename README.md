# fframes-client

**A video editor that runs entirely in your browser.** Turn photos and title cards into MP4s with
Ken Burns motion, transitions and captions. Frames are rendered and **H.264-encoded on your machine**
through WebCodecs, inside a Web Worker. Nothing is uploaded, and there are no runtime dependencies or build step.

![Editor screenshot](docs/media/screenshot.png)

▶ **[Walkthrough video](docs/media/walkthrough.mp4)** · **[Sample output (720p)](docs/media/sample-720p.mp4)**: the sample was rendered by the app itself via `npm run render`.

## Features

| | |
|---|---|
| **Scenes** | Images (drag-and-drop anywhere) and gradient title cards; reorder by drag, duplicate, delete |
| **Motion** | Ken Burns, zoom in/out, pan in four directions; every preset is tested to never reveal an edge |
| **Transitions** | Fade, slide-left, slide-up, wipe, zoom, cut, with overlapping (xfade-style) timing |
| **Text** | Per-scene captions (top/center/bottom), auto-wrapped; project title overlay; progress bar |
| **Formats** | 9:16 Story, 16:9 HD/720p, 1:1, 4:5; 24–60 fps; the type scale adapts to the frame |
| **Export** | WebCodecs H.264 → built-in MP4 muxer (fast-start). H.264 level is picked from size × fps, hardware is tried before software. Cancellable, with live fps and ETA |
| **Fallbacks** | Worker → main-thread WebCodecs → MediaRecorder WebM, chosen automatically |
| **Editing** | Undo/redo with coalesced slider drags, IndexedDB autosave, portable `.fframes.json` save/open |
| **Renderers** | Canvas2D (default), SVG (fframes template parity), resvg-WASM with SIMD (optional) |
| **Automation** | Headless CLI render through the real app (`scripts/render.mjs`) |

Keyboard: `Space` play · `←/→` frame step (`Shift` = 1s) · `Del` delete scene · `Ctrl+Z / Ctrl+Shift+Z` undo/redo · `Ctrl+S` save · `Ctrl+E` export.

## Quickstart

```bash
git clone https://github.com/20041540MichaelKelly/fframes-client && cd fframes-client
npm run dev            # zero-dependency static server → http://localhost:5173
```

No `npm install` is needed to run the app. Dev tooling is optional:

```bash
npm install                                  # playwright + typescript (dev only)
npx playwright install chromium
npm test                                     # unit tests (node:test, no browser)
npm run typecheck                            # tsc --checkJs over the whole app
npm run test:e2e                             # drives the real UI in Chromium, validates the MP4
npm run render -- --sample --format Story --out story.mp4
npm run wasm                                 # optional: build the resvg rasterizer (needs wasm-pack)
```

## Architecture

```mermaid
flowchart LR
  subgraph core["core/ (pure, DOM-free, unit-tested)"]
    model["model.js<br/>schema + normalize/migrate"]
    timeline["timeline.js<br/>resolveFrame(project, t)"]
    layout["layout.js<br/>wrap + type scale"]
    store["store.js<br/>undo/redo store"]
  end
  subgraph render["render/"]
    canvas["canvas-renderer.js"]
    svg["svg-builder.js"]
    wasm["resvg WASM (Rust crate)"]
  end
  subgraph encode["encode/"]
    worker["export.worker.js<br/>OffscreenCanvas"]
    pipeline["pipeline.js<br/>VideoEncoder + backpressure"]
    mux["mp4-muxer.js<br/>ISO-BMFF writer"]
  end
  ui["ui/ components"] --> store
  ui --> canvas
  timeline --> canvas & svg
  svg --> wasm
  worker --> canvas --> pipeline --> mux --> file[(MP4)]
```

The one rule that holds it together: **every renderer consumes the same `FrameDescription`** from
`resolveFrame(project, t)`. Preview and export can't drift, and the SVG/WASM path stays a drop-in
alternative, so the same template could be rendered on a server for offloaded exports.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design decisions.

```
web/
  index.html  styles.css
  src/
    core/     model · timeline · layout · store          (no DOM, run in Node tests)
    render/   canvas-renderer · svg-builder · backends
    encode/   codecs · pipeline · mp4-muxer · exporter · export.worker
    io/       assets · persistence · samples
    ui/       session · preview · scene-list · inspector · timeline-strip · export-dialog · dom
    main.js   composition root
crates/fframes-wasm/   Rust: SVG → RGBA via resvg (wasm32 + simd128, or native)
scripts/               serve · render (headless CLI) · e2e · record-walkthrough
tests/                 node:test unit tests
```

## Performance

These were measured in CI-like conditions: a 2-vCPU container, **software** H.264 (no GPU), and the 16.8s sample project:

| Output | Frames | Encode time | Speed |
|---|---|---|---|
| 1920×1080 @30 | 504 | 9.2 s | 1.8× real-time |
| 1080×1920 @30 | 504 | 9.1 s | 1.8× real-time |
| 1280×720 @30 | 504 | 3.2 s | 5.2× real-time |

On a desktop with a hardware encoder it is much faster. The preview renders a 1080p frame in about 3–5 ms with Canvas2D.

## Browser support

| Browser | Expected engine (verified in Chrome; others by feature detection) |
|---|---|
| Chrome / Edge 94+ | WebCodecs in a Web Worker (best) |
| Safari 16.4+ | WebCodecs (worker if OffscreenCanvas 2D is available, else main thread) |
| Firefox 130+ | WebCodecs; older versions fall back to MediaRecorder WebM (real-time) |

## Roadmap

- Background music / voice-over track (AudioEncoder → AAC/Opus in the muxer)
- VP9 / AV1 output and WebM muxing
- Per-segment offload: send scene ranges to an edge worker running the WASM crate natively
- Text animation presets and Lottie overlays

## License

MIT © Michael Kelly
