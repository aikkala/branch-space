// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function repoWithCommit(dir, message) {
  fs.mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), message);
  await git(['add', 'a.txt'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: dir });
}

test('linking a project from the menu: it is saved, listed and shown in the state with its checkout and Claude\'s work', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-links-routes-'));
  // The start screen's list of projects lives here (read when projects.js is loaded).
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const { openProject } = await import('./project.js');
  const { rememberProject } = await import('./projects.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    const lib = path.join(dir, 'lib');
    await repoWithCommit(app, 'App start');
    await repoWithCommit(lib, 'Lib start');
    rememberProject(lib);
    rememberProject(app);

    // `lib` is "open in the app" with Claude working on a branch of it.
    const libOpen = { id: 'lib-1', jobs: { list: () => ({ 'feature/y': { branch: 'feature/y', status: 'running' } }) } };
    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
      openProjectAt: (p) => (path.resolve(p) === lib ? libOpen : null),
    });
    let changes = 0;
    project.onChange(() => changes++);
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

    // The options are the other known projects (not this one).
    let r = await call('/links');
    assert.deepEqual(r.data.links, []);
    assert.deepEqual(r.data.options.map((o) => [o.name, o.linked]), [['lib', false]]);

    r = await call('/links', { paths: [lib] });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.links, [lib]);
    assert.ok(changes > 0, 'linking redraws the picture');
    assert.deepEqual((await call('/links')).data.options.map((o) => [o.name, o.linked]), [['lib', true]]);

    const state = (await call('/state')).data;
    assert.equal(state.links.length, 1);
    assert.equal(state.links[0].name, 'lib');
    assert.equal(state.links[0].openId, 'lib-1');
    assert.equal(state.links[0].checkout.branch, 'main');
    assert.equal(state.links[0].checkout.subject, 'Lib start');
    assert.deepEqual(state.links[0].working.map((w) => w.branch), ['feature/y']);

    // The new-task form's list of lib's branches says which one lib's own folder has open and how many files there
    // have uncommitted edits (tracked files only: the new .gitignore and files it ignores don't count), so the form can
    // warn Claude won't see them.
    r = await call('/links/branches');
    assert.deepEqual(r.data.projects.map((p) => [p.name, p.open, p.unsaved]), [['lib', 'main', 0]]);
    fs.writeFileSync(path.join(lib, '.gitignore'), 'build/\n');
    fs.mkdirSync(path.join(lib, 'build'));
    fs.writeFileSync(path.join(lib, 'build', 'out.txt'), 'made');
    fs.writeFileSync(path.join(lib, 'a.txt'), 'changed by hand');
    r = await call('/links/branches');
    assert.deepEqual(r.data.projects.map((p) => [p.name, p.open, p.unsaved]), [['lib', 'main', 1]]);

    // Only project folders can be linked, and not the project itself.
    r = await call('/links', { paths: [path.join(dir, 'nothing-here')] });
    assert.equal(r.status, 400);
    r = await call('/links', { paths: [app] });
    assert.equal(r.status, 400);

    // "This branch doesn't use lib", for a branch whose work did (or not): the record is dropped and the picture redrawn.
    r = await call('/links/unuse', { branch: 'feature/none', path: lib });
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.dropped, false);
    r = await call('/links/unuse', { branch: '', path: lib });
    assert.equal(r.status, 400);

    // Settings → bring along into lib's copies: set here while lib has no list of its own…
    const libData = path.join(dir, 'lib-data');
    libOpen.dataDir = libData;
    fs.writeFileSync(path.join(lib, '.env'), 'X=1');
    r = await call('/links/bring-along');
    assert.deepEqual(r.data.projects.map((p) => [p.name, p.from, p.items.length]), [['lib', 'here', 0]]);
    assert.ok(r.data.projects[0].options.some((o) => o.path === '.env'), "lib's files git doesn't keep are offered");
    r = await call('/links/bring-along', { path: lib, items: ['.env'] });
    assert.equal(r.status, 200, r.data.error);
    assert.deepEqual(r.data.items.map((i) => [i.path, i.mode, i.exists]), [['.env', 'copy', true]]);
    r = await call('/links/bring-along', { path: app, items: ['.env'] });
    assert.equal(r.status, 400, 'only for projects this one uses');
    // …and lib's own list (from its own Settings) is shown instead once it has one, and can't be changed from here.
    fs.mkdirSync(libData, { recursive: true });
    fs.writeFileSync(path.join(libData, 'bring-along.json'), JSON.stringify({ items: [{ path: 'build', mode: 'share' }] }));
    r = await call('/links/bring-along');
    assert.deepEqual(r.data.projects.map((p) => [p.from, p.items.map((i) => i.path)]), [['own', ['build']]]);
    r = await call('/links/bring-along', { path: lib, items: [] });
    assert.equal(r.status, 409);

    // Unlinking.
    r = await call('/links', { paths: [] });
    assert.deepEqual(r.data.links, []);
    assert.deepEqual((await call('/state')).data.links, []);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
