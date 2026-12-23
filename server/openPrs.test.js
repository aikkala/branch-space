// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { PullRequests } from './prs.js';
import { prRef } from './review.js';
import { OpenPullRequests, sortOpenPrs } from './openPrs.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
  return (await git(['rev-parse', 'HEAD'], { cwd })).stdout.trim();
}

/**
 * A project whose "origin" claims to be on GitHub but is a bare folder. Someone's copy sent PR #12: its code is on
 * the "GitHub" side under refs/pull/12/head (as GitHub keeps it), starting from the main line's first commit.
 */
async function setup({ github = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-openprs-'));
  const work = path.join(dir, 'work');
  const origin = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  const start = await commit(work, 'a.txt', '1');
  const url = github ? 'https://github.com/owner/project.git' : 'https://gitlab.example.com/owner/project.git';
  await git(['remote', 'add', 'origin', url], { cwd: work });
  await git(['config', `url.${origin}.insteadOf`, url], { cwd: work });
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  // Someone else's work, sent as a PR.
  await git(['checkout', '-q', '-b', 'theirs'], { cwd: work });
  const tip = await commit(work, 'b.txt', 'from alice');
  await git(['push', '-q', 'origin', 'theirs:refs/pull/12/head'], { cwd: work });
  await git(['checkout', '-q', 'main'], { cwd: work });
  await git(['branch', '-q', '-D', 'theirs'], { cwd: work });
  // The main line moves on here meanwhile.
  await commit(work, 'c.txt', 'more');
  return { dir, work, start, tip, data: path.join(dir, 'data') };
}

/** A stand-in for `gh`: records calls and answers from `answers(args)` (an Error: the command fails). */
function fakeGh(answers) {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    const out = answers(args);
    if (out instanceof Error) return { code: 1, stdout: '', stderr: out.message };
    return { code: 0, stdout: out ?? '', stderr: '' };
  };
  return { calls, run };
}

const LIST = [
  {
    number: 12,
    title: 'Faster search',
    headRefName: 'faster-search',
    baseRefName: 'main',
    isCrossRepository: true,
    headRepositoryOwner: { login: 'alice' },
    author: { login: 'alice' },
    url: 'https://github.com/owner/project/pull/12',
  },
  { number: 11, title: 'Own work', headRefName: 'feature', baseRefName: 'main', isCrossRepository: false, url: 'https://github.com/owner/project/pull/11' },
];

test('sorts open PRs into ones from someone else\'s copy and ones from the project itself, newest first', () => {
  const list = [...LIST, { number: 3, title: 'Old', isCrossRepository: true, author: { login: 'bob' } }, { title: 'no number' }];
  const { forks, own } = sortOpenPrs(list);
  assert.deepEqual(forks.map((p) => [p.number, p.owner]), [[12, 'alice'], [3, 'bob']]);
  assert.deepEqual(own.map((p) => [p.number, p.branch]), [[11, 'feature']]);
  // Only the most recent ones.
  assert.deepEqual(sortOpenPrs(list, 2).forks.map((p) => p.number), [12]);
  assert.deepEqual(sortOpenPrs(null), { forks: [], own: [] });
});

test("downloads PRs from someone else's copy and says where their work started", async () => {
  const s = await setup();
  try {
    const repo = new Repo(s.work);
    const gh = fakeGh((args) => (args[0] === 'pr' && args[1] === 'list' ? JSON.stringify(LIST) : new Error('unexpected')));
    const open = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: gh.run }));
    assert.deepEqual(open.view(), { forks: [], own: [] });
    assert.equal(await open.refresh(), true);
    const listCall = gh.calls.find((a) => a[1] === 'list');
    assert.deepEqual(listCall.slice(0, 7), ['pr', 'list', '--repo', 'owner/project', '--state', 'open', '--limit']);
    assert.match(listCall.at(-1), /isCrossRepository/);

    const { forks, own } = open.view();
    assert.equal(forks.length, 1);
    assert.deepEqual(forks[0], {
      number: 12,
      title: 'Faster search',
      branch: 'faster-search',
      base: 'main',
      url: 'https://github.com/owner/project/pull/12',
      owner: 'alice',
      author: 'alice',
      sha: s.tip,
      from: s.start,
      headTime: forks[0].headTime,
    });
    // When its newest commit was made, in seconds like the commits' own times, for where its row ends.
    const tipTime = Number((await git(['log', '-1', '--format=%ct', s.tip], { cwd: s.work })).stdout.trim());
    assert.equal(forks[0].headTime, tipTime);
    // Its code is kept in the hidden PR ref (not a branch, so the picture doesn't draw it as one).
    assert.equal((await git(['rev-parse', prRef(12)], { cwd: s.work })).stdout.trim(), s.tip);
    assert.equal((await repo.branches()).some((b) => b.name.includes('faster')), false);
    assert.deepEqual(own, [{ number: 11, title: 'Own work', branch: 'feature', base: 'main', url: 'https://github.com/owner/project/pull/11' }]);
    // Nothing new the second time.
    assert.equal(await open.refresh(), false);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("doesn't download a PR again while its code here is already the newest", async () => {
  const s = await setup();
  try {
    const repo = new Repo(s.work);
    const list = [{ ...LIST[0], headRefOid: s.tip }];
    const gh = fakeGh(() => JSON.stringify(list));
    let fetched = 0;
    const open = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: gh.run }), {
      fetch: async (r, n) => {
        fetched++;
        await r.run(['fetch', '--quiet', 'origin', `+refs/pull/${n}/head:${prRef(n)}`]);
      },
    });
    await open.refresh();
    await open.refresh();
    assert.equal(fetched, 1);
    assert.equal(open.view().forks[0].sha, s.tip);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test('shows nothing, quietly, when GitHub can\'t be reached', async () => {
  const s = await setup();
  try {
    const repo = new Repo(s.work);
    let online = true;
    const gh = fakeGh(() => (online ? JSON.stringify(LIST) : new Error('error connecting to api.github.com')));
    const open = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: gh.run }));
    await open.refresh();
    assert.equal(open.view().forks.length, 1);
    online = false;
    assert.equal(await open.refresh(), true); // the lines go away
    assert.deepEqual(open.view(), { forks: [], own: [] });
    // `gh` not installed at all: the same.
    const missing = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) }));
    assert.equal(await missing.refresh(), false);
    assert.deepEqual(missing.view(), { forks: [], own: [] });
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("leaves out a PR whose code can't be downloaded", async () => {
  const s = await setup();
  try {
    const repo = new Repo(s.work);
    const gh = fakeGh(() => JSON.stringify([{ ...LIST[0], number: 99 }, LIST[1]]));
    const open = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: gh.run }));
    await open.refresh();
    assert.deepEqual(open.view().forks, []);
    assert.equal(open.view().own.length, 1);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

test("doesn't ask GitHub when the project isn't on GitHub", async () => {
  const s = await setup({ github: false });
  try {
    const repo = new Repo(s.work);
    const gh = fakeGh(() => JSON.stringify(LIST));
    const open = new OpenPullRequests(repo, new PullRequests(repo, s.data, { run: gh.run }));
    assert.equal(await open.refresh(), false);
    assert.deepEqual(open.view(), { forks: [], own: [] });
    assert.equal(gh.calls.length, 0);
  } finally {
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});
