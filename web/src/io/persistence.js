// @ts-check
/**
 * Persistence: IndexedDB autosave (survives reloads, stores raw Blobs) and a
 * portable `.fframes.json` format (images inlined as data URIs) for sharing.
 */
import { normalizeProject } from '../core/model.js';
import { blobToDataUrl, dataUrlToBlob } from './assets.js';

/** @typedef {import('../core/model.js').Project} Project */
/** @typedef {import('./assets.js').AssetStore} AssetStore */

const DB = 'fframes-client';
const STORE = 'kv';
const KEY = 'autosave';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** @param {'readonly'|'readwrite'} mode @param {(s: IDBObjectStore) => IDBRequest} fn */
async function tx(mode, fn) {
  /** @type {IDBDatabase} */
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

/** @param {Project} project @param {AssetStore} assets */
export async function autosave(project, assets) {
  const blobs = {};
  for (const s of project.scenes) {
    const a = s.assetId ? assets.get(s.assetId) : undefined;
    if (a) blobs[a.id] = { blob: a.blob, name: a.name };
  }
  await tx('readwrite', (s) => s.put({ project, blobs, savedAt: Date.now() }, KEY));
}

/** @param {AssetStore} assets @returns {Promise<Project | null>} */
export async function restore(assets) {
  try {
    const rec = await tx('readonly', (s) => s.get(KEY));
    if (!rec) return null;
    for (const [id, { blob, name }] of Object.entries(rec.blobs ?? {})) {
      if (!assets.has(id)) await assets.add(blob, name, id);
    }
    return normalizeProject(rec.project);
  } catch (e) {
    console.warn('[fframes] autosave restore failed', e);
    return null;
  }
}

export const clearAutosave = () => tx('readwrite', (s) => s.delete(KEY)).catch(() => {});

/** Portable single-file export. @param {Project} project @param {AssetStore} assets */
export async function toJsonFile(project, assets) {
  const images = {};
  for (const s of project.scenes) {
    if (s.assetId && assets.has(s.assetId) && !images[s.assetId]) {
      images[s.assetId] = { name: assets.get(s.assetId)?.name, data: await assets.dataUrl(s.assetId) };
    }
  }
  return new Blob([JSON.stringify({ format: 'fframes-project', project, images })], { type: 'application/json' });
}

/**
 * Accepts the portable format AND the original scaffold's shape
 * (`{scenes: [{image: dataUri, ...}]}`), migrating inline images to assets.
 * @param {string} text @param {AssetStore} assets @returns {Promise<Project>}
 */
export async function fromJsonFile(text, assets) {
  const raw = JSON.parse(text);
  const doc = raw.format === 'fframes-project' ? raw.project : raw;
  const images = raw.images ?? {};
  for (const [id, img] of Object.entries(images)) {
    // @ts-ignore
    await assets.add(await dataUrlToBlob(img.data), img.name, id);
  }
  for (const s of doc.scenes ?? []) {
    if (typeof s.image === 'string' && s.image.startsWith('data:')) {
      s.assetId = await assets.add(await dataUrlToBlob(s.image), s.name || 'image');
      delete s.image;
    }
  }
  return normalizeProject(doc);
}

export { blobToDataUrl };
