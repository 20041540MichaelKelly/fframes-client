// @ts-check
/**
 * Inspector: project settings + properties of the selected scene.
 *
 * The form is rebuilt only when the selection (or scene type) changes; on
 * other store updates, inputs are synced in place — skipping the focused one —
 * so typing and slider-dragging are never interrupted. Each field writes with
 * a coalesce key, so one drag = one undo step.
 */
import { h, mount } from './dom.js';
import { ANIMATIONS, TRANSITIONS, CAPTION_POSITIONS, PRESETS, FONTS, FPS_OPTIONS, MIN_DURATION, MAX_DURATION } from '../core/model.js';
import { transitionLen } from '../core/timeline.js';

/** @typedef {import('./session.js').Session} Session */
/** @typedef {import('../core/model.js').Scene} Scene */
/** @typedef {HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement} Field */

/** @param {HTMLElement} root @param {Session} session */
export function mountInspector(root, session) {
  const projectBox = h('section.group');
  const sceneBox = h('section.group');
  root.append(h('div.panel-head', null, h('h2', null, 'Inspector')), projectBox, sceneBox);

  /** @type {{el: Field, read: () => any}[]} */
  let binders = [];

  /**
   * @param {Field} el
   * @param {() => any} read
   * @param {(v: string, el: Field) => void} write
   */
  const bind = (el, read, write) => {
    const evt = el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'color')) ? 'change' : 'input';
    el.addEventListener(evt, () => write(el instanceof HTMLInputElement && el.type === 'checkbox' ? String(el.checked) : el.value, el));
    if (el instanceof HTMLInputElement && el.type === 'color') el.addEventListener('input', () => write(el.value, el));
    binders.push({ el, read });
    return el;
  };
  const sync = () => {
    for (const { el, read } of binders) {
      if (document.activeElement === el && !(el instanceof HTMLSelectElement)) continue;
      const v = read();
      if (v === undefined) continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = !!v;
      else if (el.value !== String(v)) el.value = String(v);
    }
  };

  /** @param {string} label @param {...(Node|string)} input */
  const row = (label, ...input) => h('label.row', null, h('span', null, label), ...input);
  /** @param {readonly string[] | string[]} opts @param {Record<string,string>} [labels] */
  const select = (opts, labels = {}) =>
    /** @type {HTMLSelectElement} */ (h('select', null, ...opts.map((o) => h('option', { value: o }, labels[o] ?? o))));
  const text = (ph = '') => /** @type {HTMLInputElement} */ (h('input', { type: 'text', placeholder: ph }));
  const area = (ph = '') => /** @type {HTMLTextAreaElement} */ (h('textarea', { rows: '2', placeholder: ph }));
  const color = () => /** @type {HTMLInputElement} */ (h('input', { type: 'color' }));
  /** @param {number} min @param {number} max @param {number} step */
  const range = (min, max, step) => /** @type {HTMLInputElement} */ (h('input', { type: 'range', min, max, step }));
  /** @param {number} min @param {number} max @param {number} step */
  const number = (min, max, step) => /** @type {HTMLInputElement} */ (h('input.num', { type: 'number', min, max, step }));

  function buildProject() {
    const p = () => session.project;
    const presetKey = () => Object.keys(PRESETS).find((k) => PRESETS[k][0] === p().width && PRESETS[k][1] === p().height) ?? 'custom';
    const fontKey = () => Object.keys(FONTS).find((k) => FONTS[k] === p().font) ?? 'Sans';
    mount(projectBox,
      h('h3', null, 'Project'),
      row('Name', bind(text('Untitled'), () => p().name, (v) => session.updateProject({ name: v }, 'name'))),
      row('Format', bind(select([...Object.keys(PRESETS), 'custom'], { custom: 'Custom…' }), presetKey, (v) => {
        const wh = PRESETS[v];
        if (wh) session.updateProject({ width: wh[0], height: wh[1] });
      })),
      row('Frame rate', bind(select(FPS_OPTIONS.map(String), Object.fromEntries(FPS_OPTIONS.map((f) => [f, `${f} fps`]))),
        () => p().fps, (v) => session.updateProject({ fps: +v }))),
      row('Overlay title', bind(text('e.g. your brand'), () => p().title, (v) => session.updateProject({ title: v }, 'title'))),
      row('Font', bind(select(Object.keys(FONTS)), fontKey, (v) => session.updateProject({ font: FONTS[v] }))),
      h('div.row.inline', null,
        h('label', null, bind(/** @type {HTMLInputElement} */ (h('input', { type: 'checkbox' })), () => p().progressBar,
          (v) => session.updateProject({ progressBar: v === 'true' })), ' Progress bar'),
        h('label', null, 'Accent ', bind(color(), () => p().accent, (v) => session.updateProject({ accent: v }, 'accent')))),
    );
  }

  /** @param {Scene | null} s */
  function buildScene(s) {
    if (!s) {
      mount(sceneBox, h('h3', null, 'Scene'), h('p.hint', null, 'Select a scene to edit it.'));
      return;
    }
    const id = s.id;
    const cur = () => session.project.scenes.find((x) => x.id === id);
    const idx = () => session.project.scenes.findIndex((x) => x.id === id);
    const isLast = () => idx() === session.project.scenes.length - 1;
    /** @param {keyof Scene} k */
    const get = (k) => () => /** @type {any} */ (cur())?.[k];
    /** @param {keyof Scene} k @param {boolean} [coalesce] */
    const set = (k, coalesce = true) => (/** @type {string} */ v) => session.updateScene(id, { [k]: v }, coalesce ? String(k) : '');

    const durRange = range(MIN_DURATION, 15, 0.1);
    const durNum = number(MIN_DURATION, MAX_DURATION, 0.1);
    const setDur = (/** @type {string} */ v) => { const d = parseFloat(v); if (d >= MIN_DURATION) session.updateScene(id, { duration: d }, 'duration'); };
    const trType = select(TRANSITIONS);
    const trDur = range(0.1, 2.5, 0.05);
    const trInfo = h('span.hint');

    const textFields = s.type === 'text' ? [
      row('Headline', bind(area('Headline'), get('text'), set('text'))),
      row('Subtext', bind(area('Optional'), get('subtext'), set('subtext'))),
      h('div.row.inline', null,
        h('label', null, 'From ', bind(color(), get('bg1'), set('bg1'))),
        h('label', null, 'To ', bind(color(), get('bg2'), set('bg2'))),
        h('label', null, 'Text ', bind(color(), get('color'), set('color')))),
    ] : [h('p.hint.file', null, s.name || 'image')];

    mount(sceneBox,
      h('h3', null, s.type === 'text' ? 'Title card' : 'Image scene'),
      ...textFields,
      h('label.row', null, h('span', null, 'Duration'), h('div.pair', null,
        bind(durRange, get('duration'), setDur), bind(durNum, get('duration'), setDur), 's')),
      row('Motion', bind(select(ANIMATIONS), get('animation'), set('animation', false))),
      row('Caption', bind(area('Shown over this scene'), get('caption'), set('caption'))),
      row('Caption position', bind(select(CAPTION_POSITIONS), get('captionPos'), set('captionPos', false))),
      h('h4', null, 'Transition to next'),
      row('Type', bind(trType, () => cur()?.transition.type,
        (v) => session.updateScene(id, { transition: { ...(cur()?.transition ?? { duration: 0.6 }), type: /** @type {any} */ (v) } }))),
      h('label.row', null, h('span', null, 'Length'), h('div.pair', null,
        bind(trDur, () => cur()?.transition.duration,
          (v) => session.updateScene(id, { transition: { ...(cur()?.transition ?? { type: 'fade' }), duration: +v } }, 'trdur')),
        trInfo)),
    );

    // Derived UI state that isn't a plain field value.
    binders.push({
      el: /** @type {any} */ ({ value: '' }),
      read: () => {
        const last = isLast();
        trType.disabled = last;
        trDur.disabled = last || cur()?.transition.type === 'cut';
        const eff = idx() >= 0 ? transitionLen(session.project, idx()) : 0;
        trInfo.textContent = last ? 'last scene' : cur()?.transition.type === 'cut' ? '—' : `${eff.toFixed(2)}s`;
        return undefined;
      },
    });
  }

  let builtFor = '';
  function rebuildIfNeeded(force = false) {
    const s = session.selected;
    const key = s ? `${s.id}:${s.type}` : '';
    if (!force && key === builtFor && binders.length) { sync(); return; }
    builtFor = key;
    binders = [];
    buildProject();
    buildScene(s);
    sync();
  }

  session.store.subscribe(() => rebuildIfNeeded());
  session.addEventListener('select', () => rebuildIfNeeded());
  rebuildIfNeeded(true);
}
