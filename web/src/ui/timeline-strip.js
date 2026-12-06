// @ts-check
/**
 * Timeline strip: scenes laid out at their real start times (transition
 * overlaps visible as shaded regions) with a draggable playhead.
 */
import { h, mount } from './dom.js';
import { sceneStarts, totalDuration, transitionLen } from '../core/timeline.js';
import { MIN_DURATION, MAX_DURATION } from '../core/model.js';

/** @typedef {import('./session.js').Session} Session */

/** @param {HTMLElement} root @param {Session} session */
export function mountTimeline(root, session) {
  const track = h('div.track');
  const head = h('div.playhead');
  const strip = h('div.timeline', { role: 'slider', 'aria-label': 'Timeline', tabindex: '-1' }, track, head);
  root.append(strip);

  let resizing = false;

  /** Reposition existing blocks without rebuilding them (keeps a drag's pointer capture alive). */
  function layoutBlocks() {
    const p = session.project;
    const total = totalDuration(p) || 1;
    const starts = sceneStarts(p);
    [...track.children].forEach((el, i) => {
      const s = p.scenes[i];
      if (!s) return;
      /** @type {HTMLElement} */ (el).style.left = `${(starts[i] / total) * 100}%`;
      /** @type {HTMLElement} */ (el).style.width = `${(s.duration / total) * 100}%`;
      const xf = /** @type {HTMLElement | null} */ (el.querySelector('.xf'));
      const tl = transitionLen(p, i);
      if (xf) xf.style.width = `${(tl / s.duration) * 100}%`;
    });
    moveHead();
  }

  function render() {
    if (resizing) { layoutBlocks(); return; }
    const p = session.project;
    const total = totalDuration(p) || 1;
    const starts = sceneStarts(p);
    mount(track, ...p.scenes.map((s, i) => {
      const tl = transitionLen(p, i);
      const el = h(`div.block.${s.type}${s.id === session.selectedId ? '.selected' : ''}`, {
        style: {
          left: `${(starts[i] / total) * 100}%`,
          width: `${(s.duration / total) * 100}%`,
          ...(s.type === 'text' ? { background: `linear-gradient(90deg, ${s.bg1}, ${s.bg2})` } : {}),
        },
        title: `${i + 1}. ${s.type === 'text' ? s.text : s.caption || s.name || 'image'}`,
      }, h('span', {
        // Sit the number just after the incoming transition, which the previous block overlaps.
        style: { left: `calc(${((i > 0 ? transitionLen(p, i - 1) : 0) / s.duration) * 100}% + 5px)` },
      }, String(i + 1)));
      const firstId = s.type === 'sequence' ? s.frames?.[0] : s.assetId;
      const asset = firstId ? session.assets.get(firstId) : undefined;
      if (asset) el.style.backgroundImage = `url("${asset.thumbUrl}")`;
      if (tl > 0) el.append(h('i.xf', { style: { width: `${(tl / s.duration) * 100}%` } }));
      el.append(resizeHandle(s.id));
      return el;
    }));
    moveHead();
  }

  /**
   * Drag a block's right edge to change that scene's duration. One drag is
   * one undo step (coalesced edits); the clock readout shows the new length.
   * @param {string} id
   */
  function resizeHandle(id) {
    const handle = h('b.resize', { title: 'Drag to change duration', 'aria-label': 'Resize scene' });
    handle.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const scene = session.project.scenes.find((x) => x.id === id);
      if (!scene) return;
      const startX = e.clientX, startDur = scene.duration;
      // Seconds per pixel is fixed at drag start so the block tracks the pointer.
      const secPerPx = (totalDuration(session.project) || 1) / strip.getBoundingClientRect().width;
      resizing = true;
      strip.classList.add('resizing');
      session.select(id);
      const move = (/** @type {PointerEvent} */ ev) => {
        const d = Math.round(Math.min(MAX_DURATION, Math.max(MIN_DURATION, startDur + (ev.clientX - startX) * secPerPx)) * 10) / 10;
        if (d !== session.project.scenes.find((x) => x.id === id)?.duration) session.updateScene(id, { duration: d }, 'duration');
        handle.dataset.dur = `${d.toFixed(1)}s`;
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', () => {
        handle.removeEventListener('pointermove', move);
        strip.classList.remove('resizing');
        delete handle.dataset.dur;
        resizing = false;
        render();
      }, { once: true });
    });
    return handle;
  }

  function moveHead() {
    const total = totalDuration(session.project);
    head.style.left = `${total ? (session.time / total) * 100 : 0}%`;
  }

  /** @param {PointerEvent} e */
  function seekFrom(e) {
    const r = strip.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    session.setPlaying(false);
    session.seek(f * totalDuration(session.project));
    session.syncSelectionToTime();
  }
  strip.addEventListener('pointerdown', (e) => {
    strip.setPointerCapture(e.pointerId);
    seekFrom(e);
    const move = (/** @type {PointerEvent} */ ev) => seekFrom(ev);
    strip.addEventListener('pointermove', move);
    strip.addEventListener('pointerup', () => strip.removeEventListener('pointermove', move), { once: true });
  });

  session.store.subscribe(render);
  session.addEventListener('select', render);
  session.addEventListener('time', moveHead);
  session.assets.addEventListener('change', render);
  render();
}
