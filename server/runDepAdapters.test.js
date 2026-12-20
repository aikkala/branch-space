// Run with: npm test
// A command runs against a chosen branch of another open project for Node, Go and Cargo too, not just Python (see
// runDepAdapters.js and runDeps.js): found from the folder the command runs in, pointed at a copy of that branch for
// that one command only (nothing in the project, its folder or the other project changes, and two commands with other
// choices never meet), recorded, and described for the card and for Claude. The end-to-end tests run the real
// `node`, `go` and `cargo` and skip themselves when the tool isn't installed.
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
import { Jobs } from './jobs.js';
import { RunDeps, runDepsPrompt, usedWords } from './runDeps.js';
import { jobsNote } from './chatJobs.js';
import { withVars } from './projectVars.js';
import { cargoProbe, entryFiles, lockWithout, mergeDepEnv, ownResolverIn, parseReplace, pruneSetups, rewriteGoDirectives, withDepEnv } from './runDepAdapters.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });
const has = (bin, args = ['--version']) => {
  try {
    execFileSync(bin, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const hasGo = has('go', ['version']);
const hasCargo = has('cargo');

/** A git repository in `folder` with one commit per branch (`byBranch`: { main: { file: text }, 'feature/x': {…} }). */
async function gitRepo(folder, byBranch, ignore = []) {
  fs.mkdirSync(folder, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: folder });
  if (ignore.length) fs.writeFileSync(path.join(folder, '.gitignore'), `${ignore.join('\n')}\n`);
  for (const [branch, files] of Object.entries(byBranch)) {
    if (branch !== 'main') await git(['switch', '-q', '-c', branch, 'main'], { cwd: folder });
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.writeFileSync(path.join(folder, rel), text);
    }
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

const onBranch = async (cwd) => (await git(['symbolic-ref', '--short', 'HEAD'], { cwd })).stdout.trim();
const status = async (cwd) => (await git(['status', '--porcelain', '--ignored'], { cwd })).stdout;

/** Run `bin args` in `cwd` with the environment `env` on top of this one; resolves with what it printed. */
function run(bin, args, { cwd, env = {} }) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, env: { ...process.env, ...env }, timeout: 300000 }, (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve(stdout.trim())));
  });
}

/** A temporary folder with the other project (`lib`), this project (`app`), Branch Space's data folder, and RunDeps for them. */
function place(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${prefix}-`));
  const lib = path.join(dir, 'lib');
  const app = path.join(dir, 'app');
  const data = path.join(dir, 'data');
  const runDeps = (opts = {}) => new RunDeps(data, { candidates: () => [{ path: lib, name: 'lib', linked: true }], projectEnv: () => null, projectPath: app, ...opts });
  return { dir, lib, app, data, runDeps, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// --- Node ----------------------------------------------------------------------------------------------------

const libFiles = (who) => ({
  'package.json': JSON.stringify({ name: 'lib', version: '1.0.0', main: 'index.js', exports: { '.': { import: './index.mjs', require: './index.js' } } }),
  'index.js': `module.exports = { who: '${who}', helper: require('helper') };\n`,
  'index.mjs': `import helper from 'helper';\nexport const who = '${who}';\nexport { helper };\n`,
});

/** The library `lib` (branches main, feature/x, feature/y) used by `app` through node_modules/lib → ../lib and file:../lib. */
async function nodeWorld({ link = true } = {}) {
  const w = place('node-deps');
  await gitRepo(w.lib, { main: libFiles('main'), 'feature/x': libFiles('feature-x'), 'feature/y': libFiles('feature-y') }, ['node_modules', 'dist']);
  // (The library's own dependency, installed in its own folder only.)
  fs.mkdirSync(path.join(w.lib, 'node_modules', 'helper'), { recursive: true });
  fs.writeFileSync(path.join(w.lib, 'node_modules', 'helper', 'package.json'), JSON.stringify({ name: 'helper', main: 'i.js' }));
  fs.writeFileSync(path.join(w.lib, 'node_modules', 'helper', 'i.js'), "module.exports = 'helper from lib';\n");
  await gitRepo(w.app, {
    main: {
      'package.json': JSON.stringify({ name: 'app', dependencies: { lib: 'file:../lib' }, scripts: { test: 'jest --ci', build: 'vite build', start: 'node main.js' } }),
      'main.js': "console.log('cjs', require('lib').who, require('lib').helper);\n",
      'main.mjs': "import { who, helper } from 'lib';\nconsole.log('esm', who, helper);\n",
    },
  }, ['node_modules']);
  if (link) {
    fs.mkdirSync(path.join(w.app, 'node_modules'));
    fs.symlinkSync(path.join('..', '..', 'lib'), path.join(w.app, 'node_modules', 'lib'));
  }
  return w;
}

test('Node: a package linked into node_modules or taken from file: in package.json counts, found in the folder the command runs in', async () => {
  const w = await nodeWorld();
  try {
    const rd = w.runDeps();
    const [d] = rd.list('main', null, { folder: w.app });
    assert.deepEqual([d.name, d.eco], ['lib', ['node']]);
    assert.match(d.how, /^Node: node_modules\/lib is a link to its folder/);
    fs.rmSync(path.join(w.app, 'node_modules'), { recursive: true });
    assert.match(rd.list('main', null, { folder: w.app })[0].how, /package\.json takes lib from file:\.\.\/lib/, 'found from package.json alone too');
    // A branch's copy of the app elsewhere: `file:../lib` is read from the project's own folder.
    const copy = path.join(w.dir, 'elsewhere');
    await git(['worktree', 'add', '-q', '--detach', copy, 'main'], { cwd: w.app });
    assert.deepEqual(rd.list('main', null, { folder: copy }).map((x) => x.eco), [['node']]);
    fs.writeFileSync(path.join(w.app, 'package.json'), '{"name":"app"}');
    assert.deepEqual(rd.list('main', null, { folder: w.app }), [], 'nothing points at it: no line');
  } finally {
    w.cleanup();
  }
});

test('Node: a chosen branch loads from its copy through a preload in NODE_OPTIONS, for require and import, changing nothing in the project, its folder or the library', async () => {
  const w = await nodeWorld();
  try {
    const rd = w.runDeps();
    rd.set('main', w.lib, 'feature/x');
    const before = { app: snapshot(w.app), lib: snapshot(w.lib) };
    const ready = await rd.prepare('main', null, { folder: w.app, command: 'node main.js' });
    assert.deepEqual(ready.roots, [], 'nothing on PYTHONPATH');
    assert.match(ready.env.add.NODE_OPTIONS, /^--require \S+dep-setups\/node\/\w+\/preload\.cjs$/);
    assert.equal(ready.warning, null);
    const [u] = ready.used;
    assert.deepEqual([u.name, u.use, u.eco], ['lib', 'feature/x', ['node']]);
    assert.match(u.sha, /^[0-9a-f]{40}$/);
    assert.ok(u.copy.includes(`${path.sep}dep-copies${path.sep}`), 'run from the shared copy of that commit');
    assert.ok(u.setups.every((s) => s.startsWith(path.join(w.data, 'dep-setups'))), 'its setup is in Branch Space\'s data folder');

    const env = withDepEnv({}, ready.env);
    assert.equal(await run('node', ['main.js'], { cwd: w.app, env }), 'cjs feature-x helper from lib', 'require() loads the branch; its own dependency comes from the library\'s folder');
    assert.equal(await run('node', ['main.mjs'], { cwd: w.app, env }), 'esm feature-x helper from lib', 'and so does import');
    assert.equal(await run('node', ['-e', "require('child_process').execFileSync(process.execPath, ['main.js'], { stdio: 'inherit' })"], { cwd: w.app, env }), 'cjs feature-x helper from lib', 'Node processes it starts too');
    assert.equal(await run('node', ['main.js'], { cwd: w.app }), 'cjs main helper from lib', 'without it: the library\'s own folder');

    assert.deepEqual(snapshot(w.app), before.app, 'nothing in the project folder changed (node_modules still links to the library)');
    assert.deepEqual(snapshot(w.lib), before.lib, 'nor in the library\'s own folder');
    assert.equal(await onBranch(w.lib), 'main');
  } finally {
    w.cleanup();
  }
});

test('Node: two commands in the same folder with other branches chosen run at the same time without meeting', async () => {
  const w = await nodeWorld();
  try {
    const rd = w.runDeps();
    const x = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const y = await rd.prepare('main', { [w.lib]: 'feature/y' }, { folder: w.app });
    assert.notEqual(x.env.add.NODE_OPTIONS, y.env.add.NODE_OPTIONS);
    assert.notEqual(x.used[0].copy, y.used[0].copy);
    const [a, b] = await Promise.all([run('node', ['main.js'], { cwd: w.app, env: withDepEnv({}, x.env) }), run('node', ['main.mjs'], { cwd: w.app, env: withDepEnv({}, y.env) })]);
    assert.equal(a, 'cjs feature-x helper from lib');
    assert.equal(b, 'esm feature-y helper from lib');
    // The person's own NODE_OPTIONS stay, first.
    const mine = withDepEnv(withVars({}, [{ name: 'NODE_OPTIONS', value: '--max-old-space-size=2048' }], { base: {} }), x.env, {});
    assert.match(mine.NODE_OPTIONS, /^--max-old-space-size=2048 --require /);
  } finally {
    w.cleanup();
  }
});

test('Node: the card warns when the command\'s tool resolves packages itself, and when the package needs a build step', async () => {
  const w = await nodeWorld();
  try {
    assert.equal(ownResolverIn('npx vite build', w.app), 'Vite');
    assert.equal(ownResolverIn('npm test', w.app), 'Jest', 'read from the package.json script it runs');
    assert.equal(ownResolverIn('npm run build -- --watch', w.app), 'Vite');
    assert.equal(ownResolverIn('node_modules/.bin/webpack', w.app), 'webpack');
    assert.equal(ownResolverIn('npm start', w.app), null, 'a script that runs node uses the copy');
    assert.equal(ownResolverIn('node main.js && echo next', w.app), null);
    const rd = w.runDeps();
    rd.set('main', w.lib, 'feature/x');
    const [bundled] = await rd.view('main', null, { folder: w.app, command: 'npm test' });
    assert.match(bundled.warning, /Jest resolves packages itself, so this command may still load lib from node_modules/);
    assert.equal((await rd.view('main', null, { folder: w.app, command: 'node main.js' }))[0].warning, null);

    // A branch whose package.json loads dist/, which git doesn't keep.
    await git(['switch', '-q', '-c', 'feature/built', 'main'], { cwd: w.lib });
    fs.writeFileSync(path.join(w.lib, 'package.json'), JSON.stringify({ name: 'lib', main: 'dist/index.js' }));
    await git(['add', '-A'], { cwd: w.lib });
    await commit(w.lib, 'built');
    await git(['switch', '-q', 'main'], { cwd: w.lib });
    assert.deepEqual(entryFiles({ main: 'dist/index.js', exports: { '.': { types: './x.d.ts', import: './dist/i.mjs' }, './*': './dist/*.js' }, bin: { t: './bin/t.js' } }), ['dist/index.js', 'dist/i.mjs', 'bin/t.js']);
    const [unbuilt] = await rd.view('main', { [w.lib]: 'feature/built' }, { folder: w.app, command: 'node main.js' });
    assert.match(unbuilt.warning, /needs a build step: its package\.json loads `dist\/index\.js`, which git doesn't keep\. The copy has no build/);
    const ready = await rd.prepare('main', { [w.lib]: 'feature/built' }, { folder: w.app });
    assert.match(ready.warning, /The copy has no build, so loading it fails until it is built there \(`npm run build` in `[^`]+dep-copies/);
    // Built in the library's own folder and brought along (see bringAlong.js): said so, honestly.
    fs.mkdirSync(path.join(w.lib, 'dist'));
    fs.writeFileSync(path.join(w.lib, 'dist', 'index.js'), "module.exports = { who: 'built' };\n");
    const along = w.runDeps({ bringAlongFor: async () => [{ path: 'dist', mode: 'share' }] });
    const [brought] = await along.view('main', { [w.lib]: 'feature/built' }, { folder: w.app });
    assert.match(brought.warning, /The copy has the build brought along from lib's own folder \(made from what that folder has open\)/);
  } finally {
    w.cleanup();
  }
});

test('Node: with Yarn Plug\'n\'Play only its own folder is offered, and a chosen branch is refused rather than pretended', async () => {
  const w = await nodeWorld();
  try {
    fs.writeFileSync(path.join(w.app, '.pnp.cjs'), '');
    const rd = w.runDeps();
    const [own] = await rd.view('main', null, { folder: w.app });
    assert.match(own.fixed, /Plug'n'Play/);
    assert.equal(own.warning, null, 'its own folder as it is runs as usual');
    const [chosen] = await rd.view('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    assert.equal(chosen.blocked, true);
    assert.match(chosen.warning, /can't point Node at lib's branch feature\/x here/);
    await assert.rejects(rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app }), /Pick its own folder as it is for it/);
  } finally {
    w.cleanup();
  }
});

// --- Go ------------------------------------------------------------------------------------------------------

const goLib = (who) => ({ 'go.mod': 'module example.com/lib\n\ngo 1.21\n', 'lib.go': `package lib\n\nfunc Who() string { return "${who}" }\n` });
const goMain = 'package main\n\nimport (\n\t"fmt"\n\n\t"example.com/lib"\n\t"example.com/other"\n)\n\nfunc main() { fmt.Println(lib.Who(), other.N()) }\n';

/** The Go module `lib` (branches main, feature/x, feature/y) used by `app` through a go.mod replace (next to another one). */
async function goWorld() {
  const w = place('go-deps');
  await gitRepo(w.lib, { main: goLib('main'), 'feature/x': goLib('feature-x'), 'feature/y': goLib('feature-y') });
  const other = path.join(w.dir, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'go.mod'), 'module example.com/other\n\ngo 1.21\n');
  fs.writeFileSync(path.join(other, 'o.go'), 'package other\n\nfunc N() int { return 7 }\n');
  await gitRepo(w.app, {
    main: {
      'go.mod': 'module example.com/app\n\ngo 1.21\n\nrequire (\n\texample.com/lib v0.0.0\n\texample.com/other v0.0.0\n)\n\nreplace example.com/lib => ../lib\n\nreplace (\n\texample.com/other => ../other // kept as it is\n)\n',
      'go.sum': '',
      'main.go': goMain,
    },
  });
  return { ...w, other };
}

const goEnv = (dir) => ({ GOFLAGS: '', GOWORK: '', GOTOOLCHAIN: 'local', GOPROXY: 'off', GOCACHE: path.join(dir, 'gocache'), GOPATH: path.join(dir, 'gopath') });

test('Go: a go.mod replace or a go.work use line pointing at the other project counts', async () => {
  const w = await goWorld();
  try {
    const rd = w.runDeps();
    const [d] = rd.list('main', null, { folder: w.app });
    assert.deepEqual([d.name, d.eco], ['lib', ['go']]);
    assert.equal(d.how, 'Go: go.mod replaces example.com/lib with ../lib');
    // A workspace instead: go.work uses the library's folder.
    fs.writeFileSync(path.join(w.app, 'go.mod'), 'module example.com/app\n\ngo 1.21\n');
    fs.writeFileSync(path.join(w.app, 'go.work'), 'go 1.21\n\nuse (\n\t.\n\t../lib\n)\n');
    const [ws] = rd.list('main', null, { folder: w.app });
    assert.equal(ws.how, 'Go: go.work uses ../lib');
  } finally {
    w.cleanup();
  }
});

test('Go: a chosen branch is built from its copy through a private go.mod (GOFLAGS=-modfile), go.mod and go.sum untouched', async () => {
  const w = await goWorld();
  try {
    const rd = w.runDeps({ baseEnv: { ...process.env, ...goEnv(w.dir) } });
    const before = snapshot(w.app);
    const ready = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const m = /^-modfile=(\S+\/go\.mod)$/.exec(ready.env.add.GOFLAGS);
    assert.ok(m, ready.env.add.GOFLAGS);
    const text = fs.readFileSync(m[1], 'utf8');
    assert.match(text, new RegExp(`replace example\\.com/lib => ${ready.used[0].copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`), 'the replace points at the copy');
    assert.match(text, /\texample\.com\/other => \.\.\/other \/\/ kept as it is/, 'the other replace is left as it is (relative to the module, as Go reads it)');
    assert.ok(fs.existsSync(path.join(path.dirname(m[1]), 'go.sum')), 'with go.sum next to it');
    assert.deepEqual(ready.used[0].eco, ['go']);
    assert.deepEqual(snapshot(w.app), before, 'go.mod, go.sum and the rest unchanged');
    // The person's own GOFLAGS stay.
    assert.equal(withDepEnv({ GOFLAGS: '-mod=mod' }, ready.env).GOFLAGS, `-mod=mod ${ready.env.add.GOFLAGS}`);
    // Another choice, another private go.mod.
    const y = await rd.prepare('main', { [w.lib]: 'feature/y' }, { folder: w.app });
    assert.notEqual(y.env.add.GOFLAGS, ready.env.add.GOFLAGS);
  } finally {
    w.cleanup();
  }
});

test('Go: in a workspace a private go.work (GOWORK) uses the copy; vendoring or a -modfile of the person\'s own leave only its own folder', async () => {
  const w = await goWorld();
  try {
    fs.writeFileSync(path.join(w.app, 'go.work'), 'go 1.21\n\nuse (\n\t.\n\t../lib\n\t../other\n)\n');
    const rd = w.runDeps({ baseEnv: { ...process.env, ...goEnv(w.dir) } });
    const ready = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const file = ready.env.set.GOWORK;
    assert.match(file, /dep-setups\/go\/\w+\/go\.work$/);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(`\t${ready.used[0].copy}\n`), 'the library\'s use line points at the copy');
    assert.ok(text.includes(`\t${w.app}\n`) && text.includes(`\t${w.other}\n`), 'the others as absolute paths');
    assert.ok(!text.includes('../lib'));
    fs.rmSync(path.join(w.app, 'go.work'));

    fs.mkdirSync(path.join(w.app, 'vendor'));
    fs.writeFileSync(path.join(w.app, 'vendor', 'modules.txt'), '');
    assert.match((await rd.view('main', null, { folder: w.app }))[0].fixed, /keeps its dependencies in vendor\//);
    fs.rmSync(path.join(w.app, 'vendor'), { recursive: true });
    const own = w.runDeps({ baseEnv: { ...process.env, ...goEnv(w.dir), GOFLAGS: '-modfile=mine.mod' } });
    assert.match((await own.view('main', null, { folder: w.app }))[0].fixed, /GOFLAGS already sets -modfile/);
    await assert.rejects(own.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app }), /can't point Go at lib's branch feature\/x here/);
  } finally {
    w.cleanup();
  }
});

test('Go: reading and rewriting replace and use lines', () => {
  assert.deepEqual(parseReplace('example.com/b v1.2.3 => ../b'), { module: 'example.com/b', version: 'v1.2.3', target: '../b', targetVersion: null });
  assert.deepEqual(parseReplace('example.com/b => example.com/c v1.0.0'), { module: 'example.com/b', version: null, target: 'example.com/c', targetVersion: 'v1.0.0' });
  const text = 'module a\n\nreplace x => ../x\nreplace (\n\ty => ../y\n\tz v1 => z2 v2\n)\nuse ./q\n';
  assert.equal(rewriteGoDirectives(text, 'replace', (b) => (b.startsWith('y') ? 'y => /copy' : null)), 'module a\n\nreplace x => ../x\nreplace (\n\ty => /copy\n\tz v1 => z2 v2\n)\nuse ./q\n');
  assert.equal(rewriteGoDirectives(text, 'use', () => '/abs/q'), text.replace('use ./q', 'use /abs/q'));
});

test('Go end to end: `go run` builds the chosen branch, two choices at once, nothing in the module changed', { skip: !hasGo && 'go is not installed' }, async () => {
  const w = await goWorld();
  try {
    const base = goEnv(w.dir);
    const rd = w.runDeps({ baseEnv: { ...process.env, ...base } });
    assert.equal(await run('go', ['run', '.'], { cwd: w.app, env: base }), 'main 7', 'as it is: the library\'s own folder');
    const x = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const y = await rd.prepare('main', { [w.lib]: 'feature/y' }, { folder: w.app });
    const [a, b] = await Promise.all([run('go', ['run', '.'], { cwd: w.app, env: withDepEnv(base, x.env) }), run('go', ['run', '.'], { cwd: w.app, env: withDepEnv(base, y.env) })]);
    assert.equal(a, 'feature-x 7');
    assert.equal(b, 'feature-y 7');
    assert.equal(await status(w.app), '', 'go.mod and go.sum unchanged, nothing new in the module');
    // In a workspace too.
    fs.writeFileSync(path.join(w.dir, 'go.work'), `go 1.21\n\nuse (\n\t./app\n\t./lib\n\t./other\n)\n`);
    const ws = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    assert.ok(ws.env.set.GOWORK);
    assert.equal(await run('go', ['run', '.'], { cwd: w.app, env: withDepEnv(base, ws.env) }), 'feature-x 7');
  } finally {
    w.cleanup();
  }
});

// --- Cargo ---------------------------------------------------------------------------------------------------

const crate = (who, version = '0.1.0') => ({ 'Cargo.toml': `[package]\nname = "lib"\nversion = "${version}"\nedition = "2021"\n`, 'src/lib.rs': `pub fn who() -> &'static str { "${who}" }\n` });
const LOCK = '# This file is automatically @generated by Cargo.\n# It is not intended for manual editing.\nversion = 4\n\n[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "lib",\n]\n\n[[package]]\nname = "lib"\nversion = "0.1.0"\n';

/** The crate `lib` (branches main, feature/x with a new version, feature/y) used by `app` through a path dependency. */
async function cargoWorld() {
  const w = place('cargo-deps');
  await gitRepo(w.lib, { main: crate('main'), 'feature/x': crate('feature-x', '0.2.0'), 'feature/y': crate('feature-y') }, ['target']);
  await gitRepo(w.app, {
    main: {
      'Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nlib = { path = "../lib" }\n',
      'Cargo.lock': LOCK,
      'src/main.rs': 'fn main() { println!("{}", lib::who()); }\n',
    },
  }, ['target']);
  // The person's cargo home: their config, the registry (shared through a link).
  const home = path.join(w.dir, 'cargo-home');
  fs.mkdirSync(path.join(home, 'registry'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config.toml'), '[net]\nretry = 3\n');
  return { ...w, home };
}

test('Cargo: a path dependency on the other project counts', async () => {
  const w = await cargoWorld();
  try {
    const [d] = w.runDeps().list('main', null, { folder: w.app });
    assert.deepEqual([d.name, d.eco, d.how], ['lib', ['cargo'], 'Cargo: Cargo.toml takes lib from path = "../lib"']);
  } finally {
    w.cleanup();
  }
});

test('Cargo: a chosen branch is built from its copy through a private cargo home, lock file and build folder; Cargo.toml, Cargo.lock and the person\'s cargo home untouched', async () => {
  const w = await cargoWorld();
  try {
    const rd = w.runDeps({ baseEnv: { ...process.env, CARGO_HOME: w.home }, cargoSupport: async () => null });
    const before = { app: snapshot(w.app), home: snapshot(w.home) };
    const ready = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const { CARGO_HOME, CARGO_RESOLVER_LOCKFILE_PATH, CARGO_TARGET_DIR } = ready.env.set;
    for (const p of [CARGO_HOME, CARGO_RESOLVER_LOCKFILE_PATH, CARGO_TARGET_DIR]) assert.ok(p.startsWith(path.join(w.data, 'dep-setups', 'cargo')), p);
    const config = fs.readFileSync(path.join(CARGO_HOME, 'config.toml'), 'utf8');
    assert.match(config, /^\[net\]\nretry = 3\n/, 'the person\'s own config first');
    assert.ok(config.includes(`[patch.${JSON.stringify(pathToFileURL(path.join(w.dir, 'lib')).href)}]\n"lib" = { path = ${JSON.stringify(ready.used[0].copy)} }`), config);
    assert.equal(fs.readlinkSync(path.join(CARGO_HOME, 'registry')), path.join(w.home, 'registry'), 'the registry is the person\'s, linked');
    const lock = fs.readFileSync(CARGO_RESOLVER_LOCKFILE_PATH, 'utf8');
    assert.match(lock, /name = "app"/);
    assert.doesNotMatch(lock, /name = "lib"/, 'the patched crate is resolved afresh (its branch has another version)');
    assert.deepEqual(ready.used[0].eco, ['cargo']);
    assert.deepEqual(snapshot(w.app), before.app, 'Cargo.toml, Cargo.lock and the rest unchanged');
    assert.deepEqual(snapshot(w.home), before.home, 'the person\'s cargo home unchanged');
    // Another choice: another home, lock and build folder, so they never meet; the same choice again: the same build folder.
    const y = await rd.prepare('main', { [w.lib]: 'feature/y' }, { folder: w.app });
    assert.notEqual(y.env.set.CARGO_TARGET_DIR, CARGO_TARGET_DIR);
    assert.notEqual(y.env.set.CARGO_HOME, CARGO_HOME);
    assert.equal((await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app })).env.set.CARGO_TARGET_DIR, CARGO_TARGET_DIR);
    // A command that uses ./target is warned: the build is elsewhere.
    const [card] = await rd.view('main', { [w.lib]: 'feature/x' }, { folder: w.app, command: 'cargo build && ./target/debug/app' });
    assert.match(card.warning, /uses \.\/target, but with lib's branch feature\/x Cargo builds into a folder of Branch Space's own/);
    assert.equal(lockWithout(LOCK, ['lib']).includes('name = "lib"'), false);
    assert.equal(lockWithout(`${LOCK}\n[[package]]\nname = "lib"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`, ['lib']).includes('source = "registry'), true, 'a crate of that name from a registry stays');
  } finally {
    w.cleanup();
  }
});

test('Cargo: when this Cargo can\'t keep its lock file elsewhere, only its own folder is offered, and a chosen branch is refused', async () => {
  const w = await cargoWorld();
  try {
    const rd = w.runDeps({ cargoSupport: async () => 'This Cargo can\'t keep its lock file outside the project.' });
    const [own] = await rd.view('main', null, { folder: w.app });
    assert.match(own.fixed, /can't keep its lock file/);
    await assert.rejects(rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app }), /can't point Cargo at lib's branch feature\/x here/);
    assert.deepEqual((await rd.prepare('main', null, { folder: w.app })).used.map((u) => [u.use, u.on]), [[null, 'main']], 'its own folder as it is still runs and is recorded');
    assert.match(await cargoProbe({ PATH: path.join(w.dir, 'nowhere') }, path.join(w.dir, 'probe')), /Cargo isn't on this project's PATH/);
  } finally {
    w.cleanup();
  }
});

test('Cargo end to end: `cargo run` builds the chosen branch, two choices at once, Cargo.lock and ./target untouched', { skip: !hasCargo && 'cargo is not installed' }, async () => {
  const w = await cargoWorld();
  try {
    // (The real cargo home and Cargo itself: it is asked whether it can keep its lock file elsewhere.)
    const rd = w.runDeps();
    const own = await run('cargo', ['run', '-q', '--offline', '--locked'], { cwd: w.app, env: { CARGO_TARGET_DIR: path.join(w.dir, 'own-target') } });
    assert.equal(own, 'main');
    const x = await rd.prepare('main', { [w.lib]: 'feature/x' }, { folder: w.app });
    const y = await rd.prepare('main', { [w.lib]: 'feature/y' }, { folder: w.app });
    const [a, b] = await Promise.all([run('cargo', ['run', '-q', '--offline'], { cwd: w.app, env: withDepEnv({}, x.env) }), run('cargo', ['run', '-q', '--offline'], { cwd: w.app, env: withDepEnv({}, y.env) })]);
    assert.equal(a, 'feature-x', 'the branch with a new version, through the private lock file');
    assert.equal(b, 'feature-y');
    assert.equal(fs.readFileSync(path.join(w.app, 'Cargo.lock'), 'utf8'), LOCK, 'Cargo.lock unchanged');
    assert.ok(!fs.existsSync(path.join(w.app, 'target')), 'nothing built into ./target');
    assert.equal(await status(w.app), '');
  } finally {
    w.cleanup();
  }
});

// --- Shared --------------------------------------------------------------------------------------------------

test('a setup nothing used for days is removed, never one a command still runs with', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-setups-'));
  try {
    const mk = (eco, name, at) => {
      fs.mkdirSync(path.join(root, eco, name), { recursive: true });
      fs.writeFileSync(path.join(root, eco, name, '.branch-space-used'), String(at));
      return path.join(root, eco, name);
    };
    const now = Date.now();
    const old = mk('node', 'old', now - 10 * 24 * 3600 * 1000);
    const busy = mk('cargo', 'busy', now - 10 * 24 * 3600 * 1000);
    const fresh = mk('go', 'fresh', now);
    fs.writeFileSync(path.join(root, 'node', 'hooks.cjs'), '');
    pruneSetups(root, { busy: [busy], now });
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(busy), true);
    assert.equal(fs.existsSync(fresh), true);
    assert.equal(fs.existsSync(path.join(root, 'node', 'hooks.cjs')), true, 'the shared preload stays');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Claude is told how each ecosystem uses the copy, and the card\'s words name it', () => {
  const node = { path: '/p/lib', name: 'lib', use: 'feature/x', sha: 'abcdef1234', copy: '/d/copy', eco: ['node'], via: { node: { names: ['lib'] } } };
  const go = { path: '/p/mod', name: 'mod', use: 'feature/y', sha: '1234567890', copy: '/d/go', eco: ['go'], via: { go: { modfile: '/d/s/go.mod' } } };
  const cargo = { path: '/p/c', name: 'c', use: 'main', sha: 'fedcba9876', copy: '/d/c', eco: ['cargo'], via: { cargo: { target: '/d/t', crates: ['c'] } } };
  const lines = runDepsPrompt([node, go, cargo, { path: '/p/py', name: 'py', use: null, on: 'main', eco: ['python'] }]).join('\n');
  assert.match(lines, /straight from their own folders \(through its Python environment, node_modules or package\.json, go\.mod or go\.work, or Cargo\.toml\)/);
  assert.match(lines, /- lib: the person chose its branch `feature\/x` \(commit abcdef1\) for this work\. A copy of it at `\/d\/copy` is what Node loads for `lib`: NODE_OPTIONS loads a small preload/);
  assert.match(lines, /Vite, webpack, esbuild, Jest, tsc, Bun\) still load it from node_modules/);
  assert.match(lines, /GOFLAGS has -modfile=`\/d\/s\/go\.mod`.*run that one command with `GOFLAGS=` \(empty\)/);
  assert.match(lines, /CARGO_HOME points at a private Cargo home.*Builds go to CARGO_TARGET_DIR \(`\/d\/t`\), not \.\/target/);
  assert.match(lines, /- py: loaded from its own folder as it is \(on its branch `main`\)/);
  // Python alone: the same words as always.
  assert.match(runDepsPrompt([{ name: 'py', use: 'x', copy: '/c' }])[1], /^Other projects are installed in this project's Python environment straight from their own folders/);
  assert.equal(usedWords(node), 'lib (Node) on its branch `feature/x` at commit abcdef1');
  assert.equal(usedWords({ ...node, eco: ['python'] }), 'lib on its branch `feature/x` at commit abcdef1');
  assert.deepEqual(mergeDepEnv({ add: { NODE_OPTIONS: '--require a' } }, { set: { GOWORK: '/w' }, add: { NODE_OPTIONS: '--require b' } }), { set: { GOWORK: '/w' }, add: { NODE_OPTIONS: '--require a --require b' } });
});

// --- Through a chat and Claude's work ------------------------------------------------------------------------

/** A stand-in for the claude CLI that proposes `reply`'s command and logs the environment it was started with. */
function fakeClaude(dir, reply) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(path.join(dir, 'reply.txt'), reply);
  fs.writeFileSync(
    fake,
    `#!/bin/sh
p=$(cat)
{ echo "=== run"; echo "NODE_OPTIONS=$NODE_OPTIONS"; echo "prompt: $p"; echo "args: $*"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply.txt")
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const lastRun = (view) => view.messages.filter((m) => m.role === 'run').at(-1);
function until(chats, branch, check, ms = 20000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

test('a Node command\'s card names the ecosystem, the person picks a branch there, and the run uses and records it', async () => {
  const w = await nodeWorld();
  try {
    const rd = w.runDeps();
    const chats = new Chats(new Repo(w.app), path.join(w.dir, 'chatdata'), { bin: fakeClaude(w.dir, '```run\nnode main.js\n```'), runFolder: () => w.app, runDeps: rd });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const card = lastRun(view);
    assert.deepEqual(card.deps.map((d) => [d.name, d.eco, d.use, d.on]), [['lib', ['node'], null, 'main']]);
    assert.match(card.deps[0].how, /node_modules\/lib is a link/);
    view = await chats.chooseRunDep('main', card.id, { depPath: w.lib, use: 'feature/x' });
    await chats.approveRun('main', card.id);
    view = await until(chats, 'main', (v) => ['done', 'failed'].includes(lastRun(v).status));
    const ran = lastRun(view);
    assert.equal(ran.status, 'done', ran.output);
    assert.match(ran.output, /cjs feature-x helper from lib/);
    assert.deepEqual(ran.deps.map((d) => [d.name, d.use, d.eco]), [['lib', 'feature/x', ['node']]]);
    const job = chats.jobs.get(ran.jobId);
    assert.ok(job.deps[0].setups?.length, 'its setup is kept on the job while it runs (never cleaned up under it)');
    assert.match(jobsNote([{ ...job, text: ran.output }]), /it ran with lib \(Node\) on its branch `feature\/x` at commit/);
    assert.equal(await status(w.app), '!! node_modules/\n', 'the project folder is as it was');
  } finally {
    w.cleanup();
  }
});

test('Claude building a task in a Node project gets the preload for the branch chosen, and is told how it works', async () => {
  const w = await nodeWorld();
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(w.dir, 'All done');
  try {
    const jobs = new Jobs(new Repo(w.app), path.join(w.dir, 'jobdata'));
    const rd = w.runDeps();
    jobs.runDeps = rd;
    rd.set('main', w.lib, 'feature/x');
    const ended = new Promise((resolve) => {
      const on = (job) => {
        if (job.branch === 'feature/ui' && job.status !== 'running') {
          jobs.off('job', on);
          resolve(job);
        }
      };
      jobs.on('job', on);
    });
    await jobs.start({ branch: 'feature/ui', base: 'main', prompt: 'Polish the UI' });
    const job = await ended;
    assert.deepEqual(job.runDeps.map((d) => [d.name, d.use, d.eco]), [['lib', 'feature/x', ['node']]], 'found from file:../lib in its own copy of the project');
    const log = fs.readFileSync(path.join(w.dir, 'runs.log'), 'utf8');
    assert.match(log, /NODE_OPTIONS=--require \S+dep-setups\/node\/\w+\/preload\.cjs/, 'Claude\'s own commands get the preload');
    assert.match(log, /is what Node loads for `lib`: NODE_OPTIONS loads a small preload/, 'and Claude is told');
    assert.equal(await onBranch(w.lib), 'main');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    w.cleanup();
  }
});
