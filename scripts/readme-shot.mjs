#!/usr/bin/env node
// The README's picture (docs/images/branch-space.png), taken again the same way whenever the look changes.
//
//   npm run readme-shot [-- --out <file.png>] [--theme <id>] [--width 1280] [--height 800] [--scale 2]
//
// It starts the phone tour's sealed-off test copy (startTestCopy in phone-tour.mjs: a temporary home, the demo project
// with its sample branches, PRs from forks and the clashing fork PR, stand-ins for claude and gh, a spare port; with
// `noFailures`, so the branches the tour shows out of usage or stopped are plain finished ones here), opens
// the demo in the dark "space" theme at 1280x800 with a device scale factor of 2, opens feature/farewell's panel on the
// right, and zooms and pans the picture (through the page's own wheel zoom) so the branches and their labels fill the
// room left of the panel and above the legend. The screenshot is taken with screenshot.mjs (a headless browser of its
// own, see CLAUDE.md), then the test copy is stopped and its temporary folders removed.
//
// --out    where the picture goes (default: docs/images/branch-space.png in this copy)
// --theme  the theme to take it in (default: space, the dark theme the README shows)
// --width, --height  the page's size in CSS pixels (default 1280x800)
// --scale  the device scale factor (default 2, so the picture is 2560x1600 and sharp on HiDPI screens)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startTestCopy } from './phone-tour.mjs';
import { screenshot } from './screenshot.mjs';
import { THEMES } from '../web/src/themes.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The branch whose panel is open on the right of the picture. */
export const README_BRANCH = 'feature/farewell';

/** The command line as { out, theme, width, height, scale }; throws on mistakes. */
export function parseReadmeArgs(argv) {
  const opts = { out: path.join(appDir, 'docs', 'images', 'branch-space.png'), theme: 'space', width: 1280, height: 800, scale: 2 };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = argv[i].replace(/^--/, '').split(/=(.*)/s, 2);
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected "${argv[i]}" (options: --out, --theme, --width, --height, --scale).`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value.`);
    if (name === 'out') opts.out = path.resolve(value);
    else if (name === 'theme') {
      if (!THEMES.some((t) => t.id === value)) throw new Error(`There is no theme "${value}" (the themes are ${THEMES.map((t) => t.id).join(', ')}).`);
      opts.theme = value;
    } else if (['width', 'height', 'scale'].includes(name)) {
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0 || (name !== 'scale' && !Number.isInteger(n)) || (name === 'scale' && n > 4)) throw new Error(`--${name} got "${value}", which is not a usable ${name}.`);
      opts[name] = n;
    } else throw new Error(`Unknown option --${name} (options: --out, --theme, --width, --height, --scale).`);
  }
  return opts;
}

/**
 * Where to put the picture's bounding box `box` ({ left, top, right, bottom }, screen pixels) so it fills `room` (the
 * same shape) as far as its shape allows and sits in its middle: { f, p }, the zoom factor and the point to zoom about.
 * Zooming by f about p moves a point c to p + (c - p) * f, so p is chosen to bring the box's middle to the room's
 * middle; with f (nearly) 1 there is no such point, and f is null (pan first by zooming out about the middle).
 */
export function frameStep(box, room, { min = 0.15, max = 3, k = 1 } = {}) {
  const bw = box.right - box.left;
  const bh = box.bottom - box.top;
  let f = Math.min((room.right - room.left) / bw, (room.bottom - room.top) / bh);
  f = Math.min(max / k, Math.max(min / k, f)); // the page's own zoom limits (ZOOM in web/src/touch.js)
  const c = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
  const t = { x: (room.left + room.right) / 2, y: (room.top + room.bottom) / 2 };
  if (Math.abs(1 - f) < 0.02) {
    const done = Math.abs(c.x - t.x) < 2 && Math.abs(c.y - t.y) < 2;
    return { f: done ? 1 : null, p: null, done };
  }
  return { f, p: { x: (t.x - c.x * f) / (1 - f), y: (t.y - c.y * f) / (1 - f) }, done: false };
}

// Runs in the page once the branch's panel is open: measures the picture (every commit and text drawn in it) and the
// room for it (right of the left edge, below the top bar, left of the panel, above the legend), and zooms the picture
// with the page's own wheel handler until it fills that room. Labels scale with the picture, so filling the room is
// what makes them readable. Throws when the picture or the panel isn't there.
const frameScript = (frameStepSource) => `(async () => {
  const frameStep = ${frameStepSource};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const svg = document.querySelector('svg.graph');
  if (!svg) throw new Error('No picture on the page');
  const panel = document.querySelector('aside.panel:not(.closed)');
  if (!panel) throw new Error('The branch panel is not open');
  const content = svg.querySelector(':scope > g[transform]') ?? svg;
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0'; };
  const box = () => {
    const els = [...content.querySelectorAll('circle, text')].filter(visible);
    if (!els.length) throw new Error('Nothing drawn in the picture');
    const rs = els.map((e) => e.getBoundingClientRect());
    return { left: Math.min(...rs.map((r) => r.left)), top: Math.min(...rs.map((r) => r.top)), right: Math.max(...rs.map((r) => r.right)), bottom: Math.max(...rs.map((r) => r.bottom)) };
  };
  const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
  const legend = document.querySelector('.legend-key')?.getBoundingClientRect();
  const room = {
    left: 16,
    top: (topbar?.bottom ?? 60) + 16,
    right: panel.getBoundingClientRect().left - 20,
    bottom: (legend?.top ?? innerHeight - 120) - 16,
  };
  const zoomBy = (f, p) => svg.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, deltaY: -Math.log(f) / 0.0015 }));
  const scale = () => { const m = /scale\\(([\\d.]+)\\)/.exec(content.getAttribute('transform') || ''); return m ? Number(m[1]) : 1; };
  for (let i = 0; i < 6; i++) {
    const step = frameStep(box(), room, { k: scale() });
    if (step.done) break;
    if (step.f === null) zoomBy(0.9, { x: innerWidth / 2, y: innerHeight / 2 });
    else zoomBy(step.f, step.p);
    await wait(300);
  }
  const b = box();
  document.body.dataset.readmeFrame = JSON.stringify({ room, box: b, k: scale() });
})()`;

// Click a branch's name in the picture (as the phone tour does), waiting for the picture to be drawn first.
const openBranch = (name) => `(async () => {
  const find = () => [...document.querySelectorAll('svg g.label text')].find((t) => (t.firstChild?.textContent ?? '').trim() === ${JSON.stringify(name)});
  let el = find();
  for (let i = 0; !el && i < 100; i++) { await new Promise((r) => setTimeout(r, 100)); el = find(); }
  if (!el) throw new Error('No branch ${name} in the picture');
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  for (let i = 0; i < 50 && !document.querySelector('aside.panel:not(.closed)'); i++) await new Promise((r) => setTimeout(r, 100));
})()`;

// The "test copy" tag in the top bar is about the tour's copy, not something people see in their own.
const hideTestCopyTag = `document.querySelectorAll('.my-version-tag.test-copy').forEach((e) => { e.style.display = 'none'; })`;

async function main() {
  let opts;
  try {
    opts = parseReadmeArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (!fs.existsSync(path.join(appDir, 'dist', 'index.html'))) {
    console.log('Building the page first (npx vite build)…');
    execFileSync('npx', ['vite', 'build'], { cwd: appDir, stdio: 'inherit' });
  }
  // Without the tour's out-of-usage and stopped branches: in the README they would read as failures (and
  // "Out of usage" next to "Claude working" contradicts itself), so those two show as finished there.
  const copy = await startTestCopy({ log: (s) => console.log(s), noFailures: true });
  let frame = null;
  try {
    const file = await screenshot({
      url: copy.projectUrl, out: opts.out, width: opts.width, height: opts.height, scale: opts.scale, theme: opts.theme,
      wait: 1500, timeout: 90000,
      steps: [{ eval: openBranch(README_BRANCH) }, { eval: hideTestCopyTag }, { eval: frameScript(frameStep.toString()) }],
      measure: `JSON.parse(document.body.dataset.readmeFrame || 'null')`,
    }, { log: () => {}, onMeasure: (v) => (frame = v) });
    console.log(`Saved ${file} (${opts.width}x${opts.height} at scale ${opts.scale}, ${opts.theme} theme).`);
    if (frame) console.log(`The picture fills ${Math.round(frame.box.right - frame.box.left)}x${Math.round(frame.box.bottom - frame.box.top)} of the ${Math.round(frame.room.right - frame.room.left)}x${Math.round(frame.room.bottom - frame.room.top)} room left of the panel, at zoom ${frame.k.toFixed(2)}.`);
  } finally {
    await copy.stop();
    console.log('Test copy stopped and its temporary folders removed.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(0), (err) => {
    console.error(`README screenshot failed: ${err.message}`);
    process.exit(1);
  });
}
