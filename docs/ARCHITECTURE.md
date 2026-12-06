# Architecture

fframes-client is a small, layered application. Each layer depends only on the layers below it:

```
ui/        components, keyboard, drag-and-drop          ← DOM
io/        assets (pixels), persistence, sample content  ← browser storage APIs
encode/    codec negotiation, WebCodecs pipeline, MP4    ← WebCodecs, Workers
render/    Canvas2D renderer, SVG builder, backends      ← Canvas / OffscreenCanvas
core/      document model, timeline, layout, store      ← pure JS, no DOM
```

`core/` is pure, so it runs unchanged in Node (unit tests), in the export worker and on the main thread.

## Key decisions

### 1. One frame description, many renderers
`resolveFrame(project, t)` returns at most two `Layer`s (bottom first). Each layer carries the
scene, its local time and progress, and the transition parameters (`alpha`, `dx/dy`, `scaleMul`,
`clip`). Renderers only translate that description into pixels:

- **Canvas2D** draws pre-decoded `ImageBitmap`s. It is the default for preview and export, and works
  on `OffscreenCanvas` inside the worker.
- **SVG builder** produces a self-contained SVG string, the original fframes "template" idea.
- **resvg/WASM** rasterizes that SVG in Rust with SIMD. It can also run natively on a server.

Because the decision logic exists once, preview, export and server rendering can't disagree.

### 2. Pixels are not part of the document
Scenes reference images by `assetId`. The `AssetStore` owns the Blob, the decoded bitmap and a
lazily built data URI. This keeps the project JSON at a few KB. As a result:
- undo/redo can snapshot the whole document with `structuredClone` cheaply;
- autosave writes raw Blobs to IndexedDB (no base64 inflation);
- the portable `.fframes.json` inlines images only on explicit Save.

Images above 2560 px are downscaled once on import. No preset needs more, so this keeps memory and export time down.

### 3. Overlapping transitions (xfade semantics)
A transition of length *d* between scenes A and B overlaps them, so B starts *d* seconds before A ends.
Total duration = Σ durations − Σ transitions. The effective transition length is clamped to half of
either neighbour, so no settings can produce negative or overlapping-three-way spans.

### 4. Export engine selection
`ExportJob` hides three engines behind one API (progress events, `cancel()`, a result):

1. **worker**: OffscreenCanvas + WebCodecs in a module worker. The UI never blocks.
2. **main**: the same pipeline on the main thread, yielding every ~50 ms so the progress bar paints.
3. **recorder**: MediaRecorder on `canvas.captureStream()`, paced to wall-clock time, when
   WebCodecs is missing entirely.

Capability detection pings the worker once (`{type:'ready', webcodecs, offscreen}`) instead of
guessing from the user agent.

### 5. Codec negotiation
The original scaffold hard-coded `avc1.640028` and probed it at 1920×1080 even for 1080×1920.
`codecs.js` computes the smallest H.264 level from macroblocks/frame and macroblocks/second
(ITU-T H.264 Table A-1), then tries High → Main → Baseline, each with hardware first and software second.

### 6. A muxer you can read
`mp4-muxer.js` (~200 lines) writes `ftyp · moov · mdat` with every sample in a single chunk.
That keeps the sample tables minimal (one `stsc` entry, one `stco` offset) and makes the file
fast-start without a second pass. `ctts` is emitted only if the encoder reorders frames.
Timescale is 90 kHz, so 24/25/30/50/60 fps durations are exact integers. The unit tests check the box
layout, offsets, sync samples and `avcC` embedding. The e2e test and `ffprobe` check the decoded result.

### 7. State management without a framework
`Store` is ~100 lines: immutable updates via `structuredClone`, subscribe, undo/redo, and
**coalescing**: edits with the same key inside 600 ms merge, so dragging a slider is one undo step.
Ephemeral state (selection, playhead, playing) lives on `Session`, outside history.
The inspector syncs inputs in place (skipping the focused one) instead of re-rendering, so typing
is never interrupted.

### 8. 2.5D parallax without WebGL
A depth map (white = near) slices the photo into 6 cumulative layers. Layer *k* is opaque where
depth ≥ *k*/6. Pixels belonging to nearer layers are holes, and they are filled by **push-pull
inpainting** using only layer *k*'s own depth band, so a revealed area continues the surface behind
it rather than smearing in sky. During playback each layer gets its own camera
(`parallaxLayer`): near layers pan and zoom further. Scale and offset grow by the same factor, so the
"never show an edge" guarantee of the flat presets still holds, and this is unit-tested. Layers are cropped to their
visible bounds, which keeps it at about 15 ms/frame at 1080p on CPU alone. All of this is Canvas2D, so it runs
unchanged in the export worker.

Depth sources are pluggable (`io/depth.js`): Depth Anything V2 via transformers.js (local
inference, model fetched once from a CDN), an offline heuristic (position + texture), or exact maps
for generated content.

### 9. Image sequences
`sequenceFrame(scene, t)` maps time to `{frame, next, mix}`. With blend *b*, each still holds for
(1 − *b*) of its slot and crossfades over the rest. At low frame rates that reads as continuous
motion, the classic time-lapse "frame blending" trick.

### 10. Fluid motion
Smoothness problems came from four places, each fixed where it originated:
- **Camera easing.** Easing every scene in and out made the camera stop at every transition. The
  default is now constant velocity (`motion(..., 'linear')`), so overlapping transitions hand
  over between two moving shots.
- **Sequence ghosting.** `render/morph.js` estimates dense optical flow per frame pair. It uses a
  coarse-to-fine block search on locally contrast-normalized grayscale at about 160 px, with a smoothness
  penalty. It renders `(1−t)·A(x − tF) + t·B(x + (1−t)F)`. Key frames also go through the
  morpher at the same resolution, so sharpness never flickers between keys and in-betweens.
  Flows are size-independent, warmed in the background and cached. The warp loop is allocation-free.
- **Strobing.** Export can average N sub-frames over half the frame interval (`renderTime`).
- **Preview cost.** The canvas backing store matches its on-screen size, and morphs run at that
  size too, while export always renders at full resolution.

## Testing strategy

| Layer | How |
|---|---|
| core, muxer, codecs, SVG builder | `node --test`: fast, no browser |
| Whole app | `scripts/e2e.mjs`: Playwright clicks through the UI, exports, and validates the MP4 |
| Types | `tsc --checkJs` over JSDoc-annotated sources (no compile step shipped) |
| Rust | `cargo test` natively, plus a `wasm32` build with SIMD in CI |
