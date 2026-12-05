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
  await page.goto(`http://127.0.0.1:${PORT}/?sample=1&format=720p`);
  await page.waitForSelector('body.ready');
  console.log('fframes-client e2e');

  await step('sample project loads 6 scenes', async () => {
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 6);
  });

  await step('selecting a scene seeks the playhead to it', async () => {
    await page.locator('.scene').nth(2).click();
    const t = await page.evaluate(() => window.fframes.session.time);
    assert.ok(t > 5 && t < 8, `time ${t}`);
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
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 7);
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => document.querySelectorAll('.scene').length === 6);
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
      const href = document.querySelector('#download').href;
      return [...new Uint8Array(await (await fetch(href)).arrayBuffer()).subarray(0, 64)];
    });
    const types = [String.fromCharCode(...bytes.slice(4, 8))];
    assert.equal(types[0], 'ftyp');
    const status = await page.locator('.status').textContent();
    assert.match(status, /Done in .*avc1/);
    console.log(`    ${status}`);
    await page.keyboard.press('Escape');
  });

  await step('main-thread engine fallback also works', async () => {
    const r = await page.evaluate(async () => {
      const s = window.fframes.session;
      s.updateProject({ width: 320, height: 180 });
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
