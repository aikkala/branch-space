// "Sign in to GitHub" from the page: Branch Space runs `gh auth login --web` itself, shows its one-time code and
// address, and notices by itself when the sign-in is done. With a stand-in for gh (a shell script); never the real
// GitHub. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DEVICE_URL, GithubLogin, githubLoginRouter, loginFailure, readLoginOutput } from './githubLogin.js';

test('the one-time code and the address are read from what gh prints', () => {
  const printed = '\x1b[0;33m!\x1b[0m First copy your one-time code: \x1b[1mAB12-CD34\x1b[0m\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
  assert.deepEqual(readLoginOutput(printed), { code: 'AB12-CD34', url: 'https://github.com/login/device' });
  // Only the code so far: GitHub's usual address.
  assert.deepEqual(readLoginOutput('! First copy your one-time code: WXYZ-0001\n'), { code: 'WXYZ-0001', url: DEVICE_URL });
  assert.deepEqual(readLoginOutput(''), { code: null, url: null });
});

test('a failed sign-in is said plainly', () => {
  assert.match(loginFailure({ code: 'ENOENT' }), /isn’t installed.*cli\.github\.com/);
  assert.match(loginFailure({ code: 1, stderr: 'The value of the GH_TOKEN environment variable is being used for authentication.' }), /GH_TOKEN/);
  assert.match(loginFailure({ code: 1, stderr: 'error: authorization request expired' }), /expired/);
  assert.match(loginFailure({ code: 1, stderr: 'something odd\nfailed: boom' }), /didn’t finish: failed: boom/);
});

/**
 * A stand-in gh: `auth login` prints a code like the real one (to stderr), then waits until the test writes the file
 * `entered` (as if the person typed the code on GitHub; `refused` instead makes it fail). Every call is logged.
 */
function fakeGh(dir) {
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh
d="$(dirname "$0")"
echo "$*" >> "$d/gh.log"
case "$1 $2" in
  "auth login")
    echo "! First copy your one-time code: TEST-1234" >&2
    echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2
    i=0
    while [ $i -lt 200 ]; do
      [ -f "$d/entered" ] && { echo "✓ Logged in as demo" >&2; exit 0; }
      [ -f "$d/refused" ] && { echo "error: access_denied" >&2; exit 1; }
      sleep 0.05; i=$((i+1))
    done
    echo "error: authorization request expired" >&2; exit 1 ;;
  "auth setup-git") exit 0 ;;
  "api user") echo demo ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  return gh;
}

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('signing in shows the code, finishes by itself once it is entered, and lets git use the sign-in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ghlogin-'));
  try {
    const login = new GithubLogin({ gh: fakeGh(dir) });
    assert.equal(login.status().state, 'idle');
    const first = await login.start();
    assert.equal(first.state, 'waiting');
    assert.equal(first.code, 'TEST-1234');
    assert.equal(first.url, 'https://github.com/login/device');
    // Asking again while it waits keeps the same sign-in and code (no second gh).
    assert.equal((await login.start()).code, 'TEST-1234');
    const log = () => fs.readFileSync(path.join(dir, 'gh.log'), 'utf8');
    assert.equal(log().split('\n').filter((l) => l.startsWith('auth login')).length, 1);
    assert.match(log(), /auth login --hostname github\.com --web --git-protocol https/);

    fs.writeFileSync(path.join(dir, 'entered'), '');
    await until(() => login.status().state === 'done');
    assert.equal(login.status().login, 'demo');
    assert.match(log(), /auth setup-git --hostname github\.com/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a sign-in turned down on GitHub says so, and Cancel stops a waiting one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ghlogin-'));
  try {
    const login = new GithubLogin({ gh: fakeGh(dir) });
    await login.start();
    fs.writeFileSync(path.join(dir, 'refused'), '');
    await until(() => login.status().state === 'failed');
    assert.match(login.status().error, /turned down/);
    fs.rmSync(path.join(dir, 'refused'));

    assert.equal((await login.start()).state, 'waiting');
    assert.equal(login.cancel().state, 'idle');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(login.status().state, 'idle'); // its gh ending doesn't turn it into a failure
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without gh installed the sign-in fails with how to install it', async () => {
  const login = new GithubLogin({ gh: path.join(os.tmpdir(), 'no-such-gh-here') });
  const s = await login.start();
  assert.equal(s.state, 'failed');
  assert.match(s.error, /cli\.github\.com/);
});

test('the routes start, report and cancel a sign-in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ghlogin-'));
  const app = express();
  app.use(express.json());
  app.use('/api/github-login', githubLoginRouter(new GithubLogin({ gh: fakeGh(dir) })));
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/github-login`;
  try {
    assert.equal((await (await fetch(base)).json()).state, 'idle');
    const started = await (await fetch(`${base}/start`, { method: 'POST' })).json();
    assert.equal(started.code, 'TEST-1234');
    assert.equal((await (await fetch(base)).json()).state, 'waiting');
    assert.equal((await (await fetch(`${base}/cancel`, { method: 'POST' })).json()).state, 'idle');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
