// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { parseReview, reviewPrompt, Reviews, fetchPr, prRef, pickFindings, reviewFixPrompt } from './review.js';
import { GithubOverview, prConversation, reviewError } from './github.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

test("reads Claude's review, also when it is wrapped in prose, and cleans it up", () => {
  const reply = 'Here is my review:\n```json\n' + JSON.stringify({
    summary: 'Adds a shop.',
    fit: 'Follows the existing pattern.',
    parts: [{ name: 'The shop', files: ['shop.js'], change: 'new' }, { name: '' }],
    concerns: [{ level: 'HIGH', title: 'No tests', detail: 'Nothing checks it.', files: 'x' }, { level: 'weird', title: 'Naming' }, { title: '' }],
    questions: ['Why?', ''],
    verdict: 'changes',
    verdictWhy: 'Tests first.',
    comment: 'Please add tests.',
  }) + '\n```\nThanks.';
  const r = parseReview(reply);
  assert.equal(r.summary, 'Adds a shop.');
  assert.deepEqual(r.parts, [{ name: 'The shop', files: ['shop.js'], change: 'new' }]);
  assert.deepEqual(r.concerns.map((c) => [c.level, c.title, c.files]), [['high', 'No tests', []], ['medium', 'Naming', []]]);
  assert.deepEqual(r.questions, ['Why?']);
  assert.equal(r.verdict, 'changes');
  assert.equal(r.comment, 'Please add tests.');
  assert.equal(parseReview('{"summary":"ok","verdict":"maybe"}').verdict, 'comment');
  assert.throws(() => parseReview('I could not review this.'), /did not reply with a review/);
});

test("picks the ticked findings once each, in the review's order, and asks Claude to fix only those", () => {
  const review = { concerns: [{ level: 'high', title: 'A', detail: 'a', files: ['x.js'] }, { level: 'low', title: 'B', detail: '', files: [] }, { level: 'medium', title: 'C', detail: 'c', files: [] }] };
  assert.deepEqual(pickFindings(review, [2, '0', 0, 9, -1, 'x']).map((c) => c.title), ['A', 'C']);
  assert.deepEqual(pickFindings(review, null), []);
  assert.deepEqual(pickFindings(null, [0]), []);
  const prompt = reviewFixPrompt({ pr: { number: 5, title: 'Add X', body: 'Why X\nmatters' }, findings: pickFindings(review, [0, 2]), branch: 'add-x' });
  assert.match(prompt, /pull request #5 "Add X"/);
  assert.match(prompt, /`add-x`/);
  assert.match(prompt, /> Why X\n> matters/, 'the description is quoted, as context');
  assert.match(prompt, /1\. \[Serious\] A\n {3}a\n {3}Files: x\.js/);
  assert.match(prompt, /2\. \[Worth a look\] C/);
  assert.doesNotMatch(prompt, /\] B/);
  assert.doesNotMatch(prompt, /already be handled/);
  assert.match(reviewFixPrompt({ pr: { number: 5 }, findings: [review.concerns[1]], branch: 'b', outdated: true }), /no description[\s\S]*may already be handled/);
});

test('the review request includes the PR, what it touches and what reviewers said', () => {
  const prompt = reviewPrompt({
    pr: { number: 7, title: 'Add shop', base: 'main', author: 'ana', body: 'It adds a shop.' },
    conversation: [{ kind: 'review', author: 'bo', state: 'CHANGES_REQUESTED', body: 'Needs tests' }, { kind: 'line', author: 'cy', path: 'a.js', line: 3, body: 'typo' }],
    mapText: '- shop.js [added]: Shop (class) added',
  });
  assert.match(prompt, /pull request #7 \("Add shop"\)/);
  assert.match(prompt, /It adds a shop\./);
  assert.match(prompt, /shop\.js \[added\]/);
  assert.match(prompt, /bo \(changes requested\): Needs tests/);
  assert.match(prompt, /cy on a\.js:3: typo/);
  assert.match(prompt, /architecture/);
});

test("lists a PR's conversation oldest first, leaving out empty review shells", () => {
  const items = prConversation(
    {
      comments: [{ author: { login: 'ana' }, body: 'Looks fine', createdAt: '2026-01-03T00:00:00Z' }, { author: { login: 'x' }, body: '  ' }],
      reviews: [
        { author: { login: 'bo' }, body: '', state: 'COMMENTED', submittedAt: '2026-01-02T00:00:00Z' },
        { author: { login: 'bo' }, body: '', state: 'APPROVED', submittedAt: '2026-01-04T00:00:00Z' },
      ],
    },
    [{ user: { login: 'cy' }, body: 'Rename this', path: 'a.js', line: 4, created_at: '2026-01-01T00:00:00Z', html_url: 'u' }],
  );
  assert.deepEqual(items.map((i) => [i.kind, i.author, i.state ?? null]), [['line', 'cy', null], ['comment', 'ana', null], ['review', 'bo', 'APPROVED']]);
  assert.equal(items[0].path, 'a.js');
});

test('posts comments and reviews with gh, and explains why GitHub said no', async () => {
  const calls = [];
  let answer = { code: 0, stdout: '', stderr: '' };
  const overview = new GithubOverview(
    { path: '/tmp/p', run: async () => ({ code: 0, stdout: 'git@github.com:o/r.git\n' }) },
    { run: async (_cmd, args) => (calls.push(args), answer) },
  );
  await overview.postReview(5, { action: 'comment', body: 'Nice' });
  await overview.postReview(5, { action: 'approve' });
  await overview.postReview(5, { action: 'changes', body: 'Fix it' });
  assert.deepEqual(calls, [
    ['pr', 'comment', '5', '--repo', 'o/r', '--body', 'Nice'],
    ['pr', 'review', '5', '--repo', 'o/r', '--approve'],
    ['pr', 'review', '5', '--repo', 'o/r', '--request-changes', '--body', 'Fix it'],
  ]);
  await assert.rejects(overview.postReview(5, { action: 'comment', body: ' ' }), /Write something/);
  await assert.rejects(overview.postReview(5, { action: 'changes' }), /what should be changed/);
  answer = { code: 1, stdout: '', stderr: 'failed to create review: Can not approve your own pull request' };
  await assert.rejects(overview.postReview(5, { action: 'approve' }), /doesn't let you approve your own PR/);
  assert.match(reviewError('Can not request changes on your own pull request', 'changes'), /ask for changes on your own PR/);
});

test('accepts a PR with gh, trying another way of merging if the project only allows that', async () => {
  const calls = [];
  let answers = [];
  // `gh pr view` answers about the PR; every other call takes the next answer (OK when none is left).
  let view = { code: 1, stdout: '', stderr: 'no' };
  const overview = new GithubOverview(
    { path: '/tmp/p', run: async () => ({ code: 0, stdout: 'git@github.com:o/r.git\n' }) },
    { run: async (_cmd, args) => (calls.push(args), args[1] === 'view' ? view : answers.shift() ?? { code: 0, stdout: '', stderr: '' }) },
  );
  const merges = () => calls.filter((a) => a[1] === 'merge');
  assert.deepEqual(await overview.acceptPr(5), { action: 'accept', number: 5, how: 'merge', wanted: 'merge', combined: null, branch: null, base: null, head: null });
  assert.deepEqual(merges(), [['pr', 'merge', '5', '--repo', 'o/r', '--merge']]);

  // Merge commits switched off on GitHub: squashes instead.
  calls.length = 0;
  answers = [{ code: 1, stdout: '', stderr: 'GraphQL: Merge commits are not allowed on this repository. (mergePullRequest)' }];
  assert.equal((await overview.acceptPr(5)).how, 'squash');
  assert.deepEqual(merges().map((a) => a[5]), ['--merge', '--squash']);

  // Other refusals are explained, without trying again.
  calls.length = 0;
  answers = [{ code: 1, stdout: '', stderr: 'X Pull request o/r#5 is not mergeable: the merge commit cannot be cleanly created.' }];
  await assert.rejects(overview.acceptPr(5), /clashes with the branch/);
  assert.equal(merges().length, 1);
  answers = [{ code: 1, stdout: '', stderr: 'GraphQL: Pull Request is still a draft (mergePullRequest)' }];
  await assert.rejects(overview.acceptPr(5), /still marked as a draft/);
  answers = [{ code: 1, stdout: '', stderr: 'X Pull request o/r#5 is not mergeable: the base branch policy prohibits the merge.' }];
  await assert.rejects(overview.acceptPr(5), /rules on GitHub/);
  await assert.rejects(overview.acceptPr('x'), /not a PR number/);
});

test('accepting a PR uses the chosen way first: combined into one step with one plain message, and recorded', async () => {
  const calls = [];
  let answers = [];
  const pr = { title: 'Dark mode', body: 'Adds a dark theme.\n\n_Made with Branch Space._', headRefName: 'feature/dark', headRefOid: 'h1', baseRefName: 'main' };
  const overview = new GithubOverview(
    { path: '/tmp/p', run: async (args) => (args[0] === 'config' ? { code: 0, stdout: 'git@github.com:o/r.git\n' } : { code: 1, stdout: '', stderr: '' }) },
    {
      run: async (_cmd, args) => {
        calls.push(args);
        if (args[1] === 'view') {
          return args.includes('mergeCommit,commits')
            ? { code: 0, stdout: JSON.stringify({ mergeCommit: { oid: 'c9' }, commits: [{}, {}, {}] }) }
            : { code: 0, stdout: JSON.stringify(pr) };
        }
        return answers.shift() ?? { code: 0, stdout: '', stderr: '' };
      },
    },
  );
  const merges = () => calls.filter((a) => a[1] === 'merge');

  const r = await overview.acceptPr(7, { method: 'squash' });
  assert.equal(r.how, 'squash');
  assert.equal(r.wanted, 'squash');
  const args = merges()[0];
  assert.equal(args[5], '--squash');
  // One message: the PR's title and description (not GitHub's list of the old steps), without the signature.
  assert.equal(args[args.indexOf('--subject') + 1], 'Dark mode (#7)');
  assert.equal(args[args.indexOf('--body') + 1], 'Adds a dark theme.');
  assert.deepEqual(r.combined, { branch: 'feature/dark', head: 'h1', commit: 'c9', into: 'main', pr: 7, steps: 3 });

  // The choice can depend on the PR (e.g. an autopilot round always keeps its steps).
  calls.length = 0;
  const seen = [];
  const k = await overview.acceptPr(7, { method: async (p) => (seen.push(p.headRefName), 'merge') });
  assert.deepEqual(seen, ['feature/dark']);
  assert.equal(k.how, 'merge');
  assert.equal(k.combined, null);
  assert.deepEqual(merges().map((a) => a[5]), ['--merge']);

  // GitHub doesn't allow combining here: it falls back to keeping all steps, and says what it wanted.
  calls.length = 0;
  answers = [{ code: 1, stdout: '', stderr: 'GraphQL: Squash merges are not allowed on this repository. (mergePullRequest)' }];
  const f = await overview.acceptPr(7, { method: 'squash' });
  assert.deepEqual([f.wanted, f.how, f.combined], ['squash', 'merge', null]);
  assert.deepEqual(merges().map((a) => a[5]), ['--squash', '--merge']);
});

test('reads one PR for reviewing, with its line comments and who is signed in', async () => {
  const overview = new GithubOverview(
    { path: '/tmp/p', run: async () => ({ code: 0, stdout: 'https://github.com/o/r\n' }) },
    {
      run: async (_cmd, args) => {
        if (args[0] === 'pr') return { code: 0, stdout: JSON.stringify({ number: 3, title: 'T', author: { login: 'me' }, headRefName: 'f', baseRefName: 'main', headRefOid: 'abc', state: 'OPEN', body: 'b', comments: [], reviews: [] }) };
        if (args[1] === 'user') return { code: 0, stdout: 'me\n' };
        return { code: 0, stdout: JSON.stringify([{ user: { login: 'z' }, body: 'hm', path: 'a.js', line: 1, created_at: '2026-01-01' }]) };
      },
    },
  );
  const data = await overview.prForReview(3);
  assert.equal(data.github, 'o/r');
  assert.equal(data.viewer, 'me');
  assert.equal(data.pr.headSha, 'abc');
  assert.equal(data.pr.state, 'open');
  assert.equal(data.conversation.length, 1);
});

test("downloads a PR's code and reviews it with Claude in a throw-away checkout", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-review-'));
  try {
    // A "GitHub" repository with a PR ref, and a clone of it.
    const hub = path.join(root, 'hub');
    fs.mkdirSync(hub);
    await git(['init', '-q', '-b', 'main'], { cwd: hub });
    fs.writeFileSync(path.join(hub, 'a.js'), 'export function a() {\n  return 1;\n}\n');
    await git(['add', '.'], { cwd: hub });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: hub });
    await git(['clone', '-q', hub, path.join(root, 'here')]);
    await git(['checkout', '-q', '-b', 'pr'], { cwd: hub });
    fs.writeFileSync(path.join(hub, 'a.js'), 'export function a() {\n  return 2;\n}\nexport function b() {\n  return 3;\n}\n');
    await git([...ID, 'commit', '-q', '-am', 'pr work'], { cwd: hub });
    await git(['update-ref', 'refs/pull/9/head', 'pr'], { cwd: hub });

    const repo = new Repo(path.join(root, 'here'));
    const refs = await fetchPr(repo, 9, { base: 'main', branch: 'pr' });
    assert.equal(refs.head, prRef(9));
    assert.equal(refs.base, 'refs/remotes/origin/main');

    let seen = null;
    const reviews = new Reviews(repo, path.join(root, 'data'), {
      run: ({ cwd, prompt, onActivity }) => {
        seen = { prompt, file: fs.readFileSync(path.join(cwd, 'a.js'), 'utf8') };
        onActivity('Reading a.js');
        return { done: Promise.resolve('{"summary":"Adds b.","verdict":"approve","concerns":[]}'), stop() {} };
      },
    });
    const events = [];
    reviews.on('review', (e) => events.push(e.status));
    const entry = await reviews.start({ pr: { number: 9, title: 'More', base: 'main', branch: 'pr', body: '' } });
    assert.equal(entry.status, 'done', entry.error);
    assert.equal(entry.review.summary, 'Adds b.');
    assert.match(seen.file, /function b/); // Claude saw the PR's code
    assert.match(seen.prompt, /a\.js \[changed[^\]]*\]: a\(\) changed, b\(\) new/);
    assert.equal(events[0], 'thinking');
    // The checkout is gone again, and the review is remembered.
    assert.deepEqual(fs.readdirSync(path.join(root, 'data', 'worktrees')), []);
    const again = new Reviews(repo, path.join(root, 'data'));
    assert.equal(again.get(9).review.verdict, 'approve');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
