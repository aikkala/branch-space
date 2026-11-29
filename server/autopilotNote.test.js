// Run with: npm test
// Autopilot's note in the task list goes away properly: a new task clears a "done" note (also the one for picked
// tasks), and the × on the note clears it on the server, so it stays gone after a reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { Tasks, isDoneNote } from './tasks.js';
import { noteBranch } from '../web/src/autopilotNote.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-note-'));
const quiet = { error() {}, log() {} };

function setup(dir) {
  const list = new Tasks(null, dir);
  const started = [];
  const opts = {
    startJob: async (job) => started.push(job),
    taken: async () => ['main', ...started.map((j) => j.branch)],
    log: quiet,
  };
  return { list, started, opts };
}

test('both "done" notes count as done; other notes do not', () => {
  assert.ok(isDoneNote('All tasks are done.'));
  assert.ok(isDoneNote('The tasks you picked for autopilot are done. The finished work is together on autopilot/2026-11-28-3.'));
  assert.ok(!isDoneNote('Stopped: Claude has reached its usage limit.'));
  assert.ok(!isDoneNote(null));
});

test('a new task clears the "tasks you picked are done" note', async () => {
  const dir = tmp();
  try {
    const { list, opts } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    const b = list.add({ prompt: 'Add search', base: 'main' });
    list.setAutopilot({ on: true, only: [b.id] });
    await list.tick(opts);
    list.jobEnded({ branch: 'feature/add-search', status: 'done' });
    await list.tick(opts);
    assert.match(list.autopilot.note, /^The tasks you picked for autopilot are done/);

    list.add({ prompt: 'Add export', base: 'main' });
    assert.equal(list.autopilot.note, null, 'the picked tasks being done is old news once there is a new task');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a new task leaves a note that is not about being done', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    list.stopForLimit(null);
    list.add({ prompt: 'Add login', base: 'main' });
    assert.match(list.autopilot.note, /^Stopped: Claude has reached its usage limit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hiding the note clears it and keeps it cleared after reloading the list', async () => {
  const dir = tmp();
  try {
    const { list, opts } = setup(dir);
    const a = list.add({ prompt: 'Add login', base: 'main' });
    list.setAutopilot({ on: true, only: [a.id] });
    await list.tick(opts);
    list.jobEnded({ branch: 'feature/add-login', status: 'done' });
    await list.tick(opts);
    assert.ok(list.autopilot.note);
    assert.ok(new Tasks(null, dir).autopilot.note, 'the note is kept when the list is read again');

    assert.equal(list.hideNote(), true);
    assert.equal(list.autopilot.note, null);
    assert.equal(list.view().autopilot.note, null);
    assert.equal(new Tasks(null, dir).autopilot.note, null, 'still gone when the list is read again');
    assert.equal(list.hideNote(), false, 'nothing left to hide');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hiding does nothing while autopilot is on', () => {
  const dir = tmp();
  try {
    const { list } = setup(dir);
    list.add({ prompt: 'Add login', base: 'main' });
    list.setAutopilot({ on: true });
    list.pause(Date.now() + 60_000);
    assert.equal(list.hideNote(), false);
    assert.match(list.autopilot.note, /usage limit/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the hide-note route clears the note for every window', async () => {
  const dir = fs.realpathSync(tmp());
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: quiet, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));

    project.tasks.autopilot.note = 'The tasks you picked for autopilot are done. The finished work is together on autopilot/x.';
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/tasks/autopilot/hide-note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    assert.equal(data.tasks.autopilot.note, null);
    assert.equal(project.tasks.autopilot.note, null);
  } finally {
    server?.close();
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page finds the branch named in the note, to show it as a link', () => {
  const note = 'The tasks you picked for autopilot are done. The finished work is together on autopilot/2026-11-28-3.';
  assert.deepEqual(noteBranch(note, ['main', 'autopilot/2026-11-28-3']),
    ['The tasks you picked for autopilot are done. The finished work is together on ', 'autopilot/2026-11-28-3', '.']);
  // A shorter branch name inside the real one doesn't count.
  assert.deepEqual(noteBranch(note, ['autopilot/2026-11-28', 'autopilot/2026-11-28-3'])[1], 'autopilot/2026-11-28-3');
  assert.equal(noteBranch(note, ['autopilot/2026-11-28']), null);
  // The branch is gone: plain text.
  assert.equal(noteBranch(note, ['main']), null);
  assert.equal(noteBranch(null, ['main']), null);
});
