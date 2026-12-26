// Run with: npm test
// Claude in the chat reading the project's GitHub pull requests (PRs) through Branch Space (read only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GithubOverview, chatPrText, prRefs, prsNote } from './github.js';

const GH = 'acme/shop';
const fakeRepo = (origin = 'https://github.com/acme/shop.git') => ({
  path: '/tmp/project',
  run: async () => (origin ? { code: 0, stdout: `${origin}\n` } : { code: 1, stdout: '' }),
});

const prDetail = (number, extra = {}) => ({
  number,
  title: `PR title ${number}`,
  url: `https://github.com/${GH}/pull/${number}`,
  state: 'OPEN',
  isDraft: false,
  author: { login: 'dee' },
  headRefName: `feature/thing-${number}`,
  baseRefName: 'main',
  createdAt: '2026-11-02T10:00:00Z',
  mergedAt: null,
  closedAt: null,
  body: `Why PR ${number} exists`,
  files: [{ path: 'src/cart.js', additions: 12, deletions: 3 }, { path: 'README.md', additions: 1, deletions: 0 }],
  additions: 13,
  deletions: 3,
  changedFiles: 2,
  comments: [],
  ...extra,
});

const issueDetail = (number) => ({
  number,
  title: `Issue title ${number}`,
  url: `https://github.com/${GH}/issues/${number}`,
  state: 'OPEN',
  body: `Issue text ${number}`,
  author: { login: 'ann' },
  labels: [],
  comments: [],
});

const notFound = (n) => ({ code: 1, stdout: '', stderr: `GraphQL: Could not resolve to an issue or pull request with the number of ${n}.` });

/**
 * A stand-in for `gh`: answers `pr list`, `issue list`, `pr view N` and `issue view N`, and logs every call.
 * `issueViewsPrs`: `gh issue view` on a PR number gives the PR as an issue (its link has /pull/), as newer gh does.
 */
function fakeGh({ openPrs = [], openIssues = [], prs = {}, issues = {}, issueViewsPrs = false, fail = null } = {}) {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    if (fail) return fail;
    const [kind, verb, num] = args;
    if (verb === 'list') return { code: 0, stdout: JSON.stringify(kind === 'pr' ? openPrs : openIssues), stderr: '' };
    const n = Number(num);
    if (kind === 'pr') return prs[n] ? { code: 0, stdout: JSON.stringify(prs[n]), stderr: '' } : notFound(n);
    if (issues[n]) return { code: 0, stdout: JSON.stringify(issues[n]), stderr: '' };
    if (issueViewsPrs && prs[n]) return { code: 0, stdout: JSON.stringify({ ...issueDetail(n), url: prs[n].url }), stderr: '' };
    return notFound(n);
  };
  return { calls, run };
}

test('finds the PRs a message names as PRs', () => {
  assert.deepEqual(prRefs('is PR #16 still relevant?', GH), [16]);
  assert.deepEqual(prRefs('look at pr 16 and pull request #18', GH), [16, 18]);
  assert.deepEqual(prRefs('PRs 3, 4', GH), [3, 4]);
  assert.deepEqual(prRefs(`see https://github.com/${GH}/pull/21/files`, GH), [21]);
  assert.deepEqual(prRefs('https://github.com/other/thing/pull/5', GH), [], "another project's PR");
  assert.deepEqual(prRefs('what is #16? and issue 4', GH), [], 'a bare number is left to the issue-or-PR lookup');
  assert.deepEqual(prRefs('', GH), []);
});

test('a PR is told to Claude with its status, branches, files and latest comments, but not its code', () => {
  const comments = Array.from({ length: 8 }, (_, i) => ({ author: { login: 'eve' }, body: `note ${i + 1}` }));
  const text = chatPrText(prDetail(16, { state: 'MERGED', mergedAt: '2026-11-20T08:00:00Z', comments, body: 'z'.repeat(10_000) }));
  assert.match(text, /^PR #16: PR title 16\nStatus: merged on 2026-11-20\nOpened by: dee\nBranch: feature\/thing-16 → into main\nCreated: 2026-11-02\nLink: /);
  assert.match(text, /\[…cut short\]/);
  assert.match(text, /Changed files: 2 \(\+13 −3 lines\)\n- src\/cart\.js \(\+12 −3\)\n- README\.md \(\+1 −0\)/);
  assert.match(text, /Latest 5 of 8 comments:/);
  assert.match(text, /eve: note 8/);
  assert.doesNotMatch(text, /note 3\b/);
  assert.match(chatPrText(prDetail(2, { state: 'CLOSED', closedAt: '2026-10-01T00:00:00Z' })), /Status: closed without merging on 2026-10-01/);
  assert.match(chatPrText(prDetail(3, { isDraft: true })), /Status: open \(draft\)/);
  const many = Array.from({ length: 300 }, (_, i) => ({ path: `f${i}.js`, additions: 1, deletions: 0 }));
  const big = chatPrText(prDetail(4, { files: many.slice(0, 100), changedFiles: 300 }));
  assert.match(big, /- f39\.js/);
  assert.doesNotMatch(big, /- f40\.js/);
  assert.match(big, /…and 260 more/);
});

test('the PR note lists the newest open PRs and says how many there are', () => {
  const open = Array.from({ length: 14 }, (_, i) => ({ number: i + 1, title: `T${i + 1}` }));
  const note = prsNote({ github: GH, open });
  assert.match(note, /pull requests \(PRs, acme\/shop\).*read only/);
  assert.match(note, /Open PRs \(the newest 10 of 14\):\n- #5: T5\n/);
  assert.doesNotMatch(note, /- #4: T4/);
  assert.match(note, /only given above when the person mentions its number/);
  assert.match(prsNote({ github: GH, open: open.slice(0, 2) }), /Open PRs:\n- #1: T1\n- #2: T2/);
  assert.match(prsNote({ github: GH }), /^\(This project's GitHub PRs \(acme\/shop\): none open\.[^\n]*\)\n$/, 'no open PR and none mentioned: one line');
  assert.equal(prsNote({}), '');
  assert.match(prsNote({ details: [{ number: 3 }] }), /isn't on GitHub/);
});

test('with each message, the open PRs are listed next to the issues', async () => {
  const gh = fakeGh({
    openPrs: [{ number: 16, title: 'Faster cart', createdAt: '2026-01-02' }, { number: 9, title: 'Old idea', createdAt: '2026-01-01' }],
    openIssues: [{ number: 5, title: 'Slow checkout', createdAt: '2026-01-01' }],
  });
  const note = await new GithubOverview(fakeRepo(), { run: gh.run }).issueNote('anything waiting?');
  assert.match(note, /- #5: Slow checkout/);
  assert.match(note, /Open PRs:\n- #9: Old idea\n- #16: Faster cart/);
  assert.ok(note.indexOf('Slow checkout') < note.indexOf('Open PRs'), 'issues first, then PRs');
  assert.ok(!gh.calls.some((a) => a[1] === 'view'), 'nothing read in full when nothing is named');
});

test('a PR the message names is read in full, read only', async () => {
  const gh = fakeGh({ prs: { 16: prDetail(16, { state: 'MERGED', mergedAt: '2026-11-20T08:00:00Z', comments: [{ author: { login: 'cy' }, body: 'Looks good' }] }) } });
  const note = await new GithubOverview(fakeRepo(), { run: gh.run }).issueNote('Is PR #16 still relevant?');
  assert.match(note, /PR #16: PR title 16\nStatus: merged on 2026-11-20/);
  assert.match(note, /- src\/cart\.js \(\+12 −3\)/);
  assert.match(note, /cy: Looks good/);
  assert.doesNotMatch(note, /couldn't be read/);
  const verbs = gh.calls.map((a) => `${a[0]} ${a[1]}`);
  assert.ok(verbs.every((v) => ['pr list', 'issue list', 'pr view'].includes(v)), `only reads, and no issue lookup: ${verbs}`);
  assert.ok(gh.calls.every((a) => !a.includes('diff')), 'never the code changes');
});

test('a bare "#16" that is a PR gives the PR, not an issue error', async () => {
  // A closed PR: not in the open list, and `gh issue view` has no issue with that number.
  const closed = fakeGh({ prs: { 16: prDetail(16, { state: 'CLOSED', closedAt: '2026-10-01T00:00:00Z' }) } });
  const note = await new GithubOverview(fakeRepo(), { run: closed.run }).issueNote('what about #16?');
  assert.match(note, /PR #16: PR title 16\nStatus: closed without merging/);
  assert.doesNotMatch(note, /couldn't be read/);
  assert.doesNotMatch(note, /Issue #16/);

  // gh that gives a PR from `issue view` (its link says /pull/): still told as the PR.
  const asIssue = fakeGh({ prs: { 16: prDetail(16) }, issueViewsPrs: true });
  const note2 = await new GithubOverview(fakeRepo(), { run: asIssue.run }).issueNote('#16?');
  assert.match(note2, /PR #16: PR title 16\nStatus: open/);
  assert.doesNotMatch(note2, /Issue #16/);

  // An open PR's number goes straight to the PR.
  const open = fakeGh({ openPrs: [{ number: 16, title: 'Faster cart', createdAt: '2026-01-02' }], prs: { 16: prDetail(16) } });
  const note3 = await new GithubOverview(fakeRepo(), { run: open.run }).issueNote('#16');
  assert.match(note3, /PR #16: PR title 16/);
  assert.ok(!open.calls.some((a) => a[0] === 'issue' && a[1] === 'view'));

  // A bare number that is an issue stays an issue, and one that is neither says so.
  const both = fakeGh({ issues: { 4: issueDetail(4) }, prs: { 16: prDetail(16) } });
  const note4 = await new GithubOverview(fakeRepo(), { run: both.run }).issueNote('#4, #16 and #77');
  assert.match(note4, /Issue #4: Issue title 4/);
  assert.match(note4, /PR #16: PR title 16/);
  assert.match(note4, /Issue #77 couldn't be read: GitHub has no issue or PR with that number/);
});

test('when PRs cannot be read, Claude is told not to claim they are missing nor fetch them from the web', async () => {
  const gh = fakeGh();
  const unknown = await new GithubOverview(fakeRepo(), { run: gh.run }).issueNote('PR #42?');
  assert.match(unknown, /PR #42 couldn't be read: GitHub has no PR with that number/);

  const missingGh = new GithubOverview(fakeRepo(), { run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) });
  const note = await missingGh.issueNote('is PR #16 still relevant?');
  assert.match(note, /pull requests \(PRs, acme\/shop\) for this message but couldn't: Seeing PRs and issues needs the GitHub command-line tool/);
  assert.match(note, /Don't say a PR doesn't exist because of this, and don't try to fetch the project's PRs from the web: they may be private/);

  const loggedOut = new GithubOverview(fakeRepo(), { run: async () => ({ code: 1, stdout: '', stderr: 'please run: gh auth login' }) });
  assert.match(await loggedOut.issueNote('PR #16'), /PRs, acme\/shop\) for this message but couldn't: GitHub doesn't know who you are/);

  // The list loads but reading the named PR fails because gh lost its sign-in: the whole note says so.
  let n = 0;
  const flaky = new GithubOverview(fakeRepo(), { run: async (_c, args) => (args[1] === 'list' ? { code: 0, stdout: '[]', stderr: '' } : (n++, { code: 1, stdout: '', stderr: 'not logged in' })) });
  assert.match(await flaky.issueNote('PR #16'), /PRs, acme\/shop\) for this message but couldn't/);
  assert.ok(n > 0);

  const notOnGithub = fakeGh();
  assert.match(await new GithubOverview(fakeRepo(null), { run: notOnGithub.run }).issueNote('PR #3?'), /mentioned a GitHub PR, but this project isn't on GitHub/);
  assert.deepEqual(notOnGithub.calls, []);
});
