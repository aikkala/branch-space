// Run with: npm test
// A task saved as a draft: never planned or built (autopilot included) until put on the list or picked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, startable } from './tasks.js';
import { canEditTask } from '../web/src/taskActions.js';
import { pickLooks } from '../web/src/autopilotPick.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-draft-'));

test('a draft is kept apart: autopilot does not start it and planning does not count it', () => {
  const list = new Tasks(null, tmp());
  const a = list.add({ prompt: 'Do A', base: 'main' });
  const d = list.add({ prompt: 'Unfinished idea', base: 'main', draft: true });
  assert.equal(d.status, 'draft');
  assert.deepEqual(startable(list.tasks, 5).map((t) => t.id), [a.id]);
  assert.equal(list.needsPlan(), false); // only one waiting task
});

test('a draft survives a restart and can be changed', () => {
  const dir = tmp();
  const list = new Tasks(null, dir);
  const d = list.add({ prompt: 'Half written', base: 'main', draft: true });
  list.edit(d.id, { prompt: 'Now finished' });
  const again = new Tasks(null, dir);
  assert.equal(again.get(d.id).status, 'draft');
  assert.equal(again.get(d.id).prompt, 'Now finished');
  assert.equal(canEditTask(again.get(d.id)), true);
});

test('adding a draft to the list makes it a waiting task at the end of the queue', () => {
  const list = new Tasks(null, tmp());
  const d = list.add({ prompt: 'Draft', base: 'main', draft: true });
  const b = list.add({ prompt: 'B', base: 'main' });
  list.acceptSuggestion(d.id);
  assert.equal(list.get(d.id).status, 'waiting');
  b.touches = ['b.js'];
  d.touches = ['d.js']; // separate files, so both can start
  assert.deepEqual(startable(list.tasks, 5).map((t) => t.id), [b.id, d.id]);
  assert.throws(() => list.acceptSuggestion(d.id), /not a suggestion or a draft/);
});

test('picking a draft for autopilot puts it on the list; unpicked drafts stay drafts', () => {
  const list = new Tasks(null, tmp());
  const d1 = list.add({ prompt: 'Draft one', base: 'main', draft: true });
  const d2 = list.add({ prompt: 'Draft two', base: 'main', draft: true });
  list.setAutopilot({ on: true, only: [d1.id] });
  assert.equal(list.get(d1.id).status, 'waiting');
  assert.equal(list.get(d2.id).status, 'draft');
  assert.deepEqual(list.autopilot.only, [d1.id]);
});

test('the page lets a draft be picked for autopilot', () => {
  const tasks = [{ id: '1', status: 'draft' }, { id: '2', status: 'done' }];
  const looks = pickLooks(tasks, ['1']);
  assert.equal(looks.get('1'), 'picked');
  assert.equal(looks.get('2'), 'off');
});
