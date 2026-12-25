// Run with: npm test — the page and the server keep GitHub's last good list of open PRs while refreshes fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepGoodOverview, failedOverview, knownGithubPrs, githubStaleNote } from '../web/src/githubKeep.js';
import { GithubOverview, keptOverview } from './github.js';

const GH = 'acme/shop';
const pr = (number, branch) => ({ number, branch, base: 'main', title: `PR ${number}` });
const good = (prs, at = 1000) => ({ github: GH, prs, issues: [{ number: 1 }], fetchedAt: at, goodAt: at });

test('an answer without an error is taken as it is, so a PR GitHub no longer lists drops out', () => {
  const kept = keepGoodOverview(good([pr(7, 'other')]), good([], 2000));
  assert.deepEqual(kept.prs, []);
  assert.equal(kept.goodAt, 2000);
  assert.deepEqual(knownGithubPrs(kept), []);
  // An older server's answer without goodAt counts as read when it was fetched.
  assert.equal(keepGoodOverview(null, { github: GH, prs: [], issues: [], fetchedAt: 5 }).goodAt, 5);
});

test("a failed refresh keeps the page's last good PRs when the server had none (it restarted, say)", () => {
  const prev = good([pr(7, 'other')]);
  const kept = keepGoodOverview(prev, { github: GH, prs: [], issues: [], fetchedAt: 3000, goodAt: null, failedAt: 3000, error: 'gh timed out' });
  assert.deepEqual(kept.prs, prev.prs);
  assert.deepEqual(kept.issues, prev.issues);
  assert.equal(kept.goodAt, 1000);
  assert.equal(kept.failedAt, 3000);
  assert.equal(kept.error, 'gh timed out');
  assert.deepEqual(knownGithubPrs(kept), prev.prs);
  // And again on the next failure: still the same list from 1000.
  const again = keepGoodOverview(kept, { github: GH, prs: [], issues: [], fetchedAt: 4000, error: 'rate limit' });
  assert.deepEqual(again.prs, prev.prs);
  assert.equal(again.goodAt, 1000);
  assert.equal(again.failedAt, 4000);
});

test("a failed refresh where the server kept its own good list uses the server's", () => {
  const server = { github: GH, prs: [pr(8, 'feature')], issues: [], fetchedAt: 3000, goodAt: 2500, failedAt: 3000, error: 'network' };
  const kept = keepGoodOverview(good([pr(7, 'other')]), server);
  assert.deepEqual(kept.prs.map((p) => p.number), [8]);
  assert.equal(kept.goodAt, 2500);
});

test("the page not reaching the server at all keeps what it had; with nothing good yet the PRs aren't known", () => {
  const kept = failedOverview(good([pr(7, 'other')]), 'Failed to fetch', 9000);
  assert.deepEqual(kept.prs.map((p) => p.number), [7]);
  assert.equal(kept.failedAt, 9000);
  assert.equal(kept.goodAt, 1000);
  const none = failedOverview(null, 'Failed to fetch', 9000);
  assert.equal(knownGithubPrs(none), null, 'unknown, so nothing acts on "no PRs"');
  assert.equal(knownGithubPrs(null), null);
  assert.equal(githubStaleNote(none), '');
});

test("another repository's list is never carried over", () => {
  const kept = keepGoodOverview(good([pr(7, 'other')]), { github: 'acme/other', prs: [], issues: [], fetchedAt: 3000, error: 'x' });
  assert.equal(knownGithubPrs(kept), null);
});

test('the stale note says when GitHub failed and when the shown answer is from', () => {
  const fmt = (t) => `@${t}`;
  const stale = keepGoodOverview(good([pr(7, 'other')]), { github: GH, prs: [], issues: [], fetchedAt: 3000, failedAt: 3000, error: 'x' });
  assert.equal(githubStaleNote(stale, fmt), "GitHub didn't answer at @3000; showing what it said at @1000.");
  assert.equal(githubStaleNote(good([]), fmt), '', 'nothing to say while fresh');
  assert.match(githubStaleNote(stale), /^GitHub didn't answer at .+; showing what it said at .+\.$/);
});

test('the server keeps its last good lists when GitHub fails, with the time it read them', async () => {
  let now = 1000;
  let fail = false;
  const repo = { path: '/tmp/project', run: async () => ({ code: 0, stdout: 'https://github.com/acme/shop.git\n' }) };
  const run = async (_cmd, args) => {
    if (fail) return { code: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway' };
    if (args[0] === 'pr') return { code: 0, stdout: JSON.stringify([{ number: 7, title: 'x', headRefName: 'other', baseRefName: 'main', createdAt: '2026-01-01T00:00:00Z' }]), stderr: '' };
    return { code: 0, stdout: '[]', stderr: '' };
  };
  const overview = new GithubOverview(repo, { run, now: () => now });
  const first = await overview.view();
  assert.equal(first.goodAt, 1000);
  assert.equal(first.prs.length, 1);
  fail = true;
  now = 5000;
  const failed = await overview.view({ fresh: true });
  assert.ok(failed.error);
  assert.equal(failed.prs.length, 1, 'the PR stays');
  assert.equal(failed.goodAt, 1000);
  assert.equal(failed.failedAt, 5000);
  assert.equal(failed.fetchedAt, 5000, 'not retried at once');
  // A server that never had an answer says so: goodAt null, nothing to keep.
  const fresh = keptOverview(null, { github: GH, at: 7, error: 'x' });
  assert.equal(fresh.goodAt, null);
  assert.deepEqual(fresh.prs, []);
  assert.equal(keptOverview(failed, { github: 'acme/other', at: 8, error: 'x' }).goodAt, null);
});
