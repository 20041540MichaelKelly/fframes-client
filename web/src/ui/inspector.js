// @ts-check
/**
 * Inspector: project settings + properties of the selected scene.
 *
 * The form is rebuilt only when the selection (or scene type) changes; on
 * other store updates, inputs are synced in place — skipping the focused one —
 * so typing and slider-dragging are never interrupted. Each field writes with
 * a coalesce key, so one drag = one undo step.
 */
import { h, mount, toast } from './dom.js';
import { createMaskEditor } from './mask-editor.js';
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
      row('Camera', bind(select(['linear', 'smooth'], { linear: 'Constant speed (fluid)', smooth: 'Ease in & out' }), () => p().easing,
        (v) => session.updateProject({ easing: /** @type {any} */ (v) }))),
      row('Motion blur', bind(select(['1', '2', '4', '6'], { 1: 'Off', 2: '2 sub-frames', 4: '4 sub-frames (film look)', 6: '6 sub-frames' }),
        () => p().motionBlur, (v) => session.updateProject({ motionBlur: +v }))),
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
    ] : s.type === 'sequence' ? sequenceFields() : parallaxFields();

    function sequenceFields() {
      const fpsR = range(1, 24, 1), fpsN = number(0.5, 60, 0.5);
      const setFps = (/** @type {string} */ v) => { const f = parseFloat(v); if (f > 0) session.updateScene(id, { seqFps: f }, 'seqfps'); };
      const info = h('span.hint');
      binders.push({ el: /** @type {any} */ ({ value: '' }), read: () => {
        const c = cur();
        if (c?.frames) info.textContent = `${c.frames.length} frames → ${(c.frames.length / (c.seqFps || 1)).toFixed(1)}s at ${c.seqFps} fps`;
        return undefined;
      } });
      return [
        h('p.hint', null, 'Stills played as a flipbook. Morph tracks how things move between frames and animates the in-betweens; Blend sets how much of each slot is spent transitioning.'),
        h('label.row', null, h('span', null, 'Frame rate'), h('div.pair', null, bind(fpsR, get('seqFps'), setFps), bind(fpsN, get('seqFps'), setFps), 'fps')),
        row('In-betweens', bind(select(['morph', 'blend'], { morph: 'Morph (optical flow)', blend: 'Crossfade' }), () => cur()?.interp ?? 'blend',
          (v) => session.updateScene(id, { interp: /** @type {any} */ (v) }))),
        h('label.row', null, h('span', null, 'Blend'), h('div.pair', null,
          bind(range(0, 1, 0.05), get('blend'), (v) => session.updateScene(id, { blend: +v }, 'blend')),
          h('span.hint', null, 'cut ↔ smooth'))),
        h('div.row.inline', null,
          h('label', null, bind(/** @type {HTMLInputElement} */ (h('input', { type: 'checkbox' })), get('loop'), (v) => session.updateScene(id, { loop: v === 'true' })), ' Loop'),
          h('button', { onclick: () => { const c = cur(); if (c?.frames) session.updateScene(id, { duration: Math.max(MIN_DURATION, c.frames.length / (c.seqFps || 1)) }); } }, 'Fit duration to frames')),
        info,
      ];
    }

    function parallaxFields() {
      const status = h('div.status-line');
      const toggle = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox' }));
      const strength = range(0.2, 2, 0.05);
      toggle.addEventListener('change', async () => {
        if (!toggle.checked) { const c = cur(); if (c?.parallax) session.updateScene(id, { parallax: { ...c.parallax, enabled: false } }); return; }
        toggle.disabled = true;
        status.textContent = 'Preparing depth…';
        try {
          const src = await session.enableParallax(id, (m) => { status.textContent = m; });
          toast(src === 'ai' ? 'Depth estimated with AI' : src === 'exact' ? '3D parallax on' : 'Depth estimated offline (AI model unavailable)', src === 'estimate' ? 'info' : 'ok');
        } catch (e) {
          toggle.checked = false;
          toast(`Couldn't enable parallax: ${e instanceof Error ? e.message : e}`, 'error');
        } finally { toggle.disabled = false; }
      });
      binders.push({ el: toggle, read: () => !!cur()?.parallax?.enabled });
      binders.push({ el: /** @type {any} */ ({ value: '' }), read: () => {
        const p = cur()?.parallax;
        strength.disabled = !p?.enabled;
        if (p?.enabled && !toggle.disabled) {
          status.textContent = `Depth: ${p.depthSource === 'ai' ? 'AI (Depth Anything V2)' : p.depthSource === 'exact' ? 'exact (generated scene)' : 'offline estimate'}`;
        } else if (!toggle.disabled) status.textContent = '';
        return undefined;
      } });
      // ── Living motion (Eulerian loop, Holynski et al. 2021) ──
      const lvToggle = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox' }));
      const lvStatus = h('div.status-line');
      const editorHost = h('div');
      let editorFor = '';
      const lvSet = (/** @type {object} */ patch, key = '') => {
        const c = cur();
        if (c?.living) session.updateScene(id, { living: { ...c.living, ...patch } }, key);
      };
      lvToggle.addEventListener('change', async () => {
        const c = cur();
        if (!lvToggle.checked) { if (c?.living) lvSet({ enabled: false }); return; }
        if (c?.living?.maskId) { lvSet({ enabled: true }); return; }
        lvToggle.disabled = true;
        lvStatus.textContent = 'Finding the sky…';
        try {
          await session.enableLiving(id, 'sky', (m) => { lvStatus.textContent = m; });
          toast('Living motion on: sky selected from depth. Paint to adjust.', 'ok');
        } catch (e) {
          lvToggle.checked = false;
          toast(`Couldn't enable living motion: ${e instanceof Error ? e.message : e}`, 'error');
        } finally { lvToggle.disabled = false; lvStatus.textContent = ''; }
      });
      const angle = range(-180, 180, 5), speed = range(0.002, 0.08, 0.002), loopLen = range(1, 10, 0.5);
      const lvFields = h('div', null,
        h('label.row', null, h('span', null, 'Direction'), h('div.pair', null,
          bind(angle, () => cur()?.living?.angle ?? 0, (v) => lvSet({ angle: +v }, 'lvangle')), h('span.hint', null, '→ 0° ↓ 90°'))),
        h('label.row', null, h('span', null, 'Speed'), h('div.pair', null,
          bind(speed, () => cur()?.living?.speed ?? 0.015, (v) => lvSet({ speed: +v }, 'lvspeed')))),
        h('label.row', null, h('span', null, 'Loop'), h('div.pair', null,
          bind(loopLen, () => cur()?.living?.loop ?? 4, (v) => lvSet({ loop: +v }, 'lvloop')), h('span.hint', null, 's'))),
        h('p.hint', null, 'Paint where it moves (clouds, water, mist):'),
        editorHost,
        h('div.btn-row', null, h('button.sm', { type: 'button', onclick: async () => {
          lvStatus.textContent = 'Finding the sky…';
          await session.enableLiving(id, 'sky', (m) => { lvStatus.textContent = m; });
          lvStatus.textContent = '';
        } }, 'Reset to sky (from depth)')));
      binders.push({ el: lvToggle, read: () => !!cur()?.living?.enabled });
      binders.push({ el: /** @type {any} */ ({ value: '' }), read: () => {
        const c = cur();
        const on = !!c?.living?.enabled;
        lvFields.style.display = on ? '' : 'none';
        const key = on ? `${c?.assetId}|${c?.living?.maskId}` : '';
        if (key !== editorFor) {
          editorFor = key;
          const img = c?.assetId ? session.assets.bitmap(c.assetId) : undefined;
          if (on && img) {
            editorHost.replaceChildren(createMaskEditor({
              image: img,
              mask: c?.living?.maskId ? session.assets.bitmap(c.living.maskId) : undefined,
              onCommit: (blob) => { editorFor = `${c?.assetId}|pending`; session.setLivingMask(id, blob); },
            }));
          } else editorHost.replaceChildren();
        }
        return undefined;
      } });

      return [
        h('p.hint.file', null, s.name || 'image'),
        h('h4', null, 'Living motion'),
        h('div.row.inline', null, h('label', null, lvToggle, ' Make part of it move'),
          h('span.hint', null, 'looping clouds, water, mist')),
        lvStatus,
        lvFields,
        h('h4', null, '3D parallax'),
        h('div.row.inline', null, h('label', null, toggle, ' Make it move in 3D'),
          h('span.hint', null, 'pairs best with Ken Burns or a pan')),
        h('label.row', null, h('span', null, 'Depth strength'), h('div.pair', null,
          bind(strength, () => cur()?.parallax?.strength ?? 1, (v) => {
            const c = cur();
            if (c?.parallax) session.updateScene(id, { parallax: { ...c.parallax, strength: +v } }, 'plxstrength');
          }))),
        status,
      ];
    }

    mount(sceneBox,
      h('h3', null, s.type === 'text' ? 'Title card' : s.type === 'sequence' ? 'Image sequence' : 'Image scene'),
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
