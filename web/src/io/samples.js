// @ts-check
/**
 * Built-in sample project with procedurally painted landscapes, so the app
 * (and CI, and the demo recorder) work without any user uploads or network.
 */
import { createProject, createImageScene, createTextScene } from '../core/model.js';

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
 * @property {[number, number]} sun  x,y as fraction
 * @property {string} sunColor
 * @property {number} roughness
 * @property {boolean} [stars]
 * @property {boolean} [aurora]
 * @property {boolean} [water]
 * @property {boolean} [dunes]
 */

/** @type {Record<string, Look>} */
const LOOKS = {
  dawn: { sky: ['#1e2a5a', '#6b5ca5', '#f3a683', '#ffd6a5'], ridges: ['#7d6b9e', '#5a4b7a', '#3c2f5a', '#22183a'], sun: [0.62, 0.52], sunColor: '#fff1d0', roughness: 1 },
  ocean: { sky: ['#0b3d6b', '#2f7bbf', '#9fd3f0', '#e8f6ff'], ridges: ['#2a6f97'], sun: [0.32, 0.5], sunColor: '#fff6e0', roughness: 0.3, water: true },
  aurora: { sky: ['#02030a', '#061428', '#0b2a3c', '#123848'], ridges: ['#0d2230', '#091822', '#050e15'], sun: [0.8, 0.18], sunColor: '#e9f1ff', roughness: 1.3, stars: true, aurora: true },
  dunes: { sky: ['#f7b267', '#f79d65', '#f4845f', '#f6c28b'], ridges: ['#e0905a', '#c96f3e', '#a8532c', '#7a3a1d'], sun: [0.5, 0.42], sunColor: '#fff4e0', roughness: 0.35, dunes: true },
};

/** @param {keyof typeof LOOKS} name @param {number} size @param {number} seed @returns {Promise<Blob>} */
export async function paintLandscape(name, size = 1800, seed = 7) {
  const L = LOOKS[name];
  const r = rng(seed);
  const c = new OffscreenCanvas(size, size);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (c.getContext('2d'));
  const W = size, H = size, horizon = H * 0.62;

  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  L.sky.forEach((col, i) => sky.addColorStop(i / (L.sky.length - 1), col));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  if (L.stars) {
    for (let i = 0; i < 900; i++) {
      const a = r() * 0.8 + 0.2;
      ctx.fillStyle = `rgba(255,255,255,${a * a})`;
      const s = r() < 0.03 ? 2.6 : 1.2;
      ctx.fillRect(r() * W, r() * horizon, s, s);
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

  // Sun / moon with glow.
  const [sx, sy] = [L.sun[0] * W, L.sun[1] * H];
  const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, W * 0.35);
  glow.addColorStop(0, hexA(L.sunColor, 0.55));
  glow.addColorStop(1, hexA(L.sunColor, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = L.sunColor;
  ctx.beginPath();
  ctx.arc(sx, sy, W * (L.stars ? 0.025 : 0.04), 0, Math.PI * 2);
  ctx.fill();

  if (L.water) {
    const sea = ctx.createLinearGradient(0, horizon, 0, H);
    sea.addColorStop(0, '#1d6fa5');
    sea.addColorStop(1, '#06243f');
    ctx.fillStyle = sea;
    ctx.fillRect(0, horizon, W, H - horizon);
    // Sun glitter.
    for (let i = 0; i < 1400; i++) {
      const y = horizon + Math.pow(r(), 1.6) * (H - horizon);
      const spread = (y - horizon) * 0.5 + W * 0.04;
      const x = sx + (r() - 0.5) * spread * 2;
      ctx.fillStyle = `rgba(255,255,255,${0.15 + r() * 0.5})`;
      ctx.fillRect(x, y, 6 + r() * 30 * ((y - horizon) / H + 0.2), 2);
    }
    // Distant island.
    ridge(ctx, W, horizon, H * 0.035, L.ridges[0], r, 0.25, 0.62, 0.84);
  } else {
    const n = L.ridges.length;
    L.ridges.forEach((col, i) => {
      const base = horizon + (H - horizon) * (i / n) * 0.9;
      const amp = H * (0.16 - i * 0.025) * (L.dunes ? 0.6 : 1);
      ridge(ctx, W, base, amp, col, r, L.roughness);
      // Atmospheric haze between layers.
      const haze = ctx.createLinearGradient(0, base - amp, 0, H);
      haze.addColorStop(0, hexA(L.sky[L.sky.length - 1], 0.08));
      haze.addColorStop(1, hexA(L.sky[L.sky.length - 1], 0));
      ctx.fillStyle = haze;
      ctx.fillRect(0, base - amp, W, H);
    });
  }

  // Subtle vignette.
  const v = ctx.createRadialGradient(W / 2, H / 2, W * 0.35, W / 2, H / 2, W * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, W, H);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

/** A ridge line from fractal "ridged" noise (sharp peaks), filled to the bottom. */
function ridge(ctx, W, base, amp, color, r, rough, from = 0, to = 1) {
  const ph = Array.from({ length: 6 }, () => r() * 100);
  const f0 = 2 + r() * 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(W * from, base + amp);
  for (let x = W * from; x <= W * to; x += 3) {
    const u = x / W;
    const env = from > 0 ? Math.sin(((u - from) / (to - from)) * Math.PI) : 1;
    let n = 0, a = 0.55, f = f0;
    for (let k = 0; k < 6; k++) {
      // rough → 1-|sin| gives peaks; low roughness blends toward smooth dunes.
      const sv = Math.sin(u * f + ph[k]);
      n += a * (rough >= 0.6 ? 1 - Math.abs(sv) : (sv + 1) / 2);
      a *= rough >= 0.6 ? 0.48 : 0.35;
      f *= 2.1;
    }
    ctx.lineTo(x, base - amp * env * n);
  }
  ctx.lineTo(W * to, ctx.canvas.height);
  ctx.lineTo(W * from, ctx.canvas.height);
  ctx.closePath();
  ctx.fill();
}

function hexA(hex, a) {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

/**
 * @param {import('./assets.js').AssetStore} assets
 * @param {[number, number]} [size]
 */
export async function sampleProject(assets, size = [1920, 1080]) {
  const ids = {};
  for (const [i, name] of /** @type {const} */ (['dawn', 'ocean', 'aurora', 'dunes']).entries()) {
    ids[name] = await assets.add(await paintLandscape(name, 1800, 11 + i * 7), `${name}.jpg`);
  }
  return createProject({
    name: 'fframes-client demo', width: size[0], height: size[1], fps: 30, title: 'fframes·client',
    progressBar: true, accent: '#7c5cff',
    scenes: [
      createTextScene({ text: 'fframes-client', subtext: 'Video rendering that never leaves your browser', bg1: '#0f0c29', bg2: '#5b3fd6', duration: 3.2, transition: { type: 'zoom', duration: 0.8 } }),
      createImageScene({ assetId: ids.dawn, name: 'dawn.jpg', caption: 'Scene template → rasterize → encode', animation: 'ken-burns', duration: 3.6, transition: { type: 'slide-left', duration: 0.7 } }),
      createImageScene({ assetId: ids.ocean, name: 'ocean.jpg', caption: 'Hardware-accelerated H.264 via WebCodecs', animation: 'zoom-in', duration: 3.4, transition: { type: 'wipe', duration: 0.8 } }),
      createImageScene({ assetId: ids.aurora, name: 'aurora.jpg', caption: 'Encodes in a Web Worker, so the editor never freezes', animation: 'pan-left', duration: 3.6, transition: { type: 'fade', duration: 0.8 } }),
      createImageScene({ assetId: ids.dunes, name: 'dunes.jpg', caption: 'Zero runtime dependencies · no build step', animation: 'pan-up', duration: 3.4, transition: { type: 'slide-up', duration: 0.7 } }),
      createTextScene({ text: 'Make yours.', subtext: 'github.com/20041540MichaelKelly/fframes-client', bg1: '#1a0b2e', bg2: '#d6336c', duration: 3.4, animation: 'zoom-out' }),
    ],
  });
}
