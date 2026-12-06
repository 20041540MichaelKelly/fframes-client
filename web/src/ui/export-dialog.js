// @ts-check
/**
 * Export dialog: engine/quality info, live progress with throughput + ETA,
 * cancel, and an inline player + download link for the result.
 */
import { h, mount, fmtBytes, fmtTime, toast, saveFile } from './dom.js';
import { ExportJob, detectEngine, poolSize } from '../encode/exporter.js';
import { CancelledError } from '../encode/pipeline.js';
import { totalDuration, frameCount } from '../core/timeline.js';
import { bitrateFor } from '../encode/codecs.js';

/** @typedef {import('./session.js').Session} Session */

const ENGINE_LABEL = {
  pool: `WebCodecs · ${poolSize()} render workers in parallel`,
  worker: 'WebCodecs · Web Worker',
  main: 'WebCodecs · main thread',
  recorder: 'MediaRecorder (real-time WebM)',
};

/** @param {Session} session */
export function createExportDialog(session) {
  const dialog = /** @type {HTMLDialogElement} */ (h('dialog.export', { 'aria-label': 'Export video' }));
  document.body.append(dialog);
  /** @type {ExportJob | null} */ let job = null;
  /** @type {string | null} */ let lastUrl = null;

  const quality = /** @type {HTMLSelectElement} */ (h('select#quality', null,
    h('option', { value: 'standard' }, 'Standard'),
    h('option', { value: 'high', selected: true }, 'High'),
    h('option', { value: 'max' }, 'Maximum')));
  const summary = h('div.summary');
  const bar = h('div.bar', null, h('i'));
  const status = h('div.status', { 'aria-live': 'polite' });
  const result = h('div.result');
  const startBtn = h('button.primary#start-export', { onclick: start }, 'Render MP4');
  const cancelBtn = h('button', { onclick: () => (job ? job.cancel() : dialog.close()) }, 'Close');

  mount(dialog,
    h('form', { method: 'dialog', onsubmit: (/** @type {Event} */ e) => e.preventDefault() },
      h('h2', null, 'Export video'),
      summary,
      h('label.row', null, h('span', null, 'Quality'), quality),
      bar, status, result,
      h('div.buttons', null, cancelBtn, startBtn)));

  quality.onchange = () => refreshSummary();

  async function refreshSummary() {
    const p = session.project;
    const engine = await detectEngine();
    const mbps = (bitrateFor(p.width, p.height, p.fps, /** @type {any} */ (quality.value)) / 1e6).toFixed(1);
    mount(summary,
      h('div', null, h('b', null, `${p.width}×${p.height}`), ` · ${p.fps} fps · ${fmtTime(totalDuration(p))} · ${frameCount(p)} frames`),
      h('div', null, `Engine: ${ENGINE_LABEL[engine]} · ~${mbps} Mbps`),
      h('div', null, `Motion blur: ${p.motionBlur > 1 ? `${p.motionBlur} sub-frames (${p.motionBlur}× render time)` : 'off'} · camera: ${p.easing === 'smooth' ? 'eased' : 'constant speed'}`));
  }

  async function start() {
    const p = session.project;
    if (!p.scenes.length) return toast('Add at least one scene first', 'error');
    session.setPlaying(false);
    job = new ExportJob(p, session.assets, { quality: /** @type {any} */ (quality.value) });
    startBtn.setAttribute('disabled', '');
    cancelBtn.textContent = 'Cancel';
    dialog.classList.add('busy');
    mount(result);
    setProgress(0);
    status.textContent = 'Starting…';
    job.addEventListener('progress', (e) => {
      const { frame, total, fps } = /** @type {CustomEvent} */ (e).detail;
      setProgress(frame / total);
      const eta = fps > 0 ? (total - frame) / fps : 0;
      status.textContent = `Frame ${frame}/${total} · ${fps.toFixed(0)} fps · ${eta.toFixed(1)}s left`;
    });
    try {
      const res = await job.run();
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      lastUrl = URL.createObjectURL(res.blob);
      const name = `${(p.name || 'video').replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'video'}.${res.ext}`;
      const realtime = totalDuration(p) / (res.elapsedMs / 1000);
      setProgress(1);
      status.textContent = `Done in ${(res.elapsedMs / 1000).toFixed(1)}s (${realtime.toFixed(1)}× real-time) · ${res.codec} · ${res.acceleration}`;
      mount(result,
        h('video', { src: lastUrl, controls: true, playsinline: true, loop: true, muted: true, autoplay: true }),
        h('button.primary#download', { type: 'button', onclick: () => saveFile(res.blob, name) }, `Save ${name} · ${fmtBytes(res.blob.size)}`));
      toast('Export complete', 'ok');
    } catch (e) {
      if (e instanceof CancelledError) status.textContent = 'Cancelled.';
      else { status.textContent = `Export failed: ${e instanceof Error ? e.message : e}`; console.error(e); }
      setProgress(0);
    } finally {
      job = null;
      startBtn.removeAttribute('disabled');
      cancelBtn.textContent = 'Close';
      dialog.classList.remove('busy');
    }
  }

  /** @param {number} f */
  function setProgress(f) { /** @type {HTMLElement} */ (bar.firstElementChild).style.width = `${(f * 100).toFixed(1)}%`; }

  dialog.addEventListener('cancel', (e) => { if (job) e.preventDefault(); });

  return {
    open() {
      refreshSummary();
      if (!dialog.open) dialog.showModal();
    },
  };
}
