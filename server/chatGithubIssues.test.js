// Run with: npm test
// Claude in the chat reading the project's GitHub issues through Branch Space (read only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, duringBuildPrompt, turnPrompt } from './chat.js';
import { GithubOverview, chatIssueText, issueRefs, issuesNote } from './github.js';

const GH = 'acme/shop';
const fakeRepo = (origin = 'https://github.com/acme/shop.git') => ({
  path: '/tmp/project',
  run: async () => (origin ? { code: 0, stdout: `${origin}\n` } : { code: 1, stdout: '' }),
});

const detail = (number, extra = {}) => ({
  number,
  title: `Title ${number}`,
  url: `https://github.com/${GH}/issues/${number}`,
  state: 'OPEN',
  body: `Text of ${number}`,
  author: { login: 'ann' },
  labels: [{ name: 'bug' }],
  comments: [],
  ...extra,
});

/** A stand-in for `gh`: answers `issue list`, `issue view N` and `pr list`, and logs every call. */
function fakeGh({ list = [], details = {}, fail = null, missing = [] } = {}) {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    if (fail) return fail;
    if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
    if (args[1] === 'list') return { code: 0, stdout: JSON.stringify(list), stderr: '' };
    const n = Number(args[2]);
    if (missing.includes(n) || !details[n]) return { code: 1, stdout: '', stderr: `GraphQL: Could not resolve to an issue or pull request with the number of ${n}.` };
    return { code: 0, stdout: JSON.stringify(details[n]), stderr: '' };
  };
  return { calls, run };
}

test('finds the issues a message mentions', () => {
  assert.deepEqual(issueRefs('what is #17 about?', GH), [17]);
  assert.deepEqual(issueRefs('Look at issue 17 and issue #18', GH), [17, 18]);
  assert.deepEqual(issueRefs('issues 3, 4 and 5', GH), [3, 4, 5]);
  assert.deepEqual(issueRefs(`see https://github.com/${GH}/issues/21#issuecomment-5 please`, GH), [21]);
  assert.deepEqual(issueRefs('see https://GitHub.com/Acme/Shop/issues/21', GH), [21]);
  assert.deepEqual(issueRefs('#17 and #17 again, also issue 17', GH), [17], 'each issue once');
  assert.deepEqual(issueRefs('#9 then #2', GH), [9, 2], 'in the order written');
  // Not issues of this project
  assert.deepEqual(issueRefs('https://github.com/other/thing/issues/5', GH), []);
  assert.deepEqual(issueRefs('see PR #12 and pull request #13', GH), []);
  assert.deepEqual(issueRefs('colour #fff, step 3, issue tracking, #0, a#5', GH), []);
  assert.deepEqual(issueRefs('', GH), []);
  assert.deepEqual(issueRefs(undefined, GH), []);
  assert.equal(issueRefs('#1 #2 #3 #4 #5', GH).length, 3, 'only a few are read in full');
});

test('an issue is told to Claude shortly, with its text and latest comments', () => {
  const comments = Array.from({ length: 9 }, (_, i) => ({ author: { login: 'bob' }, body: `comment ${i + 1} ${'x'.repeat(2000)}` }));
  const text = chatIssueText(detail(7, { body: 'y'.repeat(20_000), comments, state: 'CLOSED' }));
  assert.match(text, /^Issue #7: Title 7\nState: closed\nOpened by: ann\nLabels: bug\nLink: /);
  assert.match(text, /\[…cut short\]/);
  assert.match(text, /Latest 5 of 9 comments:/);
  assert.match(text, /comment 9 /);
  assert.doesNotMatch(text, /comment 4 /);
  assert.ok(text.length < 3500 + 5 * 900 + 400, `short enough (${text.length})`);
  assert.match(chatIssueText(detail(8, { body: '' })), /No description beyond the title\.\)\nNo comments\./);
});

test('the note lists the open issues and says when they could not be read', () => {
  const open = [{ number: 1, title: 'First' }, { number: 2, title: 'Second' }];
  const note = issuesNote({ github: GH, open, details: [{ number: 1, issue: detail(1) }, { number: 99, error: 'GitHub has no issue with that number' }] });
  assert.match(note, /read only/);
  assert.match(note, /Issue #1: Title 1/);
  assert.match(note, /Issue #99 couldn't be read: GitHub has no issue/);
  assert.match(note, /- #1: First\n- #2: Second/);
  assert.equal(issuesNote({ github: GH }), "(This project's GitHub issues (acme/shop): none open.)\n", 'no open issue and none mentioned: one line');
  const many = Array.from({ length: 200 }, (_, i) => ({ number: i + 1, title: `T${i + 1}` }));
  assert.match(issuesNote({ github: GH, open: many }), /newest 60 of 200/);
  assert.match(issuesNote({ github: GH, error: 'GitHub doesn\'t know who you are yet.' }), /couldn't: GitHub doesn't know who you are/);
  assert.equal(issuesNote({}), '');
  assert.match(issuesNote({ details: [{ number: 3 }] }), /isn't on GitHub/);
});

test('GithubOverview reads the mentioned issues and the open ones, and changes nothing', async () => {
  const gh = fakeGh({ list: [{ number: 5, title: 'Slow checkout', createdAt: '2026-01-01' }, { number: 17, title: 'Broken cart', createdAt: '2026-01-02' }], details: { 17: detail(17, { comments: [{ author: { login: 'cy' }, body: 'Same here' }] }) } });
  const overview = new GithubOverview(fakeRepo(), { run: gh.run });
  const note = await overview.issueNote('Can you look at #17 and issue 99?');
  assert.match(note, /Issue #17: Title 17/);
  assert.match(note, /cy: Same here/);
  assert.match(note, /Issue #99 couldn't be read: GitHub has no issue or PR with that number/);
  assert.match(note, /- #5: Slow checkout\n- #17: Broken cart/);
  const verbs = gh.calls.map((a) => `${a[0]} ${a[1]}`);
  assert.ok(verbs.every((v) => ['pr list', 'issue list', 'issue view', 'pr view'].includes(v)), `only reads: ${verbs}`);
  // With nothing mentioned, the list alone is given and no issue is fetched.
  gh.calls.length = 0;
  const plain = await new GithubOverview(fakeRepo(), { run: gh.run }).issueNote('is there an issue about the cart?');
  assert.match(plain, /- #17: Broken cart/);
  assert.ok(!gh.calls.some((a) => a[1] === 'view'));
});

test('without GitHub, or without a working gh, the note says so and nothing throws', async () => {
  const gh = fakeGh();
  assert.equal(await new GithubOverview(fakeRepo(null), { run: gh.run }).issueNote('what is #3?').then((n) => /isn't on GitHub/.test(n)), true);
  assert.equal(await new GithubOverview(fakeRepo(null), { run: gh.run }).issueNote('hello'), '');
  assert.deepEqual(gh.calls, []);

  const missing = new GithubOverview(fakeRepo(), { run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) });
  assert.match(await missing.issueNote('what is #3?'), /couldn't: Seeing PRs and issues needs the GitHub command-line tool/);
  const loggedOut = new GithubOverview(fakeRepo(), { run: async () => ({ code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }) });
  assert.match(await loggedOut.issueNote('hi'), /couldn't: GitHub doesn't know who you are/);
  const throwing = new GithubOverview({ path: '/x', run: async () => { throw new Error('no git'); } }, { run: gh.run });
  assert.equal(await throwing.issueNote('#1'), '');
});

test('the note goes into each message to Claude, after the task list and before the message', () => {
  const issues = "(This project's GitHub issues (acme/shop)\nIssue #17: Broken cart)\n";
  const turn = turnPrompt({ text: 'What is #17?', branch: 'main', issues });
  assert.ok(turn.indexOf('Issue #17: Broken cart') < turn.indexOf('What is #17?'));
  assert.ok(turn.endsWith('What is #17?'));
  assert.doesNotMatch(turnPrompt({ text: 'Hi', branch: 'main' }), /GitHub issues/);
  assert.match(duringBuildPrompt({ text: 'What is #17?', branch: 'b', live: {}, issues }), /Issue #17: Broken cart/);
  assert.doesNotMatch(duringBuildPrompt({ text: 'Hi', branch: 'b', live: {} }), /GitHub issues/);
});

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

test('the chat sends Claude the issue note with the message, and works as before when it fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatissues-'));
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'x');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"ok","session_id":"s1"}'
`, { mode: 0o755 });
    const asked = [];
    let mode = 'note';
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fake,
      issues: async (text) => {
        asked.push(text);
        if (mode === 'throw') throw new Error('boom');
        return "(This project's GitHub issues (acme/shop)\nIssue #17: Broken cart)\n";
      },
    });
    await chats.send('What is #17?', 'main');
    await settle(chats, 'main');
    assert.deepEqual(asked, ['What is #17?']);
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /Issue #17: Broken cart/);

    mode = 'throw';
    fs.writeFileSync(path.join(dir, 'runs.log'), '');
    await chats.send('And now?', 'main');
    const view = await settle(chats, 'main');
    assert.equal(view.messages.at(-1).text, 'ok');
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /GitHub issues/);
    assert.equal(await new Chats(new Repo(repoDir), path.join(dir, 'data2'), { bin: fake }).issueNote('#1'), '', 'nothing set up: as before');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
