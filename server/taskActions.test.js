import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEditTask, canContinueTask } from '../web/src/taskActions.js';
import { canContinue } from '../web/src/unfinished.js';

test('only a task Claude has not started on can be edited', () => {
  assert.equal(canEditTask({ status: 'waiting' }), true);
  // Stopped by the usage limit under autopilot: waiting again, but already started.
  assert.equal(canEditTask({ status: 'waiting', resumeFrom: 'feature/x' }), false);
  for (const status of ['building', 'failed', 'skipped', 'question', 'done']) {
    assert.equal(canEditTask({ status, branch: 'feature/x' }), false, status);
  }
  assert.equal(canEditTask(null), false);
});

test('an unfinished task can be continued when its branch and job allow it', () => {
  const branches = ['main', 'feature/x'];
  const opts = (job) => ({ branches, jobs: { 'feature/x': job }, canContinueJob: canContinue });
  const task = { status: 'failed', branch: 'feature/x' };
  // Stopped by a usage limit (the job failed), stopped by the person, or interrupted: all can carry on.
  assert.equal(canContinueTask(task, opts({ status: 'failed', kind: 'task', summary: "You've hit your limit" })), true);
  assert.equal(canContinueTask(task, opts({ status: 'stopped', kind: 'task' })), true);
  assert.equal(canContinueTask(task, opts({ status: 'interrupted', kind: 'task' })), true);
  // Not when Claude is already on it again, the job finished, there is no job, or the branch has gone.
  assert.equal(canContinueTask(task, opts({ status: 'running', kind: 'task' })), false);
  assert.equal(canContinueTask(task, opts({ status: 'done', kind: 'task' })), false);
  assert.equal(canContinueTask(task, opts(undefined)), false);
  assert.equal(canContinueTask(task, { branches: ['main'], jobs: { 'feature/x': { status: 'failed' } }, canContinueJob: canContinue }), false);
  // Only failed tasks.
  assert.equal(canContinueTask({ status: 'waiting' }, opts({ status: 'failed' })), false);
  assert.equal(canContinueTask({ status: 'skipped', branch: 'feature/x' }, opts({ status: 'failed' })), false);
});
