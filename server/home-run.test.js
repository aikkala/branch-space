// A test copy of Branch Space (`branch-space --home <folder>` or BRANCH_SPACE_HOME) runs on its own: run with npm test.
// Starts real servers, each with a made-up home folder (HOME) so nothing touches the person's own ~/.branch-space.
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

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFile = path.join(appDir, 'server', 'index.js');
const NOTE = /Only available in your main Branch Space/;

async function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
  return dir;
}

const portIsFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

/** A port that is free, with the next one free too (the test copy starts on the next free port). */
async function freePorts() {
  for (;;) {
    const port = await new Promise((resolve) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => {
        const { port: p } = s.address();
        s.close(() => resolve(p));
      });
    });
    if (port < 65000 && (await portIsFree(port + 1)) && (await portIsFree(port + 2))) return port;
  }
}

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

/** The headers with the login token of the Branch Space keeping its things in `home` (see loginToken.js), if it has one yet. */
function authFor(home) {
  try {
    return { authorization: `Bearer ${fs.readFileSync(path.join(home, 'token'), 'utf8').trim()}` };
  } catch {
    return {};
  }
}

/** What the Branch Space on `port` says about itself; with `home`'s login token, which adds the open projects. */
async function hello(port, home = null) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/hello`, { headers: home ? authFor(home) : {}, signal: AbortSignal.timeout(2000) });
    return await res.json();
  } catch {
    return null;
  }
}

/** Everything under `dir` (relative paths), or [] when it isn't there. */
function listAll(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

// The environment for a server or command: a made-up HOME, nothing from the Branch Space running these tests.
function envFor(home, extra = {}) {
  return {
    ...process.env,
    HOME: home,
    CLAUDE_BIN: 'false',
    REMOTE_SYNC_SECONDS: '0',
    PR_CHECK_SECONDS: '0',
    BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0',
    BRANCH_SPACE_NO_OPEN: '1',
    REPO: '',
    PORT: '',
    BRANCH_SPACE_HOME: '',
    DATA_DIR: '',
    CLONE_DIR: '',
    BRANCH_SPACE_ALSO_OPEN: '',
    BRANCH_SPACE_SUPERVISED: '',
    BRANCH_SPACE_REOPEN_FILE: '',
    BRANCH_SPACE_UPDATE_BRANCH: '',
    BRANCH_SPACE_BRANCH_FILE: '',
    BRANCH_SPACE_LOG_BY_PARENT: '',
    BRANCH_SPACE_SWITCHES_VERSIONS: '',
    ...extra,
  };
}

function run(file, args, env) {
  const child = spawn(process.execPath, [file, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.log = '';
  child.stdout.on('data', (d) => (child.log += d));
  child.stderr.on('data', (d) => (child.log += d));
  child.done = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([child.done, new Promise((r) => setTimeout(r, 5000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

/**
 * A fake "real" Branch Space on `port`: answers /api/hello like one (with `home`, or, like an older one, without),
 * after `delay` ms, and notes every request it gets.
 */
function fakeBranchSpace(port, { home = undefined, delay = 0 } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url.split('?')[0], body });
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url.split('?')[0] === '/api/hello') {
          res.end(JSON.stringify({ app: 'branch-space', mode: 'host', projects: [], ...(home ? { home } : {}) }));
        } else if (req.url === '/api/projects/open') {
          res.end(JSON.stringify({ opened: { id: 'fake-1', name: 'fake' } }));
        } else {
          res.statusCode = 404;
          res.end('{}');
        }
      }, delay);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, requests })));
}

let tmp, repo, appCopy;

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-home-run-')));
  repo = await makeRepo(path.join(tmp, 'project'));
  // The `branch-space` command insists on a built web page. Rather than building it (or touching this copy's dist/),
  // run the command from a copy of the app with a stand-in page; the packages come from this copy.
  appCopy = path.join(tmp, 'app');
  fs.mkdirSync(appCopy);
  fs.cpSync(path.join(appDir, 'bin'), path.join(appCopy, 'bin'), { recursive: true });
  fs.cpSync(path.join(appDir, 'server'), path.join(appCopy, 'server'), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
  fs.copyFileSync(path.join(appDir, 'package.json'), path.join(appCopy, 'package.json'));
  fs.symlinkSync(path.join(appDir, 'node_modules'), path.join(appCopy, 'node_modules'));
  fs.mkdirSync(path.join(appCopy, 'dist'));
  fs.writeFileSync(path.join(appCopy, 'dist', 'index.html'), '<!doctype html><title>Branch Space</title>');
});

after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a server with a separate folder keeps a project's records there, writes nothing to ~/.branch-space, and refuses to change the installed app", async () => {
  const home = path.join(tmp, 'home-server');
  fs.mkdirSync(home);
  const testHome = path.join(tmp, 'test-home-server');
  const port = await freePorts();
  // Started as the `branch-space` command starts it (so the real one could update itself and switch versions).
  const server = run(serverFile, [repo], envFor(home, {
    PORT: String(port),
    BRANCH_SPACE_HOME: testHome,
    BRANCH_SPACE_SUPERVISED: '1',
    BRANCH_SPACE_REOPEN_FILE: path.join(tmp, 'reopen.json'),
    BRANCH_SPACE_SWITCHES_VERSIONS: '1',
  }));
  try {
    await until(async () => (await hello(port, testHome))?.projects?.length).catch(() => {
      throw new Error(`server did not start:\n${server.log}`);
    });
    const id = projectId(repo);
    const said = await hello(port, testHome);
    assert.equal(said.home, testHome);
    assert.equal(said.testCopy, true);

    // The page says it is a test copy, and has no updating or switching versions.
    const state = await (await fetch(`http://127.0.0.1:${port}/api/p/${id}/state`, { headers: authFor(testHome) })).json();
    assert.deepEqual(state.testCopy, { home: testHome });
    assert.equal(state.update, null);
    assert.equal(state.myVersion, null);
    const launcher = await (await fetch(`http://127.0.0.1:${port}/api/launcher`, { headers: authFor(testHome) })).json();
    assert.deepEqual(launcher.testCopy, { home: testHome });
    assert.equal(launcher.customisation, null); // no "Customise Branch Space"

    // Update app, Use my version, Go back to the official version, Try this branch (and the rest of updating): refused.
    for (const url of ['/api/update', '/api/update/check', '/api/update/choice', '/api/update/my-version', '/api/update/official', '/api/update/cancel', `/api/p/${id}/try`]) {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authFor(testHome) },
        body: JSON.stringify({ branch: 'main', confirmed: true }),
      });
      assert.equal(res.status, 400, url);
      assert.match((await res.json()).error, NOTE, url);
    }

    // The project's records (and the recent projects) are in the test folder.
    await until(() => fs.existsSync(path.join(testHome, id, 'worktrees')));
    assert.ok(fs.existsSync(path.join(testHome, id)), 'project records in the test folder');
    assert.ok(fs.existsSync(path.join(testHome, id, 'logs')));
    // A project opened from the start screen is remembered there too.
    const other = await makeRepo(path.join(tmp, 'other-project'));
    const opened = await fetch(`http://127.0.0.1:${port}/api/launcher/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authFor(testHome) },
      body: JSON.stringify({ path: other, confirmNoRemote: true }),
    });
    assert.equal(opened.status, 200, await opened.clone().text());
    const recent = JSON.parse(fs.readFileSync(path.join(testHome, 'recent.json'), 'utf8'));
    assert.deepEqual(recent.map((r) => r.path), [other]);
    await until(() => fs.existsSync(path.join(testHome, projectId(other), 'worktrees')));
  } finally {
    await stop(server);
  }
  // Nothing at all went to the usual folder.
  assert.deepEqual(listAll(path.join(home, '.branch-space')), []);
  assert.ok(!fs.existsSync(path.join(home, '.branch-space')));
});

for (const how of ['--home', 'BRANCH_SPACE_HOME']) {
  test(`with the real Branch Space running, ${how} starts a separate one and opens nothing in the real one`, async () => {
    const home = path.join(tmp, `home-${how}`);
    fs.mkdirSync(home);
    const testHome = path.join(tmp, `test-${how}`);
    const port = await freePorts();
    // The real one: an older Branch Space that doesn't say which folder it uses (so ~/.branch-space).
    const real = await fakeBranchSpace(port);
    const args = ['--port', String(port), '--no-open', repo];
    // Started from inside the real Branch Space (as when Claude starts a demo copy while building Branch Space): the
    // environment still holds the real one's settings for its own server, such as the projects it reopens.
    const realsProject = await makeRepo(path.join(tmp, `reals-project-${how}`));
    const inherited = {
      BRANCH_SPACE_ALSO_OPEN: JSON.stringify([realsProject]),
      BRANCH_SPACE_UPDATE_NOTE: 'from the real one',
      REPO: realsProject,
      DATA_DIR: path.join(home, '.branch-space', 'reals-records'),
      CLONE_DIR: path.join(home, '.branch-space', 'clones'),
    };
    const command = run(
      path.join(appCopy, 'bin', 'branch-space.js'),
      how === '--home' ? ['--home', testHome, ...args] : args,
      envFor(home, how === '--home' ? inherited : { ...inherited, BRANCH_SPACE_HOME: testHome }),
    );
    try {
      await until(async () => (await hello(port + 1, testHome))?.projects?.length).catch(() => {
        throw new Error(`the test copy did not start:\n${command.log}`);
      });
      const said = await hello(port + 1, testHome);
      assert.equal(said.home, testHome);
      // Only the project asked for: none of the real one's.
      await new Promise((r) => setTimeout(r, 1000));
      assert.deepEqual((await hello(port + 1, testHome)).projects.map((p) => p.id), [projectId(repo)]);
      assert.ok(fs.existsSync(path.join(testHome, projectId(repo))), "the project's records are in the test folder");
      assert.match(command.log, new RegExp(`test copy of Branch Space: it keeps everything it saves in ${testHome}`));
      assert.match(command.log, new RegExp(`Another Branch Space runs at http://127.0.0.1:${port}.*starting a separate one at http://127.0.0.1:${port + 1}`));

      // The real one was only asked who it is: nothing was opened there.
      assert.ok(real.requests.length > 0);
      assert.deepEqual([...new Set(real.requests.map((r) => `${r.method} ${r.url}`))], ['GET /api/hello']);

      // Run again with the same folder, through a link: it joins the test copy (not the real one).
      const link = path.join(tmp, `link-${how}`);
      fs.symlinkSync(testHome, link);
      const again = run(path.join(appCopy, 'bin', 'branch-space.js'), ['--home', link, ...args], envFor(home));
      assert.equal(await again.done, 0, again.log);
      // (With the test copy's login token in the address, so the page opens logged in.)
      const token = fs.readFileSync(path.join(testHome, 'token'), 'utf8').trim();
      assert.ok(again.log.includes(`already running at http://127.0.0.1:${port + 1}/?token=${token}; opened project there`), again.log);
      assert.deepEqual([...new Set(real.requests.map((r) => `${r.method} ${r.url}`))], ['GET /api/hello']);
    } finally {
      await stop(command);
      real.server.close();
    }
    assert.ok(!fs.existsSync(path.join(home, '.branch-space')), 'nothing in the usual folder');
  });
}

test('the command waits long enough for a slow Branch Space to answer (over a second, as on a Raspberry Pi)', async () => {
  const home = path.join(tmp, 'home-slow');
  fs.mkdirSync(home);
  const port = await freePorts();
  // The usual Branch Space, answering only after 1.5 seconds.
  const slow = await fakeBranchSpace(port, { home: path.join(home, '.branch-space'), delay: 1500 });
  // (Missing it would start a second Branch Space next to it, which keeps running: stopped after 20 seconds.)
  const command = run(path.join(appCopy, 'bin', 'branch-space.js'), ['--port', String(port), '--no-open', repo], envFor(home));
  try {
    const code = await Promise.race([command.done, new Promise((r) => setTimeout(() => r('still running'), 20000))]);
    assert.equal(code, 0, command.log);
    assert.match(command.log, new RegExp(`already running at http://127.0.0.1:${port}; opened fake there`));
    assert.ok(slow.requests.some((r) => r.url === '/api/projects/open'));
  } finally {
    await stop(command);
    slow.server.close();
  }
});

test('a test copy refuses --update and --official (they would change the installed app)', async () => {
  const home = path.join(tmp, 'home-refuse');
  fs.mkdirSync(home);
  for (const option of ['--update', '--official']) {
    const command = run(path.join(appCopy, 'bin', 'branch-space.js'), ['--home', path.join(tmp, 'test-refuse'), option], envFor(home));
    assert.equal(await command.done, 1, command.log);
    assert.match(command.log, NOTE);
  }
  const missing = run(path.join(appCopy, 'bin', 'branch-space.js'), ['--home'], envFor(home));
  assert.equal(await missing.done, 2);
  assert.match(missing.log, /--home needs a folder/);
});

test('--help explains --home, and that the projects are still the real ones', async () => {
  const command = run(path.join(appCopy, 'bin', 'branch-space.js'), ['--help'], envFor(path.join(tmp, 'home-help')));
  assert.equal(await command.done, 0);
  assert.match(command.log, /--home <folder>/);
  assert.match(command.log, /BRANCH_SPACE_HOME/);
  assert.match(command.log, /still the real ones/);
});
