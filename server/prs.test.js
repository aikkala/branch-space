// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { PullRequests, githubRepoFromUrl, findPrUrl, fastForwardFromRemote, catchUpFromRemote, prConflicts, withClosingLines, SEND_SETTLE_MS } from './prs.js';

test('a PR description gets a "Closes #N" line for each issue it resolves', () => {
  assert.equal(withClosingLines('Fixes the button.', [12]), 'Fixes the button.\n\nCloses #12');
  assert.equal(withClosingLines('Text\n\n', [3, 1]), 'Text\n\nCloses #3\nCloses #1');
  assert.equal(withClosingLines('', [5]), 'Closes #5');
  assert.equal(withClosingLines(undefined, [5]), 'Closes #5');
  assert.equal(withClosingLines('Same', []), 'Same');
  // Already says so (in any of the ways GitHub understands): left as it is.
  assert.equal(withClosingLines('Body\n\nCloses #12', [12]), 'Body\n\nCloses #12');
  assert.equal(withClosingLines('This fixes #12.', [12]), 'This fixes #12.');
  assert.equal(withClosingLines('Resolves: #12', [12]), 'Resolves: #12');
  // A different number, or only a mention, doesn't count.
  assert.equal(withClosingLines('Closes #123', [12]), 'Closes #123\n\nCloses #12');
  assert.equal(withClosingLines('See #12', [12]), 'See #12\n\nCloses #12');
});

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** A repository with a `feature` branch and an "origin" that claims to be on GitHub but is really a bare folder. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-prs-'));
  const work = path.join(dir, 'work');
  const origin = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', '1');
  await git(['remote', 'add', 'origin', 'https://github.com/owner/project.git'], { cwd: work });
  await git(['config', `url.${origin}.insteadOf`, 'https://github.com/owner/project.git'], { cwd: work });
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  await git(['checkout', '-q', '-b', 'feature'], { cwd: work });
  await commit(work, 'b.txt', 'new');
  await git(['checkout', '-q', 'main'], { cwd: work });
  return { dir, work, origin, data: path.join(dir, 'data') };
}

/** A stand-in for the `gh` command: records calls and answers from `answers(args)`. */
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

const remoteSha = async (bare, branch) =>
  (await git([`--git-dir=${bare}`, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { allowFail: true })).stdout.trim();

test('reads GitHub repositories and PR addresses', () => {
  assert.equal(githubRepoFromUrl('https://github.com/owner/project.git'), 'owner/project');
  assert.equal(githubRepoFromUrl('git@github.com:owner/project.git'), 'owner/project');
  assert.equal(githubRepoFromUrl('https://github.com/owner/project'), 'owner/project');
  assert.equal(githubRepoFromUrl('https://gitlab.com/owner/project.git'), null);
  assert.equal(githubRepoFromUrl(''), null);
  assert.equal(findPrUrl('Creating…\nhttps://github.com/owner/project/pull/12\n'), 'https://github.com/owner/project/pull/12');
  assert.equal(findPrUrl('nothing here'), null);
});

test('sends the branch to GitHub, opens a PR and remembers it', async () => {
  const { dir, work, origin, data } = await setup();
  try {
    const gh = fakeGh((args) => (args[0] === 'pr' && args[1] === 'create' ? 'https://github.com/owner/project/pull/7\n' : ''));
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    const pr = await prs.create({ branch: 'feature', base: 'main', title: 'Add b', body: 'Why', runApp: true });

    assert.equal(pr.url, 'https://github.com/owner/project/pull/7');
    assert.equal(pr.number, 7);
    assert.equal(pr.state, 'open');
    assert.equal(pr.remote, 'origin');
    assert.equal(pr.runApp, true);
    assert.equal(await remoteSha(origin, 'feature'), (await git(['rev-parse', 'feature'], { cwd: work })).stdout.trim());
    const create = gh.calls.find((a) => a[1] === 'create');
    assert.deepEqual(create.slice(2), ['--repo', 'owner/project', '--base', 'main', '--head', 'feature', '--title', 'Add b', '--body', 'Why']);

    // Kept across restarts.
    assert.equal(new PullRequests(new Repo(work), data, { run: gh.run }).get('feature').url, pr.url);

    // New commits on the branch: pressing again sends them to the same PR instead of making another.
    await git(['checkout', '-q', 'feature'], { cwd: work });
    await commit(work, 'b.txt', 'newer');
    const head = (await git(['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
    const again = await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    assert.equal(again.headSha, head);
    assert.equal(await remoteSha(origin, 'feature'), head);
    assert.equal(gh.calls.filter((a) => a[1] === 'create').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uses an existing PR for the branch if GitHub already has one', async () => {
  const { dir, work, data } = await setup();
  try {
    const gh = fakeGh((args) =>
      args[1] === 'create' ? new Error('a pull request for branch "feature" into branch "main" already exists:\nhttps://github.com/owner/project/pull/3') : '',
    );
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    const pr = await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    assert.equal(pr.number, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('goes through your own fork when you may not push to the project', async () => {
  const { dir, work, origin, data } = await setup();
  const fork = path.join(dir, 'fork.git');
  try {
    // The project refuses pushes, like GitHub does for people without write access.
    fs.writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "Permission to owner/project.git denied to me." >&2\nexit 1\n', { mode: 0o755 });
    await git(['init', '-q', '--bare', fork]);
    await git(['config', `url.${fork}.insteadOf`, 'https://github.com/me/project.git'], { cwd: work });
    const gh = fakeGh((args) => {
      if (args[0] === 'api') return 'me\n';
      if (args[0] === 'repo' && args[1] === 'view') return 'https://github.com/me/project\n';
      if (args[1] === 'create') return 'https://github.com/owner/project/pull/9\n';
      return '';
    });
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    const pr = await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });

    assert.equal(pr.remote, 'fork');
    assert.equal(await remoteSha(origin, 'feature'), '');
    assert.ok(await remoteSha(fork, 'feature'));
    assert.ok(gh.calls.some((a) => a[0] === 'repo' && a[1] === 'fork' && a[2] === 'owner/project'));
    assert.ok(gh.calls.find((a) => a[1] === 'create').includes('me:feature'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('explains what is missing instead of failing obscurely', async () => {
  const { dir, work, data } = await setup();
  try {
    const notInstalled = new PullRequests(new Repo(work), data, { run: async () => ({ code: 'ENOENT', stdout: '', stderr: '' }) });
    await assert.rejects(notInstalled.create({ branch: 'feature', base: 'main', title: 'x' }), /cli\.github\.com/);

    const gh = fakeGh(() => '');
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    await assert.rejects(prs.create({ branch: 'nope', base: 'main', title: 'x' }), /no branch called/);
    await assert.rejects(prs.create({ branch: 'main', base: 'main', title: 'x' }), /main line itself/);
    await assert.rejects(prs.create({ branch: 'feature', base: 'main', title: ' ' }), /title/);

    await git(['remote', 'set-url', 'origin', 'https://gitlab.com/owner/project.git'], { cwd: work });
    await assert.rejects(prs.create({ branch: 'feature', base: 'main', title: 'x' }), /not on GitHub/);
    await git(['remote', 'remove', 'origin'], { cwd: work });
    await assert.rejects(prs.create({ branch: 'feature', base: 'main', title: 'x' }), /no shared copy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('knows whether the project has a copy on GitHub', async () => {
  const { dir, work, data } = await setup();
  try {
    const prs = new PullRequests(new Repo(work), data, { run: fakeGh(() => '').run });
    assert.equal(await prs.githubRepo(), 'owner/project');
    await git(['remote', 'set-url', 'origin', 'https://gitlab.com/owner/project.git'], { cwd: work });
    assert.equal(await prs.githubRepo(), null);
    await git(['remote', 'remove', 'origin'], { cwd: work });
    assert.equal(await prs.githubRepo(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notices when a PR is accepted or closed', async () => {
  const { dir, work, data } = await setup();
  try {
    let state = 'OPEN';
    const gh = fakeGh((args) => {
      if (args[1] === 'create') return 'https://github.com/owner/project/pull/7\n';
      if (args[1] === 'view') return JSON.stringify({ state });
      return '';
    });
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    await prs.create({ branch: 'feature', base: 'main', title: 'Add b', runApp: true });
    const merged = [];
    prs.on('merged', (pr) => merged.push(pr));

    assert.deepEqual(await prs.refresh(), []);
    state = 'MERGED';
    const changed = await prs.refresh();
    assert.equal(changed.length, 1);
    assert.equal(prs.get('feature').state, 'merged');
    assert.equal(merged.length, 1);
    assert.equal(merged[0].branch, 'feature');
    assert.equal(merged[0].runApp, true);

    // Accepted PRs aren't asked about again.
    const views = gh.calls.filter((a) => a[1] === 'view').length;
    await prs.refresh();
    assert.equal(gh.calls.filter((a) => a[1] === 'view').length, views);

    // Removing and restoring the branch takes the PR record with it.
    const saved = prs.forget('feature');
    assert.equal(prs.get('feature'), null);
    prs.restore(saved);
    assert.equal(prs.get('feature').state, 'merged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('brings the main line up to date after a PR is accepted, without losing anything', async () => {
  const { dir, work, origin } = await setup();
  const other = path.join(dir, 'other');
  try {
    // Someone accepts a change on GitHub: origin's main moves on.
    await git(['clone', '-q', origin, other]);
    await commit(other, 'c.txt', 'accepted');
    await git(['push', '-q', 'origin', 'main'], { cwd: other });
    const accepted = (await git(['rev-parse', 'HEAD'], { cwd: other })).stdout.trim();

    // main is checked out in `work` with no unsaved changes: its files move too.
    assert.equal(await fastForwardFromRemote(work, 'main'), true);
    assert.equal((await git(['rev-parse', 'main'], { cwd: work })).stdout.trim(), accepted);
    assert.equal(fs.readFileSync(path.join(work, 'c.txt'), 'utf8'), 'accepted');
    assert.equal(await fastForwardFromRemote(work, 'main'), false); // already up to date

    // A main with its own commits is left alone.
    await commit(work, 'd.txt', 'local');
    await commit(other, 'e.txt', 'remote');
    await git(['push', '-q', 'origin', 'main'], { cwd: other });
    const before = (await git(['rev-parse', 'main'], { cwd: work })).stdout.trim();
    assert.equal(await fastForwardFromRemote(work, 'main'), false);
    assert.equal((await git(['rev-parse', 'main'], { cwd: work })).stdout.trim(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('says why the main line could not catch up, so it can be tried again later', async () => {
  const { dir, work, origin } = await setup();
  const other = path.join(dir, 'other');
  try {
    assert.equal(await catchUpFromRemote(work, 'main'), 'current');
    await git(['clone', '-q', origin, other]);
    await commit(other, 'c.txt', 'accepted');
    await git(['push', '-q', 'origin', 'main'], { cwd: other });
    const before = (await git(['rev-parse', 'main'], { cwd: work })).stdout.trim();

    // Unsaved edits on main: left alone, and nothing is lost.
    fs.writeFileSync(path.join(work, 'a.txt'), 'unsaved');
    assert.equal(await catchUpFromRemote(work, 'main'), 'dirty');
    assert.equal(fs.readFileSync(path.join(work, 'a.txt'), 'utf8'), 'unsaved');
    fs.writeFileSync(path.join(work, 'a.txt'), '1');

    // Claude working on main: not now.
    assert.equal(await catchUpFromRemote(work, 'main', { skip: (b) => b === 'main' }), 'busy');
    assert.equal((await git(['rev-parse', 'main'], { cwd: work })).stdout.trim(), before);

    // GitHub out of reach.
    assert.equal(await catchUpFromRemote(work, 'main', { remote: 'nowhere' }), 'offline');

    // Once it's safe, it catches up.
    assert.equal(await catchUpFromRemote(work, 'main'), 'moved');
    assert.equal(fs.readFileSync(path.join(work, 'c.txt'), 'utf8'), 'accepted');

    // A main line that isn't checked out moves too.
    await git(['checkout', '-q', 'feature'], { cwd: work });
    await commit(other, 'd.txt', 'more');
    await git(['push', '-q', 'origin', 'main'], { cwd: other });
    assert.equal(await catchUpFromRemote(work, 'main'), 'moved');
    assert.equal(
      (await git(['rev-parse', 'main'], { cwd: work })).stdout.trim(),
      (await git(['rev-parse', 'HEAD'], { cwd: other })).stdout.trim(),
    );

    // Its own changes: can't simply catch up.
    await git(['checkout', '-q', 'main'], { cwd: work });
    await commit(work, 'e.txt', 'local');
    await commit(other, 'f.txt', 'remote');
    await git(['push', '-q', 'origin', 'main'], { cwd: other });
    assert.equal(await catchUpFromRemote(work, 'main'), 'diverged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notices PRs accepted on GitHub itself, not only the ones made here', async () => {
  const { dir, work, data } = await setup();
  try {
    let merged = [
      { number: 4, baseRefName: 'main', headRefName: 'fix-typo', mergedAt: '2026-11-20T10:00:00Z' },
      { number: 2, baseRefName: 'main', headRefName: 'old', mergedAt: '2026-11-01T10:00:00Z' },
    ];
    let offline = false;
    const gh = fakeGh((args) => {
      if (offline) return new Error('could not connect to api.github.com');
      if (args[0] === 'pr' && args[1] === 'list') {
        assert.ok(args.includes('merged') && args.includes('owner/project'));
        return JSON.stringify(merged);
      }
      return '';
    });
    const prs = new PullRequests(new Repo(work), data, { run: gh.run, gh: 'gh' });

    // First look: everything accepted recently (also while the app was closed).
    assert.deepEqual((await prs.newlyMergedOnGithub()).map((p) => [p.number, p.base]), [[4, 'main'], [2, 'main']]);
    // Nothing new since.
    assert.deepEqual(await prs.newlyMergedOnGithub(), []);
    // Someone presses "Merge" on GitHub.
    merged = [{ number: 9, baseRefName: 'main', headRefName: 'from-github', mergedAt: '2026-11-21T10:00:00Z' }, ...merged];
    assert.deepEqual(await prs.newlyMergedOnGithub(), [{ number: 9, base: 'main', branch: 'from-github', mergedAt: '2026-11-21T10:00:00Z' }]);
    // Offline: says so, and reports the PR once GitHub can be reached again.
    merged = [{ number: 10, baseRefName: 'main', headRefName: 'x' }, ...merged];
    offline = true;
    await assert.rejects(prs.newlyMergedOnGithub());
    offline = false;
    assert.deepEqual((await prs.newlyMergedOnGithub()).map((p) => p.number), [10]);

    // A project that isn't on GitHub: GitHub isn't asked.
    await git(['remote', 'set-url', 'origin', 'https://gitlab.com/owner/project.git'], { cwd: work });
    const calls = gh.calls.length;
    assert.deepEqual(await new PullRequests(new Repo(work), data, { run: gh.run, gh: 'gh' }).newlyMergedOnGithub(), []);
    assert.equal(gh.calls.length, calls);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notices when an open PR clashes with the main line after another PR went in', async () => {
  const { dir, work, data } = await setup();
  try {
    // Two PRs that both change b.txt. "other" is accepted on GitHub first.
    await git(['checkout', '-q', '-b', 'other', 'main'], { cwd: work });
    await commit(work, 'b.txt', 'different');
    await git(['checkout', '-q', '-b', 'unrelated', 'main'], { cwd: work });
    await commit(work, 'c.txt', 'x');
    await git(['checkout', '-q', 'main'], { cwd: work });
    const repo = new Repo(work);
    const records = {
      feature: { state: 'open', base: 'main', number: 1, headSha: await repo.resolve('feature') },
      unrelated: { state: 'open', base: 'main', number: 3, headSha: await repo.resolve('unrelated') },
      other: { state: 'merged', base: 'main', number: 2 },
    };
    const branches = await repo.branches();

    let result = await prConflicts(repo, records, branches);
    assert.equal(result.feature.status, 'clean');
    assert.equal(result.unrelated.status, 'clean');
    assert.equal(result.other, undefined); // only open PRs

    // GitHub accepts "other": its main line moves on, and we download it.
    await git(['push', '-q', 'origin', 'other:main'], { cwd: work });
    await git(['fetch', '-q', 'origin'], { cwd: work });
    result = await prConflicts(repo, records, branches);
    assert.equal(result.feature.status, 'conflict');
    assert.deepEqual(result.feature.files, ['b.txt']);
    assert.equal(result.feature.against, 'origin/main');
    assert.equal(result.unrelated.status, 'clean');

    // GitHub saying "conflicting" counts too, but only while the branch is where it was when GitHub was asked.
    const fresh = { unrelated: { ...records.unrelated, mergeable: 'CONFLICTING' } };
    assert.equal((await prConflicts(repo, fresh, branches)).unrelated.status, 'conflict');
    fresh.unrelated.headSha = 'something-older';
    assert.equal((await prConflicts(repo, fresh, branches)).unrelated.status, 'clean');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remembers what GitHub says about whether a PR can still be accepted', async () => {
  const { dir, work, data } = await setup();
  try {
    let mergeable = 'MERGEABLE';
    const gh = fakeGh((args) => {
      if (args[1] === 'create') return 'https://github.com/owner/project/pull/7\n';
      if (args[1] === 'view') return JSON.stringify({ state: 'OPEN', mergeable });
      return '';
    });
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    const events = [];
    prs.on('pr', (pr) => events.push(pr));
    await prs.refresh();
    assert.equal(prs.get('feature').mergeable, 'MERGEABLE');
    mergeable = 'CONFLICTING';
    await prs.refresh();
    assert.equal(prs.get('feature').mergeable, 'CONFLICTING');
    assert.equal(events.at(-1).mergeable, 'CONFLICTING');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a PR taken in from GitHub is sent to its own branch there, and says so in plain words when it can\'t be', async () => {
  const { dir, work, origin, data } = await setup();
  try {
    const gh = fakeGh((args) => (args[1] === 'create' ? 'https://github.com/owner/project/pull/9\n' : ''));
    const prs = new PullRequests(new Repo(work), data, { run: gh.run });
    const start = (await git(['rev-parse', 'feature'], { cwd: work })).stdout.trim();
    // The PR's branch on GitHub is called `their-name`; here it is `feature`.
    prs.adopt('feature', { url: 'https://github.com/owner/project/pull/4', number: 4, title: 'B', base: 'main', headSha: start, headBranch: 'their-name' });
    assert.equal(prs.get('feature').adopted, true);
    await git(['checkout', '-q', 'feature'], { cwd: work });
    await commit(work, 'b.txt', 'fixed');
    const head = (await git(['rev-parse', 'HEAD'], { cwd: work })).stdout.trim();
    await prs.sendUpdate('feature');
    assert.equal(await remoteSha(origin, 'their-name'), head, "sent to the PR's own branch on GitHub");
    assert.equal(await remoteSha(origin, 'feature'), '', 'no new branch is made there');

    // GitHub refuses: the reason is kept, and a new PR can then be made from the branch instead.
    await commit(work, 'b.txt', 'fixed again');
    fs.writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "protected branch" >&2\nexit 1\n', { mode: 0o755 });
    await assert.rejects(prs.sendUpdate('feature'), /GitHub didn't let the newest changes be sent to this PR.*make a new PR from this branch instead/s);
    assert.match(prs.get('feature').sendError, /protected branch/);
    fs.rmSync(path.join(origin, 'hooks', 'pre-receive'));
    const fresh = await prs.create({ branch: 'feature', base: 'main', title: 'B, fixed' });
    assert.equal(fresh.number, 9, 'a new PR, not another try at the old one');
    assert.equal(fresh.adopted, undefined);

    // From someone else's copy: nothing can be sent to it from here.
    prs.adopt('feature', { url: 'https://github.com/owner/project/pull/5', number: 5, title: 'C', base: 'main', headSha: start, headBranch: 'main', fromFork: true });
    await assert.rejects(prs.sendUpdate('feature'), /someone else's copy/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("after a fix is sent to a clashing PR, GitHub's older \"it clashes\" no longer counts", async () => {
  const { dir, work, data } = await setup();
  try {
    let answer = { state: 'OPEN', mergeable: 'CONFLICTING' };
    const gh = fakeGh((args) => {
      if (args[1] === 'create') return 'https://github.com/owner/project/pull/13\n';
      if (args[1] === 'view') return JSON.stringify(answer);
      return '';
    });
    let clock = 1_000_000;
    const repo = new Repo(work);
    const prs = new PullRequests(repo, data, { run: gh.run, now: () => clock });
    await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    const first = prs.get('feature').headSha;
    answer = { ...answer, headRefOid: first };
    await prs.refresh();
    assert.equal(prs.get('feature').mergeable, 'CONFLICTING');
    assert.equal(prs.get('feature').mergeableSha, first);
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'conflict');

    // The clash is fixed with a new commit, which is sent to the PR.
    await git(['checkout', '-q', 'feature'], { cwd: work });
    await commit(work, 'b.txt', 'fixed');
    await git(['checkout', '-q', 'main'], { cwd: work });
    await prs.sendUpdate('feature');
    const fixed = prs.get('feature').headSha;
    assert.notEqual(fixed, first);
    assert.equal(prs.get('feature').mergeable, undefined, 'what GitHub said was about the older changes');
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'clean');

    // "Check GitHub now" right away: GitHub still says it clashes, even about the new tip. Not trusted yet.
    answer = { state: 'OPEN', mergeable: 'CONFLICTING', headRefOid: fixed };
    clock += 2000;
    await prs.refresh();
    assert.equal(prs.get('feature').mergeable, 'UNKNOWN');
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'clean');

    // GitHub has looked at it since: its answer counts again, whichever it is.
    clock += SEND_SETTLE_MS;
    await prs.refresh();
    assert.equal(prs.get('feature').mergeable, 'CONFLICTING');
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'conflict');
    answer = { state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: fixed };
    await prs.refresh();
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'clean');

    // An answer about an older tip than the one here (GitHub hasn't seen the newest push) doesn't count.
    answer = { state: 'OPEN', mergeable: 'CONFLICTING', headRefOid: first };
    await prs.refresh();
    assert.equal((await prConflicts(repo, prs.list(), await repo.branches())).feature.status, 'clean');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
