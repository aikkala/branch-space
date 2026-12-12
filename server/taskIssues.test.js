// Run with: npm test
// The page's view of the GitHub issues a task fixes (web/src/taskIssues.js): on the task, on its branch, and after merging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchIssues, fixesText, issueList, mergeIssueNotes, taskIssues } from '../web/src/taskIssues.js';

test('a task\'s issues, with a missing title filled in from the issues the page read from GitHub', () => {
  const task = { issue: { number: 20, url: null, title: null }, alsoIssues: [{ number: 23, url: 'u23', title: 'Slow' }] };
  const known = [{ number: 20, title: 'Blank start screen', url: 'https://github.com/o/p/issues/20' }];
  assert.deepEqual(taskIssues(task, known), [
    { number: 20, url: 'https://github.com/o/p/issues/20', title: 'Blank start screen' },
    { number: 23, url: 'u23', title: 'Slow' },
  ]);
  assert.deepEqual(taskIssues({ issue: null }), []);
  assert.equal(fixesText({ number: 20, title: 'Blank start screen' }), 'Fixes issue #20: Blank start screen');
  assert.equal(fixesText({ number: 20 }), 'Fixes issue #20');
});

test('a branch shows the issues of its task and of the tasks it was built on top of', () => {
  const tasks = [
    { branch: 'feature/a', status: 'done', issue: { number: 7 } },
    { branch: 'feature/b', status: 'done', startedFrom: 'feature/a', issue: { number: 3, title: 'Three' } },
    { branch: 'feature/c', status: 'waiting', issue: { number: 9 } },
  ];
  assert.deepEqual(branchIssues('feature/b', tasks).map((i) => i.number), [3, 7]);
  assert.deepEqual(branchIssues('feature/c', tasks), [], 'a task not started yet has no branch of its own');
  assert.deepEqual(branchIssues('main', tasks), []);
});

test('after merging: closed now, closing once the main line is sent, or a warning', () => {
  assert.deepEqual(mergeIssueNotes({ closedIssues: [7], issuesNotClosed: [], issuesOnceSent: [] }, 'main'), { closedNote: '; issue #7 closed on GitHub', notes: [] });
  assert.deepEqual(mergeIssueNotes({ closedIssues: [], issuesNotClosed: [20], issuesOnceSent: [20], issueError: 'HTTP 403' }, 'main').notes, [
    { text: 'Fixes issue #20: it closes on GitHub by itself once main is sent there.', kind: 'info' },
  ]);
  assert.equal(mergeIssueNotes({ issuesNotClosed: [3, 5], issuesOnceSent: [3, 5] }, 'main').notes[0].text, 'Fixes issues #3 and #5: they close on GitHub by themselves once main is sent there.');
  // GitHub has the merge already, yet the issue couldn't be closed: say why.
  assert.deepEqual(mergeIssueNotes({ issuesNotClosed: [4], issuesOnceSent: [], issueError: 'HTTP 403' }, 'main').notes, [
    { text: "Couldn't close issue #4 on GitHub: HTTP 403", kind: 'warn' },
  ]);
  assert.deepEqual(mergeIssueNotes({}, 'main'), { closedNote: '', notes: [] });
  assert.equal(issueList([1, 2, 3]), 'issues #1, #2 and #3');
});
