// @ts-check
/**
 * Project document model: types, factories, and a schema-versioned normalizer.
 *
 * The document is plain JSON (no class instances) so it can be cloned into
 * workers, diffed for undo/redo, and saved to disk without serializers.
 * Image pixels are NOT part of the document — scenes reference assets by id
 * (see io/assets.js), which keeps snapshots cheap.
 */

/** @typedef {'none'|'zoom-in'|'zoom-out'|'pan-left'|'pan-right'|'pan-up'|'pan-down'|'ken-burns'|'auto-3d'|'dolly-zoom'} Animation */
/** @typedef {'cut'|'fade'|'slide-left'|'slide-up'|'wipe'|'zoom'} TransitionType */
/** @typedef {'bottom'|'top'|'center'} CaptionPos */

/**
 * @typedef {Object} Scene
 * @property {string} id
 * @property {'image'|'text'|'sequence'} type
 * @property {number} duration           seconds, >= MIN_DURATION
 * @property {Animation} animation
 * @property {{type: TransitionType, duration: number}} transition  transition OUT of this scene
 * @property {string} caption
 * @property {CaptionPos} captionPos
 * @property {string} [assetId]          image scenes
 * @property {string} [name]             original file name (image scenes)
 * @property {string} [text]             headline (text scenes)
 * @property {string} [subtext]
 * @property {string} [bg1]
 * @property {string} [bg2]
 * @property {string} [color]
 * @property {string[]} [frames]          sequence scenes: asset ids, in order
 * @property {number} [seqFps]            sequence playback rate (frames per second)
 * @property {number} [blend]             0 = hard cuts between frames, 1 = continuous crossfade
 * @property {boolean} [loop]             loop the sequence if the scene outlasts it
 * @property {'blend'|'morph'} [interp]   sequence in-betweens: crossfade, or optical-flow morph
 * @property {Parallax} [parallax]        image scenes: 2.5D depth effect
 * @property {Living} [living]            image scenes: looping motion inside a mask
 * @property {{x: number, y: number}} [focus]  nearest-subject point (0..1) for 'auto-3d'
 */

/**
 * @typedef {Object} Living
 * @property {boolean} enabled
 * @property {string} [maskId]            grayscale asset, white = moves
 * @property {number} angle               direction in degrees (0 = right, 90 = down)
 * @property {number} speed               fraction of image width per second
 * @property {number} loop                loop length in seconds
 */

/**
 * @typedef {Object} Parallax
 * @property {boolean} enabled
 * @property {number} strength            0..2, 1 = default
 * @property {string} [depthId]           asset id of the grayscale depth map (white = near)
 * @property {'ai'|'estimate'|'exact'} [depthSource]
 */

/**
 * @typedef {Object} Project
 * @property {number} version
 * @property {string} name
 * @property {number} width
 * @property {number} height
 * @property {number} fps
 * @property {string} title        persistent overlay, top-left
 * @property {string} font
 * @property {string} accent
 * @property {boolean} progressBar
 * @property {'linear'|'smooth'} easing  camera speed profile within each scene
 * @property {number} motionBlur          export subframes per frame (1 = off)
 * @property {Scene[]} scenes
 */

export const SCHEMA_VERSION = 5;
export const MIN_DURATION = 0.5;
export const MAX_DURATION = 60;

export const ANIMATIONS = /** @type {const} */ ([
  'ken-burns', 'auto-3d', 'dolly-zoom', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'none',
]);
export const TRANSITIONS = /** @type {const} */ (['fade', 'slide-left', 'slide-up', 'wipe', 'zoom', 'cut']);
export const CAPTION_POSITIONS = /** @type {const} */ (['bottom', 'center', 'top']);

/** @type {Record<string, [number, number]>} */
export const PRESETS = {
  'Story 9:16 · 1080×1920': [1080, 1920],
  'HD 16:9 · 1920×1080': [1920, 1080],
  'Square 1:1 · 1080×1080': [1080, 1080],
  'Portrait 4:5 · 1080×1350': [1080, 1350],
  '720p 16:9 · 1280×720': [1280, 720],
};
export const FPS_OPTIONS = [24, 25, 30, 50, 60];

/** @type {Record<string, string>} */
export const FONTS = {
  Sans: 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  Serif: 'Georgia, "Times New Roman", serif',
  Mono: 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace',
  Display: '"Inter Display", Impact, "Arial Black", system-ui, sans-serif',
};

let counter = 0;
/** Collision-resistant, sortable-ish id. */
export const uid = (prefix = 's') =>
  `${prefix}_${Date.now().toString(36)}${(counter++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;

/** @param {Partial<Project>} [over] @returns {Project} */
export function createProject(over = {}) {
  return {
    version: SCHEMA_VERSION, name: 'Untitled project', width: 1080, height: 1920, fps: 30,
    title: '', font: FONTS.Sans, accent: '#7c5cff', progressBar: false, easing: 'linear', motionBlur: 1, scenes: [], ...over,
  };
}

/** @param {Partial<Scene>} [over] @returns {Scene} */
export function createImageScene(over = {}) {
  return {
    id: uid(), type: 'image', duration: 3, animation: 'ken-burns',
    transition: { type: 'fade', duration: 0.6 }, caption: '', captionPos: 'bottom', ...over,
  };
}

/** @param {string[]} frames @param {Partial<Scene>} [over] @returns {Scene} */
export function createSequenceScene(frames, over = {}) {
  const seqFps = over.seqFps ?? 6;
  return createImageScene({
    type: 'sequence', frames, seqFps, blend: 1, interp: 'morph', loop: false, animation: 'zoom-in',
    duration: Math.min(MAX_DURATION, Math.max(MIN_DURATION, frames.length / seqFps)), ...over,
  });
}

/** Every asset a scene references (image, depth map, sequence frames). @param {Scene} s */
export function sceneAssetIds(s) {
  const ids = [];
  if (s.assetId) ids.push(s.assetId);
  if (s.parallax?.depthId) ids.push(s.parallax.depthId);
  if (s.living?.maskId) ids.push(s.living.maskId);
  if (s.frames) ids.push(...s.frames);
  return ids;
}

/** @param {Partial<Scene>} [over] @returns {Scene} */
export function createTextScene(over = {}) {
  return createImageScene({
    type: 'text', text: 'Your headline', subtext: '', bg1: '#141233', bg2: '#7c5cff',
    color: '#ffffff', animation: 'zoom-in', ...over,
  });
}

const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const str = (v, d = '') => (typeof v === 'string' ? v : d);
const even = (n) => Math.max(2, Math.round(n / 2) * 2); // H.264 needs even dimensions

/**
 * Accepts anything (old v1 scaffold projects, hand-edited JSON, partial input)
 * and returns a valid, current-version Project. Never throws.
 * @param {any} raw @returns {Project}
 */
export function normalizeProject(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const base = createProject();
  /** @type {Project} */
  const p = {
    version: SCHEMA_VERSION,
    name: str(r.name, base.name),
    width: even(num(r.width, 16, 4096, base.width)),
    height: even(num(r.height, 16, 4096, base.height)),
    fps: num(r.fps, 1, 120, base.fps),
    title: str(r.title),
    font: str(r.font, base.font),
    accent: str(r.accent, base.accent),
    progressBar: !!r.progressBar,
    easing: oneOf(r.easing, ['linear', 'smooth'], 'linear'),
    motionBlur: Math.round(num(r.motionBlur, 1, 8, 1)),
    scenes: [],
  };
  for (const s of Array.isArray(r.scenes) ? r.scenes : []) {
    if (!s || typeof s !== 'object') continue;
    const type = s.type === 'text' || s.type === 'sequence' ? s.type : 'image';
    // v1 (original scaffold) stored `image: dataUri` and had no transitions.
    const tr = s.transition && typeof s.transition === 'object' ? s.transition : {};
    /** @type {Scene} */
    const scene = {
      id: str(s.id) || uid(),
      type,
      duration: num(s.duration, MIN_DURATION, MAX_DURATION, 3),
      animation: oneOf(s.animation, ANIMATIONS, type === 'text' ? 'zoom-in' : 'ken-burns'),
      transition: {
        type: oneOf(tr.type, TRANSITIONS, r.version >= 2 ? 'fade' : 'cut'),
        duration: num(tr.duration, 0, 5, 0.6),
      },
      caption: str(s.caption),
      captionPos: oneOf(s.captionPos, CAPTION_POSITIONS, 'bottom'),
    };
    if (type === 'image') {
      scene.assetId = str(s.assetId);
      scene.name = str(s.name);
      const px = s.parallax && typeof s.parallax === 'object' ? s.parallax : null;
      if (px) {
        scene.parallax = {
          enabled: !!px.enabled,
          strength: num(px.strength, 0, 2, 1),
          ...(str(px.depthId) ? { depthId: str(px.depthId) } : {}),
          ...(oneOf(px.depthSource, ['ai', 'estimate', 'exact'], '') ? { depthSource: px.depthSource } : {}),
        };
      }
      const lv = s.living && typeof s.living === 'object' ? s.living : null;
      if (lv) {
        scene.living = {
          enabled: !!lv.enabled,
          ...(str(lv.maskId) ? { maskId: str(lv.maskId) } : {}),
          angle: num(lv.angle, -360, 360, 0),
          speed: num(lv.speed, 0, 0.5, 0.02),
          loop: num(lv.loop, 0.5, 20, 4),
        };
      }
      if (s.focus && Number.isFinite(+s.focus.x) && Number.isFinite(+s.focus.y)) {
        scene.focus = { x: num(s.focus.x, 0, 1, 0.5), y: num(s.focus.y, 0, 1, 0.5) };
      }
    } else if (type === 'sequence') {
      scene.frames = (Array.isArray(s.frames) ? s.frames : []).filter((f) => typeof f === 'string' && f);
      scene.seqFps = num(s.seqFps, 0.5, 60, 6);
      scene.blend = num(s.blend, 0, 1, 0.85);
      scene.loop = !!s.loop;
      scene.interp = oneOf(s.interp, ['blend', 'morph'], 'blend');
      scene.name = str(s.name);
    } else {
      Object.assign(scene, {
        text: str(s.text), subtext: str(s.subtext),
        bg1: str(s.bg1, '#141233'), bg2: str(s.bg2, '#7c5cff'), color: str(s.color, '#ffffff'),
      });
    }
    p.scenes.push(scene);
  }
  return p;
}
