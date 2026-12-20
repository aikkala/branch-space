// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { LinkSuggestions, findInstalled, pickSuggestions, suggestionText, whyWords } from './linkSuggest.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A venv inside `folder` whose site-packages has an editable install (.pth line) of `target`. */
function venvWithEditable(folder, target, name = 'lib') {
  const site = path.join(folder, '.venv', 'lib', 'python3.11', 'site-packages');
  fs.mkdirSync(site, { recursive: true });
  fs.writeFileSync(path.join(folder, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
  fs.writeFileSync(path.join(site, `__editable__.${name}-0.1.pth`), `${target}\n`);
}

async function repoWithCommit(dir, message) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), message);
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
}

test('the reason is said in plain words for each way of installing', () => {
  assert.equal(whyWords({ kind: 'python-editable' }), "it's installed here from its folder");
  assert.equal(whyWords({ kind: 'node-file' }), 'package.json installs it from its folder');
  assert.equal(whyWords({ kind: 'node-link' }), "it's linked in here from its folder");
  assert.equal(whyWords({ kind: 'python-path', file: 'pixi.toml' }), 'pixi.toml installs it from its folder');
  assert.equal(whyWords({ kind: 'python-path', where: '/a/pyproject.toml' }), 'pyproject.toml installs it from its folder');
  assert.equal(whyWords({ kind: 'cargo-path' }), 'Cargo.toml uses it from its folder');
  assert.equal(whyWords({ kind: 'go-replace' }), 'go.mod points at its folder');
  assert.equal(whyWords({ kind: 'something-new' }), 'it points at its folder');
  assert.equal(
    suggestionText({ name: 'bike-fit', why: "it's installed here from its folder" }),
    "This project seems to use bike-fit (it's installed here from its folder). Add it to the projects it uses?",
  );
  assert.equal(suggestionText({ name: 'lib', why: 'x' }, 'app'), 'app seems to use lib (x). Add it to the projects it uses?');
});

test('suggestions: only projects on the list, not linked, not turned down, one each with the best reason', () => {
  const candidates = [
    { path: '/w/bike-fit', name: 'bike-fit', exists: true },
    { path: '/w/sam-video', name: 'sam-video', exists: true },
    { path: '/w/linked-one', name: 'linked-one', exists: true },
    { path: '/w/said-no', name: 'said-no', exists: true },
    { path: '/w/gone', name: 'gone', exists: false },
    { path: '/w/app', name: 'app', exists: true },
  ];
  const found = [
    { dep: '/w/bike-fit', kind: 'node-link', where: '/w/app/node_modules/bike-fit' },
    { dep: '/w/bike-fit', kind: 'python-editable', where: '/w/app/.venv/x.pth',
      text: "This project seems to use bike-fit (it's installed here from its folder). Add it to the projects it uses?" },
    { dep: '/w/linked-one', kind: 'python-editable' },
    { dep: '/w/said-no', kind: 'node-file' },
    { dep: '/w/gone', kind: 'python-editable' },
    { dep: '/w/app', kind: 'python-editable' },
    { dep: '/w/not-on-the-list', kind: 'python-editable' },
  ];
  const out = pickSuggestions(found, { candidates, linked: ['/w/linked-one'], dismissed: ['/w/said-no'], self: '/w/app' });
  assert.deepEqual(out, [
    { path: '/w/bike-fit', name: 'bike-fit', kind: 'python-editable', why: "it's installed here from its folder", where: '/w/app/.venv/x.pth',
      text: "This project seems to use bike-fit (it's installed here from its folder). Add it to the projects it uses?" },
  ]);
  // Nothing found: nothing to suggest (nothing is guessed).
  assert.deepEqual(pickSuggestions([], { candidates }), []);
  assert.deepEqual(pickSuggestions(null, { candidates }), []);
});

test('finds editable Python installs and "file:" dependencies in the project, but not projects around it', () => {
  const dir = tmp('branch-space-link-suggest-');
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    const web = path.join(dir, 'web');
    const other = path.join(dir, 'other');
    for (const d of [app, lib, web, other]) fs.mkdirSync(d, { recursive: true });
    fs.mkdirSync(path.join(lib, 'src'), { recursive: true });
    venvWithEditable(app, path.join(lib, 'src'));
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { web: 'file:../web' } }));
    const candidates = [lib, web, other, dir].map((p) => ({ path: p, name: path.basename(p), exists: true }));
    const found = findInstalled({ projectPath: app, candidates });
    assert.deepEqual([...new Set(found.map((l) => `${path.basename(l.dep)}:${l.kind}`))].sort(), ['lib:python-editable', 'web:node-file']);
    // `dir` holds the project itself: never taken for a project it uses.
    assert.ok(!found.some((l) => l.dep === dir));
    // A project with nothing installed from others has nothing to suggest.
    assert.deepEqual(findInstalled({ projectPath: other, candidates: [lib, web].map((p) => ({ path: p, name: path.basename(p) })) }), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project\'s own conda environment is looked at, wherever it is', () => {
  const dir = tmp('branch-space-link-suggest-env-');
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    const prefix = path.join(dir, 'conda', 'envs', 'cyclist');
    fs.mkdirSync(app, { recursive: true });
    fs.mkdirSync(lib, { recursive: true });
    const site = path.join(prefix, 'lib', 'python3.12', 'site-packages');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, '__editable__.lib-0.1.pth'), `${lib}\n`);
    const env = { kind: 'conda', name: 'cyclist', prefix, found: true };
    const found = findInstalled({ projectPath: app, candidates: [{ path: lib, name: 'lib' }], env });
    assert.deepEqual(found.map((l) => [path.basename(l.dep), l.kind]), [['lib', 'python-editable']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Not now" is remembered for the project, also after a restart', () => {
  const dir = tmp('branch-space-link-suggest-dismiss-');
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    fs.mkdirSync(path.join(lib, 'src'), { recursive: true });
    fs.mkdirSync(app, { recursive: true });
    venvWithEditable(app, path.join(lib, 'src'));
    const data = path.join(dir, 'data');
    const candidates = [{ path: lib, name: 'lib', exists: true }];
    const s = new LinkSuggestions(data);
    assert.deepEqual(s.suggest({ projectPath: app, candidates }).map((x) => x.name), ['lib']);
    // Linked already: not suggested.
    assert.deepEqual(s.suggest({ projectPath: app, candidates, linked: [lib] }), []);
    s.dismiss(lib);
    assert.deepEqual(s.suggest({ projectPath: app, candidates }), []);
    assert.deepEqual(new LinkSuggestions(data).dismissed(), [lib]);
    assert.deepEqual(new LinkSuggestions(data).suggest({ projectPath: app, candidates }), []);
    // Another project's data folder has its own answers.
    assert.deepEqual(new LinkSuggestions(path.join(dir, 'data2')).suggest({ projectPath: app, candidates }).map((x) => x.name), ['lib']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page asks, adds it only when "Add it" is pressed, and "Not now" sticks', async () => {
  const dir = tmp('branch-space-link-suggest-routes-');
  // No BRANCH_SPACE_HOME here: projects.js has already loaded through the static imports, so it would come too late.
  // Under the test runner, home.js's guardTestHome has pointed it at a throwaway folder.
  const { openProject } = await import('./project.js');
  const { rememberProject } = await import('./projects.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    const tool = path.join(dir, 'tool');
    await repoWithCommit(app, 'App start');
    await repoWithCommit(lib, 'Lib start');
    await repoWithCommit(tool, 'Tool start');
    venvWithEditable(app, lib, 'lib');
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ devDependencies: { tool: 'file:../tool' } }));
    rememberProject(lib);
    rememberProject(tool);
    rememberProject(app);
    project = await openProject(app, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };

    let r = await call('/links/suggestions');
    assert.deepEqual(r.data.suggestions.map((s) => [s.name, s.why]).sort(), [
      ['lib', "it's installed here from its folder"],
      ['tool', 'package.json installs it from its folder'],
    ]);
    // Asking links nothing.
    assert.deepEqual((await call('/links')).data.links, []);

    r = await call('/links/suggestions/accept', { path: lib });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.links, [lib]);
    assert.deepEqual(r.data.suggestions.map((s) => s.name), ['tool']);

    r = await call('/links/suggestions/dismiss', { path: tool });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.suggestions, []);
    assert.deepEqual((await call('/links')).data.links, [lib], '"Not now" links nothing');
    assert.deepEqual((await call('/links/suggestions')).data.suggestions, []);

    // Taking lib off the list later doesn't bring a suggestion for tool back; lib's comes back (it was never turned down).
    await call('/links', { paths: [] });
    assert.deepEqual((await call('/links/suggestions')).data.suggestions.map((s) => s.name), ['lib']);

    const bad = await call('/links/suggestions/accept', { path: path.join(dir, 'nothing') });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /isn't a project folder/);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('"Not now" also ignores the project for this project\'s commands; stopping ignoring brings it back without linking it', async () => {
  const dir = tmp('branch-space-link-suggest-ignore-');
  const { openProject } = await import('./project.js');
  const { rememberProject } = await import('./projects.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    await repoWithCommit(app, 'App start');
    await repoWithCommit(lib, 'Lib start');
    venvWithEditable(app, lib, 'lib');
    // (A python in it, so the venv counts as found for the project's commands.)
    fs.mkdirSync(path.join(app, '.venv', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(app, '.venv', 'bin', 'python'), '', { mode: 0o755 });
    rememberProject(lib);
    rememberProject(app);
    // lib is open in the app too (not linked), so this project's commands look at it.
    project = await openProject(app, {
      dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0,
      otherProjects: () => [{ id: 'lib-1' }], projectById: (id) => (id === 'lib-1' ? { id, path: lib, name: 'lib' } : null),
    });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const view = async () => (await call('/run-deps/view', { branch: 'main' })).data;

    let v = await view();
    assert.deepEqual(v.deps.map((d) => [d.name, d.use]), [['lib', null]], 'installed from its folder: its commands use it');
    assert.deepEqual(v.ignored, []);
    assert.deepEqual((await call('/links/suggestions')).data.suggestions.map((s) => s.name), ['lib']);

    let r = await call('/links/suggestions/dismiss', { path: lib });
    assert.equal(r.status, 200, r.data.error);
    v = await view();
    assert.deepEqual(v.deps, [], '"Not now" ignores it for the commands too');
    assert.deepEqual(v.ignored, [{ path: lib, name: 'lib', eco: ['python'] }], 'shown as ignored, so it can be undone');
    const set = await call('/run-deps/set', { branch: 'main', path: lib, use: 'main' });
    assert.equal(set.status, 400, 'no branch can be chosen for it while it is ignored');

    r = await call('/run-deps/ignore', { path: lib, ignore: false });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.ignored, []);
    v = await view();
    assert.deepEqual(v.deps.map((d) => d.name), ['lib'], 'stopping ignoring brings it back');
    assert.deepEqual((await call('/links')).data.links, [], 'without linking it');
    assert.deepEqual((await call('/links/suggestions')).data.suggestions, [], 'and the suggestion stays turned down');

    // "Ignore lib" from the picker, then a choice made for it from a form is dropped.
    r = await call('/run-deps/ignore', { path: lib, ignore: true });
    assert.deepEqual(r.data.ignored.map((d) => d.name), ['lib']);
    assert.deepEqual((await call('/run-deps/view', { branch: 'main', deps: { [lib]: 'main' } })).data.deps, []);
    const unknown = await call('/run-deps/ignore', { path: path.join(dir, 'nowhere'), ignore: true });
    assert.equal(unknown.status, 400);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
