// Run with: npm test — checks the faint lines for PRs from someone else's copy of the project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forkPrText, forkPrLines, forkTouch, forkOrigin, forkGeometry, prTagFor, copyName, loadShowForkPrs } from '../web/src/forkPrs.js';

const pr = { number: 12, title: 'Faster search', owner: 'alice', author: 'alice', from: 'b', sha: 'x', url: 'u' };

test("a PR from someone's copy reads like \"alice's copy · PR #12: <title>\"", () => {
  assert.equal(forkPrText(pr).label, "alice's copy · PR #12: Faster search");
  assert.equal(copyName({}), "someone's copy");
  const long = forkPrText({ ...pr, title: 'x'.repeat(80) }).label;
  assert.ok(long.length < 80 && long.endsWith('…'));
  const { title } = forkPrText(pr, { defaultBranch: 'main' });
  assert.match(title, /alice suggested this change/);
  assert.match(title, /started from this point on main/);
  assert.doesNotMatch(title, /fork/i); // plain words
});

test('each line touches the commit where its work started, or the oldest one drawn on the main line', () => {
  const nodes = new Map([
    ['a', { x: 0, y: 0, branch: 'main' }],
    ['b', { x: 60, y: 0, branch: 'main' }],
    ['r', { x: -60, y: 40, branch: 'origin/x', remote: true }],
  ]);
  const lines = forkPrLines([pr, { ...pr, number: 13, from: 'gone' }, { ...pr, number: 14 }], nodes, 'main');
  assert.deepEqual(lines.map((l) => [l.pr.number, l.at.x, l.slot]), [[12, 60, 0], [13, 0, 0], [14, 60, 1]]);
  // Nothing to touch: left out.
  assert.deepEqual(forkPrLines([pr], new Map(), 'main'), []);
});

test('the lines come up from below the picture and end just under the commit', () => {
  const touch = forkTouch({ x: 100, y: 200 }, 1);
  assert.deepEqual(touch, { x: 100, y: 217 });
  const origin = forkOrigin(touch, 2, 600);
  assert.ok(origin.y > 600 && origin.x > touch.x);
  const geo = forkGeometry(origin, touch, 600);
  assert.ok(geo.d.startsWith(`M${origin.x},${origin.y}`) && geo.d.endsWith(`${touch.x},${touch.y}`));
  assert.ok(geo.label.y <= 600 - 14 && geo.label.y > touch.y);
});

test('branches with an open PR from the project itself get its number as a tag', () => {
  const openPrs = { own: [{ number: 11, branch: 'feature' }], forks: [] };
  assert.equal(prTagFor('origin/feature', { openPrs }), 11);
  assert.equal(prTagFor('feature', { openPrs }), 11);
  assert.equal(prTagFor('other', { openPrs }), null);
  assert.equal(prTagFor('mine', { openPrs, prs: { mine: { number: 4, state: 'open' } } }), 4);
  assert.equal(prTagFor('mine', { openPrs, prs: { mine: { number: 4, state: 'merged' } } }), null);
  assert.equal(prTagFor(null, { openPrs }), null);
});

test('other people\'s PRs are shown unless turned off', () => {
  assert.equal(loadShowForkPrs(), true);
});
