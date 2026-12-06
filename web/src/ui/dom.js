// @ts-check
/** Tiny DOM helpers — enough structure for vanilla components without a framework. */

/**
 * Hyperscript: h('button.primary', { onclick }, 'Export')
 * @param {string} tag  'div', 'div.cls', 'button#id.a.b'
 * @param {Record<string, any> | null} [props]
 * @param {...(Node | string | number | null | undefined | false | (Node|string)[])} children
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const [, name = 'div', rest = ''] = tag.match(/^([a-z0-9-]*)(.*)$/i) ?? [];
  const el = document.createElement(name || 'div');
  for (const part of rest.match(/[.#][^.#]+/g) ?? []) {
    if (part[0] === '.') el.classList.add(part.slice(1));
    else el.id = part.slice(1);
  }
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') /** @type {any} */ (el)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** @param {string} sel @param {ParentNode} [root] */
export const $ = (sel, root = document) => /** @type {HTMLElement} */ (root.querySelector(sel));

/** Replace an element's children. @param {Element} el @param {...(Node|string)} kids */
export const mount = (el, ...kids) => el.replaceChildren(...kids);

/** Format seconds as m:ss.t */
export const fmtTime = (/** @type {number} */ s) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
};

/** Human file size. */
export const fmtBytes = (/** @type {number} */ b) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(2)} MB`;

/** Non-blocking toast; returns its element so callers can dismiss it early. @param {string} msg @param {'info'|'error'|'ok'} [kind] @param {number} [ms] */
export function toast(msg, kind = 'info', ms = kind === 'error' ? 5000 : 2800) {
  let host = document.getElementById('toasts');
  if (!host) { host = h('div#toasts'); document.body.append(host); }
  const t = h(`div.toast.${kind}`, { role: kind === 'error' ? 'alert' : 'status' }, msg);
  host.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 500);
  return t;
}

/** Debounce. @template {(...a: any[]) => void} F @param {F} fn @param {number} ms */
export function debounce(fn, ms) {
  /** @type {any} */ let t;
  return /** @type {F} */ ((...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); });
}

/**
 * Save a generated file. Inside a Claude artifact the page is sandboxed and
 * may not start downloads itself, so it asks the host through the
 * `downloads` capability (the viewer confirms); anywhere else it falls back
 * to a normal <a download>. Call from a click handler.
 * @param {Blob} blob @param {string} filename
 * @returns {Promise<'saved'|'declined'|'error'>}
 */
export async function saveFile(blob, filename) {
  const host = /** @type {any} */ (globalThis).claude;
  if (host?.use) {
    let d = null;
    try { d = await host.use('downloads'); } catch { d = null; }
    if (d) {
      try {
        await d.save({ filename, data: blob });
        return 'saved';
      } catch (e) {
        const code = /** @type {any} */ (e)?.code;
        if (code === 'declined') return 'declined';
        toast(code === 'host_unavailable' ? 'Saving isn’t available in this app. Open it in a browser to save.' : `Couldn’t save: ${/** @type {any} */ (e)?.message ?? code}`, 'error');
        return 'error';
      }
    }
  }
  const url = URL.createObjectURL(blob);
  const a = /** @type {HTMLAnchorElement} */ (h('a', { href: url, download: filename }));
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'saved';
}

/** True when running inside an embedding frame (e.g. a hosted sandbox). */
export const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
