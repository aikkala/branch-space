// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GithubOverview, checksSummary, prStage, shapePr, shapeIssue } from './github.js';

/** A stand-in Repo whose origin is `originUrl`. */
const fakeRepo = (originUrl) => ({
  path: '/tmp/project',
  run: async () => (originUrl ? { code: 0, stdout: `${originUrl}\n` } : { code: 1, stdout: '' }),
});

/** A stand-in for `gh`: answers `pr list` and `issue list`, and counts calls. */
function fakeGh({ prs = [], issues = [], fail = null } = {}) {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    if (fail) return fail;
    return { code: 0, stdout: JSON.stringify(args[0] === 'pr' ? prs : issues), stderr: '' };
  };
  return { calls, run };
}

test('sums up GitHub checks', () => {
  assert.equal(checksSummary([]), null);
  assert.equal(checksSummary(undefined), null);
  assert.equal(checksSummary([{ status: 'COMPLETED', conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'passing');
  assert.equal(checksSummary([{ status: 'IN_PROGRESS', conclusion: '' }, { state: 'SUCCESS' }]), 'pending');
  assert.equal(checksSummary([{ status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' }]), 'failing');
  assert.equal(checksSummary([{ state: 'ERROR' }]), 'failing');
});

test('says what each PR is waiting for', () => {
  assert.equal(prStage({ isDraft: true, mergeable: 'CONFLICTING' }), 'draft');
  assert.equal(prStage({ mergeable: 'CONFLICTING', reviewDecision: 'APPROVED' }), 'conflict');
  assert.equal(prStage({ statusCheckRollup: [{ conclusion: 'FAILURE' }], reviewDecision: 'APPROVED' }), 'failing');
  assert.equal(prStage({ reviewDecision: 'CHANGES_REQUESTED' }), 'changes');
  assert.equal(prStage({ reviewDecision: 'APPROVED', mergeable: 'MERGEABLE' }), 'ready');
  assert.equal(prStage({ reviewDecision: 'REVIEW_REQUIRED' }), 'review');
  assert.equal(prStage({}), 'review');
});

test('shapes PRs and issues for the page', () => {
  const pr = shapePr({
    number: 7, title: 'Add x', url: 'https://github.com/o/p/pull/7', author: { login: 'ann' }, headRefName: 'feature/x',
    baseRefName: 'main', isDraft: false, createdAt: '2026-11-01T00:00:00Z', labels: [{ name: 'bug', color: 'ff0000' }],
    comments: [{}, {}], statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }], isCrossRepository: true,
  });
  assert.deepEqual(
    { ...pr },
    {
      number: 7, title: 'Add x', url: 'https://github.com/o/p/pull/7', author: 'ann', branch: 'feature/x', base: 'main',
      fromFork: true, createdAt: '2026-11-01T00:00:00Z', updatedAt: null, labels: [{ name: 'bug', color: 'ff0000' }],
      comments: 2, checks: 'passing', stage: 'review',
    },
  );
  const issue = shapeIssue({ number: 3, title: 'Broken', assignees: [{ login: 'bob' }], comments: [], author: { login: 'cy' } });
  assert.equal(issue.stage, 'assigned');
  assert.deepEqual(issue.assignees, ['bob']);
  assert.equal(shapeIssue({ number: 4, title: 'Idea' }).stage, 'unassigned');
});

test('reads open PRs and issues from GitHub, oldest first, and remembers them for a while', async () => {
  let clock = 1000;
  const gh = fakeGh({
    prs: [
      { number: 2, title: 'Newer', createdAt: '2026-11-10T00:00:00Z', reviewDecision: 'APPROVED' },
      { number: 1, title: 'Older', createdAt: '2026-11-01T00:00:00Z', isDraft: true },
    ],
    issues: [{ number: 5, title: 'Bug', createdAt: '2026-10-01T00:00:00Z' }],
  });
  const overview = new GithubOverview(fakeRepo('git@github.com:owner/project.git'), { run: gh.run, now: () => clock, maxAgeMs: 500 });
  const v = await overview.view();
  assert.equal(v.github, 'owner/project');
  assert.deepEqual(v.prs.map((p) => [p.number, p.stage]), [[1, 'draft'], [2, 'ready']]);
  assert.deepEqual(v.issues.map((i) => i.number), [5]);
  assert.equal(v.error, undefined);
  assert.equal(gh.calls.length, 2);
  assert.ok(gh.calls.every((args) => args.includes('--repo') && args.includes('owner/project') && args.includes('open')));

  await overview.view(); // remembered
  assert.equal(gh.calls.length, 2);
  await overview.view({ fresh: true }); // asked again on request
  assert.equal(gh.calls.length, 4);
  clock += 600;
  await overview.view(); // too old: asked again
  assert.equal(gh.calls.length, 6);
});

test('has nothing to show for projects that are not on GitHub', async () => {
  const gh = fakeGh();
  const v = await new GithubOverview(fakeRepo('https://gitlab.com/o/p.git'), { run: gh.run }).view();
  assert.equal(v.github, null);
  assert.deepEqual(v.prs, []);
  assert.equal(gh.calls.length, 0);
  assert.equal((await new GithubOverview(fakeRepo(null), { run: gh.run }).view()).github, null);
});

test('explains plainly when GitHub cannot be asked, keeping what it showed before', async () => {
  const missing = await new GithubOverview(fakeRepo('https://github.com/o/p'), { run: fakeGh({ fail: { code: 'ENOENT' } }).run }).view();
  assert.match(missing.error, /cli\.github\.com/);

  const gh = fakeGh({ prs: [{ number: 1, title: 'A' }] });
  const overview = new GithubOverview(fakeRepo('https://github.com/o/p'), { run: gh.run });
  await overview.view();
  overview.runCmd = fakeGh({ fail: { code: 1, stdout: '', stderr: 'You are not logged in; run gh auth login' } }).run;
  const v = await overview.view({ fresh: true });
  assert.match(v.error, /doesn't know who you are/);
  assert.deepEqual(v.prs.map((p) => p.number), [1]);
});
