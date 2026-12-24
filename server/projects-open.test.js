// Several projects open in one Branch Space: run with npm test.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { git } from './git.js';
import { projectId } from './project.js';
import { apiUrl } from '../web/src/api.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const serverFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');

async function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
  return dir;
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

let tmp, home, repoA, repoB, port, server, base;
// The test server's login token (in its home folder, see loginToken.js), sent with every request.
const auth = () => ({ authorization: `Bearer ${fs.readFileSync(path.join(home, '.branch-space', 'token'), 'utf8').trim()}` });

async function call(url, body) {
  const res = await fetch(`${base}${url}`, body === undefined ? { headers: auth() } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

/** Collect the messages a page for project `id` would get. */
function listen(id) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/${id}`, { headers: auth() });
  const messages = [];
  ws.on('message', (m) => messages.push(JSON.parse(String(m))));
  const opened = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const closed = new Promise((resolve) => ws.once('close', resolve));
  return { ws, messages, opened, closed };
}

async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-multi-')));
  home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  repoA = await makeRepo(path.join(tmp, 'alpha'));
  repoB = await makeRepo(path.join(tmp, 'beta'));
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [serverFile, repoA], {
    env: { ...process.env, HOME: home, PORT: String(port), CLAUDE_BIN: 'false', REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', REPO: '', BRANCH_SPACE_HOME: '', DATA_DIR: '', BRANCH_SPACE_ALSO_OPEN: '', BRANCH_SPACE_SUPERVISED: '', BRANCH_SPACE_REOPEN_FILE: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  await until(() => /http:\/\/127\.0\.0\.1/.test(log) && /branch-space: http/.test(log), 15000).catch(() => {
    throw new Error(`server did not start:\n${log}`);
  });
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    // Wait for the exit (it may still be writing its exit log) before deleting its folder.
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10000))]);
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('requests from a project page go to that project; app-wide ones do not', () => {
  assert.equal(apiUrl('/api/state', 'alpha-1'), '/api/p/alpha-1/state');
  assert.equal(apiUrl('/api/details?branch=x', 'alpha-1'), '/api/p/alpha-1/details?branch=x');
  assert.equal(apiUrl('/api/close', 'alpha-1'), '/api/p/alpha-1/close');
  for (const url of ['/api/hello', '/api/projects/reopen', '/api/launcher/open', '/api/update', '/api/update/cancel']) {
    assert.equal(apiUrl(url, 'alpha-1'), url);
  }
  assert.equal(apiUrl('/api/state', null), '/api/state');
});

test('keeps several projects open, each with its own state and live updates', async () => {
  const idA = projectId(repoA);
  const idB = projectId(repoB);

  let { data } = await call('/api/hello');
  assert.equal(data.mode, 'host');
  assert.deepEqual(data.projects.map((p) => p.id), [idA]);

  const pageA = listen(idA);
  await pageA.opened;

  // Open a second project (what `branch-space <folder>` does when Branch Space is already running).
  ({ data } = await call('/api/projects/open', { target: repoB }));
  assert.equal(data.opened.id, idB);
  assert.equal(data.opened.name, 'beta');
  // Opening it again just finds it.
  ({ data } = await call('/api/projects/open', { target: repoB }));
  assert.equal(data.opened.id, idB);

  // The page of the first project hears that another one opened.
  await until(() => pageA.messages.some((m) => m.type === 'projects' && m.projects.length === 2));

  const stateA = (await call(`/api/p/${idA}/state`)).data;
  const stateB = (await call(`/api/p/${idB}/state`)).data;
  assert.equal(stateA.repo.name, 'alpha');
  assert.equal(stateB.repo.name, 'beta');
  assert.equal(stateA.repo.id, idA);
  assert.deepEqual(stateB.projects.map((p) => p.name).sort(), ['alpha', 'beta']);
  // Each project keeps its records in its own data folder.
  assert.ok(fs.existsSync(path.join(home, '.branch-space', idA)));
  assert.ok(fs.existsSync(path.join(home, '.branch-space', idB)));

  // A project that isn't open says so.
  const missing = await call('/api/p/nothing-here/state');
  assert.equal(missing.status, 404);
  assert.equal(missing.data.notOpen, true);

  // Closing one leaves the other open, and its page is told.
  const pageB = listen(idB);
  await pageB.opened;
  ({ data } = await call(`/api/p/${idB}/close`, {}));
  assert.equal(data.closed, true);
  await pageB.closed;
  assert.ok(pageB.messages.some((m) => m.type === 'closed'));
  ({ data } = await call('/api/projects'));
  assert.deepEqual(data.projects.map((p) => p.id), [idA]);
  assert.equal((await call(`/api/p/${idB}/state`)).status, 404);
  assert.equal((await call(`/api/p/${idA}/state`)).status, 200);

  // A page left open for the closed project can open it again (it was remembered as a recent project).
  ({ data } = await call('/api/projects/reopen', { id: idB }));
  assert.equal(data.opened.id, idB);
  assert.equal((await call(`/api/p/${idB}/state`)).data.repo.name, 'beta');

  pageA.ws.close();
});

test('the start screen lists open projects and opens more', async () => {
  const repoC = await makeRepo(path.join(tmp, 'gamma'));
  let { data } = await call('/api/launcher');
  assert.deepEqual(data.open.map((p) => p.name).sort(), ['alpha', 'beta']);
  assert.ok(data.recent.some((r) => r.name === 'beta' && r.openId === projectId(repoB)));

  // No remote: asks first.
  ({ data } = await call('/api/launcher/open', { path: repoC }));
  assert.equal(data.confirm, 'no-remote');
  ({ data } = await call('/api/launcher/open', { path: repoC, confirmNoRemote: true }));
  assert.equal(data.opened.id, projectId(repoC));
  ({ data } = await call('/api/hello'));
  assert.equal(data.projects.length, 3);
});

test('a project cannot be reopened by an id Branch Space has never seen', async () => {
  const { status, data } = await call('/api/projects/reopen', { id: 'unknown-12345678' });
  assert.equal(status, 400);
  assert.match(data.error, /start screen/);
});

test('a project whose folder was moved while open says so, instead of blaming git', async () => {
  const repoD = await makeRepo(path.join(tmp, 'delta'));
  let { data } = await call('/api/projects/open', { target: repoD });
  const id = data.opened.id;
  fs.renameSync(repoD, path.join(tmp, 'delta-moved'));
  let status;
  ({ status, data } = await call(`/api/p/${id}/state`));
  assert.equal(status, 400);
  assert.equal(data.folderGone, true);
  assert.doesNotMatch(data.error, /ENOENT/);
  assert.match(data.error, /moved, renamed or deleted/);
  assert.ok(data.error.includes(repoD));
});
