import test from 'node:test';
import assert from 'node:assert/strict';
import { taskSwitch, switchTitle, autopilotSwitches } from '../web/src/autopilotScope.js';

const task = (id, status = 'waiting', dependsOn = null) => ({ id, status, dependsOn });

test('no switch while autopilot is off, or for a task that is not waiting', () => {
  const tasks = [task('1'), task('2', 'building'), task('3', 'done')];
  assert.equal(taskSwitch(tasks, { on: false }, '1'), null);
  assert.equal(taskSwitch(tasks, undefined, '1'), null);
  assert.equal(taskSwitch(tasks, { on: true, only: null }, '2'), null);
  assert.equal(taskSwitch(tasks, { on: true, only: null }, '3'), null);
  assert.equal(taskSwitch(tasks, { on: true, only: null }, '9'), null);
  assert.equal(taskSwitch(tasks, { on: true, only: null }, null), null);
});

test('a waiting task is off when autopilot builds only others, on when it builds every task', () => {
  const tasks = [task('1', 'building'), task('2')];
  assert.deepEqual(taskSwitch(tasks, { on: true, only: ['1'] }, '2'), { on: false, neededBy: null });
  assert.deepEqual(taskSwitch(tasks, { on: true, only: ['1', '2'] }, '2'), { on: true, neededBy: null });
  assert.deepEqual(taskSwitch(tasks, { on: true, only: null }, '2'), { on: true, neededBy: null });
});

test('a task that a built task depends on cannot be switched off', () => {
  const tasks = [task('1'), task('2', 'waiting', '1')];
  const s = taskSwitch(tasks, { on: true, only: ['2'] }, '1');
  assert.deepEqual(s, { on: true, neededBy: '2' });
  assert.match(switchTitle(s), /^Task #2 builds on this one/);
});

test('the chat card and the task list read the same state', () => {
  const tasks = [task('1', 'building'), task('2'), task('3')];
  const autopilot = { on: true, only: ['1', '3'] };
  const list = autopilotSwitches(tasks, autopilot.only);
  for (const id of ['2', '3']) assert.deepEqual(taskSwitch(tasks, autopilot, id), list.get(id));
});

test('switchTitle tells on, off and needed apart', () => {
  assert.match(switchTitle({ on: true, neededBy: null }), /leave it out/);
  assert.match(switchTitle({ on: false, neededBy: null }), /have autopilot build it too/);
});
