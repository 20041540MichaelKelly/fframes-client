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
 * @param {string} anim @param {number} p
 */
export function motion(anim, p) {
  const e = easeInOutSine(clamp01(p));
  switch (anim) {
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
