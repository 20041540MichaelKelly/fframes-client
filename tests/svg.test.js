import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSvg, escapeXml } from '../web/src/render/svg-builder.js';
import { createProject, createImageScene, createTextScene } from '../web/src/core/model.js';
import { resolveFrame } from '../web/src/core/timeline.js';

test('escapes XML special characters', () => {
  assert.equal(escapeXml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;');
});

test('builds a well-formed SVG with injected image hrefs', () => {
  const p = createProject({ width: 640, height: 360, title: 'Tom & Jerry', progressBar: true, scenes: [
    createImageScene({ assetId: 'a1', caption: '<b>hi</b>', duration: 2 }),
    createTextScene({ text: 'Hello', duration: 2 }),
  ] });
  const svg = buildSvg(p, resolveFrame(p, 1.6), { imageHref: (id) => (id === 'a1' ? 'data:image/png;base64,AAAA' : undefined) });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 640 360"/);
  assert.ok(svg.includes('data:image/png;base64,AAAA'));
  assert.ok(svg.includes('Tom &amp; Jerry'));
  assert.ok(!svg.includes('<b>'), 'caption text must be escaped');
  assert.ok(svg.includes('&lt;b&gt;hi&lt;/b&gt;'));
  assert.ok(svg.includes('linearGradient'), 'text scene background');
  // balanced tags (cheap well-formedness check)
  const opens = (svg.match(/<(?!\/)[a-zA-Z]+[^>]*[^/]>/g) ?? []).length;
  const closes = (svg.match(/<\/[a-zA-Z]+>/g) ?? []).length;
  assert.equal(opens, closes);
});

test('wipe transition emits a clipPath', () => {
  const p = createProject({ scenes: [
    createImageScene({ assetId: 'a', duration: 2, transition: { type: 'wipe', duration: 1 } }),
    createImageScene({ assetId: 'b', duration: 2 }),
  ] });
  const svg = buildSvg(p, resolveFrame(p, 1.5), { imageHref: () => 'x' });
  assert.ok(svg.includes('<clipPath'));
});
