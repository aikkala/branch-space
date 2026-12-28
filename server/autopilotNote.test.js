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

test("autopilot's closing note says which work didn't finish or isn't on its branch, never that all of it is there", async () => {
  const dir = tmp();
  try {
    const { list, started, opts } = setup(dir);
    const old = list.add({ prompt: 'Failed yesterday', base: 'main' });
    Object.assign(old, { status: 'failed', endedAt: Date.now() - 86_400_000 });
    const a = list.add({ prompt: 'Clashes', base: 'main' });
    const b = list.add({ prompt: 'Fails', base: 'main' });
    const c = list.add({ prompt: 'Fine', base: 'main' });
    list.setAutopilot({ on: true, maxParallel: 1 });
    Object.assign(list.autopilot, { gatherBranch: 'autopilot/2026-01-01', gatherBase: 'main' });
    for (const [task, status] of [[a, 'done'], [b, 'failed'], [c, 'done']]) {
      await list.tick(opts);
      assert.equal(task.status, 'building');
      assert.equal(task.gatherInto, 'autopilot/2026-01-01');
      list.jobEnded({ branch: task.branch, status });
      if (task === a) list.setGathered(a.id, 'clash', { note: 'It still clashes' });
      if (task === c) list.setGathered(c.id, 'merged', { note: null });
    }
    await list.tick(opts);
    assert.equal(started.length, 3);
    assert.equal(list.autopilot.on, false);
    assert.equal(list.autopilot.note,
      "All tasks are done. The finished work is together on autopilot/2026-01-01, except one task that couldn't be added to it (the list says why). Claude didn't finish one task; the list says why.");
    assert.ok(isDoneNote(list.autopilot.note));
    // The branch is still found in it, for the link.
    assert.deepEqual(noteBranch(list.autopilot.note, ['autopilot/2026-01-01'])[1], 'autopilot/2026-01-01');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without gathering, the closing note still says when a task of the run didn't finish", async () => {
  const dir = tmp();
  try {
    const { list, opts } = setup(dir);
    const a = list.add({ prompt: 'Fails', base: 'main' });
    list.setAutopilot({ on: true, gather: false });
    await list.tick(opts);
    list.jobEnded({ branch: a.branch, status: 'failed' });
    await list.tick(opts);
    assert.equal(list.autopilot.note, "All tasks are done. Claude didn't finish one task; the list says why.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A "done" note about a gathering branch goes once that branch is merged into the main line or gone.
const GB = 'autopilot/2026-12-28-3';
const DONE = `The tasks you picked for autopilot are done. The finished work is together on ${GB}.`;
function doneNoteList(dir, note) {
  const { list } = setup(dir);
  Object.assign(list.autopilot, { note, gatherBranch: GB, gather: true });
  return list;
}

test('the note clears once the gathering branch is merged', () => {
  const dir = tmp();
  try {
    const list = doneNoteList(dir, DONE);
    assert.equal(list.clearMergedDoneNote(['main', GB], { [GB]: { status: 'merged' } }), true);
    assert.equal(list.autopilot.note, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the note clears once the gathering branch is deleted', () => {
  const dir = tmp();
  try {
    const list = doneNoteList(dir, DONE);
    assert.equal(list.clearMergedDoneNote(['main'], {}), true);
    assert.equal(list.autopilot.note, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the note stays while the gathering branch is not merged', () => {
  const dir = tmp();
  try {
    const list = doneNoteList(dir, DONE);
    assert.equal(list.clearMergedDoneNote(['main', GB], { [GB]: { status: 'clean' } }), false);
    assert.equal(list.autopilot.note, DONE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a "Stopped:" note stays even after the branch is merged', () => {
  const dir = tmp();
  try {
    const note = "Stopped: the task left builds on a task that didn't finish.";
    const list = doneNoteList(dir, note);
    assert.equal(list.clearMergedDoneNote(['main', GB], { [GB]: { status: 'merged' } }), false);
    assert.equal(list.autopilot.note, note);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
