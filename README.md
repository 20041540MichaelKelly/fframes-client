# fframes-client

[![CI](https://github.com/20041540MichaelKelly/fframes-client/actions/workflows/ci.yml/badge.svg)](https://github.com/20041540MichaelKelly/fframes-client/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/20041540MichaelKelly/fframes-client?sort=semver)](https://github.com/20041540MichaelKelly/fframes-client/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-7c5cff.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-3ddc97.svg)](CONTRIBUTING.md)
[![Zero dependencies](https://img.shields.io/badge/runtime%20deps-0-blue.svg)](package.json)

**A video editor that runs entirely in your browser.** Turn photos and title cards into MP4s with
**3D parallax**, blended **image sequences**, Ken Burns motion, transitions and captions. Frames are rendered and **H.264-encoded on your machine**
through WebCodecs, inside a Web Worker. Nothing is uploaded, and there are no runtime dependencies or build step.

![Editor screenshot](docs/media/screenshot.png)

▶ **[Walkthrough video](docs/media/walkthrough.mp4)** · **[Sample output (720p)](docs/media/sample-720p.mp4)**: the sample was rendered by the app itself via `npm run render`.

### Morph vs crossfade

![Crossfade shows two ghost suns; morph shows one sun moved halfway](docs/media/morph-vs-crossfade.png)

## Get it

| Option | How |
|---|---|
| **Use it online** | Open **https://20041540michaelkelly.github.io/fframes-client/** |
| **Install as an app** | In Chrome or Edge, open the link above and click **Install app** (or ⊕ in the address bar). It works offline after that. |
| **Download** | Grab **`fframes-client-x.y.z.zip`** from the [latest release](https://github.com/20041540MichaelKelly/fframes-client/releases/latest), unzip it, and double-click `start.bat` (Windows), `start.command` (macOS) or run `./start.sh` (Linux). This needs Python 3 or Node.js. |
| **From source** | `git clone https://github.com/20041540MichaelKelly/fframes-client && cd fframes-client && npm run dev` |

## Features

| | |
|---|---|
| **Scenes** | Images (drag-and-drop anywhere) and gradient title cards; reorder by drag, duplicate, delete |
| **Living motion** | Make part of a photo move in a seamless loop (drifting clouds, flowing water). The area comes from depth or a paint brush, after Holynski et al. (CVPR 2021) |
| **Smart camera** | *Auto 3D* pushes in toward the nearest subject found from depth; *Dolly zoom* gives the Vertigo effect (after the 3D Ken Burns paper, Niklaus et al. 2019) |
| **3D parallax** | Make a still photo move in depth: an in-browser AI depth model (Depth Anything V2, with an offline fallback) splits it into layers that slide at different speeds, and hidden background is inpainted |
| **Image sequences** | Turn a run of stills into one scene. **Occlusion-aware optical-flow morphing** (Super SloMo-style fusion) generates the in-between frames, so 5 stills per second play as fluid motion (time-lapses, stop-motion, photo bursts). A plain crossfade is also available |
| **Fluid motion** | Constant-speed camera that flows through transitions, optional **motion blur** (sub-frame accumulation, 180° shutter), and a preview that renders at display resolution for smooth playback |
| **Motion** | Ken Burns, zoom in/out, pan in four directions; every preset is tested to never reveal an edge |
| **Transitions** | Fade, slide-left, slide-up, wipe, zoom, cut, with overlapping (xfade-style) timing |
| **Text** | Per-scene captions (top/center/bottom), auto-wrapped; project title overlay; progress bar |
| **Formats** | 9:16 Story, 16:9 HD/720p, 1:1, 4:5; 24–60 fps; the type scale adapts to the frame |
| **Export** | WebCodecs H.264 → built-in MP4 muxer (fast-start). H.264 level is picked from size × fps, hardware is tried before software. Cancellable, with live fps and ETA |
| **Parallel export** | Renders frames on several CPU cores at once (a pool of workers) and encodes them in order |
| **Fallbacks** | Worker pool → single worker → main-thread WebCodecs → MediaRecorder WebM, chosen automatically |
| **Editing** | Drag scene edges on the timeline to change their length, undo/redo with coalesced drags, IndexedDB autosave, portable `.fframes.json` save/open |
| **Renderers** | Canvas2D (default), SVG (fframes template parity), resvg-WASM with SIMD (optional) |
| **Automation** | Headless CLI render through the real app (`scripts/render.mjs`) |
| **Installable** | PWA with offline service worker; the installed app opens `.fframes.json` files |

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
npm run package                              # build the downloadable release zip into dist/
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
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design decisions and
[docs/RESEARCH.md](docs/RESEARCH.md) for the papers each effect is based on, and where fframes simplifies them.

```
web/
  index.html  styles.css
  src/
    core/     model · timeline · layout · store          (no DOM, run in Node tests)
    render/   canvas-renderer · parallax · morph (optical flow) · living (Eulerian loops) · svg-builder · backends
    encode/   codecs · pipeline · mp4-muxer · exporter · export.worker
    io/       assets · depth (AI + heuristic) · persistence · samples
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

fframes-client stays **100% client-side**. There's no server component, and nothing you add is uploaded.

- Background music / voice-over track (AudioEncoder → AAC/Opus in the muxer)
- VP9 / AV1 output and WebM muxing
- Text animation presets and Lottie overlays
- Optional neural upgrades that still run on-device: RIFE/FILM interpolation, predicted motion fields (see [RESEARCH.md](docs/RESEARCH.md#upgrade-paths-still-client-only))

## Contributing

Contributions are welcome! Start with [CONTRIBUTING.md](CONTRIBUTING.md), which covers setup, where things live,
a worked example of adding a transition, and the PR checklist. Issues labelled
[`good first issue`](https://github.com/20041540MichaelKelly/fframes-client/labels/good%20first%20issue) are a good starting point.
Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security issues privately (see [SECURITY.md](SECURITY.md)).
Release history is in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © Michael Kelly
