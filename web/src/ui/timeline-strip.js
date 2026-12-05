// @ts-check
/**
 * Timeline strip: scenes laid out at their real start times (transition
 * overlaps visible as shaded regions) with a draggable playhead.
 */
import { h, mount } from './dom.js';
import { sceneStarts, totalDuration, transitionLen } from '../core/timeline.js';

/** @typedef {import('./session.js').Session} Session */

/** @param {HTMLElement} root @param {Session} session */
export function mountTimeline(root, session) {
  const track = h('div.track');
  const head = h('div.playhead');
  const strip = h('div.timeline', { role: 'slider', 'aria-label': 'Timeline', tabindex: '-1' }, track, head);
  root.append(strip);

  function render() {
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
      }, h('span', null, String(i + 1)));
      const firstId = s.type === 'sequence' ? s.frames?.[0] : s.assetId;
      const asset = firstId ? session.assets.get(firstId) : undefined;
      if (asset) el.style.backgroundImage = `url("${asset.thumbUrl}")`;
      if (tl > 0) el.append(h('i.xf', { style: { width: `${(tl / s.duration) * 100}%` } }));
      return el;
    }));
    moveHead();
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
