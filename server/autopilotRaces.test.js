// Run with: npm test
// Autopilot and the person acting on the same tasks at the same moment (found in the task list audit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks } from './tasks.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-races-'));
const quiet = { error() {}, log() {} };

test('a task started by hand while autopilot was about to start it stays building, not failed', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Do a thing', base: 'main' });
    list.setAutopilot({ on: true, gather: false });
    const started = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    let calls = 0;
    // Autopilot's first look at the branch names takes a while: meanwhile the person presses "Build it now".
    const opts = { startJob: async (j) => started.push(j), taken: async () => { if (calls++ === 0) await gate; return ['main']; }, log: quiet };
    const tick = list.tick(opts);
    await new Promise((r) => setTimeout(r, 10));
    // Whoever claims it first starts it; the other is told it has started already.
    await list.start(t.id, { ...opts, taken: ['main'] }).catch((err) => assert.match(err.message, /already been started/));
    release();
    await tick;
    assert.equal(started.length, 1, 'Claude started once');
    assert.equal(t.status, 'building');
    assert.equal(t.note, null);
    // Its outcome still reaches the task.
    assert.equal(list.jobEnded({ branch: started[0].branch, status: 'done' }), t);
    assert.equal(t.status, 'done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task switched off for autopilot while it starts another one is left alone', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const a = list.add({ prompt: 'First', base: 'main' });
    const b = list.add({ prompt: 'Second', base: 'main' });
    Object.assign(a, { touches: ['a.txt'] });
    Object.assign(b, { touches: ['b.txt'] });
    list.setAutopilot({ on: true, gather: false, maxParallel: 2 });
    const started = [];
    const opts = {
      // While Claude is being started on the first task, the person switches the second one off.
      startJob: async (j) => { started.push(j); if (started.length === 1) list.setAutopilotTask(b.id, false); },
      taken: async () => ['main'],
      log: quiet,
    };
    await list.tick(opts);
    assert.deepEqual(started.map((j) => j.prompt), ['First']);
    assert.equal(b.status, 'waiting');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
