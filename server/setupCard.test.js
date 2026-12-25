// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { SetupCard, hasHistory, readSetup } from './setupCard.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-setup-${name}-`));

test('hasHistory: tasks, jobs, squashed branches or Branch Space work in the main line count; nothing does not', () => {
  assert.equal(hasHistory({}), false);
  assert.equal(hasHistory({ tasks: 0, jobs: 0, squashes: 0, mergedWork: false }), false);
  assert.equal(hasHistory({ tasks: 1 }), true);
  assert.equal(hasHistory({ jobs: 2 }), true);
  assert.equal(hasHistory({ squashes: 1 }), true);
  assert.equal(hasHistory({ mergedWork: true }), true);
});

test('SetupCard: a new project shows the card until dismissed, and that is kept across a restart', async () => {
  const dir = tmp('new');
  const card = new SetupCard(dir, { history: async () => false, now: () => 5 });
  assert.equal(await card.show(), true);
  assert.deepEqual(readSetup(dir), { done: false, why: null, at: 5 });
  // Still shown after the project gets its first task: "not set up yet" was written down at first.
  const later = new SetupCard(dir, { history: async () => true });
  assert.equal(await later.show(), true);
  later.dismiss();
  assert.equal(await later.show(), false);
  // Another device, or the app after a restart, reads the same file.
  assert.equal(await new SetupCard(dir, { history: async () => false }).show(), false);
  assert.equal(readSetup(dir).why, 'dismissed');
});

test('SetupCard: a project with history counts as set up, and stays so even if its history goes', async () => {
  const dir = tmp('old');
  assert.equal(await new SetupCard(dir, { history: async () => true }).show(), false);
  assert.equal(readSetup(dir).why, 'history');
  assert.equal(await new SetupCard(dir, { history: async () => false }).show(), false);
});

test('SetupCard: history is asked once for requests at the same time; a failing check shows the card', async () => {
  const dir = tmp('once');
  let asked = 0;
  const card = new SetupCard(dir, { history: async () => { asked++; return false; } });
  assert.deepEqual(await Promise.all([card.show(), card.show()]), [true, true]);
  assert.equal(asked, 1);
  const broken = new SetupCard(tmp('broken'), { history: async () => { throw new Error('no git'); } });
  assert.equal(await broken.show(), true);
});

/** Open `app` as a project with `dataDir` and serve its routes; returns { call, close }. */
async function serve(app, dataDir) {
  const { openProject } = await import('./project.js');
  const project = await openProject(app, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0 });
  const web = express();
  web.use(express.json());
  web.use('/api', project.router);
  const server = http.createServer(web);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const close = async () => {
    await new Promise((r) => server.close(r));
    await project.close?.();
  };
  return { call, close };
}

async function makeRepo(dir, message = 'start') {
  const app = path.join(dir, 'app');
  fs.mkdirSync(app, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: app });
  fs.writeFileSync(path.join(app, 'a.txt'), 'a\n');
  await git(['add', '-A'], { cwd: app });
  await git([...ID, 'commit', '-q', '-m', message], { cwd: app });
  return app;
}

test('project routes: a new project shows the card, dismissing it hides it for good, projects with history never show it', async () => {
  const dir = tmp('routes');
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const opened = [];
  try {
    // A new project: the card shows, and after "Looks good" it doesn't, also when the project is opened again.
    const fresh = await makeRepo(path.join(dir, 'fresh'));
    const freshData = path.join(dir, 'fresh-data');
    let p = await serve(fresh, freshData);
    opened.push(p);
    let r = await p.call('/state');
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.setupCard, true);
    r = await p.call('/setup-card/dismiss', {});
    assert.equal(r.status, 200, r.data.error);
    assert.equal(r.data.setupCard, false);
    assert.equal((await p.call('/state')).data.setupCard, false);
    await p.close();
    opened.pop();
    p = await serve(fresh, freshData);
    opened.push(p);
    assert.equal((await p.call('/state')).data.setupCard, false);

    // A project that already has tasks on its list (opened before the card existed).
    const withTasks = await makeRepo(path.join(dir, 'tasks'));
    const tasksData = path.join(dir, 'tasks-data');
    fs.mkdirSync(tasksData, { recursive: true });
    fs.writeFileSync(path.join(tasksData, 'tasks.json'), JSON.stringify({ tasks: [{ id: 't1', title: 'Do it', prompt: 'Do it', status: 'waiting' }] }));
    p = await serve(withTasks, tasksData);
    opened.push(p);
    assert.equal((await p.call('/state')).data.setupCard, false);

    // A project whose main line has a branch Claude built in Branch Space (its commit has a release note).
    const withWork = await makeRepo(path.join(dir, 'work'), 'Add a thing\n\nRelease-note: You can now do a thing.');
    p = await serve(withWork, path.join(dir, 'work-data'));
    opened.push(p);
    assert.equal((await p.call('/state')).data.setupCard, false);
  } finally {
    for (const p of opened) await p.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
