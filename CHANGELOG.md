# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

[Unreleased]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/20041540MichaelKelly/fframes-client/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/20041540MichaelKelly/fframes-client/releases/tag/v0.2.0
