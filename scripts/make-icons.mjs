#!/usr/bin/env node
// Draws Branch Space's app icon (the browser tab's icon and the one a phone shows after "Add to Home Screen") and
// writes it to web/public/icons/: the SVGs, and PNGs in the sizes phones ask for, made with the computer's own
// Chrome or Chromium in headless mode, driven through its DevTools connection (no packages needed). Run it again after changing the drawing:
//
//   node scripts/make-icons.mjs            (CHROME=/path/to/chrome to pick the browser)
//
// The drawing is the app's picture in small: the main line in its usual blue with two branches flowing off it in
// gentle bends (finished work in green, work going on in amber), each ending in a branch's dot, on the dark space
// background, with the lines' soft glow.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'web/public/icons');

// The colours of the Space theme (web/src/styles.css): --bg, --bg-glow, --c-default, --c-clean, --c-source, --c-star.
const C = { bg: '#060814', glow: '#111735', main: '#8fb4ff', clean: '#4ade80', source: '#fbbf24', star: '#c8d2ff' };

// The lines on a 512×512 square, centred on (256, 256).
const LINES = [
  { colour: C.main, d: 'M 70 360 H 442' },
  { colour: C.clean, d: 'M 140 360 C 200 360 200 255 260 255 H 442' },
  { colour: C.source, d: 'M 280 255 C 330 255 330 150 380 150 H 442' },
];
const COMMITS = [[105, 360, C.main], [205, 360, C.main], [320, 360, C.main], [215, 280, C.clean], [350, 255, C.clean]];
const HEADS = [[442, 360, C.main], [442, 255, C.clean], [442, 150, C.source]];
const STARS = [[96, 120, 5], [180, 80, 3.5], [250, 150, 3], [120, 230, 3.5], [400, 440, 4], [190, 450, 3], [470, 300, 3], [300, 430, 3.5]];

/**
 * The icon as SVG. `shape` 'rounded' has transparent rounded corners (the browser tab, and Android's ordinary
 * icon); 'square' fills the whole square (iPhone rounds the corners itself); 'maskable' also fills it and keeps the
 * lines inside the middle circle Android may cut the icon to.
 */
function iconSvg(shape) {
  const scale = shape === 'maskable' ? 0.8 : 1;
  const art = `translate(256 256) scale(${scale}) translate(-256 -256)`;
  const back = shape === 'rounded' ? '<rect width="512" height="512" rx="112" fill="url(#bg)"/>' : '<rect width="512" height="512" fill="url(#bg)"/>';
  const lines = LINES.map((l) => `<path d="${l.d}" stroke="${l.colour}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
<defs>
<radialGradient id="bg" cx="40%" cy="50%" r="75%"><stop offset="0" stop-color="${C.glow}"/><stop offset="1" stop-color="${C.bg}"/></radialGradient>
<filter id="glow" filterUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
${back}
<g transform="${art}">
<g fill="${C.star}" opacity="0.45">${STARS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('')}</g>
<g fill="none" stroke-linecap="round" stroke-width="56" opacity="0.45" filter="url(#glow)">${lines}</g>
<g fill="none" stroke-linecap="round" stroke-width="30">${lines}</g>
<g fill="${C.bg}" stroke-width="9">${COMMITS.map(([x, y, colour]) => `<circle cx="${x}" cy="${y}" r="12" stroke="${colour}"/>`).join('')}</g>
<g>${HEADS.map(([x, y, colour]) => `<circle cx="${x}" cy="${y}" r="27" fill="${colour}" stroke="${C.bg}" stroke-width="8"/>`).join('')}</g>
</g>
</svg>
`;
}

/** Each picture to make: its file, the drawing, and (for PNGs) its size in pixels. */
export const ICONS = [
  { file: 'icon.svg', shape: 'rounded' },
  { file: 'icon-maskable.svg', shape: 'maskable' },
  { file: 'icon-32.png', shape: 'rounded', size: 32 },
  { file: 'icon-192.png', shape: 'rounded', size: 192 },
  { file: 'icon-512.png', shape: 'rounded', size: 512 },
  { file: 'icon-maskable-192.png', shape: 'maskable', size: 192 },
  { file: 'icon-maskable-512.png', shape: 'maskable', size: 512 },
  { file: 'apple-touch-icon.png', shape: 'square', size: 180 },
];

function findChrome() {
  const names = [process.env.CHROME, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  for (const name of names) {
    try {
      execFileSync(name, ['--version'], { stdio: 'ignore' });
      return name;
    } catch { /* try the next */ }
  }
  throw new Error('No Chrome or Chromium found to draw the PNGs with. Set CHROME=/path/to/chrome.');
}

/** Starts headless Chrome and resolves to a way to send DevTools commands to its page, and to stop it. */
async function startChrome(tmp) {
  const chrome = spawn(findChrome(), ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
    '--remote-debugging-port=0', `--user-data-dir=${path.join(tmp, 'profile')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const browserUrl = await new Promise((resolve, reject) => {
    let seen = '';
    chrome.stderr.on('data', (d) => {
      seen += d;
      const m = seen.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    chrome.on('exit', () => reject(new Error(`Chrome stopped:\n${seen}`)));
  });
  const port = new URL(browserUrl).port;
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(pages.find((p) => p.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let next = 0;
  const waiting = new Map();
  const events = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method && events.has(msg.method)) {
      events.get(msg.method)();
      events.delete(msg.method);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const once = (method) => new Promise((resolve) => events.set(method, resolve));
  return { send, once, stop: () => { ws.close(); chrome.kill(); } };
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-icons-'));
  let chrome = null;
  try {
    for (const icon of ICONS) {
      const svg = iconSvg(icon.shape);
      if (!icon.size) {
        fs.writeFileSync(path.join(out, icon.file), svg);
        continue;
      }
      if (!chrome) {
        chrome = await startChrome(tmp);
        await chrome.send('Page.enable');
        await chrome.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
      }
      const page = path.join(tmp, `${icon.file}.html`);
      fs.writeFileSync(page, `<!doctype html><html><body style="margin:0;background:transparent">${svg.replace(
        /width="512" height="512"/, `width="${icon.size}" height="${icon.size}" style="display:block"`)}</body></html>`);
      await chrome.send('Emulation.setDeviceMetricsOverride', { width: icon.size, height: icon.size, deviceScaleFactor: 1, mobile: false });
      const loaded = chrome.once('Page.loadEventFired');
      await chrome.send('Page.navigate', { url: `file://${page}` });
      await loaded;
      const shot = await chrome.send('Page.captureScreenshot', {
        format: 'png', clip: { x: 0, y: 0, width: icon.size, height: icon.size, scale: 1 },
      });
      fs.writeFileSync(path.join(out, icon.file), Buffer.from(shot.data, 'base64'));
      console.log(`made ${icon.file}`);
    }
  } finally {
    chrome?.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
