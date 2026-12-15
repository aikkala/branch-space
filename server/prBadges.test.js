// Run with: npm test — checks that the "PR #N" badges keep clear of branch names and each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, prLinks, textWidth, DY } from '../web/src/layout.js';
import { placePrBadges, pictureObstacles, prBadgeText, pillWidth, HIDE_LABEL } from '../web/src/prBadges.js';

const boxOf = (at, text) => ({ x0: at.x - pillWidth(text) / 2, x1: at.x + pillWidth(text) / 2, y0: at.y - 9, y1: at.y + 9 });
const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
// A link two rows up from where it goes in, shaped as prLinks makes them.
const link = (number, over = {}) => ({ number, from: { x: 0, y: -2 * DY }, to: { x: 400, y: 0 }, mid: { x: 368, y: -DY }, ...over });

test('with nothing in the way the badge stays halfway along the line', () => {
  const l = link(3);
  assert.deepEqual(placePrBadges([l]).get(l).badge, l.mid);
});

test("a badge moves off another branch's name to the nearest clear spot on its line", () => {
  const l = link(3);
  const name = { x0: 300, x1: 460, y0: -DY - 8, y1: -DY + 24 };
  const { badge } = placePrBadges([l], [name]).get(l);
  assert.ok(!overlaps(boxOf(badge, prBadgeText(l)), name), 'clear of the name');
  assert.ok(Math.hypot(badge.x - l.mid.x, badge.y - l.mid.y) < 70, 'stays near the middle');
  assert.ok(badge.x >= l.from.x && badge.x <= l.to.x && badge.y >= l.from.y && badge.y <= l.to.y, 'stays on the line');
});

test('badges of lines that run together keep clear of each other, and so does the hide button', () => {
  const a = link(1);
  const b = link(2, { conflict: true });
  const places = placePrBadges([a, b]);
  const boxes = [boxOf(places.get(a).badge, prBadgeText(a)), boxOf(places.get(b).badge, prBadgeText(b))];
  assert.ok(!overlaps(...boxes));
  for (const l of [a, b]) for (const other of boxes) assert.ok(!overlaps(boxOf(places.get(l).hide, HIDE_LABEL), other));
});

test('a line covered from end to end gets its badge just beside it; with no room at all it still gets one', () => {
  const l = link(4, { from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, mid: { x: 168, y: 0 } });
  const strip = { x0: -100, x1: 300, y0: -4, y1: 4 };
  const { badge } = placePrBadges([l], [strip]).get(l);
  assert.ok(!overlaps(boxOf(badge, prBadgeText(l)), strip));
  const everywhere = { x0: -1000, x1: 1000, y0: -1000, y1: 1000 };
  assert.ok(placePrBadges([l], [everywhere]).get(l).badge);
});

test('a PR without a number yet gets no badge, only the hide button halfway along', () => {
  const l = link(null);
  assert.deepEqual(placePrBadges([l]).get(l), { badge: null, hide: l.mid });
});

test("in a drawn picture, a badge keeps off the name of a branch whose row lies between the PR's two ends", () => {
  const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });
  // main, a branch with a long name on the first row, and a branch with a PR further out (second row).
  const commits = [c('a'), c('b', 'a'), c('p', 'b'), c('q', 'b'), c('m', 'b'), c('m2', 'm'), c('m3', 'm2')];
  const names = ['main', 'a-branch-with-a-rather-long-name-indeed', 'proposed'];
  const nameWidth = (name) => textWidth(name, 13.5) + 100;
  const graph = layout({
    commits,
    branches: [{ name: names[0], sha: 'm3' }, { name: names[1], sha: 'p' }, { name: names[2], sha: 'q' }],
    defaultBranch: 'main',
    labelWidth: nameWidth,
  });
  const links = prLinks({ lines: graph.lines, prs: { proposed: { number: 12, base: 'main', state: 'open' } }, labelWidth: nameWidth });
  const obstacles = pictureObstacles({ ...graph, links, nameWidth: (l) => nameWidth(l.name), subText: () => '1 new commit' });
  const { badge } = placePrBadges(links, obstacles).get(links[0]);
  const box = boxOf(badge, 'PR #12');
  assert.deepEqual(obstacles.filter((o) => overlaps(o, box)), []);
});

test("Claude's mark sits right of the PR's badge, and the badge keeps room for it", async () => {
  const { badgeRow } = await import('../web/src/prBadges.js');
  const plain = badgeRow('PR #3');
  assert.deepEqual(plain, { width: pillWidth('PR #3'), badgeX: 0, markX: null, markWidth: 0 });
  const row = badgeRow('PR #3', 'Claude: 2');
  assert.ok(row.width > pillWidth('PR #3') + pillWidth('Claude: 2'), 'both pills and a gap');
  assert.ok(row.badgeX < 0 && row.markX > 0, 'badge on the left, mark on the right');
  assert.ok(row.badgeX + pillWidth('PR #3') / 2 < row.markX - row.markWidth / 2, 'they do not overlap');
  assert.ok(badgeRow('PR #3', 'Claude: 2', true).markWidth > row.markWidth, 'room for the pulsing dot');
  // Another branch's name right where the mark would go: the whole row moves off it, not just the badge.
  const l = link(3);
  // (near the mark's right end, well past the badge alone)
  const markAt = { x: l.mid.x + row.width / 2 - 8, y: l.mid.y };
  const name = { x0: markAt.x - 5, x1: markAt.x + 5, y0: markAt.y - 5, y1: markAt.y + 5 };
  assert.deepEqual(placePrBadges([l], [name]).get(l).badge, l.mid, 'without a mark the badge stays put');
  const { badge } = placePrBadges([l], [name], { mark: () => ({ short: 'Claude: 2' }) }).get(l);
  const rowBox = { x0: badge.x - row.width / 2, x1: badge.x + row.width / 2, y0: badge.y - 9, y1: badge.y + 9 };
  assert.ok(!overlaps(rowBox, name));
});
