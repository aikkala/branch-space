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
import {
  STAMP, installNodePackages, markInstalled, nodeInstallNeeded, nodeInstallPrep, nodeLock, nodePrompt, onPath,
  parkNodeModules, readStamp, unparkNodeModules, withoutNodeModules,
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
