// Run with: npm test
// Picking autopilot's tasks in the task list itself: how each task looks, and what a click does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickLooks, togglePicked } from '../web/src/autopilotPick.js';
import { autopilotScope } from './tasks.js';

const tasks = [
  { id: '1', status: 'waiting' },
  { id: '2', status: 'waiting', dependsOn: '1' },
  { id: '3', status: 'waiting', dependsOn: '2' },
  { id: '4', status: 'waiting' },
  { id: '5', status: 'done' },
  { id: '6', status: 'building' },
  { id: '7', status: 'waiting', dependsOn: '5' },
];

test('nothing picked: waiting tasks can be picked, the rest cannot', () => {
  const looks = pickLooks(tasks, []);
  assert.deepEqual(Object.fromEntries(looks), { 1: 'free', 2: 'free', 3: 'free', 4: 'free', 5: 'off', 6: 'off', 7: 'free' });
});

test('tasks a picked task builds on come along, as the server would build them', () => {
  const looks = pickLooks(tasks, ['3']);
  assert.equal(looks.get('3'), 'picked');
  assert.equal(looks.get('2'), 'along');
  assert.equal(looks.get('1'), 'along');
  assert.equal(looks.get('4'), 'free');
  // The server's rule gives the same tasks.
  const server = autopilotScope(tasks, ['3']);
  for (const [id, look] of looks) assert.equal(look === 'picked' || look === 'along', server.has(id), id);
});

test('a finished task a picked one builds on stays unpickable, not "comes along"', () => {
  const looks = pickLooks(tasks, ['7']);
  assert.equal(looks.get('7'), 'picked');
  assert.equal(looks.get('5'), 'off');
});

test('a picked task that started meanwhile is no longer shown as picked', () => {
  const looks = pickLooks(tasks, ['6', '4']);
  assert.equal(looks.get('6'), 'off');
  assert.equal(looks.get('4'), 'picked');
});

test('clicking picks a task, clicking again un-picks it', () => {
  assert.deepEqual(togglePicked([], '2'), ['2']);
  assert.deepEqual(togglePicked(['1', '2'], '2'), ['1']);
  assert.deepEqual(togglePicked(['1'], '3'), ['1', '3']);
});
