# Contributing to fframes-client

Thanks for helping! Bug reports, docs fixes, new transitions and big features are all welcome.

## Quick start

```bash
git clone https://github.com/20041540MichaelKelly/fframes-client && cd fframes-client
npm run dev          # http://localhost:5173 (no install needed)
```

The app is plain ES modules with JSDoc types, so there's **no build step**: edit a file and refresh.

To run the full checks:

```bash
npm install && npx playwright install chromium
npm test             # unit tests (fast, Node only)
npm run typecheck    # tsc --checkJs
npm run test:e2e     # real browser: clicks through the UI and validates an exported MP4
```

Rust/WASM (optional): `cargo test -p fframes-wasm`, then `npm run wasm` (needs [wasm-pack](https://rustwasm.github.io/wasm-pack/)).

## Where things live

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. In short:

| You want to… | Look in |
|---|---|
| Add a motion preset or transition | `web/src/core/timeline.js` (+ both renderers in `web/src/render/`) |
| Change how frames are drawn | `web/src/render/canvas-renderer.js` and `svg-builder.js` (keep them in step) |
| Touch encoding / the MP4 file | `web/src/encode/` |
| Add a UI control | `web/src/ui/inspector.js` |
| Change the project file format | `web/src/core/model.js` (bump `SCHEMA_VERSION` and migrate in `normalizeProject`) |

### Example: adding a transition
1. Add its name to `TRANSITIONS` in `core/model.js`.
2. Set the layer parameters for it in the `switch` in `resolveFrame` (`core/timeline.js`).
3. If it needs a new layer property, render it in **both** `canvas-renderer.js` and `svg-builder.js`.
4. Add a test in `tests/timeline.test.js`.

## Ground rules
- **Keep `core/` pure**: no DOM, so it runs in Node tests and in workers.
- **No runtime dependencies** without discussing in an issue first. Zero-install is a feature.
- Add or update tests with behaviour changes. CI must be green.
- Match the existing style: 2-space indent, single quotes, JSDoc types on exported functions.
- Use [Conventional Commits](https://www.conventionalcommits.org/) where you can (`feat:`, `fix:`, `docs:` …).
- Add a line under `## [Unreleased]` in `CHANGELOG.md` for user-visible changes.

## Pull requests
1. Fork, then branch from `main` (`feat/blur-transition`).
2. Make sure `npm test`, `npm run typecheck` and `npm run test:e2e` pass.
3. Open the PR using the template, and include a screenshot or clip for visual changes.

## Releasing (maintainers)
Update `version` in `package.json`, move the `Unreleased` notes into a new version section in
`CHANGELOG.md`, and bump `VERSION` in `web/sw.js`. Then:

```bash
git tag v0.4.0 && git push origin v0.4.0
```

The Release workflow tests, packages `fframes-client-0.4.0.zip` and publishes the GitHub Release.

By contributing you agree your work is released under the [MIT License](LICENSE) and that you'll
follow the [Code of Conduct](CODE_OF_CONDUCT.md).
