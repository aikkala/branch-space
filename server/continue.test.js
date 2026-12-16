// Run with: npm test — "Continue this task" on a branch whose Claude job failed or was interrupted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canContinue, canRestart, restartChoices, continuePrompt, resumeMessage, attemptRecord, attemptNumber, originalTask, PICK_UP } from './continue.js';
import { canContinue as pageCanContinue, canRestart as pageCanRestart, unfinishedWork, offerRemoveOld } from '../web/src/unfinished.js';

test('only unfinished task jobs can be continued, and the page agrees with the server', () => {
  const cases = [
    [{ status: 'failed', kind: 'task' }, true],
    [{ status: 'interrupted', kind: 'task' }, true],
    [{ status: 'stopped', kind: 'task' }, true],
    [{ status: 'failed', kind: 'resolve' }, true],
    [{ status: 'failed', kind: 'catch-up' }, false],
    [{ status: 'done', kind: 'task' }, false],
    [{ status: 'running', kind: 'task' }, false],
    [undefined, false],
  ];
  for (const [job, expected] of cases) {
    assert.equal(canContinue(job), expected, JSON.stringify(job));
    assert.equal(pageCanContinue(job), expected, JSON.stringify(job));
  }
});

test('the new task is the original task plus "pick up where the last attempt stopped"', () => {
  const prompt = continuePrompt({ branch: 'dark-mode', status: 'failed', prompt: 'Add a dark mode', summary: 'Ran out of time on the settings page' });
  assert.ok(prompt.startsWith('Add a dark mode\n'));
  assert.ok(prompt.includes(PICK_UP));
  assert.match(prompt, /dark-mode/);
  assert.match(prompt, /failed part-way/);
  assert.match(prompt, /Ran out of time on the settings page/);
  assert.match(continuePrompt({ branch: 'x', status: 'interrupted', prompt: 'Do it' }), /interrupted/);
  assert.doesNotMatch(continuePrompt({ branch: 'x', status: 'interrupted', prompt: 'Do it' }), /ended with/);
});

test('continuing a continuation keeps the original task, not the stacked one', () => {
  const first = { branch: 'a', status: 'failed', prompt: 'Add search' };
  const second = { branch: 'a-continued', status: 'failed', prompt: continuePrompt(first), originalPrompt: originalTask(first) };
  const third = continuePrompt(second);
  assert.equal(third.split(PICK_UP).length, 2, 'the pick-up note appears once');
  assert.ok(third.startsWith('Add search\n'));
  assert.match(third, /a-continued/);
});

test('a long last message is shortened to its end', () => {
  const prompt = continuePrompt({ branch: 'x', status: 'failed', prompt: 'T', summary: 'a'.repeat(5000) + 'THE END' });
  assert.ok(prompt.length < 3000);
  assert.match(prompt, /THE END$/);
});

test('continuing happens on the same branch: the prompts say so, and a usage limit is named as the reason', () => {
  const job = { branch: 'feature/dark', status: 'failed', prompt: 'Add a dark mode', summary: 'limit reached' };
  assert.match(continuePrompt(job), /on this same branch \(`feature\/dark`\)/);
  assert.match(continuePrompt(job, { reason: 'limit' }), /usage limit/);
  const resume = resumeMessage(job);
  assert.ok(resume.includes(PICK_UP));
  assert.match(resume, /still on branch `feature\/dark`/);
  assert.doesNotMatch(resume, /Add a dark mode/, 'Claude remembers the task in its own conversation');
  assert.match(resumeMessage({ ...job, status: 'interrupted' }), /interrupted/);
});

test('an earlier attempt is kept as its own record, numbered', () => {
  const job = { id: 'j1', branch: 'b', status: 'failed', prompt: 'P', summary: 'S', log: '/logs/b-1.jsonl', sessionId: 's1', startedAt: 1, endedAt: 2, costUsd: 0.5 };
  assert.equal(attemptNumber(job), 1);
  assert.deepEqual(attemptRecord(job, 1), { n: 1, id: 'j1', status: 'failed', prompt: 'P', summary: 'S', log: '/logs/b-1.jsonl', sessionId: 's1', resumed: null, startSha: null, startedAt: 1, endedAt: 2, costUsd: 0.5, ranWith: null, modelUsed: null, unfinishedReason: null, time: null });
  assert.equal(attemptNumber({ attempts: [{}, {}] }), 3);
  assert.equal(attemptNumber({ attempt: 4, attempts: [{}] }), 4);
});

test('after continuing, removing the old attempt is offered only when the work went on on another branch', () => {
  assert.equal(offerRemoveOld('fix-login', 'fix-login-continued', 'main'), true);
  assert.equal(offerRemoveOld('fix-login', 'fix-login', 'main'), false); // continued on the same branch
  assert.equal(offerRemoveOld('main', 'main-continued', 'main'), false); // never the main line
  assert.equal(offerRemoveOld('fix-login', undefined, 'main'), false);
  assert.equal(offerRemoveOld(undefined, 'x-continued', 'main'), false);
});

test('a task stopped by the person, failed or interrupted can be started over from another branch; the page agrees', () => {
  const cases = [
    [{ status: 'stopped', kind: 'task' }, true],
    [{ status: 'failed', kind: 'task' }, true],
    [{ status: 'interrupted', kind: 'task' }, true],
    [{ status: 'stopped', kind: 'resolve' }, false],
    [{ status: 'failed', kind: 'catch-up' }, false],
    [{ status: 'question', kind: 'task' }, false],
    [{ status: 'running', kind: 'task' }, false],
    [{ status: 'done', kind: 'task' }, false],
    [undefined, false],
  ];
  for (const [job, expected] of cases) {
    assert.equal(canRestart(job), expected, JSON.stringify(job));
    assert.equal(pageCanRestart(job), expected, JSON.stringify(job));
  }
  assert.equal(unfinishedWork({ status: 'stopped' }).reason, 'stopped');
});

test('starting over keeps the other projects as they were chosen', () => {
  assert.deepEqual(restartChoices({}), []);
  assert.deepEqual(
    restartChoices({ deps: [
      { path: '/a', name: 'a', branch: 'dev', created: false, copy: '/x/a' },
      { path: '/b', name: 'b', branch: 'feature/x', created: true, from: 'main', copy: '/x/b' },
    ] }),
    [{ path: '/a', branch: 'dev' }, { path: '/b', from: 'main', create: true }],
  );
});

test("starting over leaves out the linked projects the task didn't use", () => {
  const job = { deps: [{ path: '/a', name: 'a', branch: 'dev', created: false }] };
  assert.deepEqual(restartChoices(job, ['/a', '/c']), [{ path: '/a', branch: 'dev' }, { path: '/c', skip: true }]);
  assert.deepEqual(restartChoices({}, ['/c']), [{ path: '/c', skip: true }]);
});

test('a stopped task is resumed with a note that the person stopped it', () => {
  const job = { branch: 'feature/x', status: 'stopped', prompt: 'Add a dark mode' };
  assert.match(resumeMessage(job), /stopped part-way by the person/);
  assert.match(continuePrompt(job), /stopped part-way by the person/);
});
