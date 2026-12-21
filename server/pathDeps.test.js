// Run with: npm test
// Relative path dependencies in a branch's copy (see pathDeps.js): a copy lives in Branch Space's data folder, not
// next to the project, so `../lib` in pyproject.toml, pixi.toml, Cargo.toml, go.mod or go.work leads elsewhere from
// there. For each command run in the copy, Branch Space points them where they lead from the project folder (or at
// the copy of another project's branch picked for the command), through the tool's own environment variables and
// files of its own, without changing a file of the copy, the project folder or the other project.
// The end-to-end tests run the real `uv`, `poetry`, `pixi`, `cargo` and `go`, and skip themselves when the tool isn't
// installed (or can't build the project in its own folder here, offline say).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { systemPrompt } from './jobs.js';
import { jobsNote } from './chatJobs.js';
import { RunDeps } from './runDeps.js';
import { withDepEnv, mergeDepEnv } from './runDepAdapters.js';
import { findPathDeps, pathsLines, pathsNote, pathsWarning, pointAt, tomlPaths, wrapperScript } from './pathDeps.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', msg], { cwd });
const has = (bin, args = ['--version']) => {
  try {
    execFileSync(bin, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const write = (file, text = '') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A git repository in `folder` with one commit per branch (`byBranch`: { main: { file: text }, 'feature/x': {…} }). */
async function gitRepo(folder, byBranch, ignore = []) {
  fs.mkdirSync(folder, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: folder });
  if (ignore.length) fs.writeFileSync(path.join(folder, '.gitignore'), `${ignore.join('\n')}\n`);
  for (const [branch, files] of Object.entries(byBranch)) {
    if (branch !== 'main') await git(['switch', '-q', '-c', branch, 'main'], { cwd: folder });
    for (const [rel, text] of Object.entries(files)) write(path.join(folder, rel), text);
    await git(['add', '-A'], { cwd: folder });
    await commit(folder, branch);
  }
  await git(['switch', '-q', 'main'], { cwd: folder });
}

/** Every file, link and folder under `dir` (git's own folder aside), with its content or where it points. */
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (rel === '.git') continue;
      if (e.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(p)}`;
      else if (e.isDirectory()) {
        out[rel] = 'dir';
        walk(p);
      } else out[rel] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** Run `bin args` in `cwd` with `env` on top of this environment; resolves with what it printed. */
function run(bin, args, { cwd, env = {} }) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, env: { ...process.env, ...env }, timeout: 600000 }, (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout.trim())));
  });
}

/**
 * A temporary world: the project `work/app` (a git repository whose files are `files`), the other open project
 * `work/lib` (branches main and feature/x, `libFiles(who)`), a plain folder `shared/` outside both, and Branch Space's
 * data folder with a branch's copy of app in it (`data/worktrees/feature`, a git worktree on branch `feature`).
 */
async function world(files, { libFiles = () => ({}), env = null, ignore = [], baseEnv = null } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-pathdeps-')));
  const app = path.join(dir, 'work', 'app');
  const lib = path.join(dir, 'work', 'lib');
  const shared = path.join(dir, 'shared');
  const data = path.join(dir, 'data');
  const copy = path.join(data, 'worktrees', 'feature');
  await gitRepo(lib, { main: libFiles('main'), 'feature/x': libFiles('feature-x') }, ignore);
  await gitRepo(app, { main: files }, ignore);
  await git(['worktree', 'add', '-q', '-b', 'feature', copy, 'main'], { cwd: app });
  const runDeps = (opts = {}) => new RunDeps(data, { candidates: () => [{ path: lib, name: 'lib', linked: true }], projectEnv: () => env, projectPath: app, baseEnv, ...opts });
  return { dir, app, lib, shared, data, copy, runDeps, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// --- Finding them ------------------------------------------------------------------------------------------------

test('the path entries of a TOML file: inline tables and table forms, with their section', () => {
  const text = [
    '[tool.uv.sources]',
    'lib = { path = "../lib", editable = true }',
    '"quoted-name" = { path = \'../q\' }',
    '[dependencies.util]',
    'path = "../../shared/util"',
    "[target.'cfg(unix)'.dependencies.unixy]",
    'path = "../unixy"',
    '[patch.crates-io]',
    'foo = { path = "../foo" }',
    '[package]',
    'path = "not-a-dependency"',
  ].join('\n');
  assert.deepEqual(tomlPaths(text), [
    { name: 'lib', spec: '../lib', section: 'tool.uv.sources' },
    { name: 'quoted-name', spec: '../q', section: 'tool.uv.sources' },
    { name: 'util', spec: '../../shared/util', section: 'dependencies' },
    { name: 'unixy', spec: '../unixy', section: "target.'cfg(unix)'.dependencies" },
    { name: 'foo', spec: '../foo', section: 'patch.crates-io' },
  ]);
});

test('found in a branch\'s copy for uv, Poetry, pixi, Cargo (members and [patch] too) and Go, only those leading elsewhere from there, and never in the project folder', async () => {
  const w = await world({
    'pyproject.toml': '[project]\nname = "app"\n[tool.uv.sources]\nlib = { path = "../lib" }\nutil = { path = "../../shared/util" }\ninside = { path = "./libs/inside" }\nabs = { path = "/somewhere/else" }\ngone = { path = "../gone" }\n',
    'libs/inside/x': '',
    'Cargo.toml': '[workspace]\nmembers = ["crates/m"]\n[dependencies]\nlib = { path = "../lib" }\n[patch.crates-io]\nfoo = { path = "../../shared/foo" }\n',
    'crates/m/Cargo.toml': '[package]\nname = "m"\n[dependencies.util]\npath = "../../../../shared/util"\n',
    'go.mod': 'module example.com/app\n\nreplace example.com/lib => ../lib\nreplace (\n\texample.com/util v1.0.0 => ../../shared/util // a folder\n\texample.com/far => example.com/far v1.2.3\n)\n',
    'go.work': 'go 1.21\n\nuse (\n\t.\n\t../lib\n)\n',
  });
  try {
    for (const d of ['util', 'foo']) fs.mkdirSync(path.join(w.shared, d), { recursive: true });
    const found = findPathDeps({ projectPath: w.app, folder: w.copy, env: { kind: 'uv' } });
    const rows = found.map((f) => [f.eco, f.kind, f.rel, f.name, f.spec, f.section, path.relative(w.dir, f.from)]);
    assert.deepEqual(rows, [
      ['python', 'manifest', 'pyproject.toml', 'lib', '../lib', 'tool.uv.sources', 'work/lib'],
      ['python', 'manifest', 'pyproject.toml', 'util', '../../shared/util', 'tool.uv.sources', 'shared/util'],
      ['cargo', 'manifest', 'Cargo.toml', 'lib', '../lib', null, 'work/lib'],
      ['cargo', 'manifest', 'Cargo.toml', 'foo', '../../shared/foo', 'crates-io', 'shared/foo'],
      ['cargo', 'manifest', path.join('crates', 'm', 'Cargo.toml'), 'util', '../../../../shared/util', null, 'shared/util'],
      ['go', 'go-replace', 'go.mod', 'example.com/lib', '../lib', null, 'work/lib'],
      ['go', 'go-replace', 'go.mod', 'example.com/util', '../../shared/util', null, 'shared/util'],
      ['go', 'go-work-use', 'go.work', 'lib', '../lib', null, 'work/lib'],
    ], 'not one inside the project, an absolute one, one that is nowhere from the project folder either, or a module version');
    assert.equal(found[0].here, path.join(w.data, 'worktrees', 'lib'), 'where it leads from the copy');
    assert.deepEqual(findPathDeps({ projectPath: w.app, folder: w.app, env: { kind: 'uv' } }), [], 'nothing for the project folder itself');
    // Python's only for uv, Poetry and pixi: a conda environment is the person's own.
    assert.equal(findPathDeps({ projectPath: w.app, folder: w.copy, env: { kind: 'conda' } }).some((f) => f.eco === 'python'), false);
    assert.equal(findPathDeps({ projectPath: w.app, folder: w.copy, env: { kind: 'poetry' } }).filter((f) => f.eco === 'python').length, 2);
    // To another project's picked branch: the same place in its copy.
    const pointed = pointAt(found, [{ path: w.lib, copy: '/data/dep-copies/lib/abc', name: 'lib', use: 'feature/x' }]);
    assert.deepEqual(pointed.map((f) => [f.name, f.target, f.via?.use ?? null]).slice(0, 2), [['lib', '/data/dep-copies/lib/abc', 'feature/x'], ['util', path.join(w.shared, 'util'), null]]);
  } finally {
    w.cleanup();
  }
});

// --- uv, Poetry and pixi ---------------------------------------------------------------------------------------------

const UV_APP = {
  'pyproject.toml': '[project]\nname = "app"\nversion = "0.1.0"\ndependencies = ["lib", "util"]\n\n[tool.uv.sources]\nlib = { path = "../lib", editable = true }\nutil = { path = "../../shared/util" }\n',
  'uv.lock': 'version = 1\n# the branch\'s own lock file\n',
  'src/app/__init__.py': '',
};

test('uv: a private project folder that mirrors the copy, with ../lib leading to the project folder\'s lib, through UV_PROJECT; nothing in the copy changes, and the project folder is left as it is', async () => {
  const w = await world(UV_APP, { env: { kind: 'uv' }, ignore: ['.venv'] });
  try {
    fs.mkdirSync(path.join(w.shared, 'util'), { recursive: true });
    const rd = w.runDeps();
    const before = { copy: snapshot(w.copy), app: snapshot(w.app), lib: snapshot(w.lib) };
    const ready = await rd.prepare('feature', null, { folder: w.copy });
    const project = ready.env.set.UV_PROJECT;
    assert.ok(project.startsWith(path.join(w.data, 'dep-setups', 'python')), project);
    assert.equal(path.basename(project), 'app', 'named like the project folder, so `../lib` from it is a sibling');
    assert.equal(fs.readlinkSync(path.join(project, 'pyproject.toml')), path.join(w.copy, 'pyproject.toml'), 'the branch\'s own pyproject.toml (`uv add` changes it there)');
    assert.equal(fs.readlinkSync(path.join(project, 'src')), path.join(w.copy, 'src'));
    assert.equal(fs.lstatSync(path.join(project, 'uv.lock')).isSymbolicLink(), false, 'a private copy of the lock file');
    assert.equal(fs.readFileSync(path.join(project, 'uv.lock'), 'utf8'), UV_APP['uv.lock']);
    assert.equal(fs.realpathSync(path.resolve(project, '../lib')), w.lib);
    assert.equal(fs.realpathSync(path.resolve(project, '../../shared/util')), path.join(w.shared, 'util'));
    assert.deepEqual(ready.paths.fixes.map((f) => [f.name, f.target]), [['lib', w.lib], ['util', path.join(w.shared, 'util')]]);
    assert.equal(ready.paths.via.python.env, path.join(project, '.venv'));
    assert.deepEqual({ copy: snapshot(w.copy), app: snapshot(w.app), lib: snapshot(w.lib) }, before, 'nothing in the copy, the project folder or lib changed');
    assert.equal((await git(['status', '--porcelain', '--ignored'], { cwd: w.copy })).stdout, '');
    // Said in the command's output, and to Claude.
    assert.match(pathsLines(ready.paths)[0], /^Branch Space: in this branch's copy, pyproject\.toml takes lib from \.\.\/lib → .*work\/lib; .*util.*UV_PROJECT=/);
    assert.match(pathsNote(ready.paths, { who: 'your commands here' }), /for your commands here its relative path dependencies are pointed where they lead from the project folder: pyproject\.toml takes lib from \.\.\/lib .*uv uses a private project folder at .*through UV_PROJECT.*uv\.lock here is never rewritten/);
    // Another project's branch picked for one command: another setup, ../lib leading to that branch's copy.
    const x = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    assert.notEqual(x.env.set.UV_PROJECT, project, 'commands with other choices never meet');
    assert.equal(fs.realpathSync(path.resolve(x.env.set.UV_PROJECT, '../lib')), fs.realpathSync(x.used[0].copy));
    assert.deepEqual(x.paths.fixes[0].via, { name: 'lib', use: 'feature/x' });
    assert.equal((await rd.prepare('feature', null, { folder: w.copy })).env.set.UV_PROJECT, project, 'the same choice again: the same setup');
    // In the project folder itself: nothing.
    const own = await rd.prepare('main', null, { folder: w.app });
    assert.equal(own.paths, null);
    assert.equal(own.env, null);
  } finally {
    w.cleanup();
  }
});

/** A stand-in for `name` that prints the arguments it was given. */
function fakeTool(dir, name) {
  write(path.join(dir, name), '#!/bin/sh\necho "args: $*"\n');
  fs.chmodSync(path.join(dir, name), 0o755);
  return dir;
}

test('Poetry and pixi: a wrapper first on PATH adds --project (Poetry) or --manifest-path (pixi) for the private project folder; flags the person gave win', { skip: process.platform === 'win32' && 'the wrappers are shell scripts' }, async () => {
  const w = await world({
    'pyproject.toml': '[tool.poetry]\nname = "app"\n[tool.poetry.dependencies]\nlib = { path = "../lib", develop = true }\n',
    'poetry.lock': '# poetry\n',
    'pixi.toml': '[workspace]\nname = "app"\n[pypi-dependencies]\nlib = { path = "../lib", editable = true }\n',
    'pixi.lock': '# pixi\n',
  });
  try {
    const bin = fakeTool(fakeTool(path.join(w.dir, 'bin'), 'poetry'), 'pixi');
    const baseEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const poetry = await w.runDeps({ projectEnv: () => ({ kind: 'poetry' }), baseEnv }).prepare('feature', null, { folder: w.copy });
    const pp = poetry.paths.via.python;
    assert.ok(poetry.env.pre.PATH.startsWith(path.join(w.data, 'dep-setups', 'python')));
    const env = withDepEnv({ PATH: baseEnv.PATH }, poetry.env);
    assert.equal(env.PATH.split(path.delimiter)[0], poetry.env.pre.PATH, 'the wrapper first on PATH');
    assert.equal(await run('poetry', ['install'], { cwd: w.copy, env }), `args: --project ${pp.project} install`);
    assert.equal(await run('poetry', ['-P', '/mine', 'run', 'x'], { cwd: w.copy, env }), 'args: -P /mine run x', 'a project the person gave wins');
    assert.equal(fs.readlinkSync(path.join(pp.project, 'pyproject.toml')), path.join(w.copy, 'pyproject.toml'));
    assert.equal(fs.readFileSync(path.join(pp.project, 'poetry.lock'), 'utf8'), '# poetry\n');
    assert.equal(fs.realpathSync(path.resolve(pp.project, '../lib')), w.lib);
    assert.match(pathsNote(poetry.paths), /through a `poetry` wrapper first on PATH that adds --project/);

    const before = snapshot(w.copy);
    const pixi = await w.runDeps({ projectEnv: () => ({ kind: 'pixi' }), baseEnv }).prepare('feature', null, { folder: w.copy });
    const px = pixi.paths.via.python;
    const penv = withDepEnv({ PATH: baseEnv.PATH }, pixi.env);
    assert.equal(await run('pixi', ['run', 'python', '-V'], { cwd: w.copy, env: penv }), `args: run --manifest-path ${path.join(px.project, 'pixi.toml')} python -V`);
    assert.equal(await run('pixi', ['--version'], { cwd: w.copy, env: penv }), 'args: --version', 'not for what takes no project');
    assert.equal(await run('pixi', ['run', '-m', '/mine/pixi.toml', 'x'], { cwd: w.copy, env: penv }), 'args: run -m /mine/pixi.toml x');
    assert.equal(fs.lstatSync(path.join(px.project, 'pixi.toml')).isSymbolicLink(), false, 'pixi follows links back to the copy, so its project file is a private copy');
    assert.match(pathsNote(pixi.paths), /`pixi add` changes the private pixi\.toml only: make the same change in this folder's pixi\.toml by hand/);
    assert.deepEqual(snapshot(w.copy), before, 'nothing in the copy changed');
    // Not there on PATH: said plainly instead.
    const none = await w.runDeps({ projectEnv: () => ({ kind: 'poetry' }), baseEnv: { PATH: path.join(w.dir, 'nowhere') } }).prepare('feature', null, { folder: w.copy });
    assert.equal(none.env, null);
    assert.match(none.warning, /pyproject\.toml takes lib from \.\.\/lib, which is .*work\/lib from your project folder but .*worktrees\/lib \(not there\) from this branch's copy, and Branch Space couldn't point it at the right folder: Poetry isn't on the PATH/);
    assert.equal(mergeDepEnv({ pre: { PATH: '/a' } }, { pre: { PATH: '/b' } }).pre.PATH, `/b${path.delimiter}/a`);
    assert.match(wrapperScript('poetry', '/usr/bin/poetry', '/p'), /exec "\$real" --project '\/p' "\$@"/);
  } finally {
    w.cleanup();
  }
});

// --- Cargo ---------------------------------------------------------------------------------------------------------

const crate = (name, who, version = '0.1.0') => ({ 'Cargo.toml': `[package]\nname = "${name}"\nversion = "${version}"\nedition = "2021"\n`, 'src/lib.rs': `pub fn who() -> &'static str { "${who}" }\n` });
const CARGO_LOCK = '# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 4\n\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "lib",\n "util",\n]\n\n[[package]]\nname = "lib"\nversion = "0.1.0"\n\n[[package]]\nname = "util"\nversion = "0.1.0"\n';
const CARGO_APP = {
  'Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nlib = { path = "../lib" }\n\n[dependencies.util]\npath = "../../shared/util"\n',
  'Cargo.lock': CARGO_LOCK,
  'src/main.rs': 'fn main() { println!("{} {}", lib::who(), util::who()); }\n',
};

async function cargoWorld() {
  const w = await world(CARGO_APP, { libFiles: (who) => crate('lib', `lib-${who}`), ignore: ['target'] });
  for (const [rel, text] of Object.entries(crate('util', 'util'))) write(path.join(w.shared, 'util', rel), text);
  return w;
}

test('Cargo: a [patch] in a private cargo home and a private lock file point ../lib where it leads from the project folder; builds stay in ./target, Cargo.toml and Cargo.lock untouched', async () => {
  const w = await cargoWorld();
  try {
    const home = path.join(w.dir, 'cargo-home');
    write(path.join(home, 'config.toml'), '[net]\nretry = 3\n');
    fs.mkdirSync(path.join(home, 'registry'));
    const rd = w.runDeps({ baseEnv: { ...process.env, CARGO_HOME: home }, cargoSupport: async () => null });
    const before = snapshot(w.copy);
    const ready = await rd.prepare('feature', null, { folder: w.copy });
    const { CARGO_HOME, CARGO_RESOLVER_LOCKFILE_PATH, CARGO_TARGET_DIR } = ready.env.set;
    assert.equal(CARGO_TARGET_DIR, undefined, 'with only the folders they lead to, builds stay in ./target');
    const config = fs.readFileSync(path.join(CARGO_HOME, 'config.toml'), 'utf8');
    assert.match(config, /^\[net\]\nretry = 3\n/, 'the person\'s own config first');
    assert.ok(config.includes(`[patch.${JSON.stringify(pathToFileURL(path.join(w.data, 'worktrees', 'lib')).href)}]\n"lib" = { path = ${JSON.stringify(w.lib)} }`), config);
    assert.ok(config.includes(`"util" = { path = ${JSON.stringify(path.join(w.shared, 'util'))} }`), 'the table form too');
    assert.equal(fs.readFileSync(CARGO_RESOLVER_LOCKFILE_PATH, 'utf8'), CARGO_LOCK, 'the same crates: the lock file\'s entries kept');
    assert.deepEqual(snapshot(w.copy), before, 'Cargo.toml, Cargo.lock and the rest unchanged');
    assert.match(pathsNote(ready.paths), /Cargo gets them through a \[patch\] in a private Cargo home/);
    // With lib's branch picked: its copy, resolved afresh in the private lock file, built into a folder of its own.
    const x = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    assert.ok(x.env.set.CARGO_TARGET_DIR);
    assert.notEqual(x.env.set.CARGO_HOME, CARGO_HOME);
    assert.doesNotMatch(fs.readFileSync(x.env.set.CARGO_RESOLVER_LOCKFILE_PATH, 'utf8'), /name = "lib"/);
    assert.match(fs.readFileSync(path.join(x.env.set.CARGO_HOME, 'config.toml'), 'utf8'), new RegExp(`"lib" = \\{ path = ${JSON.stringify(x.used[0].copy).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} \\}`));
    // A Cargo that can't keep its lock file elsewhere: not pointed, and said why.
    const old = await w.runDeps({ cargoSupport: async () => 'This Cargo can\'t keep its lock file outside the project.' }).prepare('feature', null, { folder: w.copy });
    assert.equal(old.env, null);
    assert.match(old.warning, /Cargo\.toml takes lib from \.\.\/lib, which is .* from your project folder but .*worktrees\/lib \(not there\) from this branch's copy, and Branch Space couldn't point it at the right folder: This Cargo can't keep its lock file/);
    assert.equal(old.paths.warning, old.warning);
  } finally {
    w.cleanup();
  }
});

// --- Go ------------------------------------------------------------------------------------------------------------

const goLib = (who) => ({ 'go.mod': 'module example.com/lib\n\ngo 1.21\n', 'lib.go': `package lib\n\nfunc Who() string { return "${who}" }\n` });
const GO_APP = {
  'go.mod': 'module example.com/app\n\ngo 1.21\n\nrequire (\n\texample.com/lib v0.0.0\n\texample.com/util v0.0.0\n)\n\nreplace example.com/lib => ../lib\n\nreplace (\n\texample.com/util => ../../shared/util // a plain folder\n)\n',
  'go.sum': '',
  'main.go': 'package main\n\nimport (\n\t"fmt"\n\t"example.com/lib"\n\t"example.com/util"\n)\n\nfunc main() { fmt.Println(lib.Who(), util.Who()) }\n',
};

async function goWorld() {
  const w = await world(GO_APP, { libFiles: (who) => goLib(`lib-${who}`) });
  write(path.join(w.shared, 'util', 'go.mod'), 'module example.com/util\n\ngo 1.21\n');
  write(path.join(w.shared, 'util', 'u.go'), 'package util\n\nfunc Who() string { return "util" }\n');
  return w;
}

test('Go: a private go.mod (GOFLAGS=-modfile) with each replace made absolute, or a private go.work; nothing in the module changed; a vendored module needs nothing', async () => {
  const w = await goWorld();
  try {
    const rd = w.runDeps({ baseEnv: { ...process.env, GOFLAGS: '', GOWORK: '' } });
    const before = snapshot(w.copy);
    const ready = await rd.prepare('feature', null, { folder: w.copy });
    const modfile = ready.paths.via.go.modfile;
    assert.equal(ready.env.add.GOFLAGS, `-modfile=${modfile}`);
    const text = fs.readFileSync(modfile, 'utf8');
    assert.match(text, new RegExp(`replace example\\.com/lib => ${w.lib.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\n`));
    assert.match(text, /\texample\.com\/util => .*shared\/util\n/);
    assert.ok(fs.existsSync(path.join(path.dirname(modfile), 'go.sum')), 'go.sum next to it');
    assert.deepEqual(snapshot(w.copy), before);
    // With lib's branch picked: lib to its copy, util still where it leads from the project folder, in one go.mod.
    const x = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    const xt = fs.readFileSync(x.paths.via.go.modfile, 'utf8');
    assert.ok(xt.includes(`replace example.com/lib => ${x.used[0].copy}`), xt);
    assert.match(xt, /example\.com\/util => .*shared\/util/);
    // A go.work in the copy: a private one, every path absolute.
    write(path.join(w.copy, 'go.work'), 'go 1.21\n\nuse (\n\t.\n\t../lib\n)\n');
    const ws = await rd.prepare('feature', null, { folder: w.copy });
    const work = fs.readFileSync(ws.env.set.GOWORK, 'utf8');
    assert.ok(work.includes(`\t${w.copy}\n`) && work.includes(`\t${w.lib}\n`), work);
    assert.match(work, /replace example\.com\/util => .*shared\/util/, 'go.mod\'s broken replace added there (go.work\'s win)');
    assert.ok(work.includes(`replace example.com/lib v0.0.0 => ${w.lib}`), 'a module the workspace uses itself: with the version go.mod requires');
    fs.rmSync(path.join(w.copy, 'go.work'));
    // GOFLAGS already sets -modfile: said why instead.
    const own = await w.runDeps({ baseEnv: { ...process.env, GOFLAGS: '-modfile=/mine/go.mod', GOWORK: '' } }).prepare('feature', null, { folder: w.copy });
    assert.equal(own.env, null);
    assert.match(own.warning, /go\.mod replaces example\.com\/lib with \.\.\/lib, which is .* and Branch Space couldn't point it at the right folder: GOFLAGS already sets -modfile/);
    // Vendored: Go builds from vendor/, so nothing to do and nothing to say.
    write(path.join(w.copy, 'vendor', 'modules.txt'), '# example.com/lib v0.0.0 => ../lib\n');
    const vendored = await rd.prepare('feature', null, { folder: w.copy });
    assert.equal(vendored.env, null);
    assert.equal(vendored.paths, null);
  } finally {
    w.cleanup();
  }
});

// --- Through a chat's command and Claude's work ----------------------------------------------------------------------

test('a chat command in the copy gets the redirect, says so first in its output, and Claude is told: in the chat, in its job notes and in a task\'s setup', async () => {
  const w = await world(UV_APP, { env: { kind: 'uv' }, ignore: ['.venv'] });
  try {
    fs.mkdirSync(path.join(w.shared, 'util'), { recursive: true });
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chat-data'), { bin: '/bin/false', runFolder: () => w.copy, projectEnv: () => ({ kind: 'uv' }), runDeps: rd });
    const deps = await chats.depsFor('feature', w.copy, null, null, { command: 'uv run pytest' });
    assert.ok(deps.env.UV_PROJECT, 'the command\'s environment');
    const said = [];
    await deps.prepare((t) => said.push(t), deps.env, () => {});
    assert.match(said.join(''), /^Branch Space: in this branch's copy, pyproject\.toml takes lib from \.\.\/lib/);
    assert.equal(chats.codeWarningFor(w.copy), null, 'no warning on the card: it is fixed');
    assert.match(pathsNote(chats.pathDepsFor(w.copy), { who: 'the commands run from this chat' }), /for the commands run from this chat its relative path dependencies are pointed where they lead from the project folder: pyproject\.toml takes lib from \.\.\/lib \(→ `.*work\/lib`\)/);
    assert.equal(chats.pathDepsFor(w.app), null, 'not in the project folder');
    const own = await chats.depsFor('main', w.app, null, null);
    assert.equal(own.env.UV_PROJECT, undefined, 'a run in the project folder is unchanged');
    // Claude's job notes and a task's setup.
    const note = jobsNote([{ id: 'j1', command: 'uv run pytest', status: 'done', exitCode: 0, startedAt: 1, endedAt: 2, paths: { fixes: deps.paths.fixes } }]);
    assert.match(note, /its relative path dependencies were pointed where they lead from the project folder \(\.\.\/lib in pyproject\.toml → .*work\/lib/);
    const prompt = systemPrompt({ branch: 'feature', base: 'main', kind: 'task', prompt: 'x', worktree: w.copy, runDepPaths: deps.paths });
    assert.match(prompt, /This branch's copy isn't next to the project folder, so for your commands here its relative path dependencies are pointed where they lead from the project folder/);
  } finally {
    w.cleanup();
  }
});

test('the warning for what can\'t be pointed names the file, the folders and why', () => {
  assert.equal(pathsWarning([]), null);
  const text = pathsWarning([{ kind: 'go-work-use', rel: 'go.work', name: 'lib', spec: '../lib', from: '/p/lib', here: '/nowhere/lib', why: 'because' }]);
  assert.equal(text, 'go.work uses ../lib, which is /p/lib from your project folder but /nowhere/lib (not there) from this branch\'s copy, and Branch Space couldn\'t point it at the right folder: because. So commands here may fail or use another folder than in your project folder.');
});

// --- With the real tools -------------------------------------------------------------------------------------------

const hasUv = has('uv');
const hasPoetry = has('poetry');
const hasPixi = has('pixi');
const hasCargo = has('cargo');
const hasGo = has('go', ['version']);

const pyLib = (who, backend) => ({
  'pyproject.toml': `[project]\nname = "lib"\nversion = "0.1.0"\nrequires-python = ">=3.8"\n\n[build-system]\n${backend}\n`,
  'src/lib/__init__.py': `WHO = "${who}"\n`,
});
const HATCH = 'requires = ["hatchling"]\nbuild-backend = "hatchling.build"';
const PRINT = 'import lib; print(lib.WHO)';

/** Run `fn` in the project folder first: when the tool can't even build the project there (offline, say), skip. */
async function orSkip(t, fn, what) {
  try {
    return await fn();
  } catch (err) {
    t.skip(`${what} couldn't build the project in its own folder here: ${String(err.message).split('\n').slice(0, 3).join(' ')}`);
    return null;
  }
}

test('uv end to end: `uv run` in the copy uses ../lib from the project folder, or the picked branch, two at once; uv.lock and the copy unchanged', { skip: !hasUv && 'uv is not installed' }, async (t) => {
  const w = await world({ ...UV_APP, 'pyproject.toml': UV_APP['pyproject.toml'].replace(', "util"]', ']').replace(/util = .*\n/, ''), 'uv.lock': '' }, { env: { kind: 'uv' }, libFiles: (who) => pyLib(`lib-${who}`, HATCH), ignore: ['.venv'] });
  try {
    fs.rmSync(path.join(w.app, 'uv.lock'));
    const uv = { UV_PROJECT_ENVIRONMENT: '', VIRTUAL_ENV: '' };
    if ((await orSkip(t, () => run('uv', ['lock', '-q'], { cwd: w.app, env: uv }), 'uv')) == null) return;
    if ((await orSkip(t, () => run('uv', ['run', '-q', 'python', '-c', PRINT], { cwd: w.app, env: uv }), 'uv')) == null) return;
    // The branch's copy has the same lock file, committed.
    fs.copyFileSync(path.join(w.app, 'uv.lock'), path.join(w.copy, 'uv.lock'));
    await git(['add', 'uv.lock'], { cwd: w.copy });
    await commit(w.copy, 'lock');
    const lock = fs.readFileSync(path.join(w.copy, 'uv.lock'), 'utf8');
    await assert.rejects(run('uv', ['run', '-q', 'python', '-c', PRINT], { cwd: w.copy, env: uv }), /Distribution not found|not found|No such file/, 'as it was: uv fails in the copy');
    fs.rmSync(path.join(w.copy, '.venv'), { recursive: true, force: true });
    const rd = w.runDeps();
    const own = await rd.prepare('feature', null, { folder: w.copy });
    const picked = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    const [a, b] = await Promise.all([
      run('uv', ['run', '--locked', '-q', 'python', '-c', PRINT], { cwd: w.copy, env: withDepEnv(uv, own.env) }),
      run('uv', ['run', '-q', 'python', '-c', PRINT], { cwd: w.copy, env: withDepEnv(uv, picked.env) }),
    ]);
    assert.equal(a, 'lib-main', 'the project folder\'s lib, with uv.lock as it is (--locked)');
    assert.equal(b, 'lib-feature-x', 'the picked branch\'s copy');
    assert.equal(fs.readFileSync(path.join(w.copy, 'uv.lock'), 'utf8'), lock, 'uv.lock unchanged');
    assert.equal((await git(['status', '--porcelain'], { cwd: w.copy })).stdout, '', 'nothing in the copy changed');
  } finally {
    w.cleanup();
  }
});

test('Poetry end to end: `poetry install` and `poetry run` in the copy use ../lib from the project folder; poetry.lock and the copy unchanged', { skip: (!hasPoetry && 'poetry is not installed') || (process.platform === 'win32' && 'the wrapper is a shell script') }, async (t) => {
  const app = {
    'pyproject.toml': '[tool.poetry]\nname = "app"\nversion = "0.1.0"\ndescription = ""\nauthors = ["x <x@example.com>"]\npackage-mode = false\n\n[tool.poetry.dependencies]\npython = ">=3.9"\nlib = { path = "../lib", develop = true }\n\n[build-system]\nrequires = ["poetry-core"]\nbuild-backend = "poetry.core.masonry.api"\n',
  };
  const w = await world(app, { env: { kind: 'poetry' }, libFiles: (who) => pyLib(`lib-${who}`, HATCH), ignore: ['.venv'] });
  try {
    const env = { POETRY_VIRTUALENVS_IN_PROJECT: 'true', VIRTUAL_ENV: '' };
    if ((await orSkip(t, () => run('poetry', ['lock'], { cwd: w.app, env }), 'Poetry')) == null) return;
    if ((await orSkip(t, () => run('poetry', ['install', '-q'], { cwd: w.app, env }), 'Poetry')) == null) return;
    fs.copyFileSync(path.join(w.app, 'poetry.lock'), path.join(w.copy, 'poetry.lock'));
    await git(['add', 'poetry.lock'], { cwd: w.copy });
    await commit(w.copy, 'lock');
    const lock = fs.readFileSync(path.join(w.copy, 'poetry.lock'), 'utf8');
    await assert.rejects(run('poetry', ['install'], { cwd: w.copy, env }), undefined, 'as it was: Poetry fails in the copy');
    const ready = await w.runDeps().prepare('feature', null, { folder: w.copy });
    const with_ = withDepEnv({ ...env, PATH: process.env.PATH }, ready.env);
    await run('poetry', ['install', '-q'], { cwd: w.copy, env: with_ });
    assert.equal(await run('poetry', ['run', 'python', '-c', PRINT], { cwd: w.copy, env: with_ }), 'lib-main');
    assert.equal(fs.readFileSync(path.join(w.copy, 'poetry.lock'), 'utf8'), lock, 'poetry.lock unchanged');
    assert.equal((await git(['status', '--porcelain'], { cwd: w.copy })).stdout, '');
  } finally {
    w.cleanup();
  }
});

const PIXI_PLATFORM = { 'linux-x64': 'linux-64', 'linux-arm64': 'linux-aarch64', 'darwin-arm64': 'osx-arm64', 'darwin-x64': 'osx-64', 'win32-x64': 'win-64' }[`${process.platform}-${process.arch}`];

test('pixi end to end: `pixi run` in the copy uses ../lib from the project folder; pixi.lock and the copy unchanged', { skip: (!hasPixi && 'pixi is not installed') || (process.platform === 'win32' && 'the wrapper is a shell script') || (!PIXI_PLATFORM && 'no pixi platform for this computer') }, async (t) => {
  const app = { 'pixi.toml': `[workspace]\nname = "app"\nchannels = ["conda-forge"]\nplatforms = ["${PIXI_PLATFORM}"]\n\n[dependencies]\npython = "3.12.*"\n\n[pypi-dependencies]\nlib = { path = "../lib", editable = true }\n` };
  const w = await world(app, { env: { kind: 'pixi' }, libFiles: (who) => pyLib(`lib-${who}`, HATCH), ignore: ['.pixi'] });
  try {
    if ((await orSkip(t, () => run('pixi', ['install'], { cwd: w.app }), 'pixi')) == null) return;
    fs.copyFileSync(path.join(w.app, 'pixi.lock'), path.join(w.copy, 'pixi.lock'));
    await git(['add', 'pixi.lock'], { cwd: w.copy });
    await commit(w.copy, 'lock');
    const lock = fs.readFileSync(path.join(w.copy, 'pixi.lock'), 'utf8');
    await assert.rejects(run('pixi', ['run', 'python', '-c', PRINT], { cwd: w.copy }), /canonicaliz|No such file/, 'as it was: pixi fails in the copy');
    const ready = await w.runDeps().prepare('feature', null, { folder: w.copy });
    assert.equal(await run('pixi', ['run', 'python', '-c', PRINT], { cwd: w.copy, env: withDepEnv({ PATH: process.env.PATH }, ready.env) }), 'lib-main');
    assert.equal(fs.readFileSync(path.join(w.copy, 'pixi.lock'), 'utf8'), lock, 'pixi.lock unchanged');
    assert.equal((await git(['status', '--porcelain'], { cwd: w.copy })).stdout, '');
  } finally {
    w.cleanup();
  }
});

test('Cargo end to end: `cargo run` in the copy builds ../lib from the project folder, or the picked branch, two at once; Cargo.lock unchanged', { skip: !hasCargo && 'cargo is not installed' }, async (t) => {
  const w = await cargoWorld();
  try {
    if ((await orSkip(t, () => run('cargo', ['run', '-q', '--offline', '--locked'], { cwd: w.app, env: { CARGO_TARGET_DIR: path.join(w.dir, 'own-target') } }), 'Cargo')) == null) return;
    await assert.rejects(run('cargo', ['run', '-q', '--offline'], { cwd: w.copy }), /no matching package|failed to read|failed to load/, 'as it was: Cargo fails in the copy');
    const rd = w.runDeps();
    const own = await rd.prepare('feature', null, { folder: w.copy });
    if (!own.env) return t.skip(`this Cargo can't be pointed: ${own.warning}`);
    const picked = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    const [a, b] = await Promise.all([
      run('cargo', ['run', '-q', '--offline', '--locked'], { cwd: w.copy, env: withDepEnv({}, own.env) }),
      run('cargo', ['run', '-q', '--offline'], { cwd: w.copy, env: withDepEnv({}, picked.env) }),
    ]);
    assert.equal(a, 'lib-main util', 'the project folder\'s lib and the shared util, with Cargo.lock as it is (--locked)');
    assert.equal(b, 'lib-feature-x util');
    assert.equal(fs.readFileSync(path.join(w.copy, 'Cargo.lock'), 'utf8'), CARGO_LOCK, 'Cargo.lock unchanged');
    assert.equal((await git(['status', '--porcelain'], { cwd: w.copy })).stdout, '');
  } finally {
    w.cleanup();
  }
});

test('Go end to end: `go run` in the copy builds ../lib from the project folder, or the picked branch, two at once; go.mod unchanged', { skip: !hasGo && 'go is not installed' }, async (t) => {
  const w = await goWorld();
  try {
    const base = { GOFLAGS: '', GOWORK: '', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOCACHE: path.join(w.dir, 'gocache'), GOPATH: path.join(w.dir, 'gopath') };
    if ((await orSkip(t, () => run('go', ['run', '.'], { cwd: w.app, env: base }), 'Go')) == null) return;
    await assert.rejects(run('go', ['run', '.'], { cwd: w.copy, env: base }), /replacement directory|does not exist|no such file/i, 'as it was: Go fails in the copy');
    const rd = w.runDeps({ baseEnv: { ...process.env, ...base } });
    const own = await rd.prepare('feature', null, { folder: w.copy });
    const picked = await rd.prepare('feature', { [w.lib]: 'feature/x' }, { folder: w.copy });
    const [a, b] = await Promise.all([run('go', ['run', '.'], { cwd: w.copy, env: withDepEnv(base, own.env) }), run('go', ['run', '.'], { cwd: w.copy, env: withDepEnv(base, picked.env) })]);
    assert.equal(a, 'lib-main util');
    assert.equal(b, 'lib-feature-x util');
    // In a workspace too.
    write(path.join(w.copy, 'go.work'), 'go 1.21\n\nuse (\n\t.\n\t../lib\n)\n');
    const ws = await rd.prepare('feature', null, { folder: w.copy });
    assert.equal(await run('go', ['run', '.'], { cwd: w.copy, env: withDepEnv(base, ws.env) }), 'lib-main util');
    fs.rmSync(path.join(w.copy, 'go.work'));
    assert.equal((await git(['status', '--porcelain'], { cwd: w.copy })).stdout, '', 'go.mod and go.sum unchanged');
  } finally {
    w.cleanup();
  }
});

test('a task\'s own copy of another project: a relative path to it leads to that copy, and Claude isn\'t told to change the line by hand', async () => {
  const { lineFor } = await import('./depLinks.js');
  const w = await world({ 'Cargo.toml': '[package]\nname = "app"\n[dependencies]\nlib = { path = "../lib" }\n' });
  try {
    const taskCopy = path.join(w.data, 'task-copies', 'lib');
    fs.mkdirSync(taskCopy, { recursive: true });
    const ready = await w.runDeps({ cargoSupport: async () => null }).prepare('feature', null, { folder: w.copy, skip: [w.lib], copies: [{ path: w.lib, copy: taskCopy, name: 'lib', use: 'feature' }] });
    assert.deepEqual(ready.paths.fixes.map((f) => [f.name, f.target, f.via]), [['lib', taskCopy, { name: 'lib', use: 'feature' }]]);
    const link = { kind: 'cargo-path', name: 'lib', spec: '../lib', folder: w.copy, where: path.join(w.copy, 'Cargo.toml') };
    const dep = { name: 'lib', path: w.lib, copy: taskCopy };
    assert.match(lineFor(link, dep, { work: w.copy, pointed: ready.paths.fixes }), /Branch Space already points it at your copy .* Don't change that line\./);
    assert.match(lineFor(link, dep, { work: w.copy }), /point that path at your copy .* for a moment/, 'without it, as before');
  } finally {
    w.cleanup();
  }
});

test('the card before running lists the redirected paths: to the folder, or to the picked branch of the project it is in', async () => {
  const w = await world({
    'pyproject.toml': '[project]\nname = "app"\n[tool.uv.sources]\nlib = { path = "../lib" }\nutil = { path = "../../shared/util" }\n',
  }, { env: { kind: 'uv' } });
  try {
    fs.mkdirSync(path.join(w.shared, 'util'), { recursive: true });
    const rd = w.runDeps();
    const plain = rd.pathsView(w.copy, []);
    assert.deepEqual(plain.map((p) => [p.text, p.to]), [
      ['pyproject.toml takes lib from ../lib', w.lib],
      ['pyproject.toml takes util from ../../shared/util', path.join(w.shared, 'util')],
    ]);
    const picked = rd.pathsView(w.copy, [{ path: w.lib, name: 'lib', use: 'feature/x' }]);
    assert.equal(picked[0].to, "lib's branch feature/x");
    assert.equal(picked[1].to, path.join(w.shared, 'util'));
    assert.deepEqual(rd.pathsView(w.app, []), [], 'nothing for the project folder itself');
  } finally {
    w.cleanup();
  }
});
