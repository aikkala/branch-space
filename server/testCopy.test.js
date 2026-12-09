// "Try in a test copy" (testCopy.js): run with npm test. Starts the real server as a test copy, with a made-up home
// folder (HOME) standing in for the person's, so nothing touches their own ~/.branch-space.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { projectId } from './project.js';
import {
  MAIN_PORT,
  TestCopies,
  branchFolder,
  cantRunAsTestCopy,
  homeIn,
  needsBuild,
  needsInstall,
  nextFreePort,
  testCopyEnv,
  testCopyFolder,
} from './testCopy.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `bs-testcopy-${name}-`));

async function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: dir });
  return dir;
}

/** Everything under `dir` (relative paths), or [] when it isn't there. */
const listAll = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).sort() : []);

const answers = async (port) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/hello`, { signal: AbortSignal.timeout(2000) });
    return await res.json();
  } catch {
    return null;
  }
};

const portIsFree = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });

/** A free port with the next few free as well. */
async function freeFrom() {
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

// The environment of the real Branch Space, as the test copies would inherit it: a made-up HOME, Claude switched
// off, and settings meant only for the real server (which must not reach a test copy).
function realEnv(home) {
  return {
    ...process.env,
    HOME: home,
    CLAUDE_BIN: 'false',
    REMOTE_SYNC_SECONDS: '0',
    PR_CHECK_SECONDS: '0',
    BRANCH_SPACE_UPDATE_CHECK_MINUTES: '0',
    BRANCH_SPACE_HOME: '',
    BRANCH_SPACE_SUPERVISED: '1',
    BRANCH_SPACE_REOPEN_FILE: path.join(home, 'reopen.json'),
    BRANCH_SPACE_ALSO_OPEN: JSON.stringify([path.join(home, 'nothing-here')]),
    PORT: String(MAIN_PORT),
    REPO: '',
    DATA_DIR: '',
    CLONE_DIR: '',
  };
}

test('a test copy keeps its things in a folder made for its branch, inside the real folder', () => {
  const folder = testCopyFolder('/home/x/.branch-space', 'feature/try it');
  assert.equal(folder, '/home/x/.branch-space/test-copies/feature_try_it');
  assert.equal(homeIn(folder), '/home/x/.branch-space/test-copies/feature_try_it/home');
});

test('code from before --home is refused: it would use the real folder', () => {
  const old = tmp('old');
  fs.mkdirSync(path.join(old, 'server'));
  fs.writeFileSync(path.join(old, 'server', 'index.js'), '');
  assert.match(cantRunAsTestCopy(old), /older Branch Space/);
  assert.match(cantRunAsTestCopy(tmp('empty')), /no Branch Space code/);
  assert.equal(cantRunAsTestCopy(appDir), null);
});

test('installing and building only when needed', () => {
  const dir = tmp('needs');
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.mkdirSync(path.join(dir, 'web', 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web', 'src', 'App.jsx'), 'x');
  assert.equal(needsInstall(dir), true);
  assert.equal(needsBuild(dir), true);

  const past = new Date(Date.now() - 60_000);
  for (const f of ['package.json', 'web/src/App.jsx']) fs.utimesSync(path.join(dir, f), past, past);
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), '{}');
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<html>');
  assert.equal(needsInstall(dir), false);
  assert.equal(needsBuild(dir), false);

  fs.writeFileSync(path.join(dir, 'web', 'src', 'App.jsx'), 'changed'); // newer than the built page
  assert.equal(needsBuild(dir), true);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"x":1}'); // newer than what was installed
  assert.equal(needsInstall(dir), true);
});

test('the next free port is never the main Branch Space\'s, nor one in use', async () => {
  assert.notEqual(await nextFreePort(MAIN_PORT), MAIN_PORT);
  const from = await freeFrom();
  const taken = net.createServer();
  await new Promise((r) => taken.listen(from, '127.0.0.1', r));
  try {
    assert.equal(await nextFreePort(from, { avoid: [] }), from + 1);
    assert.equal(await nextFreePort(from, { avoid: [from + 1] }), from + 2);
  } finally {
    taken.close();
  }
});

test('the test copy gets its own folder and port, and none of the real server\'s own settings', () => {
  const env = testCopyEnv('/tmp/tc/home', 4100, realEnv('/tmp/person'));
  assert.equal(env.BRANCH_SPACE_HOME, '/tmp/tc/home');
  assert.equal(env.PORT, '4100');
  for (const k of ['BRANCH_SPACE_SUPERVISED', 'BRANCH_SPACE_REOPEN_FILE', 'BRANCH_SPACE_ALSO_OPEN', 'REPO', 'DATA_DIR', 'CLONE_DIR']) {
    assert.equal(k in env, false, k);
  }
  assert.equal(env.HOME, '/tmp/person');
});

test('the branch runs from its own working copy, made when it has none', async () => {
  const dir = await makeRepo(path.join(tmp('wt'), 'project'));
  await git(['branch', 'feature/x'], { cwd: dir });
  const repo = new Repo(dir);
  const fallback = path.join(path.dirname(dir), 'worktrees', 'feature_x');
  assert.equal(await branchFolder(repo, 'feature/x', fallback), fallback);
  assert.equal(fs.readFileSync(path.join(fallback, 'a.txt'), 'utf8'), 'hello');
  // Now that it has one, that one is used; the main line is the project folder itself.
  assert.equal(await branchFolder(repo, 'feature/x', '/nowhere'), fallback);
  assert.equal(fs.realpathSync(await branchFolder(repo, 'main', '/nowhere')), fs.realpathSync(dir));
});

test('starting and stopping a test copy of the real code; the real folder is left as it was', { timeout: 90_000 }, async () => {
  const person = tmp('home');
  const stateDir = path.join(person, '.branch-space'); // the person's real Branch Space folder
  fs.mkdirSync(stateDir);
  fs.writeFileSync(path.join(stateDir, 'projects.json'), JSON.stringify({ recent: [] }));
  const before = listAll(stateDir).map((f) => [f, fs.statSync(path.join(stateDir, f)).mtimeMs]);
  const project = await makeRepo(path.join(person, 'project'));

  const from = await freeFrom();
  const copies = new TestCopies({ stateDir, fromPort: from, avoid: [MAIN_PORT], env: realEnv(person) });
  let changes = 0;
  copies.on('change', () => changes++);
  const started = copies.start({ branch: 'feature/new look', codeFolder: appDir, projectName: 'Branch Space', prepare: false });
  assert.equal(copies.list()[0].status, 'preparing');
  const copy = await started;
  try {
    assert.equal(copy.status, 'running');
    assert.ok(copy.port >= from && copy.port !== MAIN_PORT);
    assert.ok(changes >= 2);
    const home = homeIn(testCopyFolder(stateDir, 'feature/new look'));
    const hello = await answers(copy.port);
    assert.equal(hello.app, 'branch-space');
    assert.equal(fs.realpathSync(hello.home), fs.realpathSync(home));
    assert.equal(hello.testCopy, true);
    assert.deepEqual(hello.projects, []); // the real server's projects (ALSO_OPEN, REPO) aren't opened there

    // A project opened in the test copy keeps its records in the test copy's folder.
    const res = await fetch(`http://127.0.0.1:${copy.port}/api/projects/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: project }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    assert.ok(fs.existsSync(path.join(home, projectId(project))), 'the project\'s records are in the test copy\'s folder');
    assert.equal(fs.existsSync(path.join(stateDir, projectId(project))), false);
    // Only the test copy's own folder is new in the real folder; what was there is unchanged.
    const now = listAll(stateDir).filter((f) => !f.startsWith('test-copies'));
    assert.deepEqual(now, before.map(([f]) => f));
    for (const [f, mtime] of before) assert.equal(fs.statSync(path.join(stateDir, f)).mtimeMs, mtime, f);

    await assert.rejects(copies.start({ branch: 'feature/new look', codeFolder: appDir, prepare: false }), /already running/);
  } finally {
    const { stopped, removed } = await copies.stop('feature/new look');
    assert.equal(stopped, true);
    assert.equal(removed, false);
  }
  assert.equal(await answers(copy.port), null);
  // Stopped, its folder is kept until the person deletes it.
  const [left] = copies.list();
  assert.equal(left.status, 'stopped');
  assert.equal(left.branch, 'feature/new look');
  assert.equal(left.projectName, 'Branch Space');
  assert.ok(fs.existsSync(left.folder));

  assert.deepEqual(await copies.stop('feature/new look', { removeData: true }), { stopped: false, removed: true });
  assert.equal(fs.existsSync(left.folder), false);
  assert.deepEqual(copies.list(), []);
  assert.deepEqual(listAll(stateDir).filter((f) => f !== 'test-copies'), before.map(([f]) => f));
});

test('a test copy that never answers is stopped and says why', { timeout: 30_000 }, async () => {
  const code = tmp('silent');
  fs.mkdirSync(path.join(code, 'server'));
  fs.writeFileSync(path.join(code, 'server', 'home.js'), '// BRANCH_SPACE_HOME');
  fs.writeFileSync(path.join(code, 'server', 'index.js'), 'console.log("starting slowly"); setInterval(() => {}, 1000);');
  const stateDir = path.join(tmp('silent-home'), '.branch-space');
  const copies = new TestCopies({ stateDir, fromPort: await freeFrom(), readyMs: 1500 });
  await assert.rejects(copies.start({ branch: 'slow', codeFolder: code, prepare: false }), /didn't answer within 2 seconds[\s\S]*starting slowly/);
  const [failed] = copies.list();
  assert.equal(failed.status, 'failed');
  assert.equal(copies.isRunning('slow'), false);

  // One that stops by itself while starting says so.
  fs.writeFileSync(path.join(code, 'server', 'index.js'), 'console.error("broken"); process.exit(3);');
  await assert.rejects(copies.start({ branch: 'slow', codeFolder: code, prepare: false }), /didn't start: it stopped \(exit code 3\)[\s\S]*broken/);
  assert.deepEqual(await copies.stop('slow', { removeData: true }), { stopped: false, removed: true });
});

test('code from before --home never starts as a test copy', async () => {
  const old = tmp('old-code');
  fs.mkdirSync(path.join(old, 'server'));
  fs.writeFileSync(path.join(old, 'server', 'index.js'), 'require("fs").writeFileSync("ran", "")');
  const stateDir = path.join(tmp('old-home'), '.branch-space');
  const copies = new TestCopies({ stateDir });
  await assert.rejects(copies.start({ branch: 'old', codeFolder: old, prepare: false }), /older Branch Space/);
  assert.equal(fs.existsSync(path.join(old, 'ran')), false);
  assert.equal(fs.existsSync(stateDir), false);
});

test('before starting, what it needs is installed and its web page built, in its own working copy', { timeout: 30_000 }, async () => {
  const code = tmp('prepare');
  fs.mkdirSync(path.join(code, 'server'));
  fs.writeFileSync(path.join(code, 'server', 'home.js'), '// BRANCH_SPACE_HOME');
  fs.writeFileSync(path.join(code, 'package.json'), '{}');
  // A tiny server answering like Branch Space does, from the folder it is given.
  fs.writeFileSync(path.join(code, 'server', 'index.js'), `
    require('http').createServer((q, s) => s.end(JSON.stringify({ app: 'branch-space', home: process.env.BRANCH_SPACE_HOME })))
      .listen(Number(process.env.PORT), '127.0.0.1');`);
  // Stands in for npm: notes what it was asked to do, in which folder, and does it.
  const bin = tmp('npm');
  const npm = path.join(bin, 'npm');
  fs.writeFileSync(npm, `#!/bin/sh
echo "$PWD $*" >> ${JSON.stringify(path.join(bin, 'calls'))}
case "$1" in
  install) mkdir -p node_modules && echo '{}' > node_modules/.package-lock.json ;;
  run) mkdir -p dist && echo '<html>' > dist/index.html ;;
esac
`);
  fs.chmodSync(npm, 0o755);
  const stateDir = path.join(tmp('prepare-home'), '.branch-space');
  const copies = new TestCopies({ stateDir, fromPort: await freeFrom(), npm });
  const steps = [];
  copies.on('change', () => {
    const step = copies.list()[0]?.step;
    if (step && steps.at(-1) !== step) steps.push(step);
  });
  await copies.start({ branch: 'b', codeFolder: code });
  assert.deepEqual(steps, ['Getting ready', 'Installing what it needs', 'Building its web page', 'Starting']);
  assert.deepEqual(fs.readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n'), [
    `${code} install --no-audit --no-fund`,
    `${code} run build`,
  ]);
  await copies.stop('b');
  // Ready from the first time: the second start installs and builds nothing.
  await copies.start({ branch: 'b', codeFolder: code });
  assert.equal(fs.readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n').length, 2);
  await copies.stop('b', { removeData: true });
});
