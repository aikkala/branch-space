import test from 'node:test';
import assert from 'node:assert/strict';
import { issuesText, parseIssueNumbers } from '../web/src/taskIssues.js';

test('the issue box reads numbers in several forms', () => {
  assert.deepEqual(parseIssueNumbers('20'), [20]);
  assert.deepEqual(parseIssueNumbers('#20, 21 ;20 abc 0'), [20, 21]);
  assert.deepEqual(parseIssueNumbers(''), []);
  assert.deepEqual(parseIssueNumbers(null), []);
});

test('the issue box shows a task\'s linked issues', () => {
  assert.equal(issuesText({ issue: { number: 3 }, alsoIssues: [{ number: 5 }] }), '3, 5');
  assert.equal(issuesText({ issue: null }), '');
});
