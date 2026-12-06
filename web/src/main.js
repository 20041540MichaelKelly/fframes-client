// @ts-check
/**
 * Composition root: builds the session, mounts components, wires global
 * commands (toolbar, keyboard, drag-and-drop) and persistence.
 */
import { Session } from './ui/session.js';
import { h, $, toast, debounce, saveFile, embedded } from './ui/dom.js';
import { mountPreview } from './ui/preview.js';
import { mountSceneList } from './ui/scene-list.js';
import { mountInspector } from './ui/inspector.js';
import { mountTimeline } from './ui/timeline-strip.js';
import { createExportDialog } from './ui/export-dialog.js';
import { createProject, PRESETS } from './core/model.js';
import { autosave, restore, clearAutosave, toJsonFile, fromJsonFile } from './io/persistence.js';
import { sampleProject } from './io/samples.js';
import { ExportJob } from './encode/exporter.js';

const session = new Session();
const params = new URLSearchParams(location.search);
if (params.has('noai')) session.aiDepth = false;

const preview = mountPreview($('#center'), session);
mountTimeline($('#center'), session);
mountSceneList($('#left'), session);
mountInspector($('#right'), session);
const exporter = createExportDialog(session);

// ── toolbar ──
const undoBtn = /** @type {HTMLButtonElement} */ ($('#undo'));
const redoBtn = /** @type {HTMLButtonElement} */ ($('#redo'));
undoBtn.onclick = () => session.store.undo();
redoBtn.onclick = () => session.store.redo();
const syncHistory = () => { undoBtn.disabled = !session.store.canUndo; redoBtn.disabled = !session.store.canRedo; };
session.store.subscribe(syncHistory);
syncHistory();

// Two-click confirm (confirm() is blocked in sandboxed frames, and this is friendlier anyway).
let newArmed = 0;
$('#new').onclick = () => {
  if (session.project.scenes.length && Date.now() - newArmed > 3000) {
    newArmed = Date.now();
    toast('Click New again to discard this project');
    return;
  }
  newArmed = 0;
  session.load(createProject());
  clearAutosave();
};
$('#sample').onclick = loadSample;
$('#export').onclick = () => exporter.open();

$('#save').onclick = async () => {
  const blob = await toJsonFile(session.project, session.assets);
  const name = `${(session.project.name || 'project').replace(/[^\w .-]+/g, '-')}.fframes.json`;
  if ((await saveFile(blob, name)) === 'saved') toast('Project saved', 'ok');
};
const openInput = /** @type {HTMLInputElement} */ (h('input', { type: 'file', accept: '.json,application/json', hidden: true }));
document.body.append(openInput);
$('#open').onclick = () => openInput.click();
openInput.onchange = async () => {
  const f = openInput.files?.[0];
  openInput.value = '';
  if (!f) return;
  try {
    session.load(await fromJsonFile(await f.text(), session.assets));
    toast(`Opened ${f.name}`, 'ok');
  } catch (e) {
    toast(`Could not open ${f.name}: ${e instanceof Error ? e.message : e}`, 'error');
  }
};

let sampleBusy = false;
async function loadSample() {
  if (sampleBusy) return;
  sampleBusy = true;
  const fmt = params.get('format');
  const size = fmt && PRESETS[Object.keys(PRESETS).find((k) => k.startsWith(fmt)) ?? ''];
  // The sample paints 24 images procedurally: show real progress, not a frozen screen.
  const bar = h('i');
  const label = h('span', null, 'Painting sample scenes…');
  const overlay = h('div.busy-overlay', { role: 'status', 'aria-live': 'polite' },
    h('div.busy-card', null, label, h('div.bar', null, bar)));
  document.body.append(overlay);
  try {
    const p = await sampleProject(session.assets, size ?? [1920, 1080], (d, t) => {
      bar.style.width = `${Math.round((d / t) * 100)}%`;
      label.textContent = `Painting sample scenes… ${d}/${t}`;
    });
    session.load(p);
    toast('Sample project loaded', 'ok');
  } catch (e) {
    toast(`Couldn't build the sample: ${e instanceof Error ? e.message : e}`, 'error');
  } finally {
    overlay.remove();
    sampleBusy = false;
  }
}

// ── drag & drop images anywhere ──
let dragDepth = 0;
const isFileDrag = (/** @type {DragEvent} */ e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (isFileDrag(e)) { dragDepth++; document.body.classList.add('dropping'); } });
window.addEventListener('dragleave', (e) => { if (isFileDrag(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
window.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dropping');
  const files = [...(e.dataTransfer?.files ?? [])];
  const busy = toast(`Adding ${files.length} file${files.length > 1 ? 's' : ''}…`, 'info', 60_000);
  const { added, failed } = await session.addImages(files);
  busy.remove();
  if (added) toast(`Added ${added} image${added > 1 ? 's' : ''}`, 'ok');
  if (failed.length || !added) toast(failed.length ? `Couldn't read ${failed.length} file${failed.length > 1 ? 's' : ''}: try JPEG or PNG` : 'No images in that drop', 'error');
});

// ── keyboard ──
window.addEventListener('keydown', (e) => {
  const t = /** @type {HTMLElement} */ (e.target);
  const typing = t.closest('input, textarea, select, [contenteditable]') && !(t instanceof HTMLInputElement && t.type === 'range');
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? session.store.redo() : session.store.undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); session.store.redo(); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); $('#save').click(); return; }
  if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); exporter.open(); return; }
  if (typing || document.querySelector('dialog[open]')) return;
  if (e.key === ' ') { e.preventDefault(); session.setPlaying(!session.playing); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); preview.step(e.shiftKey ? -session.project.fps : -1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); preview.step(e.shiftKey ? session.project.fps : 1); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && session.selectedId) { e.preventDefault(); session.removeScene(session.selectedId); }
  else if (e.key === 'Home') session.seek(0);
});

// ── persistence ──
const saveSoon = debounce(() => autosave(session.project, session.assets).catch((e) => console.warn('[fframes] autosave failed', e)), 800);
session.store.subscribe(saveSoon);

(async () => {
  if (params.has('sample') || location.hash === '#sample') await loadSample();
  else {
    const restored = await restore(session.assets);
    if (restored?.scenes.length) {
      session.load(restored);
      toast('Restored your last session', 'ok');
    } else if (embedded) {
      // Opened in a hosted sandbox: start with something to play with.
      await loadSample();
    }
  }
  document.body.classList.add('ready');
})();

// ── installable / offline (PWA) ──
// Skipped on localhost so the service worker cache never gets in the way of development.
const isDev = ['localhost', '127.0.0.1'].includes(location.hostname) && !params.has('sw');
if ('serviceWorker' in navigator && !isDev) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[fframes] service worker failed', e));
}
/** @type {any} */ let installPrompt = null;
const installBtn = $('#install');
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  installBtn.hidden = false;
});
installBtn.onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  installBtn.hidden = true;
};
window.addEventListener('appinstalled', () => toast('Installed — fframes now works offline', 'ok'));

// Open .fframes.json files handed to the installed app by the OS.
if ('launchQueue' in window) {
  /** @type {any} */ (window).launchQueue.setConsumer(async (/** @type {any} */ params) => {
    const handle = params.files?.[0];
    if (!handle) return;
    const file = await handle.getFile();
    session.load(await fromJsonFile(await file.text(), session.assets));
    toast(`Opened ${file.name}`, 'ok');
  });
}

// ── automation hook (used by scripts/render.mjs and e2e tests) ──
/** @type {any} */ (window).fframes = {
  session,
  /** @param {any} opts */
  async exportVideo(opts = {}) {
    const res = await new ExportJob(session.project, session.assets, opts).run();
    return { ...res, bytes: new Uint8Array(await res.blob.arrayBuffer()) };
  },
};
