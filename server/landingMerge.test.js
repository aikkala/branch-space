import test from 'node:test';
import assert from 'node:assert/strict';
import { prLinks, prStubs, LANDING_MERGE_PX } from '../web/src/layout.js';

const line = (name, tipX, y) => ({ name, tip: { x: tipX, y }, head: { x: tipX, y } });
const mk = (landingGap) => {
  const lines = [line('main', 100, 0), line('a', 400, 50), line('b', 400, 100)];
  // Two PRs whose newest commits are newer than main's end: they land past it, `landingGap` px apart.
  lines[1].tip = { x: 300, y: 50 }; lines[2].tip = { x: 300, y: 100 };
  lines[1].head = { x: 250, y: 50 }; lines[2].head = { x: 250 + landingGap, y: 100 };
  return prLinks({ lines, prs: { a: { number: 6, base: 'main', state: 'open' }, b: { number: 9, base: 'main', state: 'open' } }, githubPrs: [] });
};

test('landing rings closer than the limit become one', () => {
  const links = mk(5);
  const lands = links.filter((l) => l.landing);

  assert.equal(lands[0].landing.x, lands[1].landing.x);
  assert.equal(prStubs(links, [line('main', 100, 0)]).length, 1);
});

test('landing rings further apart stay apart', () => {
  const lands = mk(LANDING_MERGE_PX + 20).filter((l) => l.landing);

  assert.notEqual(lands[0].landing.x, lands[1].landing.x);
});
