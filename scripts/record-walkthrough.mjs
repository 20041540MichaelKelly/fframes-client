#!/usr/bin/env node
/**
 * Records a narrated UI walkthrough of the editor (Playwright screen capture)
 * → docs/media/walkthrough.webm. Convert with:
 *   ffmpeg -i walkthrough.webm -c:v libx264 -preset veryfast -crf 22 -pix_fmt yuv420p walkthrough.mp4
 */
import { mkdir, rename } from 'node:fs/promises';
import { serve } from './serve.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const OUT = process.argv[2] ?? 'docs/media';
const PORT = 5180;
const W = 1440, H = 900;
await mkdir(OUT, { recursive: true });
const server = await serve(PORT);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } } });

// Visible cursor + caption banner (screen recordings don't show the real pointer).
await context.addInitScript(() => {
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = '__cursor';
    c.style.cssText = 'position:fixed;z-index:99999;left:0;top:0;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.9);border:2px solid #7c5cff;box-shadow:0 2px 10px rgba(0,0,0,.5);pointer-events:none;transform:translate(-50%,-50%);transition:width .12s,height .12s';
    document.body.append(c);
    addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.width = c.style.height = '12px'; }, true);
    addEventListener('mouseup', () => { c.style.width = c.style.height = '18px'; }, true);
    const b = document.createElement('div');
    b.id = '__banner';
    b.style.cssText = 'position:fixed;z-index:99998;left:50%;top:64px;transform:translateX(-50%);background:rgba(12,12,16,.92);color:#fff;border:1px solid #7c5cff;padding:10px 20px;border-radius:999px;font:600 17px Inter,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.5);opacity:0;transition:opacity .35s;pointer-events:none;white-space:nowrap';
    document.body.append(b);
  });
});

const page = await context.newPage();
const wait = (ms) => page.waitForTimeout(ms);
const say = async (text, ms = 0) => {
  await page.evaluate((t) => { const b = document.getElementById('__banner'); b.textContent = t; b.style.opacity = t ? '1' : '0'; }, text);
  if (ms) await wait(ms);
};
/** Move the visible cursor to an element, then click it. */
const click = async (locator, pause = 350) => {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 22 });
  await wait(pause);
  await locator.click();
};
const select = async (locator, value) => {
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
  await wait(300);
  await locator.selectOption(value);
};

try {
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForSelector('body.ready');
  await page.mouse.move(W / 2, H / 2);
  await say('fframes-client: a video editor that runs entirely in your browser', 2600);

  await say('Load a project, or drop in your own photos');
  await click(page.getByRole('button', { name: 'Sample' }));
  await wait(1800);

  await say('Live preview: Ken Burns motion, transitions and captions');
  await click(page.locator('#play'));
  await wait(6500);
  await click(page.locator('#play'));

  await say('Select any scene to edit it');
  await click(page.locator('.scene').nth(2));
  await wait(700);
  const cap = page.getByPlaceholder('Shown over this scene');
  await click(cap);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Rendered 100% client-side, no uploads', { delay: 45 });
  await wait(600);
  await select(page.locator('#right select').filter({ has: page.locator('option[value="ken-burns"]') }), 'zoom-out');
  await wait(500);
  await say('Every edit can be undone, and your work autosaves locally', 1800);

  await say('Scrub the timeline (hatched areas are transitions)');
  const tl = await page.locator('.timeline').boundingBox();
  await page.mouse.move(tl.x + 20, tl.y + tl.height / 2, { steps: 20 });
  await page.mouse.down();
  await page.mouse.move(tl.x + tl.width - 20, tl.y + tl.height / 2, { steps: 90 });
  await page.mouse.up();
  await wait(600);

  await say('One template, any format: switch to 9:16 for Stories and Reels');
  await select(page.locator('#right select').first(), 'Story 9:16 · 1080×1920');
  await wait(900);
  await click(page.locator('#play'));
  await wait(3500);
  await click(page.locator('#play'));

  await say('Export: H.264 via WebCodecs, encoded in a Web Worker');
  await click(page.getByRole('button', { name: 'Export video' }));
  await wait(900);
  await click(page.locator('#start-export'));
  await page.locator('#download').waitFor({ timeout: 180_000 });
  await say('A finished MP4, and nothing ever left the browser', 4500);
  await say('', 600);
} finally {
  const video = page.video();
  await context.close();
  if (video) await rename(await video.path(), `${OUT}/walkthrough.webm`);
  await browser.close();
  server.close();
}
console.log(`✔ ${OUT}/walkthrough.webm`);
