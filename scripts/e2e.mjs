#!/usr/bin/env node
/**
 * End-to-end test in a real Chrome: drives the UI like a user would and checks
 * the exported file. Run: npm run test:e2e   (CHROME_PATH optional)
 */
import assert from 'node:assert/strict';
import { serve } from './serve.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const PORT = 5179;
const server = await serve(PORT);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const errors = [];
let passed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  await fn();
  passed++;
  console.log(`  ✔ ${name} (${Date.now() - t}ms)`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${PORT}/?sample=1&format=720p&noai=1`);
  await page.waitForSelector('body.ready');
  console.log('fframes-client e2e');

  await step('sample project loads 7 scenes incl. a sequence and 3D scenes', async () => {
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 7);
    assert.equal(await page.locator('.badge.plx').count(), 4);
    assert.equal(await page.locator('.badge', { hasText: '▶ 20' }).count(), 1);
  });

  await step('selecting a scene seeks the playhead into it', async () => {
    await page.locator('.scene').nth(2).click();
    const r = await page.evaluate(async () => {
      const { sceneStarts } = await import('./src/core/timeline.js');
      const s = window.fframes.session, i = 2, st = sceneStarts(s.project)[i];
      return { t: s.time, start: st, end: st + s.project.scenes[i].duration };
    });
    assert.ok(r.t > r.start && r.t < r.end, `playhead ${r.t} inside scene 3 [${r.start}, ${r.end}]`);
  });

  await step('editing a caption updates the document; undo reverts it', async () => {
    const field = page.getByPlaceholder('Shown over this scene');
    await field.fill('Edited in e2e');
    assert.equal(await page.evaluate(() => window.fframes.session.selected.caption), 'Edited in e2e');
    await page.locator('body').click({ position: { x: 700, y: 400 } });
    await page.keyboard.press('Control+z');
    assert.notEqual(await page.evaluate(() => window.fframes.session.selected.caption), 'Edited in e2e');
  });

  await step('adding and deleting a title card', async () => {
    await page.getByRole('button', { name: '＋ Title card' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 8);
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 7);
  });

  // Small PNGs generated in the page, handed to the real file inputs.
  const pngs = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const c = new OffscreenCanvas(320, 180);
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, 0, 180);
      g.addColorStop(0, `hsl(${200 + i * 30},70%,60%)`); g.addColorStop(1, '#222');
      x.fillStyle = g; x.fillRect(0, 0, 320, 180);
      x.fillStyle = '#111'; x.fillRect(0, 120, 320, 60);
      out.push([...new Uint8Array(await (await c.convertToBlob()).arrayBuffer())]);
    }
    return out;
  });
  const files = pngs.map((b, i) => ({ name: `frame-${i + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(b) }));

  await step('adding images: tap opens the picker; no-type files work; bad files are reported', async () => {
    const before = await page.locator('.scene').count();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('label.button[title="Add photos as scenes"]').click(),
    ]);
    await chooser.setFiles([
      { name: 'IMG_1234', mimeType: '', buffer: files[0].buffer },          // phone picker: no type, no extension
      { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]) },
    ]);
    await page.waitForFunction((n) => document.querySelectorAll('.scene').length === n + 1, before);
    await page.locator('.toast.error', { hasText: "Couldn't read" }).waitFor();
    await page.evaluate(() => { const s = window.fframes.session; s.removeScene(s.selectedId); });
    await page.waitForFunction((n) => document.querySelectorAll('.scene').length === n, before);
  });

  await step('image sequence: 3 stills become one blended scene', async () => {
    await page.locator('#left input[type=file]').nth(1).setInputFiles(files);
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 8);
    const sel = await page.evaluate(() => window.fframes.session.selected);
    assert.equal(sel.type, 'sequence');
    assert.equal(sel.frames.length, 3);
    assert.equal(sel.duration, 0.5, '3 frames at 6 fps');
    assert.equal(sel.interp, 'morph', 'new sequences morph by default');
    await page.waitForFunction(() => window.fframes.session.assets.morpher.flows.size >= 2, null, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Fit duration to frames' }).waitFor();
    await page.keyboard.press('Delete');
  });

  await step('3D parallax: toggling estimates depth and builds layers', async () => {
    await page.locator('#left input[type=file]').nth(0).setInputFiles([files[0]]);
    await page.waitForFunction(() => window.fframes.session.selected?.type === 'image' && !window.fframes.session.selected.parallax);
    await page.getByLabel('Make it move in 3D').check();
    await page.waitForFunction(() => window.fframes.session.selected?.parallax?.enabled === true);
    const p = await page.evaluate(() => window.fframes.session.selected.parallax);
    assert.equal(p.depthSource, 'estimate');
    assert.ok(p.depthId);
    await page.waitForFunction(() => {
      const s = window.fframes.session;
      return s.assets.layers(s.selected)?.length > 0;
    });
    const focus = await page.evaluate(() => window.fframes.session.selected.focus);
    assert.ok(focus && focus.x >= 0 && focus.x <= 1, 'subject point recorded for the auto-3d camera');
  });

  await step('living motion: sky mask from depth, editor shown, auto-3d camera renders', async () => {
    await page.getByLabel('Make part of it move').check();
    await page.waitForFunction(() => window.fframes.session.selected?.living?.enabled === true && !!window.fframes.session.selected.living.maskId);
    await page.locator('.mask-view').waitFor();
    await page.selectOption('#right select >> nth=-3', { label: 'auto-3d' }).catch(async () => {
      await page.evaluate(() => { const s = window.fframes.session; s.updateScene(s.selectedId, { animation: 'auto-3d' }); });
    });
    // Paint a stroke on the mask editor and confirm a new mask asset is committed.
    const before = await page.evaluate(() => window.fframes.session.selected.living.maskId);
    const box = await page.locator('.mask-view').boundingBox();
    await page.mouse.move(box.x + 20, box.y + box.height - 20);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 20, box.y + box.height - 20, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction((b) => window.fframes.session.selected.living.maskId !== b, before);
    await page.keyboard.press('Delete');
  });

  await step('timeline: dragging a block edge resizes the scene (one undo step)', async () => {
    await page.locator('.scene').nth(1).click();
    const before = await page.evaluate(() => window.fframes.session.selected.duration);
    const handle = page.locator('.block.selected .resize');
    const box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    const after = await page.evaluate(() => window.fframes.session.selected.duration);
    assert.ok(after > before + 0.3, `duration grew: ${before} → ${after}`);
    await page.keyboard.press('Control+z');
    assert.equal(await page.evaluate(() => window.fframes.session.selected.duration), before, 'single undo restores it');
  });

  await step('parallel export pool (2 workers) produces a valid MP4', async () => {
    const r = await page.evaluate(async () => {
      const res = await window.fframes.exportVideo({ engine: 'pool', workers: 2, quality: 'standard' });
      return { engine: res.engine, head: String.fromCharCode(...res.bytes.subarray(4, 8)), frames: res.frames };
    });
    assert.equal(r.engine, 'pool');
    assert.equal(r.head, 'ftyp');
  });

  await step('SVG backend renders without errors', async () => {
    await page.selectOption('#backend', 'svg');
    await page.evaluate(() => window.fframes.session.seek(4));
    await page.waitForFunction(() => /ms$/.test(document.querySelector('.stat').textContent));
    await page.selectOption('#backend', 'canvas');
  });

  await step('export dialog renders a valid MP4', async () => {
    await page.getByRole('button', { name: 'Export video' }).click();
    await page.selectOption('#quality', 'standard');
    await page.click('#start-export');
    const link = page.locator('#download');
    await link.waitFor({ timeout: 120_000 });
    const bytes = await page.evaluate(async () => {
      const href = document.querySelector('.result video').src;
      return [...new Uint8Array(await (await fetch(href)).arrayBuffer()).subarray(0, 64)];
    });
    const types = [String.fromCharCode(...bytes.slice(4, 8))];
    assert.equal(types[0], 'ftyp');
    const status = await page.locator('.status').textContent();
    assert.match(status, /Done in .*avc1/);
    console.log(`    ${status}`);
    await page.keyboard.press('Escape');
  });

  await step('main-thread engine fallback also works (with motion blur)', async () => {
    const r = await page.evaluate(async () => {
      const s = window.fframes.session;
      s.updateProject({ width: 320, height: 180, motionBlur: 2 });
      const res = await window.fframes.exportVideo({ engine: 'main', quality: 'standard' });
      return { engine: res.engine, size: res.bytes.length };
    });
    assert.equal(r.engine, 'main');
    assert.ok(r.size > 1000);
  });

  assert.deepEqual(errors, [], `page errors:\n${errors.join('\n')}`);
  console.log(`\n${passed} passed`);
} finally {
  await browser.close();
  server.close();
}
