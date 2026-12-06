// @ts-check
/**
 * Preview: owns the visible canvas, the playback clock and the active
 * rasterizer backend. Redraws are coalesced into one per animation frame, and
 * async backends (SVG/WASM) never overlap — a newer request supersedes.
 */
import { h, $, fmtTime } from './dom.js';
import { totalDuration } from '../core/timeline.js';
import { canvasBackend, svgBackend, wasmBackend } from '../render/backends.js';

/** @typedef {import('./session.js').Session} Session */
/** @typedef {import('../render/backends.js').Backend} Backend */

/** @param {HTMLElement} root @param {Session} session */
export function mountPreview(root, session) {
  const canvas = /** @type {HTMLCanvasElement} */ (h('canvas#preview', { 'aria-label': 'Video preview' }));
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { alpha: false }));
  const playBtn = h('button.icon#play', { title: 'Play / pause (Space)', 'aria-label': 'Play' }, '▶');
  const scrub = /** @type {HTMLInputElement} */ (h('input#scrub', { type: 'range', min: '0', max: '1', step: '0.001', value: '0', 'aria-label': 'Scrub' }));
  const clock = h('span.clock', null, '0:00.0 / 0:00.0');
  const backendSel = /** @type {HTMLSelectElement} */ (h('select#backend', { title: 'Rasterizer backend' }));
  const stat = h('span.stat', { title: 'Preview render time' }, '');

  const stage = h('div.stage', null, canvas);
  root.append(
    stage,
    h('div.transport', null,
      h('button.icon', { title: 'Previous frame (←)', onclick: () => step(-1) }, '⏮'),
      playBtn,
      h('button.icon', { title: 'Next frame (→)', onclick: () => step(1) }, '⏭'),
      scrub, clock,
      h('label.backend', null, 'Renderer ', backendSel), stat),
  );

  /** @type {Backend[]} */
  const backends = [canvasBackend(session.assets), svgBackend(session.assets)];
  let backend = backends[0];
  const fillBackends = () => backendSel.replaceChildren(...backends.map((b) => h('option', { value: b.id }, b.label)));
  fillBackends();
  wasmBackend(session.assets).then((b) => { if (b) { backends.push(b); fillBackends(); backendSel.value = backend.id; } });
  backendSel.onchange = () => { backend = backends.find((b) => b.id === backendSel.value) ?? backends[0]; request(); };

  // ── draw scheduling ──
  let scheduled = false, busy = false, again = false;
  /** @type {number[]} */ let frames = [];
  function request() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(draw);
  }
  async function draw() {
    scheduled = false;
    if (busy) { again = true; return; }
    busy = true;
    const p = session.project;
    if (p.width !== lastW || p.height !== lastH) { lastW = p.width; lastH = p.height; fit(); }
    const t0 = performance.now();
    try {
      await backend.draw(ctx, p, session.time);
      const ms = performance.now() - t0;
      if (session.playing) {
        frames.push(performance.now());
        while (frames.length && frames[0] < performance.now() - 1000) frames.shift();
        stat.textContent = `${frames.length} fps`;
      } else {
        frames = [];
        stat.textContent = `${ms.toFixed(1)} ms`;
      }
    } catch (e) {
      stat.textContent = 'render error';
      console.error(e);
    }
    busy = false;
    if (again) { again = false; request(); }
  }

  // Letterbox the canvas inside the stage, and render at the size it is
  // actually shown (× devicePixelRatio), never above project size. A 1080p
  // project in an 800px-wide preview draws ~4× fewer pixels → smooth playback.
  let lastW = 0, lastH = 0;
  function fit() {
    const p = session.project;
    const r = stage.getBoundingClientRect();
    const pad = 16;
    const k = Math.min((r.width - pad) / p.width, (r.height - pad) / p.height);
    const cssW = Math.max(1, Math.floor(p.width * k)), cssH = Math.max(1, Math.floor(p.height * k));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const bw = Math.min(p.width, Math.round(cssW * dpr)), bh = Math.round((bw * p.height) / p.width);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; request(); }
  }
  new ResizeObserver(fit).observe(stage);

  // ── transport ──
  const updateClock = () => {
    const total = totalDuration(session.project);
    clock.textContent = `${fmtTime(session.time)} / ${fmtTime(total)}`;
    if (document.activeElement !== scrub) scrub.value = String(total ? session.time / total : 0);
  };
  scrub.addEventListener('input', () => {
    session.seek(parseFloat(scrub.value) * totalDuration(session.project));
    session.syncSelectionToTime();
  });
  playBtn.onclick = () => session.setPlaying(!session.playing);

  /** @param {number} dir */
  function step(dir) {
    session.setPlaying(false);
    session.seek(session.time + dir / session.project.fps);
    session.syncSelectionToTime();
  }

  let last = 0;
  function tick(/** @type {number} */ now) {
    if (!session.playing) return;
    const total = totalDuration(session.project);
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    let t = session.time + dt;
    if (t >= total) t = 0; // loop
    session.seek(t);
    session.syncSelectionToTime();
    requestAnimationFrame(tick);
  }
  session.addEventListener('playing', () => {
    playBtn.textContent = session.playing ? '❚❚' : '▶';
    playBtn.setAttribute('aria-label', session.playing ? 'Pause' : 'Play');
    if (session.playing) {
      if (session.time >= totalDuration(session.project) - 1e-3) session.seek(0);
      last = 0;
      requestAnimationFrame(tick);
    }
  });

  session.addEventListener('time', () => { updateClock(); request(); });
  session.store.subscribe(() => { updateClock(); request(); });
  session.assets.addEventListener('change', request);

  updateClock();
  request();
  return { canvas, step, redraw: request };
}

export { $ };
