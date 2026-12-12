// Run with: npm test
// A command that opens a window on the person's screen (a desktop command, e.g. `xdg-open picture.png`) must run with
// the screen's settings, also when Branch Space itself was not started from the desktop; and when no screen can be
// found its card says so, instead of looking like a plain success (issue #21).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NO_SCREEN_WARNING, guessScreen, withScreen } from './desktopEnv.js';
import { ChatJobs } from './chatJobs.js';
import { codeWarning } from '../web/src/chatRun.js';

const posix = process.platform !== 'win32';
const none = () => ({});

test('a command that already has a screen is left alone', async () => {
  const env = { DISPLAY: ':1', PATH: '/bin' };
  const got = await withScreen(env, { platform: 'linux', ask: async () => { throw new Error('not asked'); }, guess: none });
  assert.equal(got.env, env);
  assert.equal(got.screen, true);
});

test('without a screen, the login service is asked for the desktop\'s settings first', async () => {
  const text = 'DISPLAY=:0\nXAUTHORITY=/run/user/1000/gdm/Xauthority\nDBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus\nSECRET_TOKEN=abc\n';
  const got = await withScreen({ PATH: '/bin' }, { platform: 'linux', ask: async () => text, guess: () => { throw new Error('not needed'); } });
  assert.equal(got.screen, true);
  assert.equal(got.env.DISPLAY, ':0');
  assert.equal(got.env.XAUTHORITY, '/run/user/1000/gdm/Xauthority');
  assert.equal(got.env.SECRET_TOKEN, undefined, 'only the desktop\'s own settings are taken over');
  assert.equal(got.env.PATH, '/bin');
});

test('when the login service has none, the usual places are looked at; with nothing there, there is no screen', async () => {
  const guessed = await withScreen({}, { platform: 'linux', ask: async () => null, guess: () => ({ WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000' }) });
  assert.equal(guessed.screen, true);
  assert.equal(guessed.env.WAYLAND_DISPLAY, 'wayland-0');
  const empty = await withScreen({ PATH: '/bin' }, { platform: 'linux', ask: async () => null, guess: none });
  assert.equal(empty.screen, false);
  // A Mac or Windows needs no such settings.
  assert.equal((await withScreen({}, { platform: 'darwin' })).screen, true);
});

test('the screen is guessed from the sockets a desktop session leaves', () => {
  const listDir = (dir) => ({
    '/run/user/1000': ['bus', 'wayland-1', 'wayland-1.lock', 'wayland-0', '.mutter-Xwaylandauth.ABC123'],
    '/tmp/.X11-unix': ['X1', 'X0'],
  })[dir] ?? [];
  const found = guessScreen({ uid: 1000, listDir, exists: (f) => f === '/run/user/1000/bus', home: '/home/x' });
  assert.deepEqual(found, {
    WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DISPLAY: ':0', XAUTHORITY: '/run/user/1000/.mutter-Xwaylandauth.ABC123',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  });
  assert.deepEqual(guessScreen({ uid: 1000, listDir: () => [], exists: () => false, home: '/home/x' }), {});
});

test('a desktop command runs with the screen found, and a plain command is not touched', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-screen-'));
  try {
    const screen = async (env) => ({ env: { ...env, DISPLAY: ':7' }, screen: true });
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false, screen });
    const env = { PATH: process.env.PATH };
    const a = jobs.start({ command: 'echo "display=$DISPLAY"', folder: dir, env, type: 'desktop' });
    const b = jobs.start({ command: 'echo "display=$DISPLAY"', folder: dir, env, type: 'terminal' });
    await new Promise((resolve) => {
      const check = () => (jobs.get(a.id).status === 'running' || jobs.get(b.id).status === 'running' ? setTimeout(check, 20) : resolve());
      check();
    });
    assert.equal(jobs.tailText(a.id), 'display=:7\n');
    assert.equal(jobs.tailText(b.id), 'display=\n', 'only a desktop command is given the screen');
    assert.equal(jobs.get(a.id).screenWarning, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a desktop command with no screen to be found says so on its card instead of a plain success', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-screen-'));
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false, screen: async (env) => ({ env, screen: false }) });
    const j = jobs.start({ command: 'true', folder: dir, env: { PATH: process.env.PATH }, type: 'desktop' });
    await new Promise((resolve) => {
      const check = () => (jobs.get(j.id).status === 'running' ? setTimeout(check, 20) : resolve());
      check();
    });
    const done = jobs.get(j.id);
    assert.equal(done.status, 'done');
    assert.equal(done.screenWarning, NO_SCREEN_WARNING);
    assert.equal(codeWarning({}, done), NO_SCREEN_WARNING, 'the card shows it');
    assert.equal(codeWarning({ codeWarning: 'Careful' }, done), `Careful ${NO_SCREEN_WARNING}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
