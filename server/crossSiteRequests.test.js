// Another web site open in the person's browser must not be able to make Branch Space do anything: neither with a
// simple cross-site request (no CORS preflight), nor by pointing a name of its own at 127.0.0.1 (DNS rebinding), nor
// from a sandboxed page. Its own page, the `branch-space` command and a phone through a proxy keep working.
// Starts a real server with a made-up home folder (HOME), so nothing touches the person's own ~/.branch-space.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const serverFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.js');

let tmp, repo, home, server, port, projectId;
let log = '';

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const { port: p } = s.address();
    s.close(() => resolve(p));
  });
});

/** One request to the test server: { status, body }. `host` replaces the Host header (what the browser would send). */
function request(route, { method = 'GET', host = null, headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers: { ...(host ? { host } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => {
        let parsed = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          /* plain text */
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

const json = (value) => ({ 'content-type': 'application/json', 'content-length': Buffer.byteLength(JSON.stringify(value)) });

/** Asks for the project's live-updates WebSocket: resolves to the HTTP status of the answer (101 when it opened). */
function openSocket({ host, origin }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: `/ws/${encodeURIComponent(projectId)}`,
      headers: { host, origin, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cross-site-')));
  repo = path.join(tmp, 'project');
  fs.mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello');
  await git(['add', 'a.txt'], { cwd: repo });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repo });
  home = path.join(tmp, 'branch-space-home');
  port = await freePort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRANCH_SPACE_|CLAUDE_|GH_|GITHUB_|ANTHROPIC_)/.test(k) && !['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR'].includes(k)));
  Object.assign(env, {
    HOME: tmp, BRANCH_SPACE_HOME: home, PORT: String(port), CLAUDE_BIN: 'false', GH_BIN: 'false', BRANCH_SPACE_NO_OPEN: '1',
    REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0',
  });
  server = spawn(process.execPath, [serverFile, repo], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) {
    const hello = await request('/api/hello').catch(() => null);
    if (hello?.status === 200 && hello.body.projects?.length) {
      projectId = hello.body.projects[0].id;
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the test server didn't start:\n${log}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise((r) => {
      server.on('exit', r);
      setTimeout(r, 5000);
    });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a page of another web site can\'t close a project with a simple (no-preflight) request', async () => {
  for (const headers of [
    { origin: 'https://evil.example', 'content-type': 'text/plain' },
    { origin: 'null', 'content-type': 'text/plain' }, // a sandboxed page, such as one a job made
    { 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' }, // a browser that leaves Origin out
  ]) {
    const res = await request(`/api/p/${projectId}/close`, { method: 'POST', headers, body: 'x' });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.match(res.body.error, /own page/);
  }
  const open = await request('/api/projects');
  assert.deepEqual(open.body.projects.map((p) => p.id), [projectId]);
});

test('a page that points its own name at 127.0.0.1 (DNS rebinding) can neither read nor run anything', async () => {
  const host = `evil.example:${port}`;
  const read = await request('/api/hello', { host });
  assert.equal(read.status, 403);
  assert.match(read.body.error, /doesn't answer requests sent to "evil\.example"/);
  assert.ok(read.body.error.includes(path.join(home, 'allowed-hosts')));
  // Its Origin matches its Host, so only the Host check stops it running a command in the Console.
  const marker = path.join(tmp, 'ran');
  const job = { command: `touch ${marker}`, branch: 'main' };
  const run = await request(`/api/p/${projectId}/console/jobs`, { method: 'POST', host, headers: { origin: `http://${host}`, ...json(job) }, body: JSON.stringify(job) });
  assert.equal(run.status, 403);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(fs.existsSync(marker), false);
  // Nor the page itself, nor the live updates.
  assert.equal((await request('/', { host })).status, 403);
  assert.equal(await openSocket({ host, origin: `http://${host}` }), 403);
  // The app log says why, so a phone's page that doesn't open can be explained.
  assert.match(log, /refused GET \/api\/hello \(Host evil\.example/);
});

test('Branch Space\'s own page, the branch-space command and a phone through a proxy still work', async () => {
  const reopen = { id: projectId };
  const own = `127.0.0.1:${port}`;
  // Its own page.
  let res = await request('/api/projects/reopen', { method: 'POST', headers: { origin: `http://${own}`, ...json(reopen) }, body: JSON.stringify(reopen) });
  assert.equal(res.status, 200);
  assert.equal(await openSocket({ host: own, origin: `http://${own}` }), 101);
  // The `branch-space` command (Node's fetch sends no Origin).
  res = await request('/api/projects/reopen', { method: 'POST', headers: json(reopen), body: JSON.stringify(reopen) });
  assert.equal(res.status, 200);
  // A phone through `tailscale serve` (which passes the name it was reached at on).
  const ts = 'laptop.tail1234.ts.net';
  res = await request('/api/projects/reopen', { method: 'POST', host: ts, headers: { origin: `https://${ts}`, 'x-forwarded-host': ts, ...json(reopen) }, body: JSON.stringify(reopen) });
  assert.equal(res.status, 200);
  assert.equal(await openSocket({ host: ts, origin: `https://${ts}` }), 101);
  // A phone through a proxy that says where it was reached (nginx's default sends 127.0.0.1 as the Host).
  res = await request('/api/projects/reopen', { method: 'POST', headers: { origin: 'https://phone.example.org', 'x-forwarded-host': 'phone.example.org', ...json(reopen) }, body: JSON.stringify(reopen) });
  assert.equal(res.status, 200);
  // A proxy that passes on a name of its own: refused until the name is added to the allowed-hosts file, then at once.
  const name = 'branch.example.org';
  assert.equal((await request('/api/hello', { host: name })).status, 403);
  fs.writeFileSync(path.join(home, 'allowed-hosts'), `# my proxy\n${name}\n`);
  assert.equal((await request('/api/hello', { host: name })).status, 200);
  res = await request('/api/projects/reopen', { method: 'POST', host: name, headers: { origin: `https://${name}`, ...json(reopen) }, body: JSON.stringify(reopen) });
  assert.equal(res.status, 200);
  assert.equal(await openSocket({ host: name, origin: `https://${name}` }), 101);
});
