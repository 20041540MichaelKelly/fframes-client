# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/20041540MichaelKelly/fframes-client/releases/tag/v0.2.0
