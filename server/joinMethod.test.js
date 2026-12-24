// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JOIN_WORDS, joinButtonText, joinChoice, otherJoin, otherJoinLabel, otherJoinTitle, roundBranches } from '../web/src/joinMethod.js';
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

test("GitHub's own copy of the main line brought into it offers no choice: it always keeps every step", () => {
  assert.equal(joinChoice({ source: 'origin/main', target: 'main', state: state({ mergeMethod: 'squash' }) }), null);
  assert.equal(joinChoice({ source: 'origin/main', target: 'main', state: state() }), null);
  // Another remote's copy too, when the picture shows branches from it.
  const upstream = state({ mergeMethod: 'squash', remoteBranches: [{ name: 'upstream/main', remote: 'upstream', branch: 'main' }] });
  assert.equal(joinChoice({ source: 'upstream/main', target: 'main', state: upstream }), null);
  // A branch whose name merely ends in "/main" is not GitHub's copy.
  assert.equal(joinChoice({ source: 'feature/main', target: 'main', state: state({ mergeMethod: 'squash' }) }), 'squash');
  assert.equal(joinChoice({ source: 'origin/feature/main', target: 'main', state: state({ mergeMethod: 'squash' }) }), 'squash');
});

test('the words: commits and squash, with the current way on the button', () => {
  assert.equal(joinButtonText('Merge', 'main', 'merge'), 'Merge into main');
  assert.equal(joinButtonText('Merge', 'main', 'squash'), 'Squash into main');
  assert.equal(joinButtonText('Merge', 'main', 'squash', { anyway: true }), 'Squash into main anyway');
  assert.equal(joinButtonText('Merge', 'main', 'merge', { anyway: true }), 'Merge into main anyway');
  assert.equal(otherJoinLabel('merge'), 'Squash into one commit (just this merge)');
  assert.equal(otherJoinLabel('squash'), 'Keep all commits (just this merge)');
  assert.match(otherJoinTitle('merge'), /Just for this one; Settings → Project sets the usual way\.$/);
  assert.equal(joinButtonText('Merge', 'feature', null), 'Merge into feature');
  assert.equal(otherJoin('merge'), 'squash');
  assert.equal(otherJoin('squash'), 'merge');
  for (const w of Object.values(JOIN_WORDS)) assert.doesNotMatch(`${w.name} ${w.short} ${w.hint}`, /\bsteps?\b/i); // commits are called commits ("step" is a step of Claude's plan)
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
  assert.deepEqual(m.names, ['feature/dark · 3 commits squashed']);
  assert.ok(m.labelY > 0); // under the step
  assert.equal(combinedLabel({ branch: 'b', steps: 1 }), 'b');
  // Without any, nothing is marked.
  assert.deepEqual(layout({ commits, branches: [{ name: 'main', sha: 'c' }], defaultBranch: 'main' }).combinedMarks, []);
});
