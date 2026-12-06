#!/usr/bin/env node
/**
 * Headless render: drives the real app in Chrome and exports through the same
 * WebCodecs worker pipeline a user gets — no separate server-side renderer.
 *
 *   node scripts/render.mjs --sample --format "HD" --out demo.mp4
 *   node scripts/render.mjs --project my.fframes.json --out my.mp4 --quality max
 *
 * Requires Playwright (`npm i -D playwright && npx playwright install chromium`)
 * or set CHROME_PATH to a Chrome/Chromium with H.264 support.
 */
import { writeFile, readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { serve } from './serve.mjs';

const { values: args } = parseArgs({
  options: {
    sample: { type: 'boolean', default: false },
    project: { type: 'string' },
    format: { type: 'string', default: 'HD' },
    quality: { type: 'string', default: 'high' },
    out: { type: 'string', default: 'out.mp4' },
    port: { type: 'string', default: '5178' },
    blur: { type: 'string' },
    workers: { type: 'string' },
    easing: { type: 'string' },
  },
});
if (!args.sample && !args.project) {
  console.error('usage: render.mjs (--sample [--format HD|Story|Square|Portrait] | --project file.fframes.json) [--out out.mp4] [--quality standard|high|max] [--blur 1-8] [--easing linear|smooth] [--workers N]');
  process.exit(2);
}

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const port = Number(args.port);
const server = await serve(port);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('[page]', e.message));
  const q = args.sample ? `?sample=1&format=${encodeURIComponent(args.format)}` : '?fresh=1';
  await page.goto(`http://127.0.0.1:${port}/${q}`);
  await page.waitForSelector('body.ready', { timeout: 60_000 });

  if (args.project) {
    const text = await readFile(args.project, 'utf8');
    await page.evaluate(async (t) => {
      const { fromJsonFile } = await import('./src/io/persistence.js');
      const s = window.fframes.session;
      s.load(await fromJsonFile(t, s.assets));
    }, text);
  }

  if (args.blur || args.easing) {
    await page.evaluate(({ blur, easing }) => {
      const patch = {};
      if (blur) patch.motionBlur = Number(blur);
      if (easing) patch.easing = easing;
      window.fframes.session.updateProject(patch);
    }, { blur: args.blur, easing: args.easing });
  }
  const t0 = Date.now();
  const res = await page.evaluate(async ({ quality, workers }) => {
    const r = await window.fframes.exportVideo({ quality, ...(workers ? { engine: 'pool', workers: Number(workers) } : {}) });
    // Base64 keeps the transfer simple and fast enough for demo-sized files.
    let bin = '';
    for (let i = 0; i < r.bytes.length; i += 0x8000) bin += String.fromCharCode(...r.bytes.subarray(i, i + 0x8000));
    return { b64: btoa(bin), engine: r.engine, codec: r.codec, acceleration: r.acceleration, frames: r.frames, elapsedMs: r.elapsedMs };
  }, { quality: args.quality, workers: args.workers });
  await writeFile(args.out, Buffer.from(res.b64, 'base64'));
  console.log(`✔ ${args.out} · ${res.frames} frames · ${res.codec} (${res.acceleration}, ${res.engine}) · ${(res.elapsedMs / 1000).toFixed(1)}s encode, ${((Date.now() - t0) / 1000).toFixed(1)}s total`);
} finally {
  await browser.close();
  server.close();
}
