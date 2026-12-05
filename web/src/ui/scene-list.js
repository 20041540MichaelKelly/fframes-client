// @ts-check
/**
 * Scene list: thumbnails, selection, drag-to-reorder, keyboard-accessible
 * move/duplicate/delete buttons.
 */
import { h, mount, fmtTime } from './dom.js';

/** @typedef {import('./session.js').Session} Session */

/** @param {HTMLElement} root @param {Session} session */
export function mountSceneList(root, session) {
  const list = h('ol.scenes', { 'aria-label': 'Scenes' });
  const fileInput = /** @type {HTMLInputElement} */ (h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true }));
  fileInput.onchange = async () => {
    await session.addImages([...(fileInput.files ?? [])]);
    fileInput.value = '';
  };

  root.append(
    h('div.panel-head', null, h('h2', null, 'Scenes'), h('span.count', null)),
    list,
    h('div.add-row', null,
      h('button', { onclick: () => fileInput.click() }, '＋ Images'),
      h('button', { onclick: () => session.addTextScene() }, '＋ Title card')),
    fileInput,
  );

  let dragFrom = -1;

  function render() {
    const p = session.project;
    /** @type {HTMLElement} */ (root.querySelector('.count')).textContent = p.scenes.length ? `${p.scenes.length}` : '';
    if (!p.scenes.length) {
      mount(list, h('li.empty', null, 'No scenes yet. Add images, drop files anywhere, or load the sample.'));
      return;
    }
    mount(list, ...p.scenes.map((s, i) => {
      const asset = s.assetId ? session.assets.get(s.assetId) : undefined;
      const thumb = s.type === 'text'
        ? h('div.thumb.text', { style: { background: `linear-gradient(135deg, ${s.bg1}, ${s.bg2})`, color: s.color } }, 'Aa')
        : asset ? h('img.thumb', { src: asset.thumbUrl, alt: '' }) : h('div.thumb.missing', null, '?');
      const label = s.type === 'text' ? (s.text || 'Title card') : (s.caption || s.name || 'Image');
      const li = h(`li.scene${s.id === session.selectedId ? '.selected' : ''}`, {
        draggable: 'true', tabindex: '0', dataset: { id: s.id }, 'aria-selected': String(s.id === session.selectedId),
        onclick: () => session.select(s.id, { seek: true }),
        onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter') session.select(s.id, { seek: true }); },
        ondragstart: (/** @type {DragEvent} */ e) => { dragFrom = i; e.dataTransfer?.setData('text/plain', s.id); li.classList.add('dragging'); },
        ondragend: () => li.classList.remove('dragging'),
        ondragover: (/** @type {DragEvent} */ e) => { if (dragFrom >= 0) { e.preventDefault(); li.classList.add('over'); } },
        ondragleave: () => li.classList.remove('over'),
        ondrop: (/** @type {DragEvent} */ e) => {
          if (dragFrom < 0) return;
          e.preventDefault();
          e.stopPropagation();
          session.moveScene(dragFrom, i);
          dragFrom = -1;
        },
      },
      h('span.idx', null, String(i + 1)),
      thumb,
      h('div.meta', null,
        h('div.label', { title: label }, label),
        h('div.sub', null, `${fmtTime(s.duration)} · ${s.animation}${i < p.scenes.length - 1 ? ` · ${s.transition.type}` : ''}`)),
      h('div.actions', null,
        h('button.icon.sm', { title: 'Move up', disabled: i === 0, onclick: (/** @type {Event} */ e) => { e.stopPropagation(); session.moveScene(i, i - 1); } }, '↑'),
        h('button.icon.sm', { title: 'Move down', disabled: i === p.scenes.length - 1, onclick: (/** @type {Event} */ e) => { e.stopPropagation(); session.moveScene(i, i + 1); } }, '↓'),
        h('button.icon.sm', { title: 'Duplicate', onclick: (/** @type {Event} */ e) => { e.stopPropagation(); session.duplicateScene(s.id); } }, '⧉'),
        h('button.icon.sm.danger', { title: 'Delete (Del)', onclick: (/** @type {Event} */ e) => { e.stopPropagation(); session.removeScene(s.id); } }, '✕')),
      );
      return li;
    }));
  }

  session.store.subscribe(render);
  session.addEventListener('select', () => {
    render();
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  });
  session.assets.addEventListener('change', render);
  render();
}
