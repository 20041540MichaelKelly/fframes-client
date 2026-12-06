// @ts-check
/**
 * Built-in sample content, painted procedurally so the app, CI and the demo
 * recorder work without uploads or network.
 *
 * Every landscape is painted twice in lock-step: the colour image and an
 * exact depth map (white = near). That gives the parallax demo ground-truth
 * depth, the same kind of input the AI estimator produces for real photos.
 */
import { createProject, createImageScene, createTextScene, createSequenceScene } from '../core/model.js';
import { focusFromDepth, readPixels } from './depth.js';

/** Deterministic PRNG (mulberry32). */
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @typedef {Object} Look
 * @property {string[]} sky        top → horizon
 * @property {string[]} ridges     far → near
 * @property {[number, number]} sun  x,y as fraction of size
 * @property {string} sunColor
 * @property {number} roughness    ≥0.6 = peaks, lower = rolling dunes
 * @property {number} [stars]      0..1 visibility
 * @property {boolean} [aurora]
 * @property {boolean} [water]
 * @property {number} [glow]       sun glow strength, default 0.55
 * @property {number} [clouds]     number of soft cloud banks (0 = clear sky)
 */

/** @type {Record<string, Look>} */
export const LOOKS = {
  dawn: { sky: ['#1e2a5a', '#6b5ca5', '#f3a683', '#ffd6a5'], ridges: ['#8d7aae', '#6a5a8c', '#4a3c6a', '#2d2148', '#1a1030'], sun: [0.62, 0.5], sunColor: '#fff1d0', roughness: 1, clouds: 14 },
  ocean: { sky: ['#0b3d6b', '#2f7bbf', '#9fd3f0', '#e8f6ff'], ridges: ['#2a6f97'], sun: [0.32, 0.5], sunColor: '#fff6e0', roughness: 0.3, water: true, clouds: 8 },
  aurora: { sky: ['#02030a', '#061428', '#0b2a3c', '#123848'], ridges: ['#13303f', '#0d2230', '#091822', '#050e15'], sun: [0.8, 0.18], sunColor: '#e9f1ff', roughness: 1.3, stars: 1, aurora: true, glow: 0.3 },
  dunes: { sky: ['#f7b267', '#f79d65', '#f4845f', '#f6c28b'], ridges: ['#e0905a', '#c96f3e', '#a8532c', '#7a3a1d'], sun: [0.5, 0.42], sunColor: '#fff4e0', roughness: 0.35 },
};

/**
 * Paint a landscape + its depth map.
 * @param {Look} L @param {number} size @param {number} seed
 * @returns {Promise<{image: Blob, depth: Blob, motionMask: Blob}>}
 *   motionMask: white where living motion makes sense (sky without the sun, or open water)
 */
export async function paintScene(L, size = 1800, seed = 7) {
  const W = size, H = size, horizon = H * 0.62;
  const c = new OffscreenCanvas(W, H), d = new OffscreenCanvas(W, H), mk = new OffscreenCanvas(W, H);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
  const dctx = /** @type {OffscreenCanvasRenderingContext2D} */ (d.getContext('2d'));
  const mctx = /** @type {OffscreenCanvasRenderingContext2D} */ (mk.getContext('2d'));
  mctx.fillStyle = '#000';
  mctx.fillRect(0, 0, W, H);
  if (!L.water) { mctx.fillStyle = '#fff'; mctx.fillRect(0, 0, W, horizon + H * 0.05); }
  const starRng = rng(seed * 31 + 1);
  const shapeRng = rng(seed);

  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  L.sky.forEach((col, i) => sky.addColorStop(i / (L.sky.length - 1), col));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  dctx.fillStyle = '#000'; // sky is infinitely far
  dctx.fillRect(0, 0, W, H);

  if (L.stars) {
    for (let i = 0; i < 900; i++) {
      const a = (starRng() * 0.8 + 0.2) * L.stars;
      const s = starRng() < 0.03 ? 2.6 : 1.2;
      const x = starRng() * W, y = starRng() * horizon;
      ctx.fillStyle = `rgba(255,255,255,${a * a})`;
      ctx.fillRect(x, y, s, s);
    }
  }
  if (L.aurora) {
    ctx.globalCompositeOperation = 'lighter';
    for (let band = 0; band < 3; band++) {
      const hue = [150, 170, 290][band];
      for (let x = 0; x < W; x += 3) {
        const y = H * (0.18 + band * 0.07) + Math.sin(x / W * 6 + band * 2) * H * 0.05 + Math.sin(x / W * 17 + band) * H * 0.015;
        const len = H * (0.16 + 0.1 * Math.sin(x / W * 9 + band * 3) ** 2);
        const g = ctx.createLinearGradient(0, y, 0, y + len);
        g.addColorStop(0, `hsla(${hue},90%,60%,0)`);
        g.addColorStop(0.7, `hsla(${hue},90%,60%,${0.05 + 0.03 * band})`);
        g.addColorStop(1, `hsla(${hue},90%,60%,0)`);
        ctx.fillStyle = g;
        ctx.fillRect(x, y, 3, len);
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  if (L.clouds) {
    // Soft, flattened cloud banks lit by the sun colour; they give living motion something to move.
    const cr = rng(seed * 7 + 3);
    for (let i = 0; i < L.clouds; i++) {
      const cx = cr() * W * 1.1 - W * 0.05, cy = H * (0.06 + cr() * 0.34), rw = W * (0.08 + cr() * 0.14);
      for (let j = 0; j < 9; j++) {
        const px = cx + (cr() - 0.5) * rw * 1.6, py = cy + (cr() - 0.5) * rw * 0.25, rr = rw * (0.3 + cr() * 0.45);
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(1, 0.38);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rr);
        g.addColorStop(0, hexA(lerpHex('#ffffff', L.sunColor, 0.5), 0.28));
        g.addColorStop(1, hexA('#ffffff', 0));
        ctx.fillStyle = g;
        ctx.fillRect(-rr, -rr, rr * 2, rr * 2);
        ctx.restore();
      }
    }
  }

  const [sx, sy] = [L.sun[0] * W, L.sun[1] * H];
  // Keep the sun still: carve it out of the motion mask with a margin wider
  // than the loop's maximum drift, so no moving pixel can sample sun colour
  // (otherwise the sun smears into ghost copies).
  const sunMask = mctx.createRadialGradient(sx, sy, W * 0.1, sx, sy, W * 0.17);
  sunMask.addColorStop(0, '#000');
  sunMask.addColorStop(1, 'rgba(0,0,0,0)');
  mctx.fillStyle = sunMask;
  mctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, W * 0.35);
  glow.addColorStop(0, hexA(L.sunColor, L.glow ?? 0.55));
  glow.addColorStop(1, hexA(L.sunColor, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = L.sunColor;
  ctx.beginPath();
  ctx.arc(sx, sy, W * (L.aurora ? 0.025 : 0.04), 0, Math.PI * 2);
  ctx.fill();

  if (L.water) {
    const sea = ctx.createLinearGradient(0, horizon, 0, H);
    sea.addColorStop(0, '#1d6fa5');
    sea.addColorStop(1, '#06243f');
    ctx.fillStyle = sea;
    ctx.fillRect(0, horizon, W, H - horizon);
    const dsea = dctx.createLinearGradient(0, horizon, 0, H);
    dsea.addColorStop(0, gray(0.12));
    dsea.addColorStop(1, gray(1));
    dctx.fillStyle = dsea;
    dctx.fillRect(0, horizon, W, H - horizon);
    // Open water moves; the sky above stays put.
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, W, H);
    const wm = mctx.createLinearGradient(0, horizon, 0, horizon + H * 0.04);
    wm.addColorStop(0, '#000');
    wm.addColorStop(1, '#fff');
    mctx.fillStyle = wm;
    mctx.fillRect(0, horizon, W, H - horizon);
    for (let i = 0; i < 1400; i++) {
      const y = horizon + Math.pow(starRng(), 1.6) * (H - horizon);
      const spread = (y - horizon) * 0.5 + W * 0.04;
      const x = sx + (starRng() - 0.5) * spread * 2;
      ctx.fillStyle = `rgba(255,255,255,${0.15 + starRng() * 0.5})`;
      ctx.fillRect(x, y, 6 + starRng() * 30 * ((y - horizon) / H + 0.2), 2);
    }
    ridge([[ctx, L.ridges[0]], [dctx, gray(0.15)], [mctx, '#000']], W, H, horizon, H * 0.035, shapeRng, 0.25, 0.62, 0.84, horizon + 2);
  } else {
    const n = L.ridges.length;
    L.ridges.forEach((col, i) => {
      const base = horizon + (H - horizon) * (i / n) * 0.9;
      const amp = H * (0.16 - i * 0.022) * (L.roughness < 0.6 ? 0.6 : 1);
      // Depth: far ridge ≈ 0.2, nearest ≈ 1.
      ridge([[ctx, col], [dctx, gray(0.2 + 0.8 * ((i + 1) / n))], [mctx, '#000']], W, H, base, amp, shapeRng, L.roughness);
      const haze = ctx.createLinearGradient(0, base - amp, 0, H);
      haze.addColorStop(0, hexA(L.sky[L.sky.length - 1], 0));
      haze.addColorStop(0.25, hexA(L.sky[L.sky.length - 1], 0.08));
      haze.addColorStop(1, hexA(L.sky[L.sky.length - 1], 0));
      ctx.fillStyle = haze;
      ctx.fillRect(0, base - amp, W, H);
    });
  }

  const v = ctx.createRadialGradient(W / 2, H / 2, W * 0.35, W / 2, H / 2, W * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  const [image, depth, motionMask] = await Promise.all([
    c.convertToBlob({ type: 'image/jpeg', quality: 0.9 }),
    d.convertToBlob({ type: 'image/png' }),
    mk.convertToBlob({ type: 'image/png' }),
  ]);
  return { image, depth, motionMask };
}

/**
 * A ridge line from fractal noise, filled to the bottom on every target
 * canvas (colour + depth) with an identical shape.
 * @param {[OffscreenCanvasRenderingContext2D, string][]} targets
 */
function ridge(targets, W, H, base, amp, r, rough, from = 0, to = 1, floor = H) {
  const ph = Array.from({ length: 6 }, () => r() * 100);
  const f0 = 2 + r() * 2;
  /** @type {[number, number][]} */
  const pts = [];
  for (let x = W * from; x <= W * to; x += 3) {
    const u = x / W;
    const env = from > 0 ? Math.sin(((u - from) / (to - from)) * Math.PI) : 1;
    let n = 0, a = 0.55, f = f0;
    for (let k = 0; k < 6; k++) {
      const sv = Math.sin(u * f + ph[k]);
      n += a * (rough >= 0.6 ? 1 - Math.abs(sv) : (sv + 1) / 2);
      a *= rough >= 0.6 ? 0.48 : 0.35;
      f *= 2.1;
    }
    pts.push([x, base - amp * env * n]);
  }
  for (const [ctx, color] of targets) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(W * from, floor);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(W * to, floor);
    ctx.closePath();
    ctx.fill();
  }
}

const gray = (/** @type {number} */ v) => { const g = Math.round(Math.min(1, Math.max(0, v)) * 255); return `rgb(${g},${g},${g})`; };
const hexRgb = (/** @type {string} */ hex) => { const v = parseInt(hex.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };
const hexA = (/** @type {string} */ hex, /** @type {number} */ a) => `rgba(${hexRgb(hex).join(',')},${a})`;
const lerpHex = (/** @type {string} */ a, /** @type {string} */ b, /** @type {number} */ t) =>
  '#' + hexRgb(a).map((x, i) => Math.round(x + (hexRgb(b)[i] - x) * t).toString(16).padStart(2, '0')).join('');

/** Interpolate along keyframed looks (same array lengths). @param {Look[]} keys @param {number} t 0..1 */
function lerpLook(keys, t) {
  const f = Math.min(keys.length - 1.0001, t * (keys.length - 1));
  const i = Math.floor(f), k = f - i, A = keys[i], B = keys[i + 1];
  return {
    ...A,
    sky: A.sky.map((c, j) => lerpHex(c, B.sky[j], k)),
    ridges: A.ridges.map((c, j) => lerpHex(c, B.ridges[j], k)),
    sun: /** @type {[number, number]} */ ([A.sun[0] + (B.sun[0] - A.sun[0]) * k, A.sun[1] + (B.sun[1] - A.sun[1]) * k]),
    sunColor: lerpHex(A.sunColor, B.sunColor, k),
    stars: (A.stars ?? 0) + ((B.stars ?? 0) - (A.stars ?? 0)) * k,
    glow: (A.glow ?? 0.55) + ((B.glow ?? 0.55) - (A.glow ?? 0.55)) * k,
  };
}

/** Afternoon → sunset → night: keyframes for the time-lapse sequence. */
/** @type {Look[]} */
const DAY_TO_NIGHT = [
  { sky: ['#2c6fb3', '#5d9bd5', '#a9d3f0', '#e9f2f5'], ridges: ['#7d93ad', '#5f7896', '#475f7c', '#2f4560'], sun: [0.3, 0.2], sunColor: '#ffffff', roughness: 1, stars: 0, glow: 0.4 },
  { sky: ['#1e2a5a', '#6b5ca5', '#f3a683', '#ffd08a'], ridges: ['#8d7aae', '#6a5a8c', '#4a3c6a', '#2d2148'], sun: [0.5, 0.52], sunColor: '#ffe3b0', roughness: 1, stars: 0.1, glow: 0.7 },
  { sky: ['#02030a', '#081530', '#1a2350', '#2b2f5e'], ridges: ['#1c1f3c', '#14162e', '#0d0f22', '#070816'], sun: [0.62, 0.75], sunColor: '#ff9a6b', roughness: 1, stars: 1, glow: 0.15 },
];

/**
 * @param {import('./assets.js').AssetStore} assets
 * @param {[number, number]} [size]
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function sampleProject(assets, size = [1920, 1080], onProgress = () => {}) {
  const TOTAL = 24;
  let done = 0;
  const tick = async () => { onProgress(++done, TOTAL); await new Promise((r) => setTimeout(r, 0)); };
  /** @param {string} name @param {Look} look @param {number} seed */
  const add = async (name, look, seed) => {
    const { image, depth, motionMask } = await paintScene(look, 1800, seed);
    const ids = {
      img: await assets.add(image, `${name}.jpg`),
      depth: await assets.add(depth, `${name}.depth.png`),
      mask: await assets.add(motionMask, `${name}.mask.png`),
    };
    const px = readPixels(/** @type {ImageBitmap} */ (assets.bitmap(ids.depth)));
    await tick();
    return { ...ids, focus: focusFromDepth(px.data, px.w, px.h) };
  };
  const dawn = await add('dawn', LOOKS.dawn, 11);
  const aurora = await add('aurora', LOOKS.aurora, 25);
  const ocean = await add('ocean', LOOKS.ocean, 18);
  const dunes = await add('dunes', LOOKS.dunes, 32);

  // Time-lapse: 20 stills of the same valley as the light changes.
  const frames = [];
  for (let i = 0; i < 20; i++) {
    const { image } = await paintScene(lerpLook(DAY_TO_NIGHT, i / 19), 1400, 41);
    frames.push(await assets.add(image, `timelapse-${String(i + 1).padStart(2, '0')}.jpg`));
    await tick();
  }

  /** @param {{img: string, depth: string}} a @param {number} strength */
  const plx = (a, strength) => ({ enabled: true, strength, depthId: a.depth, depthSource: /** @type {'exact'} */ ('exact') });
  /** @param {{mask: string}} a @param {number} angle @param {number} speed */
  const live = (a, angle, speed, loop = 5) => ({ enabled: true, maskId: a.mask, angle, speed, loop });

  return createProject({
    name: 'fframes-client demo', width: size[0], height: size[1], fps: 30, title: 'fframes·client',
    progressBar: true, accent: '#7c5cff',
    scenes: [
      createTextScene({ text: 'Still images. Moving pictures.', subtext: 'Research-grade effects, rendered entirely in your browser', bg1: '#0f0c29', bg2: '#5b3fd6', duration: 3.2, transition: { type: 'zoom', duration: 0.8 } }),
      createImageScene({ assetId: dawn.img, name: 'dawn.jpg', focus: dawn.focus, caption: 'Living sky + 3D parallax, from one still', animation: 'pan-right', duration: 5, parallax: plx(dawn, 1.5), living: live(dawn, 0, 0.012, 4), transition: { type: 'fade', duration: 0.8 } }),
      createSequenceScene(frames, { seqFps: 5, duration: 4, name: '20 frames', caption: '20 stills → occlusion-aware optical-flow morph', animation: 'zoom-in', transition: { type: 'wipe', duration: 0.8 } }),
      createImageScene({ assetId: aurora.img, name: 'aurora.jpg', focus: aurora.focus, caption: 'Dolly zoom: the background swells, the hills hold', animation: 'dolly-zoom', duration: 4.4, parallax: plx(aurora, 1.6), transition: { type: 'slide-left', duration: 0.7 } }),
      createImageScene({ assetId: ocean.img, name: 'ocean.jpg', focus: ocean.focus, caption: 'Eulerian motion: a looping sea from a single photo', animation: 'zoom-in', duration: 4.2, parallax: plx(ocean, 1.2), living: live(ocean, 90, 0.012, 4), transition: { type: 'fade', duration: 0.8 } }),
      createImageScene({ assetId: dunes.img, name: 'dunes.jpg', focus: dunes.focus, caption: 'Auto 3D camera pushes toward the nearest subject', animation: 'auto-3d', duration: 3.8, parallax: plx(dunes, 1.6), transition: { type: 'slide-up', duration: 0.7 } }),
      createTextScene({ text: 'Make yours.', subtext: 'github.com/20041540MichaelKelly/fframes-client', bg1: '#1a0b2e', bg2: '#d6336c', duration: 3.4, animation: 'zoom-out' }),
    ],
  });
}
