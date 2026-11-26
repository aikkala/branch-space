// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GithubOverview, UNKNOWN_RETRY_MS, hasUnknownPr, checksSummary, prStage, shapePr, shapeIssue, issueTaskPrompt, issueTaskTitle } from './github.js';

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
      comments: 2, checks: 'passing', stage: 'review', mergeable: null, headSha: null,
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

test("asks again soon while GitHub hasn't worked out whether a PR clashes", async () => {
  let clock = 1000;
  const gh = fakeGh({ prs: [{ number: 3, title: 'New', createdAt: '2026-11-10T00:00:00Z', mergeable: 'UNKNOWN' }] });
  const overview = new GithubOverview(fakeRepo('https://github.com/o/p'), { run: gh.run, now: () => clock, maxAgeMs: 60_000 });
  const v = await overview.view();
  assert.equal(v.prs[0].mergeable, 'UNKNOWN');
  assert.ok(hasUnknownPr(v));
  await overview.view(); // still fresh enough
  assert.equal(gh.calls.length, 2);
  clock += UNKNOWN_RETRY_MS + 1; // well within the usual minute, but the answer was unknown: asked again
  await overview.view();
  assert.equal(gh.calls.length, 4);
  // Only PRs from this copy count, and not when the last check failed.
  assert.equal(hasUnknownPr({ prs: [{ mergeable: 'UNKNOWN', fromFork: true }] }), false);
  assert.equal(hasUnknownPr({ prs: [{ mergeable: 'UNKNOWN' }], error: 'offline' }), false);
  assert.equal(hasUnknownPr({ prs: [{ mergeable: 'MERGEABLE' }] }), false);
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

test('turns an issue into a task description with its text and comments', () => {
  const issue = {
    number: 12, title: 'Login button does nothing', url: 'https://github.com/o/p/issues/12', author: { login: 'ann' },
    labels: [{ name: 'bug' }], body: 'Clicking it on Safari shows nothing.',
    comments: [{ author: { login: 'bob' }, body: 'Same on Firefox.' }, { author: { login: 'cy' }, body: '  ' }],
  };
  const prompt = issueTaskPrompt(issue, 'o/p');
  assert.match(prompt, /^Resolve GitHub issue #12 in o\/p: Login button does nothing/);
  assert.match(prompt, /https:\/\/github\.com\/o\/p\/issues\/12/);
  assert.match(prompt, /Labels: bug/);
  assert.match(prompt, /Clicking it on Safari shows nothing\./);
  assert.match(prompt, /bob wrote:\nSame on Firefox\./);
  assert.doesNotMatch(prompt, /cy wrote/); // empty comments are left out
  assert.match(prompt, /mention "#12"/);
  assert.equal(issueTaskTitle(issue), 'Issue #12: Login button does nothing');

  const bare = issueTaskPrompt({ number: 3, title: 'Idea', body: '', comments: [] }, 'o/p');
  assert.match(bare, /no description beyond its title/);
  assert.doesNotMatch(bare, /Comments:/);

  const long = issueTaskPrompt({ number: 4, title: 'Long', body: 'x'.repeat(10_000), comments: Array.from({ length: 15 }, (_, i) => ({ body: `c${i}` })) });
  assert.match(long, /cut short/);
  assert.match(long, /Latest 10 of 15 comments/);
  assert.doesNotMatch(long, /\bc4\b/);
  assert.match(long, /\bc14\b/);
});

test('reads one issue in full to make a task from it', async () => {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: JSON.stringify({ number: 9, title: 'Crash', url: 'https://github.com/o/p/issues/9', body: 'It crashes.', comments: [] }), stderr: '' };
  };
  const overview = new GithubOverview(fakeRepo('https://github.com/o/p.git'), { run });
  const r = await overview.issueForTask('9');
  assert.deepEqual(calls[0].slice(0, 5), ['issue', 'view', '9', '--repo', 'o/p']);
  assert.equal(r.number, 9);
  assert.equal(r.taskTitle, 'Issue #9: Crash');
  assert.match(r.prompt, /It crashes\./);

  await assert.rejects(overview.issueForTask('abc'), /not an issue number/);
  await assert.rejects(new GithubOverview(fakeRepo(null), { run }).issueForTask(1), /isn't on GitHub/);
});

test('closes open issues after a merge and reopens only those it closed', async () => {
  const states = { 3: 'OPEN', 4: 'CLOSED', 5: 'OPEN' };
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    const n = Number(args[2]);
    if (n === 5 && args[1] === 'close') return { code: 1, stdout: '', stderr: 'HTTP 403: no permission' };
    if (args[1] === 'view') return { code: 0, stdout: JSON.stringify({ state: states[n] }), stderr: '' };
    states[n] = args[1] === 'close' ? 'CLOSED' : 'OPEN';
    return { code: 0, stdout: '', stderr: '' };
  };
  const overview = new GithubOverview(fakeRepo('https://github.com/o/p.git'), { run });
  overview.last = { fetchedAt: Date.now(), prs: [], issues: [] };

  const r = await overview.closeIssues([3, 4, 5, 3], 'Merged into main.');
  assert.deepEqual(r.closed, [3]);
  assert.deepEqual(r.failed.map((f) => f.number), [5]);
  assert.match(r.failed[0].error, /no permission/);
  assert.ok(calls.some((a) => a.join(' ') === 'issue close 3 --repo o/p --comment Merged into main.'));
  assert.ok(!calls.some((a) => a[1] === 'close' && a[2] === '4'), 'an issue closed already is left alone');
  assert.equal(overview.last, null, 'the issue list is asked for again');

  const back = await overview.reopenIssues(r.closed, 'Merge taken back.');
  assert.deepEqual(back.reopened, [3]);
  assert.equal(states[3], 'OPEN');
  assert.equal(states[4], 'CLOSED');

  // Not on GitHub, or nothing to close: GitHub isn't asked.
  calls.length = 0;
  assert.deepEqual(await new GithubOverview(fakeRepo(null), { run }).closeIssues([1]), { closed: [], failed: [] });
  assert.deepEqual(await overview.closeIssues([]), { closed: [], failed: [] });
  assert.equal(calls.length, 0);
});

test('GitHub Releases: made with the notes (a fix is not made "latest"), and removed without minding a missing one', async () => {
  const calls = [];
  let answer = { code: 0, stdout: 'https://github.com/owner/project/releases/tag/v1.4\n', stderr: '' };
  const run = async (cmd, args) => {
    calls.push(args);
    return answer;
  };
  const overview = new GithubOverview(fakeRepo('git@github.com:owner/project.git'), { run });
  assert.equal(await overview.createRelease({ name: 'v1.4', notes: 'Changes:\n- search' }), 'https://github.com/owner/project/releases/tag/v1.4');
  assert.deepEqual(calls.at(-1), ['release', 'create', 'v1.4', '--repo', 'owner/project', '--verify-tag', '--title', 'v1.4', '--notes', 'Changes:\n- search']);
  await overview.createRelease({ name: 'v1.3.1', notes: '', latest: false });
  assert.equal(calls.at(-1).at(-1), '--latest=false');

  await overview.deleteRelease('v1.4');
  assert.deepEqual(calls.at(-1), ['release', 'delete', 'v1.4', '--repo', 'owner/project', '--yes']);
  answer = { code: 1, stdout: '', stderr: 'release not found' };
  await overview.deleteRelease('v9'); // nothing to remove: fine
  answer = { code: 1, stdout: '', stderr: 'HTTP 403: forbidden' };
  await assert.rejects(overview.deleteRelease('v1.4'), /forbidden/);
});
