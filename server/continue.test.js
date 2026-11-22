// Run with: npm test — "Continue this task" on a branch whose Claude job failed or was interrupted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canContinue, continuePrompt, continueBranchName, originalTask, PICK_UP } from './continue.js';
import { canContinue as pageCanContinue, offerRemoveOld } from '../web/src/unfinished.js';

test('only unfinished task jobs can be continued, and the page agrees with the server', () => {
  const cases = [
    [{ status: 'failed', kind: 'task' }, true],
    [{ status: 'interrupted', kind: 'task' }, true],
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

test('the new branch gets a free "-continued" name without stacking suffixes', async () => {
  const taken = new Set(['dark-mode-continued', 'dark-mode-continued-2']);
  const exists = async (n) => taken.has(n);
  assert.equal(await continueBranchName('search', exists), 'search-continued');
  assert.equal(await continueBranchName('dark-mode', exists), 'dark-mode-continued-3');
  assert.equal(await continueBranchName('dark-mode-continued', exists), 'dark-mode-continued-3');
  assert.equal(await continueBranchName('feature/x-continued-4', exists), 'feature/x-continued');
});

test('after continuing, removing the old attempt is offered only when the work went on on another branch', () => {
  assert.equal(offerRemoveOld('fix-login', 'fix-login-continued', 'main'), true);
  assert.equal(offerRemoveOld('fix-login', 'fix-login', 'main'), false); // continued on the same branch
  assert.equal(offerRemoveOld('main', 'main-continued', 'main'), false); // never the main line
  assert.equal(offerRemoveOld('fix-login', undefined, 'main'), false);
  assert.equal(offerRemoveOld(undefined, 'x-continued', 'main'), false);
});
