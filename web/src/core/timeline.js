// @ts-check
/**
 * Timeline maths. Pure and DOM-free: given a project and a time, decide which
 * scenes are visible and how they're transformed. Every renderer (Canvas2D,
 * SVG, WASM) consumes the same `FrameDescription`, which is what keeps preview
 * and export pixel-consistent.
 */

/** @typedef {import('./model.js').Project} Project */
/** @typedef {import('./model.js').Scene} Scene */

export const clamp01 = (/** @type {number} */ x) => Math.min(1, Math.max(0, x));
export const easeInOutSine = (/** @type {number} */ x) => -(Math.cos(Math.PI * x) - 1) / 2;
export const easeOutCubic = (/** @type {number} */ x) => 1 - Math.pow(1 - x, 3);
export const easeInOutCubic = (/** @type {number} */ x) =>
  x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;

/**
 * Effective length of the transition out of scene i. Clamped so a transition
 * never eats more than half of either neighbour; 0 for cuts and the last scene.
 * @param {Project} project @param {number} i
 */
export function transitionLen(project, i) {
  const s = project.scenes[i], n = project.scenes[i + 1];
  if (!s || !n || s.transition.type === 'cut') return 0;
  return Math.max(0, Math.min(s.transition.duration, s.duration / 2, n.duration / 2));
}

/** Scene start times; transitions overlap neighbours (xfade semantics). @param {Project} project */
export function sceneStarts(project) {
  const starts = [];
  let t = 0;
  for (let i = 0; i < project.scenes.length; i++) {
    starts.push(t);
    t += project.scenes[i].duration - transitionLen(project, i);
  }
  return starts;
}

/** @param {Project} project */
export function totalDuration(project) {
  const n = project.scenes.length;
  if (!n) return 0;
  return sceneStarts(project)[n - 1] + project.scenes[n - 1].duration;
}

/** @param {Project} project */
export const frameCount = (project) => Math.max(1, Math.round(totalDuration(project) * project.fps));

/** Index of the scene that "owns" time t (the incoming one during a transition). */
export function sceneIndexAt(/** @type {Project} */ project, /** @type {number} */ t) {
  const starts = sceneStarts(project);
  let i = 0;
  for (let k = 0; k < starts.length; k++) if (starts[k] <= t + 1e-9) i = k;
  return i;
}

/**
 * Camera motion for an animation at scene progress p ∈ [0,1].
 * tx/ty are fractions of the frame size; every preset stays inside the
 * overscan margin ((scale-1)/2) so no edge ever shows.
 * Linear easing gives constant camera speed, so motion flows through scene
 * transitions instead of stopping and restarting (which reads as stutter);
 * 'smooth' eases in and out of every scene.
 * @param {string} anim @param {number} p @param {'linear'|'smooth'} [easing]
 * @param {{x: number, y: number}} [focus] subject point for 'auto-3d' (0..1)
 * @returns {{scale: number, tx: number, ty: number, dolly?: boolean}}
 */
export function motion(anim, p, easing = 'linear', focus) {
  const e = easing === 'smooth' ? easeInOutSine(clamp01(p)) : clamp01(p);
  switch (anim) {
    // 3D Ken Burns-style automatic camera (Niklaus et al. 2019): push in
    // toward the nearest subject, found from the depth map. Offset is
    // bounded by the overscan margin like every other preset.
    case 'auto-3d': {
      const scale = 1.04 + 0.16 * e;
      const fx = focus ? Math.min(0.5, Math.max(-0.5, 0.5 - focus.x)) : 0;
      const fy = focus ? Math.min(0.5, Math.max(-0.5, 0.5 - focus.y)) : 0;
      return { scale, tx: fx * (scale - 1), ty: fy * (scale - 1) };
    }
    // Vertigo effect: foreground holds its size while the background swells.
    case 'dolly-zoom': return { scale: 1.04 + 0.26 * e, tx: 0, ty: 0, dolly: true };
    case 'zoom-in': return { scale: 1 + 0.15 * e, tx: 0, ty: 0 };
    case 'zoom-out': return { scale: 1.15 - 0.15 * e, tx: 0, ty: 0 };
    case 'pan-left': return { scale: 1.12, tx: 0.05 - 0.1 * e, ty: 0 };
    case 'pan-right': return { scale: 1.12, tx: -0.05 + 0.1 * e, ty: 0 };
    case 'pan-up': return { scale: 1.12, tx: 0, ty: 0.05 - 0.1 * e };
    case 'pan-down': return { scale: 1.12, tx: 0, ty: -0.05 + 0.1 * e };
    case 'ken-burns': return { scale: 1.05 + 0.13 * e, tx: 0.02 - 0.06 * e, ty: 0.015 - 0.04 * e };
    default: return { scale: 1, tx: 0, ty: 0 };
  }
}

/**
 * @typedef {Object} Layer
 * @property {Scene} scene
 * @property {number} index
 * @property {number} local     seconds since this scene started
 * @property {number} progress  0..1 across the scene
 * @property {number} alpha
 * @property {number} dx        offset, fraction of width
 * @property {number} dy        offset, fraction of height
 * @property {number} scaleMul  extra scale applied by transitions
 * @property {number} clip      1 = fully visible; <1 = wipe-reveal from the left
 */

/** @typedef {{layers: Layer[], t: number, total: number}} FrameDescription */

/**
 * Describe what is visible at time t: at most two layers, bottom first.
 * @param {Project} project @param {number} t @returns {FrameDescription}
 */
export function resolveFrame(project, t) {
  const total = totalDuration(project);
  const { scenes } = project;
  if (!scenes.length) return { layers: [], t: 0, total };
  t = Math.min(Math.max(0, t), total);
  const starts = sceneStarts(project);

  /** @param {number} i @returns {Layer} */
  const layer = (i) => {
    const local = t - starts[i];
    return {
      scene: scenes[i], index: i, local, progress: clamp01(local / scenes[i].duration),
      alpha: 1, dx: 0, dy: 0, scaleMul: 1, clip: 1,
    };
  };

  const i = sceneIndexAt(project, t);
  const prev = i - 1;
  const tl = prev >= 0 ? transitionLen(project, prev) : 0;
  if (tl > 0 && t < starts[i] + tl) {
    const k = easeInOutCubic(clamp01((t - starts[i]) / tl));
    const out = layer(prev), inc = layer(i);
    switch (scenes[prev].transition.type) {
      case 'fade': inc.alpha = k; break;
      case 'slide-left': out.dx = -k; inc.dx = 1 - k; break;
      case 'slide-up': out.dy = -k; inc.dy = 1 - k; break;
      case 'wipe': inc.clip = k; break;
      case 'zoom':
        out.scaleMul = 1 + 0.25 * k; out.alpha = 1 - k;
        inc.scaleMul = 1.25 - 0.25 * k; inc.alpha = k;
        break;
    }
    return { layers: [out, inc], t, total };
  }
  return { layers: [layer(i)], t, total };
}

/** Caption opacity: eases in after the scene starts and out before it ends. @param {Layer} l */
export const captionAlpha = (l) =>
  clamp01((l.local - 0.15) / 0.35) * clamp01((l.scene.duration - l.local) / 0.3);

/** Headline entrance for text scenes (0 → 1 over 0.9s). @param {Layer} l */
export const textEntrance = (l) => easeOutCubic(clamp01(l.local / 0.9));

/**
 * Which frames of an image sequence are visible at `local` seconds, and how
 * much of the next one is blended in. With blend = b, each frame holds solid
 * for (1 - b) of its slot and crossfades into the next over the remaining b —
 * so a handful of stills at 4–8 fps read as continuous motion.
 * @param {Scene} scene @param {number} local
 * @returns {{i: number, next: number, mix: number}}
 */
export function sequenceFrame(scene, local) {
  const n = scene.frames?.length ?? 0;
  if (n <= 1) return { i: 0, next: 0, mix: 0 };
  const fps = scene.seqFps ?? 6;
  let f = Math.max(0, local) * fps;
  if (scene.loop) f %= n;
  else if (f >= n - 1) return { i: n - 1, next: n - 1, mix: 0 };
  const i = Math.floor(f);
  const next = (i + 1) % n;
  const blend = clamp01(scene.blend ?? 0);
  const frac = f - i;
  // Linear: a constant-rate crossfade avoids the pulsing that eased blends cause.
  const mix = blend > 0 ? clamp01((frac - (1 - blend)) / blend) : 0;
  return { i, next, mix };
}

/**
 * Camera transform for one depth layer (d: 0 = far, 1 = near). Near layers
 * move and zoom more than far ones, which is what sells the 3D illusion.
 * Scale and offset grow by the same factor, so every layer stays inside its
 * own overscan margin exactly like the flat motion presets do.
 * @param {{scale: number, tx: number, ty: number, dolly?: boolean}} mo  base motion
 * @param {number} d @param {number} strength
 */
export function parallaxLayer(mo, d, strength = 1) {
  if (mo.dolly) {
    // Dolly zoom: far layers get the zoom, near layers stay put.
    const k = Math.min(1, Math.max(0, strength) * 0.6);
    return { scale: 1.04 + (mo.scale - 1.04) * (1 - clamp01(d) * k), tx: 0, ty: 0 };
  }
  const r = 0.3 + 1.4 * clamp01(d) * Math.max(0, strength);
  return { scale: 1 + (mo.scale - 1) * r, tx: mo.tx * r, ty: mo.ty * r };
}
