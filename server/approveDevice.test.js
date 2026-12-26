// `branch-space --approve <code>` (approveDevice.js): approving or denying a device's login code from the terminal.
// Starts a real server with a made-up home folder on a free port, never the person's own Branch Space or port 3001.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveDevice, describeRequest, tidyCode } from './approveDevice.js';
import { runningNotes } from './running.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform !== 'win32';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const portIsFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

/** A port that is free, with the next ones free too. (Far from 3001 and the ones after it.) */
async function freePorts() {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 30000);
    if ((await Promise.all([0, 1, 2, 3].map((i) => portIsFree(port + i)))).every(Boolean)) return port;
  }
}

/** Run a command to its end, without a terminal (stdin is closed): { code, out }. */
function run(args, env) {
  const child = spawn(process.execPath, [path.join(app, 'bin', 'branch-space.js'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((resolve) => child.on('exit', (code) => setTimeout(() => resolve({ code, out }), 20)));
}

let tmp, app, home, port, env;
const base = () => `http://127.0.0.1:${port}`;

/** A login request as a phone's login page starts it: { id, code }. */
async function startRequest(userAgent = ANDROID_CHROME) {
  const res = await fetch(`${base()}/api/login/pair`, { method: 'POST', headers: { 'user-agent': userAgent } });
  assert.equal(res.status, 200);
  return res.json();
}
const stateOf = async (id) => (await (await fetch(`${base()}/api/login/pair/${id}`)).json()).state;

/** approveDevice with what it prints kept; `answer`: what the person says to "Approve?" (null: nobody to ask). */
async function approve(code, { answer = null, ...rest } = {}) {
  const said = [];
  const complained = [];
  const asked = [];
  const exit = await approveDevice({
    home, port, onlyPort: true, code, ...rest,
    ask: answer === null ? null : async (q) => (asked.push(q), answer),
    say: (m) => said.push(m),
    complain: (m) => complained.push(m),
  });
  return { exit, said: said.join('\n'), complained: complained.join('\n'), asked };
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-approve-')));
  app = path.join(tmp, 'the app');
  fs.mkdirSync(app);
  fs.cpSync(path.join(appDir, 'bin'), path.join(app, 'bin'), { recursive: true });
  fs.cpSync(path.join(appDir, 'server'), path.join(app, 'server'), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
  fs.copyFileSync(path.join(appDir, 'package.json'), path.join(app, 'package.json'));
  fs.symlinkSync(path.join(appDir, 'node_modules'), path.join(app, 'node_modules'));
  fs.mkdirSync(path.join(app, 'dist'));
  fs.writeFileSync(path.join(app, 'dist', 'index.html'), '<!doctype html><title>Branch Space</title>');
  home = path.join(tmp, 'a test copy'); // (with a space)
  port = await freePorts();
  env = { ...process.env, HOME: path.join(tmp, 'a home'), CLAUDE_BIN: 'false', REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0', BRANCH_SPACE_NO_OPEN: '1' };
  for (const name of Object.keys(env)) if (name.startsWith('BRANCH_SPACE_') && !['BRANCH_SPACE_UPDATE_CHECK_MINUTES', 'BRANCH_SPACE_NO_OPEN'].includes(name)) delete env[name];
  for (const name of ['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR', 'BRANCH', 'RUNNER']) delete env[name];
  const started = await run(['--background', '--port', String(port), '--home', home], env);
  assert.equal(started.code, 0, started.out);
});

after(() => {
  for (const note of runningNotes(home)) {
    try {
      process.kill(posix ? -note.pid : note.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a typed code is read loosely: case, spaces, a missing or extra dash', () => {
  for (const typed of ['K7QF-2MX', 'k7qf-2mx', 'k7qf2mx', ' K7QF 2MX ', 'K7-QF-2MX', 'k7qf - 2mx']) assert.equal(tidyCode(typed), 'K7QF-2MX', typed);
  for (const typed of ['', 'K7QF', 'K7QF-2MXX', null]) assert.equal(tidyCode(typed), '', String(typed));
});

test('what asked is said as Settings says it', () => {
  assert.equal(describeRequest({ browser: 'Chrome on Android', from: '100.64.0.5', viaProxy: false, age: 20000 }), 'Chrome on Android, from 100.64.0.5, 20 s ago');
  assert.equal(describeRequest({ browser: 'Safari on iOS', from: '10.0.0.2', viaProxy: true, age: 0 }), 'Safari on iOS, from 10.0.0.2 (as the proxy says), just now');
});

test('--approve, typed loosely and with --yes, logs the waiting device in', async () => {
  const { id, code } = await startRequest();
  const lower = code.toLowerCase().replace('-', ' ');
  // (As typed unquoted in a shell: two words.)
  const r = await run(['--approve', ...lower.split(' '), '--home', home, '--port', String(port), '--yes'], env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Chrome on Android, from 127\.0\.0\.1, /);
  assert.match(r.out, /Approved: Chrome on Android is logged in/);
  assert.equal(await stateOf(id), 'approved');
});

test('without a terminal and without --yes nothing is decided', async () => {
  const { id, code } = await startRequest();
  const r = await run(['--approve', code, '--home', home, '--port', String(port)], env);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Chrome on Android/, 'it still says what asked');
  assert.match(r.out, /Nobody can answer here .*--yes/);
  assert.equal(await stateOf(id), 'pending', 'neither approved nor denied');
});

test('the answer to "Approve?" decides: no (the default) denies, yes approves', async () => {
  const first = await startRequest();
  const no = await approve(first.code, { answer: false });
  assert.equal(no.exit, 1, no.complained);
  assert.deepEqual(no.asked, ['Approve?']);
  assert.match(no.said, /Chrome on Android, from 127\.0\.0\.1/);
  assert.match(no.said, /Denied: Chrome on Android isn't logged in/);
  assert.equal(await stateOf(first.id), 'denied');

  const second = await startRequest();
  const yes = await approve(second.code, { answer: true });
  assert.equal(yes.exit, 0, yes.complained);
  assert.match(yes.said, /Approved/);
  assert.equal(await stateOf(second.id), 'approved');

  // --yes asks nothing.
  const third = await startRequest();
  const forced = await approve(third.code, { yes: true });
  assert.equal(forced.exit, 0);
  assert.deepEqual(forced.asked, []);
});

test('a code nobody shows, or one that is not a code, is said plainly', async () => {
  const unknown = await run(['--approve', 'ZZZZ-ZZZ', '--home', home, '--port', String(port), '--yes'], env);
  assert.equal(unknown.code, 1, unknown.out);
  assert.match(unknown.out, /No device is waiting with the code ZZZZ-ZZZ/);
  assert.match(unknown.out, /makes a new one by itself/);

  const odd = await run(['--approve', 'abc', '--home', home, '--port', String(port), '--yes'], env);
  assert.equal(odd.code, 2, odd.out);
  assert.match(odd.out, /isn't a login code/);

  // An approved code can't be approved twice.
  const { code } = await startRequest();
  assert.equal((await approve(code, { yes: true })).exit, 0);
  assert.equal((await approve(code, { yes: true })).exit, 1);
});

test('without a running Branch Space it says so, and never sends the token elsewhere', async () => {
  const quiet = await freePorts();
  const r = await run(['--approve', 'K7QF-2MX', '--home', home, '--port', String(quiet), '--yes'], env);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /No Branch Space .* runs at http:\/\/127\.0\.0\.1:\d+/);
  const other = await run(['--approve', 'K7QF-2MX', '--home', path.join(tmp, 'another'), '--port', String(port), '--yes'], env);
  assert.equal(other.code, 1, other.out);
  assert.match(other.out, /keeping its things in .*a test copy\. It was left alone/);
});

test('--approve needs a code, and goes with nothing else', async () => {
  for (const [args, expected] of [
    [['--approve'], /needs the code/],
    [['--yes'], /--yes only goes with --approve/],
    [['--approve', 'K7QF-2MX', '--stop'], /Use only one of/],
  ]) {
    const r = await run([...args, '--home', home], env);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, expected);
  }
  const help = await run(['--help'], env);
  assert.match(help.out, /--approve <code>/);
  assert.match(help.out, /--yes /);
});
