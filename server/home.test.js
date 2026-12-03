// Branch Space's own folder ("home", see home.js): a test copy started with --home keeps everything there, apart
// from the real one. Run with npm test.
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
import { projectId } from './project.js';
import { accountsHome } from './accounts.js';
import { applyHomeOption, defaultHome, homeFrom, homeOption, sameHome } from './home.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFile = path.join(appDir, 'server', 'index.js');
const binFile = path.join(appDir, 'bin', 'branch-space.js');
const built = fs.existsSync(path.join(appDir, 'dist', 'index.html'));
// Nothing from the environment the tests run in (a Branch Space job sets some of these).
const CLEAN = { REPO: '', BRANCH_SPACE_HOME: '', DATA_DIR: '', CLONE_DIR: '', BRANCH_SPACE_ALSO_OPEN: '', BRANCH_SPACE_SUPERVISED: '', BRANCH_SPACE_REOPEN_FILE: '', BRANCH_SPACE_LOG_BY_PARENT: '', BRANCH_SPACE_LOG_FILE: '', CLAUDE_BIN: 'false', REMOTE_SYNC_SECONDS: '0', PR_CHECK_SECONDS: '0', BRANCH_SPACE_NO_OPEN: '1' };

let tmp, realHome, testHome, repo;
const children = [];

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

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await check();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

async function hello(port) {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/api/hello`)).json();
  } catch {
    return null;
  }
}

function run(file, args, env) {
  const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, ...CLEAN, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', (d) => (child.log += d));
  child.stderr.on('data', (d) => (child.log += d));
  children.push(child);
  return child;
}

function stop(child) {
  if (child.exitCode !== null || child.signalCode) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', resolve);
    child.kill('SIGTERM');
  });
}

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-home-')));
  realHome = path.join(tmp, 'person'); // stands in for the person's own home folder (HOME)
  testHome = path.join(tmp, 'trying'); // the folder given with --home
  fs.mkdirSync(realHome);
  repo = await makeRepo(path.join(tmp, 'project'));
});

after(async () => {
  await Promise.all(children.map(stop));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the home is ~/.branch-space unless another folder is chosen', () => {
  assert.equal(defaultHome('/u/me'), path.join('/u/me', '.branch-space'));
  assert.equal(homeFrom({}, '/u/me'), path.join('/u/me', '.branch-space'));
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '  ' }, '/u/me'), path.join('/u/me', '.branch-space'));
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '/tmp/try' }, '/u/me'), '/tmp/try');
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: '~/try' }, '/u/me'), path.join('/u/me', 'try'));
  assert.equal(homeFrom({ BRANCH_SPACE_HOME: 'try' }, '/u/me'), path.resolve('try'));
});

test('--home <folder> on the command chooses the home', () => {
  assert.deepEqual(homeOption(['--home', '/tmp/try', '.']), { folder: '/tmp/try' });
  assert.deepEqual(homeOption(['.', '--home=/tmp/try']), { folder: '/tmp/try' });
  assert.deepEqual(homeOption(['.']), { folder: null });
  assert.match(homeOption(['--home']).error, /needs a folder/);
  assert.match(homeOption(['--home', '--no-open']).error, /needs a folder/);
  assert.match(homeOption(['--home=']).error, /needs a folder/);

  const env = {};
  assert.equal(applyHomeOption(['--home', 'try', '.'], env, '/u/me'), null);
  assert.equal(env.BRANCH_SPACE_HOME, path.resolve('try'));
  const none = {};
  applyHomeOption(['.'], none, '/u/me');
  assert.equal(none.BRANCH_SPACE_HOME, undefined);
  assert.match(applyHomeOption(['--home'], {}, '/u/me'), /needs a folder/);
  // `branch-space map …` has nothing to keep.
  const map = {};
  applyHomeOption(['map', 'status', '--home', 'x'], map, '/u/me');
  assert.equal(map.BRANCH_SPACE_HOME, undefined);
});

test('a project is opened only in a Branch Space with the same home', () => {
  assert.ok(sameHome({ home: '/tmp/try' }, '/tmp/try', '/u/me'));
  assert.ok(!sameHome({ home: '/tmp/try' }, '/u/me/.branch-space', '/u/me'));
  assert.ok(!sameHome({ home: '/u/me/.branch-space' }, '/tmp/try', '/u/me'));
  // An older Branch Space doesn't say: it keeps its things in the usual home.
  assert.ok(sameHome({ app: 'branch-space' }, '/u/me/.branch-space', '/u/me'));
  assert.ok(!sameHome({ app: 'branch-space' }, '/tmp/try', '/u/me'));
});

test('with a home of its own, new Claude accounts get their settings folders there', () => {
  assert.equal(accountsHome('/u/me/.branch-space', '/u/me'), '/u/me');
  assert.equal(accountsHome('/tmp/try', '/u/me'), '/tmp/try');
});

test('a server with BRANCH_SPACE_HOME keeps the project\'s records there, not in ~/.branch-space', async () => {
  const port = await freePort();
  const server = run(serverFile, [repo], { HOME: realHome, PORT: String(port), BRANCH_SPACE_HOME: testHome });
  const said = await until(() => hello(port), 20000).catch(() => {
    throw new Error(`server did not start:\n${server.log}`);
  });
  assert.equal(said.home, testHome);
  assert.deepEqual(said.projects.map((p) => p.id), [projectId(repo)]);
  // Add a task, so the project has saved something.
  const res = await fetch(`http://127.0.0.1:${port}/api/p/${projectId(repo)}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Try something', base: 'main' }),
  });
  assert.ok(res.ok, `adding a task: ${res.status}`);
  await stop(server);
  assert.ok(fs.existsSync(path.join(testHome, projectId(repo))), 'the project\'s records are in the chosen folder');
  assert.ok(!fs.existsSync(path.join(realHome, '.branch-space')), `nothing was written to ~/.branch-space:\n${server.log}`);
});

test('branch-space --home starts its own Branch Space instead of opening the project in the real one', { skip: !built && 'the web page is not built (npm run build)' }, async () => {
  // The "real" Branch Space, already running with the usual home.
  const opened = [];
  const real = http.createServer((req, res) => {
    if (req.url === '/api/projects/open') opened.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ app: 'branch-space', mode: 'host', home: path.join(realHome, '.branch-space'), projects: [], opened: { id: 'x', name: 'x' } }));
  });
  await new Promise((r) => real.listen(0, '127.0.0.1', r));
  const realPort = real.address().port;
  try {
    const home2 = path.join(tmp, 'trying-2');
    const cmd = run(binFile, ['--home', home2, '--port', String(realPort), '--no-open', repo], { HOME: realHome });
    const port = Number(await until(() => cmd.log.match(/Branch Space [^:\n]+: http:\/\/127\.0\.0\.1:(\d+)/)?.[1], 20000).catch(() => {
      throw new Error(`branch-space did not start:\n${cmd.log}`);
    }));
    assert.notEqual(port, realPort);
    const said = await until(async () => {
      const h = await hello(port);
      return h?.projects?.length ? h : null;
    });
    assert.equal(said.home, home2);
    assert.match(cmd.log, /keeps everything it saves in/);
    assert.match(cmd.log, /Another Branch Space/);
    await stop(cmd);
    assert.deepEqual(opened, [], 'the project was not opened in the real Branch Space');
    assert.ok(fs.existsSync(path.join(home2, 'recent.json')), 'the project is remembered in the chosen folder');
    assert.ok(fs.existsSync(path.join(home2, projectId(repo))));
    assert.ok(!fs.existsSync(path.join(realHome, '.branch-space')), `nothing was written to ~/.branch-space:\n${cmd.log}`);
  } finally {
    real.close();
  }
});

test('branch-space with BRANCH_SPACE_HOME set does not open the project in the real one either', { skip: !built && 'the web page is not built (npm run build)' }, async () => {
  const opened = [];
  const real = http.createServer((req, res) => {
    if (req.url === '/api/projects/open') opened.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ app: 'branch-space', mode: 'host', projects: [], opened: { id: 'x', name: 'x' } }));
  });
  await new Promise((r) => real.listen(0, '127.0.0.1', r));
  const realPort = real.address().port;
  try {
    const home3 = path.join(tmp, 'trying-3');
    const cmd = run(binFile, ['--port', String(realPort), '--no-open', repo], { HOME: realHome, BRANCH_SPACE_HOME: home3 });
    const port = Number(await until(() => cmd.log.match(/Branch Space [^:\n]+: http:\/\/127\.0\.0\.1:(\d+)/)?.[1] || (cmd.exitCode !== null && 'exited'), 20000));
    assert.ok(port, `branch-space started its own Branch Space:\n${cmd.log}`);
    await until(async () => (await hello(port))?.projects?.length);
    await stop(cmd);
    // It recognised the running one (too old to say its home, so the usual one) and stayed apart from it.
    assert.match(cmd.log, /Another Branch Space/);
    assert.deepEqual(opened, []);
  } finally {
    real.close();
  }
});
