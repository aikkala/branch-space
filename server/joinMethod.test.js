// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JOIN_WORDS, joinButtonText, joinChoice, otherJoin, roundBranches } from '../web/src/joinMethod.js';
import { roundBranches as serverRounds } from './squash.js';
import { combinedLabel, layout } from '../web/src/layout.js';

const state = (extra = {}) => ({
  defaultBranch: 'main',
  mergeMethod: 'merge',
  tasks: { autopilot: { gatherBranch: 'autopilot/2026-12-09' }, tasks: [{ gatherInto: 'autopilot/2026-12-01' }] },
  ...extra,
});

test('the merge button offers a choice only for work joining the main line, starting from the setting', () => {
  assert.equal(joinChoice({ source: 'feature/x', target: 'main', state: state() }), 'merge');
  assert.equal(joinChoice({ source: 'feature/x', target: 'main', state: state({ mergeMethod: 'squash' }) }), 'squash');
  // Older states without the setting keep all steps.
  assert.equal(joinChoice({ source: 'feature/x', target: 'main', state: state({ mergeMethod: undefined }) }), 'merge');
  // GitHub's copy of a branch can be combined too.
  assert.equal(joinChoice({ source: 'origin/feature/x', target: 'main', state: state() }), 'merge');
  // No choice: into another branch, the main line itself, or an autopilot round (here or GitHub's copy of it).
  assert.equal(joinChoice({ source: 'feature/x', target: 'feature/y', state: state() }), null);
  assert.equal(joinChoice({ source: 'main', target: 'main', state: state() }), null);
  assert.equal(joinChoice({ source: 'autopilot/2026-12-09', target: 'main', state: state({ mergeMethod: 'squash' }) }), null);
  assert.equal(joinChoice({ source: 'autopilot/2026-12-01', target: 'main', state: state() }), null);
  assert.equal(joinChoice({ source: 'origin/autopilot/2026-12-01', target: 'main', state: state() }), null);
  assert.equal(joinChoice({ source: 'x', target: 'main', state: null }), null);
});

test('the words: plain, with the current way on the button', () => {
  assert.equal(joinButtonText('Merge', 'main', 'merge'), 'Merge into main · all steps');
  assert.equal(joinButtonText('Merge', 'main', 'squash', { anyway: true }), 'Merge into main anyway · as one step');
  assert.equal(joinButtonText('Merge', 'feature', null), 'Merge into feature');
  assert.equal(otherJoin('merge'), 'squash');
  assert.equal(otherJoin('squash'), 'merge');
  for (const w of Object.values(JOIN_WORDS)) assert.doesNotMatch(`${w.name} ${w.short} ${w.hint}`, /squash|rebase|commit/i);
});

test('the page and the server agree on which branches are autopilot rounds', () => {
  const view = state().tasks;
  assert.deepEqual([...roundBranches(view)].sort(), [...serverRounds(view)].sort());
});

test('the picture marks a combined step on the main line with the branch name', () => {
  const commits = [
    { sha: 'a', parents: [], subject: 'start' },
    { sha: 'c', parents: ['a'], subject: 'Dark mode' },
  ];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'c' }], defaultBranch: 'main', combined: [{ commit: 'c', branch: 'feature/dark', steps: 3 }, { commit: 'gone', branch: 'x' }] });
  assert.equal(g.combinedMarks.length, 1);
  const [m] = g.combinedMarks;
  assert.equal(m.sha, 'c');
  assert.equal(m.node.y, 0); // on the main line
  assert.deepEqual(m.names, ['feature/dark · 3 steps in one']);
  assert.ok(m.labelY > 0); // under the step
  assert.equal(combinedLabel({ branch: 'b', steps: 1 }), 'b');
  // Without any, nothing is marked.
  assert.deepEqual(layout({ commits, branches: [{ name: 'main', sha: 'c' }], defaultBranch: 'main' }).combinedMarks, []);
});
