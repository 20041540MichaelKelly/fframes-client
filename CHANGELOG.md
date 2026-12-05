# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.7.0] - 2026-12-05
Quality and speed improvements to existing features.
### Added
- **Parallel export** across CPU cores: a pool of render workers draws frames concurrently while the main thread encodes them in order. Optical flows are computed once and shared with every worker. Measured 1.56× faster with 2 workers on a 2-core machine (40 vs 26 fps); it uses up to 6 workers on bigger machines. The new `--workers N` flag for `scripts/render.mjs` uses it.
- **Drag to resize scenes** on the timeline: drag a block's right edge, with a live duration readout. One drag is one undo step.

### Changed
- **Living motion is mask-aware.** Each advected copy only samples from inside the motion mask, so static bright objects (sun, lamps, shorelines) can no longer smear into the moving area. This removes the main limitation listed in v0.6.0.
- **Sub-pixel optical flow**: a parabolic fit of the matching cost removes 1-px quantisation, so morphs no longer wobble. Fractional shifts are recovered to within 0.3 px in tests.
- **Depth-adaptive parallax layers**: 1-D k-means on the depth histogram places layer cuts between surfaces instead of at fixed 1/6 steps. A silhouette guard band (eroded / dilated depth) keeps anti-aliased edge pixels from riding along as outlines.

### Fixed
- Living motion on a 3D-parallax scene could leave black blocks at the frame edge when exporting below 1080p (resampled frame drawn at the wrong size). This affected the v0.6.0 sample video.
- Toast notifications no longer block clicks on the timeline beneath them.

## [0.6.0] - 2026-12-05
Research-driven release. See [docs/RESEARCH.md](docs/RESEARCH.md) for the papers behind each feature.
### Added
- **Living motion** (after Holynski et al., CVPR 2021): part of a still image moves in a seamless loop (clouds, water, mist). The mask comes from depth ("sky") or is painted with the built-in brush editor; direction, speed and loop length are adjustable. It combines with 3D parallax.
- **Auto 3D camera** (after Niklaus et al., 3D Ken Burns, 2019): pushes in toward the nearest subject, found from the depth map.
- **Dolly zoom**: the background swells while near layers hold their size.
- Sample project showcasing every effect, with clouds and exact motion masks.

### Changed
- **Occlusion-aware morphing** (after Super SloMo, CVPR 2018): bidirectional optical flow, intermediate flows from Super SloMo's eq. 4, and visibility maps from forward-backward consistency. Pixels hidden in one frame no longer smear into the in-betweens.
- Project schema v5 (`living`, `focus`), migrated automatically.

## [0.5.0] - 2026-12-05
### Added
- **Optical-flow morphing for image sequences** (new default). In-between frames are computed by tracking how pixels move between stills, so moving objects travel instead of ghosting. Flow uses coarse-to-fine block matching with local contrast normalization, which handles time-lapse lighting changes. It is pre-computed in the background and resolution-independent.
- **Motion blur** on export: 2–6 sub-frames over a 180° shutter, so fast pans smear naturally instead of strobing.
- **Camera speed** setting: *Constant speed* (new default) keeps the camera moving through transitions; *Ease in & out* gives the old per-scene easing.
- `--blur` and `--easing` flags for `scripts/render.mjs`.
- Live fps meter in the preview while playing.

### Changed
- The preview renders at the size it is displayed (× devicePixelRatio), about 4× fewer pixels for a 1080p project. Measured on CPU only: 61 fps on 3D scenes and 35 fps on morphing sequences, up from about 10.
- Crossfades run at a constant rate instead of eased, which removes the pulsing between sequence frames.
- Project schema v4 (`easing`, `motionBlur`, sequence `interp`), migrated automatically.

## [0.4.0] - 2026-12-05
### Added
- **3D parallax from a single photo.** Each image is split into depth layers that move at different speeds during the camera move. Areas uncovered behind near objects are filled by push-pull inpainting. Depth comes from Depth Anything V2 running locally in the browser (transformers.js, WebGPU or WASM, loaded on demand), with an offline estimate as the fallback.
- **Image sequences.** Several stills become one scene played as a flipbook at a chosen frame rate, with adjustable crossfade blending, so a few stills per second read as smooth motion (time-lapse, stop-motion, bursts). Files are ordered by name.
- New sample project showing both features, including a 20-frame sunset time-lapse with exact depth maps.
- `?noai=1` URL switch for offline or deterministic runs.

### Changed
- Parallax layers are cropped to their visible bounds, and bilinear smoothing is used when upscaling, so 3D frames render about 6× faster on CPU.
- Project schema v3 (older projects are migrated automatically).

## [0.3.0] - 2026-12-05
### Added
- **Downloadable release**: a zip with one-click launchers for Windows, macOS and Linux (`start.bat`, `start.command`, `start.sh`), attached to every GitHub Release.
- **Installable app (PWA)**: a web manifest and an offline service worker; an "Install app" button appears where the browser supports it; installed apps open `.fframes.json` files.
- Contributor docs: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue and PR templates, Dependabot.
- A release workflow that tests, packages and publishes on every `v*` tag.

## [0.2.0] - 2026-12-05
### Added
- Layered architecture (core / render / encode / io / ui) with zero runtime dependencies and no build step.
- Scene editor: images and title cards, 8 motion presets, 6 transitions, captions, 5 formats, undo/redo, autosave, save/open.
- WebCodecs H.264 export in a Web Worker with automatic level negotiation, cancel, progress and ETA; main-thread and MediaRecorder fallbacks.
- A built-in fast-start MP4 muxer.
- SVG and resvg-WASM rasterizer backends.
- Headless render CLI, Playwright e2e test, 35 unit tests, CI and a GitHub Pages deploy.

### Fixed
- Issues in the original scaffold: broken heredocs, missing template literals, an empty Rust `render_frame`, a TDZ bug in `main.ts`, and the codec probed at the wrong resolution.

[Unreleased]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/20041540MichaelKelly/fframes-client/releases/tag/v0.2.0
