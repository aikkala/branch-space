// The safe screenshot helper (scripts/screenshot.mjs): the parts that work without a real browser, and what jobs are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseArgs, parseActivePort, waitForActivePort, findBrowser, browserArgs, removeProfile, BROWSERS, themeScript,
} from '../scripts/screenshot.mjs';
import { evidencePrompt, BROWSER_RULE } from './evidence.js';
import { systemPrompt } from './jobs.js';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'screenshot.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shot-test-'));

test('reads the port and socket path from DevToolsActivePort', () => {
  assert.deepEqual(parseActivePort('41235\n/devtools/browser/0b1c-22ef\n'), { port: 41235, wsPath: '/devtools/browser/0b1c-22ef' });
  assert.deepEqual(parseActivePort('41235\r\n/devtools/browser/abc'), { port: 41235, wsPath: '/devtools/browser/abc' });
  // Half-written, empty or odd files are not used.
  for (const bad of ['', '41235', '41235\n', '0\n/devtools/browser/a', '70000\n/devtools/browser/a', 'abc\n/devtools/browser/a',
    '9333 \n/devtools/page/a', '41235\nhttp://elsewhere/devtools/browser/a', null, undefined]) {
    assert.equal(parseActivePort(bad), null, JSON.stringify(bad));
  }
});

test('waits for the port file in its own profile, and gives up without it', async () => {
  const dir = tmp();
  try {
    await assert.rejects(waitForActivePort(dir, { timeout: 150, interval: 20 }), /did not say which port/);
    await assert.rejects(waitForActivePort(dir, { timeout: 5000, stopped: () => 'exit code 1' }), /stopped before it was ready \(exit code 1\)/);
    setTimeout(() => fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), '5555\n/devtools/browser/x1'), 60);
    assert.deepEqual(await waitForActivePort(dir, { timeout: 3000, interval: 20 }), { port: 5555, wsPath: '/devtools/browser/x1' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('starts the browser headless with a fresh profile and a port the system picks', () => {
  const args = browserArgs('/tmp/screenshot-profile-abc');
  assert.ok(args.includes('--remote-debugging-port=0'));
  assert.ok(args.includes('--user-data-dir=/tmp/screenshot-profile-abc'));
  assert.ok(args.some((a) => a.startsWith('--headless')));
  assert.equal(args.filter((a) => a.startsWith('--remote-debugging-port')).length, 1);
});

test('reads the command line', () => {
  const o = parseArgs(['http://127.0.0.1:4100/', 'out.png', '--width', '800', '--click', 'Console', '--eval=window.scrollTo(0, 9)', '--click', 'Run']);
  assert.equal(o.url, 'http://127.0.0.1:4100/');
  assert.equal(o.out, 'out.png');
  assert.equal(o.width, 800);
  assert.equal(o.height, 1000);
  assert.deepEqual(o.steps, [{ click: 'Console' }, { eval: 'window.scrollTo(0, 9)' }, { click: 'Run' }]);
  assert.equal(o.touch, false);
  assert.equal(parseArgs(['http://x/', 'a.png', '--touch', '--width', '390']).touch, true);
  assert.equal(parseArgs(['http://x/', 'a.png', '--touch', '--width', '390']).width, 390);
  assert.throws(() => parseArgs(['http://x/']), /Usage/);
  assert.throws(() => parseArgs(['http://x/', 'a.png', '--port', '9333']), /Unknown option --port/);
  assert.throws(() => parseArgs(['http://x/', 'a.png', '--width', 'wide']), /whole number/);
  assert.throws(() => parseArgs(['http://x/', 'a.png', '--click']), /needs a value/);
  assert.throws(() => parseArgs(['javascript:alert(1)', 'a.png']), /must start with/);
  assert.equal(parseArgs(['http://x/', 'a.png', '--theme', 'circuit-light']).theme, 'circuit-light');
  // --init scripts run before the page's own, in the order given (not steps after the page loaded).
  const init = parseArgs(['http://x/', 'a.png', '--init', 'window.a = 1', '--init=window.b = 2', '--eval', 'x()']);
  assert.deepEqual(init.init, ['window.a = 1', 'window.b = 2']);
  assert.deepEqual(init.steps, [{ eval: 'x()' }]);
  assert.deepEqual(o.init, []);
  assert.equal(parseArgs(['http://x/', 'a.png']).theme, undefined);
  assert.equal(parseArgs(['http://x/', 'a.png']).scale, 1);
  assert.equal(parseArgs(['http://x/', 'a.png', '--scale', '2']).scale, 2);
  assert.equal(parseArgs(['http://x/', 'a.png', '--scale=1.5']).scale, 1.5);
  assert.throws(() => parseArgs(['http://x/', 'a.png', '--scale', '0']), /--scale must be/);
  assert.throws(() => parseArgs(['http://x/', 'a.png', '--scale', 'big']), /--scale must be/);
});

test('finds a browser only under the names it knows', () => {
  const dir = tmp();
  try {
    assert.equal(findBrowser({ PATH: dir }), null);
    fs.writeFileSync(path.join(dir, 'firefox'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findBrowser({ PATH: dir }), null);
    fs.writeFileSync(path.join(dir, 'chromium'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(findBrowser({ PATH: dir }), path.join(dir, 'chromium'));
    assert.deepEqual(BROWSERS.slice(0, 1), ['google-chrome']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only removes its own temporary profiles', () => {
  const dir = tmp();
  try {
    removeProfile(dir); // not named like one of its profiles
    assert.ok(fs.existsSync(dir));
    const mine = fs.mkdtempSync(path.join(dir, 'screenshot-profile-'));
    fs.writeFileSync(path.join(mine, 'x'), '');
    removeProfile(mine);
    assert.ok(!fs.existsSync(mine));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stops with an error when its browser does not start, and leaves nothing behind', () => {
  const dir = tmp();
  try {
    // A stand-in "chromium" that fails at once; nothing else is tried.
    fs.writeFileSync(path.join(dir, 'chromium'), '#!/bin/sh\necho "cannot start" >&2\nexit 3\n', { mode: 0o755 });
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('screenshot-profile-')).length;
    const r = spawnSync(process.execPath, [SCRIPT, 'http://127.0.0.1:9/', path.join(dir, 'out.png')], {
      env: { ...process.env, PATH: dir }, encoding: 'utf8', timeout: 20000,
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /stopped before it was ready/);
    assert.match(r.stderr, /cannot start/);
    assert.ok(!fs.existsSync(path.join(dir, 'out.png')));
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('screenshot-profile-')).length;
    assert.ok(after <= before, 'its temporary profile is removed');

    const none = spawnSync(process.execPath, [SCRIPT, 'http://127.0.0.1:9/', path.join(dir, 'out.png')], {
      env: { ...process.env, PATH: path.join(dir, 'nothing') }, encoding: 'utf8', timeout: 20000,
    });
    assert.equal(none.status, 1);
    assert.match(none.stderr, /No Chrome or Chromium found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs are told to drive only a browser of their own', () => {
  assert.match(BROWSER_RULE, /--remote-debugging-port=0/);
  assert.match(BROWSER_RULE, /never connect to a fixed port or a browser you didn't\s+start/);
  assert.match(evidencePrompt({ branch: 'feature/a', store: '/store' }).join('\n'), /start your own headless one with a fresh temporary profile/);
  const job = { kind: 'task', branch: 'feature/a', base: 'main', prompt: 'Do it', worktree: null };
  const prompt = systemPrompt(job, { evidence: '/store' });
  assert.ok(prompt.includes(BROWSER_RULE));
  // Next to where pictures are saved.
  assert.ok(prompt.indexOf(BROWSER_RULE) > prompt.indexOf('Save pictures, GIFs, videos'));
});

test('the chat Claude is told the browser rule too', async () => {
  const { chatSystemPrompt } = await import('./chat.js');
  const p = chatSystemPrompt({ branch: 'b', defaultBranch: 'main' });
  assert.match(p, /--remote-debugging-port=0/);
});

test('--theme puts the theme where the page looks for it, before the page runs', () => {
  const store = new Map();
  const localStorage = { setItem: (k, v) => store.set(k, v) };
  new Function('localStorage', themeScript('circuit-light'))(localStorage);
  assert.equal(store.get('branch-space:theme'), 'circuit-light');
  // a strange id stays a string and can't break out of it
  new Function('localStorage', themeScript("x'); throw 1; ('"))(localStorage);
  assert.equal(store.get('branch-space:theme'), "x'); throw 1; ('");
});
