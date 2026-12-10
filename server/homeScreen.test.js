// Run with: npm test — "Add to Home Screen" on a phone: the app's details (manifest) for each page, its icons, the
// tags iPhone reads, and room for the notch and home bar when it opens full-screen (server/homeScreen.js,
// web/src/homeScreen.js, web/index.html, web/public/icons/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { appManifest, manifestHandler, APP_BACKGROUND } from './homeScreen.js';
import { manifestUrl, linkManifest, followThemeColour } from '../web/src/homeScreen.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = (file) => path.join(root, 'web', file);

/** A PNG's width and height, from its header. */
function pngSize(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test('the start screen\'s manifest opens the start screen, full-screen, named Branch Space', () => {
  const m = appManifest();
  assert.equal(m.name, 'Branch Space');
  assert.equal(m.short_name, 'Branch Space');
  assert.equal(m.start_url, '/');
  assert.equal(m.id, '/');
  assert.equal(m.scope, '/');
  assert.equal(m.display, 'standalone');
  assert.equal(m.background_color, APP_BACKGROUND);
  assert.equal(m.theme_color, APP_BACKGROUND);
});

test('a project page\'s manifest opens that project, and still covers the whole app', () => {
  const m = appManifest({ projectId: 'shop-1a2b3c4d', projectName: 'shop' });
  assert.equal(m.start_url, '/p/shop-1a2b3c4d/');
  assert.equal(m.id, '/p/shop-1a2b3c4d/', 'each project is an app of its own on the home screen');
  assert.equal(m.scope, '/', 'going to the start screen or another project stays in the full-screen app');
  assert.equal(m.short_name, 'Branch Space');
  assert.equal(m.name, 'shop · Branch Space');
  // An id with characters that need escaping in a path stays one path part.
  assert.equal(appManifest({ projectId: 'a b/c' }).start_url, '/p/a%20b%2Fc/');
  // A project the app doesn't know (any more) still opens its page, under the plain name.
  assert.equal(appManifest({ projectId: 'gone-1234' }).name, 'Branch Space');
});

test('the manifest\'s icons are there, in the sizes they claim, with a maskable one for Android', () => {
  const { icons } = appManifest();
  for (const icon of icons) {
    const file = web(`public${icon.src}`);
    assert.ok(fs.existsSync(file), `${icon.src} exists`);
    if (icon.type === 'image/png') assert.equal(pngSize(file).join('x'), icon.sizes, icon.src);
  }
  for (const size of ['192x192', '512x512']) {
    assert.ok(icons.some((i) => i.sizes === size && i.purpose === 'any'), `a ${size} icon`);
    assert.ok(icons.some((i) => i.sizes === size && i.purpose === 'maskable'), `a ${size} maskable icon`);
  }
  assert.deepEqual(pngSize(web('public/icons/apple-touch-icon.png')), [180, 180]);
  assert.deepEqual(pngSize(web('public/icons/icon-32.png')), [32, 32]);
});

test('the server hands each page its manifest, as a manifest', async () => {
  const app = express();
  app.get('/api/manifest', manifestHandler((id) => (id === 'shop-1a2b3c4d' ? 'shop' : null)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const start = await fetch(`${base}${manifestUrl(null)}`);
    assert.match(start.headers.get('content-type'), /^application\/manifest\+json/);
    assert.equal((await start.json()).start_url, '/');
    const project = await (await fetch(`${base}${manifestUrl('shop-1a2b3c4d')}`)).json();
    assert.equal(project.start_url, '/p/shop-1a2b3c4d/');
    assert.equal(project.name, 'shop · Branch Space');
  } finally {
    server.close();
  }
});

test('manifestUrl asks for the page\'s own manifest, through /api/ so the Vite dev page passes it on', () => {
  assert.equal(manifestUrl(null), '/api/manifest');
  assert.equal(manifestUrl('my app-12345678'), '/api/manifest?project=my%20app-12345678');
});

// Just enough of a document for linkManifest and followThemeColour.
function fakeDocument({ meta = null } = {}) {
  const head = [];
  const el = (tag) => ({ tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
  const doc = {
    head: { appendChild: (e) => head.push(e) },
    documentElement: {},
    createElement: el,
    querySelector: (sel) => {
      if (sel === 'link[rel="manifest"]') return head.find((e) => e.tag === 'link' && e.rel === 'manifest') ?? null;
      if (sel === 'meta[name="theme-color"]') return meta;
      return null;
    },
  };
  return { doc, head, el };
}

test('linkManifest links the page to its manifest once, and points it at the right page', () => {
  const { doc, head } = fakeDocument();
  linkManifest('shop-1a2b3c4d', doc);
  linkManifest('shop-1a2b3c4d', doc);
  assert.equal(head.length, 1);
  assert.equal(head[0].rel, 'manifest');
  assert.equal(head[0].href, '/api/manifest?project=shop-1a2b3c4d');
  linkManifest(null, doc);
  assert.equal(head[0].href, '/api/manifest');
});

test('the phone\'s bars take the colour of the theme\'s background, also after the theme changes', () => {
  const meta = { attrs: { content: '#060814' }, setAttribute(k, v) { this.attrs[k] = v; } };
  const { doc } = fakeDocument({ meta });
  let bg = ' #060814';
  const listeners = {};
  const win = {
    document: doc,
    getComputedStyle: () => ({ getPropertyValue: (name) => (name === '--bg' ? bg : '') }),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  followThemeColour(win);
  assert.equal(meta.attrs.content, '#060814');
  bg = '#050d07'; // Jungle
  listeners['branch-space-theme']();
  assert.equal(meta.attrs.content, '#050d07');
});

test('the page has the icons and the tags phones read when it is added to the home screen', () => {
  const html = fs.readFileSync(web('index.html'), 'utf8');
  const has = (re, what) => assert.match(html, re, what);
  has(/<meta name="apple-mobile-web-app-capable" content="yes"/, 'opens full-screen on iPhone');
  has(/<meta name="mobile-web-app-capable" content="yes"/, 'opens full-screen on Android');
  has(/<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"/, 'the dark page reaches under the status bar');
  has(/<meta name="apple-mobile-web-app-title" content="Branch Space"/, 'the name under the icon on iPhone');
  has(new RegExp(`<meta name="theme-color" content="${APP_BACKGROUND}"`), 'the bars match the dark look');
  has(/<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon.png"/, 'the iPhone icon');
  has(/<link rel="icon" href="\/icons\/icon.svg"/, 'the browser tab icon');
  has(/viewport-fit=cover/, 'the page may use the whole screen, notch included');
  // Absolute addresses, so a project's page (/p/<id>/) finds them too.
  for (const [, href] of html.matchAll(/href="([^"]+)"/g)) assert.ok(href.startsWith('/'), href);
});

test('full-screen, the page keeps clear of the notch and the home bar', () => {
  const css = fs.readFileSync(web('src/styles.css'), 'utf8');
  // Wider screens (a tablet): the page as a whole keeps inside the safe area…
  assert.match(css, /#root \{ padding: env\(safe-area-inset-top\) env\(safe-area-inset-right\) env\(safe-area-inset-bottom\) env\(safe-area-inset-left\); \}/);
  // …while the phone layout pads its own bars instead, so they aren't padded twice.
  const phone = css.slice(css.indexOf('@media (max-width: 640px), (pointer: coarse) and (max-height: 500px), (pointer: coarse) and (hover: none) and (max-width: 900px) {'));
  assert.match(phone, /#root \{ padding: 0; \}/);
  for (const [what, re] of [
    ['the top bar', /\.topbar \{ padding: calc\(8px \+ env\(safe-area-inset-top\)\)/],
    ['the task list\'s buttons', /\.tasks-dock, \.tasks-dock\.beside-chat \{[^}]*bottom: calc\(12px \+ env\(safe-area-inset-bottom\)\)/],
    ['the sheets', /padding-bottom: calc\(16px \+ env\(safe-area-inset-bottom\)\);\n  \}\n  \.panel\.win/],
    ['the chat', /\.chat, \.chat\.full, \.chat\.phone \{[^}]*env\(safe-area-inset-top\)[^}]*env\(safe-area-inset-bottom\)/],
    ['the start screen', /\.launcher \{ padding: calc\(24px \+ env\(safe-area-inset-top\)\)[^}]*env\(safe-area-inset-bottom\)/],
  ]) assert.match(phone, re, what);
});
