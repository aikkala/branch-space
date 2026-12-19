import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autopilotHolds, canEditTask, canContinueTask, canMoveTask, canPlanAndBuild, continuingText } from '../web/src/taskActions.js';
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

test('"Plan and build" is offered for a waiting task without a model while Claude may choose models', () => {
  const options = { planModels: { suggest: true } };
  assert.equal(canPlanAndBuild({ status: 'waiting' }, options), true);
  // A task that already has a model (the person's, or Claude's from planning or the chat) just has "Build it now".
  assert.equal(canPlanAndBuild({ status: 'waiting', model: { model: 'opus', effort: '', by: 'person' } }, options), false);
  assert.equal(canPlanAndBuild({ status: 'waiting', model: { model: '', effort: '', by: 'person' } }, options), false, 'the person picked "as in Settings"');
  assert.equal(canPlanAndBuild({ status: 'waiting', model: { model: 'haiku', effort: 'low', by: 'plan', why: 'small' } }, options), false);
  assert.equal(canPlanAndBuild({ status: 'waiting', model: { model: 'sonnet', effort: '', by: 'chat' } }, options), false);
  // Claude kept the Settings model, or couldn't pick one: still no model of its own.
  assert.equal(canPlanAndBuild({ status: 'waiting', modelAsk: { status: 'kept' } }, options), true);
  // Waiting to carry on after a usage limit: it continues with its model instead.
  assert.equal(canPlanAndBuild({ status: 'waiting', resumeFrom: 'feature/x' }, options), false);
  for (const status of ['building', 'failed', 'skipped', 'question', 'done', 'suggested']) {
    assert.equal(canPlanAndBuild({ status }, options), false, status);
  }
  // Settings → "Let Claude choose a model for each task" switched off, or the choices still loading.
  assert.equal(canPlanAndBuild({ status: 'waiting' }, { planModels: { suggest: false } }), false);
  assert.equal(canPlanAndBuild({ status: 'waiting' }, null), false);
  assert.equal(canPlanAndBuild({ status: 'waiting' }, {}), true, 'on by default');
});

import { canPlanOneTask } from '../web/src/taskActions.js';
test('Plan tasks button: one task only picks its model', () => {
  const t = { status: 'waiting' };
  const on = { planModels: { suggest: true } };
  assert.equal(canPlanOneTask([], on).enabled, false);
  assert.equal(canPlanOneTask([t, t], on).enabled, true);
  assert.equal(canPlanOneTask([t, t], { planModels: { suggest: false } }).enabled, true);
  const one = canPlanOneTask([t], on);
  assert.equal(one.enabled, true);
  assert.match(one.why, /only picks the model/);
  const off = canPlanOneTask([t], { planModels: { suggest: false } });
  assert.equal(off.enabled, false);
  assert.match(off.why, /Let Claude choose a model for each task/);
  assert.equal(canPlanOneTask([{ status: 'waiting', model: { model: 'fable', by: 'person' } }], on).enabled, false);
});

test('the page knows when autopilot itself carries on a branch after the usage limit', () => {
  const held = { id: '1', status: 'waiting', resumeFrom: 'feature/x' };
  const other = { id: '2', status: 'waiting' };
  const view = (autopilot) => ({ tasks: [held, other], autopilot });
  assert.equal(autopilotHolds(view({ on: true, pausedUntil: 1 }), 'feature/x'), held);
  assert.equal(autopilotHolds(view({ on: true }), 'feature/y'), null, 'nothing waits to carry on there');
  assert.equal(autopilotHolds(view({ on: false }), 'feature/x'), null, 'autopilot off: Continue carries on by hand');
  assert.equal(autopilotHolds(view({ on: true, only: ['2'] }), 'feature/x'), null, 'left out of autopilot');
  assert.equal(autopilotHolds(view({ on: true, only: ['1'] }), 'feature/x'), held);
  assert.equal(autopilotHolds(null, 'feature/x'), null);
});

test('a task Claude is continuing says why or which try, when that is known', () => {
  assert.equal(continuingText({ attempt: null }, undefined), 'Claude continuing');
  assert.equal(continuingText({ attempt: 2 }, { attempts: [{ status: 'failed' }] }), 'Claude continuing (2nd try)');
  assert.equal(continuingText({ attempt: 2 }, { attempts: [{ status: 'limit' }] }), 'Claude continuing (after a usage limit, 2nd try)');
  assert.equal(continuingText({ attempt: 3 }, { attempts: [] }), 'Claude continuing (3rd try)');
  assert.equal(continuingText({ attempt: 12 }, null), 'Claude continuing (12th try)');
});

test('the page keeps tasks stopped by the usage limit first and out of planning', () => {
  const held = { id: '1', status: 'waiting', resumeFrom: 'feature/x' };
  const a = { id: '2', status: 'waiting' };
  const b = { id: '3', status: 'waiting' };
  assert.equal(canMoveTask([held, a, b], 0, 1), false, 'held task can\'t go down past a normal one');
  assert.equal(canMoveTask([held, a, b], 1, -1), false, 'a normal task can\'t go up past it');
  assert.equal(canMoveTask([held, a, b], 1, 1), true);
  assert.equal(canMoveTask([held, a, b], 2, 1), false, 'already last');
  assert.equal(canPlanOneTask([held, a, b], { planModels: { suggest: true } }).enabled, true);
  const one = canPlanOneTask([held, a], { planModels: { suggest: true } });
  assert.match(one.why, /only picks the model/, 'only A is planned');
  const none = canPlanOneTask([held], { planModels: { suggest: true } });
  assert.equal(none.enabled, false);
  assert.match(none.why, /already started/);
});
