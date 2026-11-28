// Run with: npm test — the "New issue" window's choice of which open project's GitHub page the issue goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstTarget, newIssueNotice, targetLabel } from '../web/src/newIssue.js';

const here = { id: 'h1', name: 'branch-space', github: 'me/branch-space', current: true };
const bike = { id: 'b1', name: 'bike-fit', github: 'me/bike-fit', current: false };

test('the window starts with this project, or the one Claude\'s draft names', () => {
  assert.deepEqual(firstTarget([here, bike]), { id: 'h1', missing: null });
  assert.deepEqual(firstTarget([here, bike], { title: 'A', body: '' }), { id: 'h1', missing: null });
  assert.deepEqual(firstTarget([here, bike], { project: { id: 'b1', name: 'bike-fit' } }), { id: 'b1', missing: null });
  // Found by name when its id changed (opened again), whatever the capitals.
  assert.deepEqual(firstTarget([here, bike], { project: { id: 'old', name: 'Bike-Fit' } }), { id: 'b1', missing: null });
  // Meant for a project that isn't open or isn't on GitHub: nothing chosen, and the window says so.
  assert.deepEqual(firstTarget([here, bike], { project: { id: 'm1', name: 'mujoco-cyclist' } }), { id: null, missing: 'mujoco-cyclist' });
  assert.deepEqual(firstTarget([here], { wanted: 'nowhere' }), { id: null, missing: 'nowhere' });
  // This project not on GitHub: the person chooses.
  assert.deepEqual(firstTarget([bike]), { id: null, missing: null });
});

test('the notice before sending names the chosen project and its GitHub repository', () => {
  assert.match(newIssueNotice(here), /this project’s GitHub page \(branch-space, me\/branch-space\)/);
  assert.match(newIssueNotice(here), /anyone can see it/);
  assert.match(newIssueNotice(bike), /the GitHub page of bike-fit \(me\/bike-fit\), not this project’s/);
  assert.notEqual(newIssueNotice(here), newIssueNotice(bike));
  assert.match(newIssueNotice(null), /Choose above which project/);
  assert.equal(targetLabel(here), 'branch-space (this project) – me/branch-space');
  assert.equal(targetLabel(bike), 'bike-fit – me/bike-fit');
});
