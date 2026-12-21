// Run with: npm test — Node packages installed in a branch's copies from its lock file (see nodeInstall.js), and the
// person's own node_modules never shared into them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Jobs, systemPrompt } from './jobs.js';
import { saveBringAlong } from './bringAlong.js';
import { RunDeps } from './runDeps.js';
import { EvidenceChecks } from './evidence.js';
import {
  STAMP, copiesInstallPrep, installInCopies, installNodePackages, markInstalled, nodeInstallNeeded, nodeInstallPrep, nodeLock, nodePrompt, onPath,
  parkNodeModules, readStamp, reuseNodeModules, unparkNodeModules, withoutNodeModules,
} from './nodeInstall.js';
import { itemNote } from '../web/src/bringAlong.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-nodeinstall-'));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const pkg = (dir, extra = {}) => write(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', ...extra }));
/** A folder holding a program called `name` (that does nothing), for PATH. */
function fakeBin(dir, ...names) {
  const bin = path.join(dir, 'bin');
  for (const name of names) {
    write(path.join(bin, name), '#!/bin/sh\nexit 0\n');
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  return bin;
}
const hasNpm = (() => {
  try {
    execFileSync('npm', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('the lock file says how packages are installed: npm ci, pnpm, yarn (classic or berry), bun', () => {
  const dir = tmpDir();
  try {
    assert.equal(nodeLock(dir), null, 'no package.json');
    pkg(dir);
    assert.equal(nodeLock(dir), null, 'no lock file: nothing to install from');
    write(path.join(dir, 'package-lock.json'), '{}');
    assert.deepEqual(nodeLock(dir), { tool: 'npm', lock: 'package-lock.json', args: ['ci'], command: 'npm ci' });
    write(path.join(dir, 'pnpm-lock.yaml'), '');
    assert.equal(nodeLock(dir).command, 'pnpm install --frozen-lockfile', 'pnpm before npm');
    pkg(dir, { packageManager: 'npm@10.0.0' });
    assert.equal(nodeLock(dir).command, 'npm ci', 'packageManager picks among several lock files');
    fs.rmSync(path.join(dir, 'pnpm-lock.yaml'));
    fs.rmSync(path.join(dir, 'package-lock.json'));
    pkg(dir);
    write(path.join(dir, 'yarn.lock'), '');
    assert.equal(nodeLock(dir).command, 'yarn install --frozen-lockfile', 'Yarn 1');
    write(path.join(dir, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
    assert.equal(nodeLock(dir).command, 'yarn install --immutable', 'Yarn 2+');
    pkg(dir, { packageManager: 'yarn@1.22.0' });
    assert.equal(nodeLock(dir).command, 'yarn install --frozen-lockfile', 'packageManager says Yarn 1');
    fs.rmSync(path.join(dir, 'yarn.lock'));
    write(path.join(dir, 'bun.lockb'), '');
    assert.equal(nodeLock(dir).command, 'bun install --frozen-lockfile');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an install is needed when node_modules is missing, the lock file changed or the last one failed; never into a link', async () => {
  const dir = tmpDir();
  try {
    const copy = path.join(dir, 'copy');
    pkg(copy);
    write(path.join(copy, 'package-lock.json'), '{"v":1}');
    assert.equal(nodeInstallNeeded(copy).need, 'missing');
    // node_modules made some other way (Claude or the person installed): left alone.
    fs.mkdirSync(path.join(copy, 'node_modules'));
    assert.equal(nodeInstallNeeded(copy), null);
    fs.rmSync(path.join(copy, 'node_modules'), { recursive: true });
    // A link (the person's own node_modules): never installed into.
    fs.mkdirSync(path.join(dir, 'theirs'));
    fs.symlinkSync(path.join(dir, 'theirs'), path.join(copy, 'node_modules'), 'dir');
    assert.equal(nodeInstallNeeded(copy), null);
    fs.unlinkSync(path.join(copy, 'node_modules'));

    const env = { PATH: fakeBin(dir, 'npm') };
    const runs = [];
    const run = async (program, args, { cwd, write: out }) => {
      runs.push({ program, args, cwd });
      out('added 1 package\n');
      fs.mkdirSync(path.join(cwd, 'node_modules', 'left-pad'), { recursive: true });
      return 0;
    };
    let out = '';
    const got = await installNodePackages(copy, { env, run, write: (t) => { out += t; } });
    assert.deepEqual(got, { installed: true, code: 0 });
    assert.deepEqual(runs, [{ program: path.join(env.PATH, 'npm'), args: ['ci'], cwd: copy }]);
    assert.match(out, /^Branch Space: installing packages with `npm ci` \(this branch's copy has no node_modules\)…\nadded 1 package\nBranch Space: packages installed \(\d+s\)\.\n$/);
    assert.equal(readStamp(copy).ok, true);
    assert.equal(nodeInstallNeeded(copy), null, 'installed from this lock file');
    assert.equal(await installNodePackages(copy, { env, run }), null, 'nothing to do the second time');
    assert.equal(runs.length, 1);

    write(path.join(copy, 'package-lock.json'), '{"v":2}');
    assert.equal(nodeInstallNeeded(copy).need, 'changed');
    out = '';
    await installNodePackages(copy, { env, run: async () => 1, write: (t) => { out += t; } });
    assert.match(out, /\(the lock file changed since they were installed\)/);
    assert.match(out, /Branch Space: `npm ci` failed \(exit code 1\); running the command anyway\.\n$/);
    assert.equal(nodeInstallNeeded(copy).need, 'failed', 'tried again next time');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing package manager is said plainly, and two commands starting at once install only once', async () => {
  const dir = tmpDir();
  try {
    const copy = path.join(dir, 'copy');
    pkg(copy);
    write(path.join(copy, 'pnpm-lock.yaml'), '');
    let out = '';
    const none = await installNodePackages(copy, { env: { PATH: path.join(dir, 'empty') }, write: (t) => { out += t; } });
    assert.deepEqual(none, { installed: false, skipped: 'no-tool' });
    assert.match(out, /pnpm-lock\.yaml says this project installs with pnpm, which isn't on PATH, so packages weren't installed/);
    assert.equal(fs.existsSync(path.join(copy, 'node_modules')), false, 'not marked: tried again once pnpm is there');

    const env = { PATH: fakeBin(dir, 'pnpm') };
    assert.equal(onPath('pnpm', env), path.join(env.PATH, 'pnpm'));
    let calls = 0;
    const run = async (_p, args, { cwd }) => {
      calls++;
      assert.deepEqual(args, ['install', '--frozen-lockfile']);
      await new Promise((r) => setTimeout(r, 50));
      fs.mkdirSync(path.join(cwd, 'node_modules'), { recursive: true });
      return 0;
    };
    const [a, b] = await Promise.all([installNodePackages(copy, { env, run }), installNodePackages(copy, { env, run })]);
    assert.equal(calls, 1);
    assert.equal(a.installed, true);
    assert.equal(b, null, 'the second waited and found them installed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('never in the project\'s own folder, nor where there is no lock file', () => {
  const dir = tmpDir();
  try {
    pkg(dir);
    assert.equal(nodeInstallPrep(dir, null), null, 'no lock file');
    write(path.join(dir, 'package-lock.json'), '{}');
    assert.equal(nodeInstallPrep(dir, dir), null, 'the project folder is the person\'s');
    assert.equal(typeof nodeInstallPrep(dir, path.join(dir, 'elsewhere')), 'function');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('node_modules is left off the bring-along list where a copy installs its own (like .venv), and Settings says so', () => {
  const dir = tmpDir();
  try {
    pkg(dir);
    write(path.join(dir, 'package-lock.json'), '{}');
    pkg(path.join(dir, 'web'));
    const items = [{ path: '.env', mode: 'copy' }, { path: 'node_modules', mode: 'share' }, { path: 'web/node_modules', mode: 'share' }, { path: 'data', mode: 'share' }];
    assert.deepEqual(withoutNodeModules(items, dir).map((i) => i.path), ['.env', 'web/node_modules', 'data'], 'web/ has no lock file, so it stays');
    const marked = markInstalled(items, dir);
    assert.equal(marked[1].installs, 'npm ci');
    assert.equal(marked[2].installs, undefined);
    const note = itemNote({ ...marked[1], exists: true, saved: false });
    assert.equal(note.warn, false);
    assert.match(note.text, /^Not brought along: each branch copy installs its own packages \(`npm ci`\) before its commands run/);
    assert.match(itemNote({ path: 'web/node_modules', mode: 'share', exists: true, saved: false }).text, /changes your own installed packages/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task is told to install in its own copy, only while it has no node_modules', () => {
  const dir = tmpDir();
  try {
    assert.deepEqual(nodePrompt(dir), []);
    pkg(dir);
    write(path.join(dir, 'yarn.lock'), '');
    const [line] = nodePrompt(dir);
    assert.match(line, /install the packages here with `yarn install --frozen-lockfile` \(from yarn\.lock\)/);
    assert.match(line, /Never install into the project folder's own node_modules/);
    fs.mkdirSync(path.join(dir, 'node_modules'));
    assert.deepEqual(nodePrompt(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('installed packages wait aside while a copy is made afresh, but not for workspaces or ones not installed by us', () => {
  const dir = tmpDir();
  try {
    const copy = path.join(dir, 'run-x');
    pkg(copy);
    write(path.join(copy, 'node_modules', 'a', 'index.js'), '1');
    assert.equal(parkNodeModules(copy), null, 'no note of ours');
    write(path.join(copy, 'node_modules', STAMP), JSON.stringify({ ok: true, hash: 'h' }));
    const parked = parkNodeModules(copy);
    assert.ok(parked && fs.existsSync(path.join(parked, 'a', 'index.js')));
    fs.rmSync(copy, { recursive: true });
    fs.mkdirSync(copy);
    assert.equal(unparkNodeModules(copy), true);
    assert.equal(fs.readFileSync(path.join(copy, 'node_modules', 'a', 'index.js'), 'utf8'), '1');
    assert.equal(fs.existsSync(parked), false);

    pkg(copy, { workspaces: ['packages/*'] });
    assert.equal(parkNodeModules(copy), null, 'workspaces keep node_modules in their packages too');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch chat\'s commands install the branch\'s own packages with npm ci, visibly, never touching the project\'s', { skip: !hasNpm && 'npm is not installed' }, async () => {
  const tmp = tmpDir();
  try {
    const dir = path.join(tmp, 'project');
    const commit = (msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd: dir });
    // A package with a local dependency, so npm needs no network.
    pkg(dir, { dependencies: { dep: 'file:./dep' }, scripts: { test: 'node -e "require(\'dep\')"' } });
    write(path.join(dir, 'dep', 'package.json'), JSON.stringify({ name: 'dep', version: '1.0.0' }));
    write(path.join(dir, 'dep', 'index.js'), 'module.exports = 1;\n');
    write(path.join(dir, '.gitignore'), 'node_modules/\n');
    execFileSync('npm', ['install', '--offline', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'ignore' });
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await git(['add', '.'], { cwd: dir });
    await commit('first');
    await git(['branch', 'other'], { cwd: dir });
    write(path.join(dir, 'node_modules', 'mine.txt'), 'the person\'s own');
    const store = path.join(tmp, 'store');
    // Chosen to be shared into copies before: now the copy installs its own instead.
    saveBringAlong(store, [{ path: 'node_modules', mode: 'share' }], dir);
    const chats = new Chats(new Repo(dir), store, { bin: path.join(tmp, 'no-claude') });
    chats.get('main').defaultBranch = 'main';
    chats.get('other').defaultBranch = 'main';

    assert.equal(await chats.depsFor('main', dir).then((d) => d.prepare), null, 'the project folder is left as it is');
    const copy = await chats.runFolder('other');
    assert.equal(fs.existsSync(path.join(copy, 'node_modules')), false, 'the person\'s node_modules isn\'t shared into it');
    const run = async () => {
      const deps = await chats.depsFor('other', copy);
      let out = '';
      await deps.prepare((t) => { out += t; }, { ...process.env, ...deps.env });
      return out;
    };
    const out = await run();
    assert.match(out, /^Branch Space: installing packages with `npm ci` \(this branch's copy has no node_modules\)…\n/);
    assert.match(out, /Branch Space: packages installed \(\d+s\)\.\n$/);
    assert.equal(fs.lstatSync(path.join(copy, 'node_modules')).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(copy, 'node_modules', 'dep')), true);
    execFileSync('npm', ['test'], { cwd: copy, stdio: 'ignore' });
    assert.equal(fs.readFileSync(path.join(dir, 'node_modules', 'mine.txt'), 'utf8'), 'the person\'s own', 'theirs untouched');
    assert.equal(await run(), '', 'installed already: nothing to say');

    // The branch moves on (same lock file): its copy is made afresh, its packages come back with it.
    await git(['checkout', '-q', 'other'], { cwd: dir });
    write(path.join(dir, 'notes.md'), 'x');
    await git(['add', '.'], { cwd: dir });
    await commit('second');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    const again = await chats.runFolder('other');
    assert.equal(again, copy);
    assert.equal(fs.existsSync(path.join(copy, 'notes.md')), true);
    assert.equal(fs.existsSync(path.join(copy, 'node_modules', 'dep')), true);
    assert.equal(await run(), '', 'not installed again');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a task\'s copy gets no shared node_modules either, and Claude is told to install its own there', async () => {
  const tmp = tmpDir();
  try {
    const dir = path.join(tmp, 'project');
    const wt = path.join(tmp, 'worktrees', 'work');
    await git(['init', '-q', '-b', 'main', dir]);
    pkg(dir);
    write(path.join(dir, 'package-lock.json'), '{}');
    write(path.join(dir, '.gitignore'), 'node_modules/\n.env\n');
    await git(['add', '-A'], { cwd: dir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'start'], { cwd: dir });
    write(path.join(dir, 'node_modules', 'x', 'index.js'), '1');
    write(path.join(dir, '.env'), 'A=1\n');
    await git(['worktree', 'add', '-q', '-b', 'work', wt], { cwd: dir });
    const store = path.join(tmp, 'store');
    saveBringAlong(store, ['.env', { path: 'node_modules', mode: 'share' }], dir);
    const jobs = new Jobs(new Repo(dir), store);
    const got = await jobs.bringAlongInto(wt);
    assert.deepEqual(got.brought.map((b) => b.path), ['.env']);
    assert.equal(fs.existsSync(path.join(wt, 'node_modules')), false);
    const prompt = systemPrompt({ kind: 'task', branch: 'work', base: 'main', worktree: wt, prompt: 'x' });
    assert.match(prompt, /This folder has no node_modules yet: .*install the packages here with `npm ci` \(from package-lock\.json\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// --- Copies of other projects' branches (see installInCopies and RunDeps.bringInto) ------------------------------

/** The library `lib` (a Node project with a lock file; branches main and feature/x) and the project `app` using it. */
async function libWorld(tmp) {
  const lib = path.join(tmp, 'lib');
  const app = path.join(tmp, 'app');
  const commitIn = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });
  // Its own dependency is a local one (file:./helper), so npm needs no network.
  pkg(lib, { name: 'lib', main: 'index.js', dependencies: { helper: 'file:./helper' } });
  write(path.join(lib, 'index.js'), "module.exports = { who: 'main', helper: require('helper') };\n");
  write(path.join(lib, 'helper', 'package.json'), JSON.stringify({ name: 'helper', version: '1.0.0', main: 'i.js' }));
  write(path.join(lib, 'helper', 'i.js'), "module.exports = 'helper from git';\n");
  write(path.join(lib, '.gitignore'), 'node_modules/\n.env\n');
  write(path.join(lib, 'package-lock.json'), JSON.stringify({
    name: 'lib', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'lib', version: '1.0.0', dependencies: { helper: 'file:./helper' } },
      helper: { version: '1.0.0' },
      'node_modules/helper': { resolved: 'helper', link: true },
    },
  }, null, 2));
  await git(['init', '-q', '-b', 'main'], { cwd: lib });
  await git(['add', '-A'], { cwd: lib });
  await commitIn(lib, 'library');
  await git(['switch', '-q', '-c', 'feature/x'], { cwd: lib });
  write(path.join(lib, 'index.js'), "module.exports = { who: 'feature-x', helper: require('helper') };\n");
  await git(['add', '-A'], { cwd: lib });
  await commitIn(lib, 'feature x');
  await git(['switch', '-q', 'main'], { cwd: lib });
  // The library's own installed packages (the person's), and a .env git doesn't keep.
  write(path.join(lib, 'node_modules', 'helper', 'package.json'), JSON.stringify({ name: 'helper', main: 'i.js' }));
  write(path.join(lib, 'node_modules', 'helper', 'i.js'), "module.exports = 'helper from the library\\'s own folder';\n");
  write(path.join(lib, 'node_modules', 'mine.txt'), 'the person\'s own');
  write(path.join(lib, '.env'), 'KEY=1\n');

  pkg(app, { name: 'app', dependencies: { lib: 'file:../lib' } });
  write(path.join(app, 'main.js'), "const l = require('lib'); console.log(l.who, '/', l.helper);\n");
  write(path.join(app, '.gitignore'), 'node_modules/\n');
  await git(['init', '-q', '-b', 'main'], { cwd: app });
  await git(['add', '-A'], { cwd: app });
  await commitIn(app, 'app');
  fs.mkdirSync(path.join(app, 'node_modules'));
  fs.symlinkSync(path.join('..', '..', 'lib'), path.join(app, 'node_modules', 'lib'));
  const data = path.join(tmp, 'data');
  const bringAlongFor = () => [{ path: 'node_modules', mode: 'share' }, { path: '.env', mode: 'copy' }];
  const runDeps = (opts = {}) => new RunDeps(data, { candidates: () => [{ path: lib, name: 'lib', linked: true }], projectEnv: () => null, projectPath: app, bringAlongFor, ...opts });
  return { lib, app, data, runDeps };
}

test('a copy of another project\'s branch gets no shared node_modules where it can install its own; without a lock file it still does', async () => {
  const tmp = tmpDir();
  try {
    const w = await libWorld(tmp);
    const rd = w.runDeps();
    rd.set('main', w.lib, 'feature/x');
    const { used } = await rd.prepare('main', null, { folder: w.app });
    const copy = used[0].copy;
    assert.equal(fs.readFileSync(path.join(copy, '.env'), 'utf8'), 'KEY=1\n', 'the rest is still brought along');
    assert.equal(fs.existsSync(path.join(copy, 'node_modules')), false, 'the library\'s own node_modules isn\'t shared into it');

    // Without a lock file it can't install its own, so its node_modules is still shared as chosen.
    fs.rmSync(path.join(w.lib, 'package-lock.json'));
    await commitAll(w.lib, 'no lock file');
    rd.set('main', w.lib, 'main');
    const plain = (await rd.prepare('main', null, { folder: w.app })).used[0].copy;
    assert.equal(fs.lstatSync(path.join(plain, 'node_modules')).isSymbolicLink(), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const commitAll = async (cwd, msg) => {
  await git(['add', '-A'], { cwd });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });
};

test('the copies of other projects\' branches install from their lock files, each said by name, once each, never for their own folders', async () => {
  const tmp = tmpDir();
  try {
    const mk = (name, lock = true) => {
      const d = path.join(tmp, name);
      pkg(d, { name });
      if (lock) write(path.join(d, 'package-lock.json'), '{}');
      return d;
    };
    const a = mk('a');
    const b = mk('b', false);
    const used = [
      { path: '/p/a', name: 'a', use: 'feature/x', copy: a },
      { path: '/p/a', name: 'a', use: 'feature/x', copy: a },
      { path: '/p/b', name: 'b', use: 'main', copy: b },
      { path: '/p/c', name: 'c', use: null, copy: null },
    ];
    const env = { PATH: fakeBin(tmp, 'npm') };
    const ran = [];
    const run = async (program, args, { cwd }) => {
      ran.push([path.basename(program), args.join(' '), cwd]);
      return 0;
    };
    let out = '';
    const done = await installInCopies(used, { env, run, write: (t) => { out += t; } });
    assert.deepEqual(ran, [['npm', 'ci', a]], 'only the Node copy with a lock file, once');
    assert.deepEqual(done.map((d) => [d.name, d.use, d.installed]), [['a', 'feature/x', true]]);
    assert.match(out, /^Branch Space: installing the packages of a's branch feature\/x with `npm ci` \(its copy has no node_modules\)…\n/);
    assert.match(out, /Branch Space: the packages of a's branch feature\/x installed \(\d+s\)\.\n$/);
    assert.deepEqual(await installInCopies(used, { env, run }), [], 'installed already: nothing to do');

    // A failed install is said with whose copy it was, and tried again next time.
    fs.writeFileSync(path.join(a, 'package-lock.json'), '{"changed":1}');
    out = '';
    const failed = await installInCopies(used, { env, run: async () => 1, write: (t) => { out += t; } });
    assert.deepEqual(failed.map((d) => [d.installed, d.code]), [[false, 1]]);
    assert.match(out, /\(the lock file changed since they were installed\)/);
    assert.match(out, /`npm ci` failed in the copy of a's branch feature\/x \(exit code 1\); running the command anyway\./);
    out = '';
    await installInCopies(used, { env: { PATH: path.join(tmp, 'empty') }, write: (t) => { out += t; } });
    assert.match(out, /package-lock\.json says a installs with npm, which isn't on PATH, so the packages of a's branch feature\/x weren't installed \(the last install there failed\)\./);

    assert.equal(copiesInstallPrep(used.slice(2)), null, 'no Node copy with a lock file: no step');
    assert.equal(copiesInstallPrep([]), null);
    assert.equal(typeof copiesInstallPrep(used), 'function');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a command running against another Node project\'s branch installs that copy\'s packages with npm ci first, visibly, never touching that project\'s own', { skip: !hasNpm && 'npm is not installed' }, async () => {
  const tmp = tmpDir();
  try {
    const w = await libWorld(tmp);
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(tmp, 'chatdata'), { bin: path.join(tmp, 'no-claude'), runFolder: () => w.app, runDeps: rd });
    chats.get('main').defaultBranch = 'main';
    const own = fs.readdirSync(path.join(w.lib, 'node_modules')).sort();

    assert.equal((await chats.depsFor('main', w.app)).prepare, null, 'the library\'s own folder as it is: nothing to install');
    rd.set('main', w.lib, 'feature/x');
    const run = async () => {
      const deps = await chats.depsFor('main', w.app, null, null, { command: 'node main.js' });
      let out = '';
      if (deps.prepare) await deps.prepare((t) => { out += t; }, { ...process.env, ...deps.env });
      return { out, deps };
    };
    const { out, deps } = await run();
    assert.match(out, /^Branch Space: installing the packages of lib's branch feature\/x with `npm ci` \(its copy has no node_modules\)…\n/);
    assert.match(out, /Branch Space: the packages of lib's branch feature\/x installed \(\d+s\)\.\n$/);
    const copy = deps.used[0].copy;
    assert.equal(fs.lstatSync(path.join(copy, 'node_modules')).isSymbolicLink(), false, 'its own node_modules, not a link to the library\'s');
    assert.equal(fs.existsSync(path.join(copy, 'node_modules', 'mine.txt')), false);
    const printed = execFileSync('node', ['main.js'], { cwd: w.app, env: { ...process.env, ...deps.env }, encoding: 'utf8' }).trim();
    assert.equal(printed, 'feature-x / helper from git', 'the branch, with its dependency installed in its copy');
    assert.deepEqual(fs.readdirSync(path.join(w.lib, 'node_modules')).sort(), own, 'the library\'s own node_modules is untouched');
    assert.equal(fs.readFileSync(path.join(w.lib, 'node_modules', 'mine.txt'), 'utf8'), 'the person\'s own');
    assert.equal(await onBranchOf(w.lib), 'main', 'and its folder stays on its branch');
    assert.equal((await run()).out, '', 'installed already: nothing to say');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an evidence check installs the packages of the other projects\' copies it runs against, as a step, with a note when it can\'t', async () => {
  const tmp = tmpDir();
  try {
    const a = path.join(tmp, 'a');
    pkg(a, { name: 'a' });
    write(path.join(a, 'package-lock.json'), '{}');
    const used = [{ path: '/p/a', name: 'a', use: 'feature/x', copy: a }];
    const env = { PATH: fakeBin(tmp, 'npm') };
    const steps = [];
    const checks = new EvidenceChecks(null, path.join(tmp, 'data'), { installRun: async () => 1 });
    checks.step = (check, text) => steps.push(text);
    const check = {};
    await checks.depPackages(check, { used }, env);
    assert.match(steps[0], /^installing the packages of a's branch feature\/x with `npm ci`/);
    assert.match(check.note, /The packages of a's branch feature\/x couldn't be installed in its copy \(the install failed\)/);
    steps.length = 0;
    const fine = new EvidenceChecks(null, path.join(tmp, 'data'), { installRun: async () => 0 });
    fine.step = (c, text) => steps.push(text);
    const ok = {};
    await fine.depPackages(ok, { used }, env);
    assert.match(steps.at(-1), /^the packages of a's branch feature\/x installed/);
    assert.equal(ok.note, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const onBranchOf = async (cwd) => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd })).stdout.trim();

// --- Reusing another copy's packages (see reuseNodeModules) ----------------------------------------------------------

/** Copies of one project at commits `names` (each a Node project with the same lock file), in one folder, as RunDeps keeps them. */
function copiesOf(tmp, ...names) {
  return names.map((n) => {
    const d = path.join(tmp, 'copies', 'lib', n);
    pkg(d, { name: 'lib' });
    write(path.join(d, 'package-lock.json'), '{"lockfileVersion":3}');
    return d;
  });
}
/** A stand-in for npm ci: fills node_modules with a package, a .bin link, a link into the copy itself, and a cache. */
const fakeInstall = (ran = []) => async (program, args, { cwd }) => {
  ran.push(cwd);
  write(path.join(cwd, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  write(path.join(cwd, 'node_modules', '.cache', 'x'), 'cache');
  fs.mkdirSync(path.join(cwd, 'node_modules', '.bin'), { recursive: true });
  fs.symlinkSync(path.join('..', 'left-pad', 'index.js'), path.join(cwd, 'node_modules', '.bin', 'left-pad'));
  fs.symlinkSync(path.join(cwd, 'node_modules', 'left-pad'), path.join(cwd, 'node_modules', 'pad-alias'));
  return 0;
};

test('a new commit\'s copy of another project reuses the packages of its earlier copy (same lock file) as hard links instead of installing again', { skip: process.platform === 'win32' && 'links need privileges on Windows' }, async () => {
  const tmp = tmpDir();
  try {
    const [first, second] = copiesOf(tmp, 'aaaaaaaaaaaa', 'bbbbbbbbbbbb');
    const env = { PATH: fakeBin(tmp, 'npm') };
    const ran = [];
    const run = fakeInstall(ran);
    await installInCopies([{ path: '/p/lib', name: 'lib', use: 'feature/x', copy: first }], { env, run });
    assert.deepEqual(ran, [first], 'the first copy installs');

    let out = '';
    const done = await installInCopies([{ path: '/p/lib', name: 'lib', use: 'feature/x', copy: second }], { env, run, write: (t) => { out += t; } });
    assert.deepEqual(ran, [first], 'the second copy installs nothing');
    assert.deepEqual(done.map((d) => [d.installed, d.reused]), [[true, first]]);
    assert.match(out, /^Branch Space: reused the packages of lib's branch feature\/x from the copy at commit aaaaaaa \(same package-lock\.json\) instead of installing them again \(\d+s\)\.\n$/);

    const nm = (d, ...p) => path.join(d, 'node_modules', ...p);
    assert.equal(fs.statSync(nm(second, 'left-pad', 'index.js')).ino, fs.statSync(nm(first, 'left-pad', 'index.js')).ino, 'a hard link, not a copy');
    assert.equal(fs.readlinkSync(nm(second, '.bin', 'left-pad')), path.join('..', 'left-pad', 'index.js'), 'relative links stay as they are');
    assert.equal(fs.readlinkSync(nm(second, 'pad-alias')), nm(second, 'left-pad'), 'a link into the earlier copy points into this one');
    assert.equal(fs.existsSync(nm(second, '.cache')), false, 'tools\' caches aren\'t shared');
    assert.notEqual(fs.statSync(nm(second, STAMP)).ino, fs.statSync(nm(first, STAMP)).ino, 'each copy has its own note');
    assert.equal(readStamp(second).reusedFrom, first);
    assert.equal(readStamp(first).reusedFrom, undefined, 'the earlier copy is left as it was');
    assert.equal(fs.existsSync(nm(first, 'left-pad', 'index.js')), true);
    assert.equal(nodeInstallNeeded(second), null, 'nothing left to install');
    assert.deepEqual(fs.readdirSync(path.dirname(second)).sort(), ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'], 'nothing left over beside them');

    // Removing the earlier copy (as RunDeps.prune does after a few days) leaves this one whole.
    fs.rmSync(first, { recursive: true, force: true });
    assert.equal(fs.readFileSync(nm(second, 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1;\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('another copy\'s packages are only reused from the same lock file, from a good install of Branch Space\'s, without workspaces', { skip: process.platform === 'win32' && 'links need privileges on Windows' }, async () => {
  const tmp = tmpDir();
  try {
    const env = { PATH: fakeBin(tmp, 'npm') };
    const [donor, other, failed, made, target] = copiesOf(tmp, 'a000000', 'b000000', 'c000000', 'd000000', 'e000000');
    await installNodePackages(donor, { env, run: fakeInstall() });
    // A copy at a commit whose lock file differs, one whose install failed, and node_modules made some other way.
    write(path.join(other, 'package-lock.json'), '{"lockfileVersion":3,"other":1}');
    await installNodePackages(other, { env, run: fakeInstall() });
    write(path.join(failed, 'node_modules', STAMP), JSON.stringify({ ...readStamp(donor), ok: false, at: Date.now() + 1000 }));
    write(path.join(made, 'node_modules', 'x.js'), '');

    write(path.join(target, 'package-lock.json'), '{"lockfileVersion":3,"changed":1}');
    assert.equal(await reuseNodeModules(target, [donor, other, failed, made]), null, 'the lock file changed: installed instead');
    write(path.join(target, 'package-lock.json'), '{"lockfileVersion":3}');
    assert.equal(await reuseNodeModules(target, [failed, made, other]), null, 'a failed install, or one not of ours, is never reused');
    assert.equal(fs.existsSync(path.join(target, 'node_modules')), false);

    pkg(target, { name: 'lib', workspaces: ['packages/*'] });
    assert.equal(await reuseNodeModules(target, [donor]), null, 'workspaces keep node_modules in their packages too');
    pkg(target, { name: 'lib' });
    assert.equal(await reuseNodeModules(target, [failed, donor]), donor);
    assert.equal(await reuseNodeModules(target, [donor]), null, 'it has node_modules now');

    // When links can't be made, nothing is left behind and the copy installs as before.
    fs.rmSync(path.join(target, 'node_modules'), { recursive: true });
    fs.chmodSync(path.dirname(target), 0o555);
    let reused;
    try {
      reused = await reuseNodeModules(target, [donor]);
    } finally {
      fs.chmodSync(path.dirname(target), 0o755);
    }
    if (process.getuid?.() !== 0) {
      assert.equal(reused, null);
      assert.equal(fs.existsSync(path.join(target, 'node_modules')), false);
      const ran = [];
      fs.chmodSync(path.dirname(target), 0o555);
      try {
        // (installNodePackages itself writes into the copy only, which stays writable.)
        const got = await installNodePackages(target, { env, run: async (p, a, o) => { ran.push(o.cwd); return 0; }, donors: [donor] });
        assert.deepEqual([got.installed, got.reused, ran], [true, undefined, [target]]);
      } finally {
        fs.chmodSync(path.dirname(target), 0o755);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a command against a new commit of another Node project\'s branch reuses the packages its earlier commit installed', { skip: !hasNpm && 'npm is not installed' }, async () => {
  const tmp = tmpDir();
  try {
    const w = await libWorld(tmp);
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(tmp, 'chatdata'), { bin: path.join(tmp, 'no-claude'), runFolder: () => w.app, runDeps: rd });
    chats.get('main').defaultBranch = 'main';
    rd.set('main', w.lib, 'feature/x');
    const run = async () => {
      const deps = await chats.depsFor('main', w.app, null, null, { command: 'node main.js' });
      let out = '';
      if (deps.prepare) await deps.prepare((t) => { out += t; }, { ...process.env, ...deps.env });
      const printed = execFileSync('node', ['main.js'], { cwd: w.app, env: { ...process.env, ...deps.env }, encoding: 'utf8' }).trim();
      return { out, copy: deps.used[0].copy, printed };
    };
    const one = await run();
    assert.match(one.out, /installing the packages of lib's branch feature\/x with `npm ci`/);

    // A new commit on the branch, its lock file the same: a new copy, its packages reused.
    await git(['switch', '-q', 'feature/x'], { cwd: w.lib });
    write(path.join(w.lib, 'index.js'), "module.exports = { who: 'feature-x 2', helper: require('helper') };\n");
    await commitAll(w.lib, 'feature x, again');
    await git(['switch', '-q', 'main'], { cwd: w.lib });
    const two = await run();
    assert.notEqual(two.copy, one.copy, 'a copy per commit');
    assert.match(two.out, /^Branch Space: reused the packages of lib's branch feature\/x from the copy at commit [0-9a-f]{7} \(same package-lock\.json\) instead of installing them again \(\d+s\)\.\n$/);
    assert.doesNotMatch(two.out, /npm ci/);
    assert.equal(two.printed, 'feature-x 2 / helper from git', 'the new commit, with the reused packages');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
