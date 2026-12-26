// Run with: npm test
// Pushes to GitHub over https when git has no credential helper of its own: they are tried once more with the GitHub
// CLI's sign-in (runWithGithubSignIn in git.js), a real "no permission" still goes to a fork, and when git can't sign
// in either way the person is told how to fix it instead of seeing git's own words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, gitCommand, GH_CREDENTIALS, runWithGithubSignIn, isGithubHttps, signInFailed, githubSignInHelp } from './git.js';
import { Repo } from './repo.js';
import { PullRequests } from './prs.js';
import { sendBranch } from './publish.js';
import { shareRelease, removeRelease } from './releases.js';
import { removeRemoteBranch } from './cleanup.js';
import { needsGithubSignIn } from '../web/src/githubSignInHint.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
// What git says when it has no credential helper and may not ask in a terminal (GIT_TERMINAL_PROMPT=0).
const NO_SIGN_IN = "fatal: could not read Username for 'https://github.com': terminal prompts disabled\n";
const PERMISSION = "remote: Permission to owner/project.git denied to me.\nfatal: unable to access 'https://github.com/owner/project.git/': The requested URL returned error: 403\n";

const withGh = (args) => args.some((a) => /auth git-credential/.test(String(a)));
const isRemoteOp = (args) => ['push', 'fetch', 'ls-remote'].includes(gitCommand(args));

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/**
 * A project whose `origin` is `originUrl` (really a bare folder, through url.*.insteadOf) with a `feature` branch.
 * Its Repo's run is gated like git without a credential helper: a push, download or removal on the remote without
 * the GitHub CLI's helper fails with "terminal prompts disabled"; with it, it really runs, unless `ghSignedIn` is
 * false (the GitHub CLI isn't signed in either). `pushes` records each remote command's arguments.
 */
async function setup({ originUrl = 'https://github.com/owner/project.git', ghSignedIn = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-gh-push-'));
  const work = path.join(dir, 'work');
  const origin = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', '1');
  await git(['remote', 'add', 'origin', originUrl], { cwd: work });
  await git(['config', `url.${origin}.insteadOf`, originUrl], { cwd: work });
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  await git(['fetch', '-q', 'origin'], { cwd: work });
  await git(['checkout', '-q', '-b', 'feature'], { cwd: work });
  await commit(work, 'b.txt', 'new');
  await git(['checkout', '-q', 'main'], { cwd: work });
  const repo = new Repo(work);
  const pushes = [];
  const realRun = repo.run.bind(repo);
  repo.run = async (args, opts = {}) => {
    if (!isRemoteOp(args)) return realRun(args, opts);
    pushes.push(args);
    if (!withGh(args) || !ghSignedIn) {
      if (!opts.allowFail) throw new Error(`git failed: ${NO_SIGN_IN}`);
      return { code: 128, stdout: '', stderr: NO_SIGN_IN };
    }
    return realRun(args, opts);
  };
  return { dir, work, origin, repo, pushes, data: path.join(dir, 'data') };
}

/** A stand-in for the `gh` command: records calls and answers from `answers(args)`. */
function fakeGh(answers = () => '') {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    return { code: 0, stdout: answers(args) ?? '', stderr: '' };
  };
  return { calls, run };
}

const remoteSha = async (bare, ref) => (await git([`--git-dir=${bare}`, 'rev-parse', '--verify', '-q', ref], { allowFail: true })).stdout.trim();
const localSha = async (work, ref) => (await git(['rev-parse', ref], { cwd: work })).stdout.trim();

test('tells https GitHub addresses and sign-in failures apart', () => {
  assert.ok(isGithubHttps('https://github.com/owner/project.git'));
  assert.ok(isGithubHttps('https://x-access-token@github.com/owner/project'));
  assert.ok(!isGithubHttps('git@github.com:owner/project.git'));
  assert.ok(!isGithubHttps('ssh://git@github.com/owner/project.git'));
  assert.ok(!isGithubHttps('https://gitlab.com/owner/project.git'));
  assert.ok(!isGithubHttps('https://github.com.evil.example/owner/project.git'));
  assert.ok(signInFailed(NO_SIGN_IN));
  assert.ok(signInFailed("remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/o/p.git/'"));
  assert.ok(!signInFailed(PERMISSION), 'no permission is not a sign-in failure');
  const help = githubSignInHelp('main wasn\'t sent');
  assert.match(help, /^Git couldn't sign in to GitHub, so main wasn't sent\./);
  assert.match(help, /gh auth setup-git/);
  assert.match(help, /SSH/);
  assert.ok(needsGithubSignIn(help), 'the page offers its "Sign in to GitHub" window for it');
});

test('runWithGithubSignIn retries only https GitHub remotes, and only for want of a sign-in', async () => {
  const fake = (urls, answers) => {
    const calls = [];
    const run = async (args) => {
      calls.push(args);
      if (args[0] === 'config' || args[0] === 'remote') {
        const key = args.at(-1);
        return urls[key] ? { code: 0, stdout: `${urls[key]}\n`, stderr: '' } : { code: 1, stdout: '', stderr: '' };
      }
      return answers(args);
    };
    return { calls, run };
  };
  const pushes = (calls) => calls.filter((a) => a.includes('push'));
  const args = ['push', '--quiet', 'origin', 'refs/heads/x:refs/heads/x'];

  // https GitHub, no sign-in: tried again with the GitHub CLI's helper (only for that command), which works.
  let f = fake({ 'remote.origin.url': 'https://github.com/o/p.git' }, (a) => (withGh(a) ? { code: 0, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: NO_SIGN_IN }));
  let r = await runWithGithubSignIn(f.run, args, 'origin');
  assert.equal(r.code, 0);
  assert.equal(pushes(f.calls).length, 2);
  assert.deepEqual(pushes(f.calls)[1], [...GH_CREDENTIALS, ...args]);
  assert.ok(!f.calls.some((a) => a[0] === 'config' && a.length > 3), "the person's git config is never changed");

  // An address instead of a remote's name counts too.
  f = fake({}, (a) => (withGh(a) ? { code: 0, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: NO_SIGN_IN }));
  r = await runWithGithubSignIn(f.run, ['push', 'https://github.com/o/p.git', 'x'], 'https://github.com/o/p.git');
  assert.equal(r.code, 0);

  // SSH and other hosts: as before, no second try.
  for (const url of ['git@github.com:o/p.git', 'https://gitlab.com/o/p.git']) {
    f = fake({ 'remote.origin.url': url, origin: url }, () => ({ code: 128, stdout: '', stderr: NO_SIGN_IN }));
    r = await runWithGithubSignIn(f.run, args, 'origin');
    assert.equal(pushes(f.calls).length, 1, url);
    assert.equal(r.signIn, undefined, url);
  }

  // Refused for another reason (behind): no second try.
  f = fake({ 'remote.origin.url': 'https://github.com/o/p.git' }, () => ({ code: 1, stdout: '', stderr: ' ! [rejected] x -> x (fetch first)\n' }));
  r = await runWithGithubSignIn(f.run, args, 'origin');
  assert.equal(pushes(f.calls).length, 1);

  // Both tries can't sign in: marked, so callers say how to fix it.
  f = fake({ 'remote.origin.url': 'https://github.com/o/p.git' }, () => ({ code: 128, stdout: '', stderr: NO_SIGN_IN }));
  r = await runWithGithubSignIn(f.run, args, 'origin');
  assert.equal(r.signIn, true);

  // No permission with the old sign-in, and gh not signed in: the "no permission" answer counts.
  f = fake({ 'remote.origin.url': 'https://github.com/o/p.git' }, (a) => (withGh(a) ? { code: 128, stdout: '', stderr: NO_SIGN_IN } : { code: 128, stdout: '', stderr: PERMISSION }));
  r = await runWithGithubSignIn(f.run, args, 'origin');
  assert.equal(r.stderr, PERMISSION);
  assert.equal(r.signIn, undefined);

  // An ssh address that git rewrites to https (url.*.insteadOf) is retried: git really uses https there.
  f = fake({ 'remote.origin.url': 'git@github.com:o/p.git', origin: 'https://github.com/o/p.git' }, (a) => (withGh(a) ? { code: 0, stdout: '', stderr: '' } : { code: 128, stdout: '', stderr: NO_SIGN_IN }));
  r = await runWithGithubSignIn(f.run, args, 'origin');
  assert.equal(r.code, 0);
});

test('a PR push refused for want of a sign-in is sent with the GitHub CLI\'s sign-in and the PR is made', async () => {
  const { dir, work, origin, repo, pushes, data } = await setup();
  try {
    const gh = fakeGh((args) => (args[1] === 'create' ? 'https://github.com/owner/project/pull/7\n' : ''));
    const prs = new PullRequests(repo, data, { run: gh.run });
    const pr = await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    assert.equal(pr.number, 7);
    assert.equal(pr.remote, 'origin');
    assert.equal(await remoteSha(origin, 'refs/heads/feature'), await localSha(work, 'feature'), 'the branch is on "GitHub"');
    assert.equal(pushes.length, 2);
    assert.ok(!withGh(pushes[0]) && withGh(pushes[1]));
    assert.equal((await git(['config', '--get-all', 'credential.helper'], { cwd: work, allowFail: true })).stdout, '', 'git config untouched');
    assert.ok(!gh.calls.some((a) => a[0] === 'repo' && a[1] === 'fork'), 'no fork');

    // Newer changes go to the same PR the same way.
    await git(['checkout', '-q', 'feature'], { cwd: work });
    await commit(work, 'b.txt', 'newer');
    const again = await prs.sendUpdate('feature');
    assert.equal(await remoteSha(origin, 'refs/heads/feature'), again.headSha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a real "no permission" after the retry still goes through your own fork', async () => {
  const { dir, work, origin, repo, data } = await setup();
  const fork = path.join(dir, 'fork.git');
  try {
    fs.writeFileSync(path.join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "Permission to owner/project.git denied to me." >&2\nexit 1\n', { mode: 0o755 });
    await git(['init', '-q', '--bare', fork]);
    await git(['config', `url.${fork}.insteadOf`, 'https://github.com/me/project.git'], { cwd: work });
    const gh = fakeGh((args) => {
      if (args[0] === 'api') return 'me\n';
      if (args[0] === 'repo' && args[1] === 'view') return 'https://github.com/me/project\n';
      if (args[1] === 'create') return 'https://github.com/owner/project/pull/9\n';
      return '';
    });
    const prs = new PullRequests(repo, data, { run: gh.run });
    const pr = await prs.create({ branch: 'feature', base: 'main', title: 'Add b' });
    assert.equal(pr.remote, 'fork');
    assert.equal(await remoteSha(origin, 'refs/heads/feature'), '');
    assert.equal(await remoteSha(fork, 'refs/heads/feature'), await localSha(work, 'feature'), 'sent to the fork with the GitHub CLI\'s sign-in');
    assert.ok(gh.calls.find((a) => a[1] === 'create').includes('me:feature'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when git cannot sign in either way, the PR says how to fix it, without git\'s words or a fork', async () => {
  const { dir, work, repo, pushes, data } = await setup({ ghSignedIn: false });
  try {
    const gh = fakeGh(() => '');
    const prs = new PullRequests(repo, data, { run: gh.run });
    await assert.rejects(prs.create({ branch: 'feature', base: 'main', title: 'Add b' }), (err) => {
      assert.match(err.message, /^Git couldn't sign in to GitHub, so feature wasn't sent\./);
      assert.match(err.message, /gh auth setup-git/);
      assert.doesNotMatch(err.message, /terminal prompts disabled|could not read Username/);
      assert.ok(needsGithubSignIn(err.message));
      return true;
    });
    assert.equal(pushes.length, 2, 'tried once more with the GitHub CLI\'s sign-in');
    assert.ok(!gh.calls.some((a) => a[0] === 'repo' && a[1] === 'fork'), 'a sign-in failure does not go to a fork');
    assert.equal(prs.get('feature'), null);

    // An open PR: the same message, and the PR isn't marked as refusing changes (it takes them once signed in).
    prs.adopt('feature', { url: 'https://github.com/owner/project/pull/3', number: 3, title: 'x', base: 'main', headSha: await localSha(work, 'main') });
    await assert.rejects(prs.sendUpdate('feature'), /^Error: Git couldn't sign in to GitHub/);
    assert.equal(prs.get('feature').sendError, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an SSH remote is not tried with the GitHub CLI\'s sign-in', async () => {
  const { dir, repo, pushes, data } = await setup({ originUrl: 'git@github.com:owner/project.git' });
  try {
    const prs = new PullRequests(repo, data, { run: fakeGh().run });
    await assert.rejects(prs.create({ branch: 'feature', base: 'main', title: 'Add b' }), /terminal prompts disabled/);
    assert.equal(pushes.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sending a branch, a release, and removing things on GitHub borrow the GitHub CLI\'s sign-in too', async () => {
  const { dir, work, origin, repo } = await setup();
  try {
    const sent = await sendBranch(repo, 'feature', 'origin', { ownBranch: true });
    assert.equal(sent.ahead, 0);
    assert.equal(await remoteSha(origin, 'refs/heads/feature'), await localSha(work, 'feature'));

    await git([...ID, 'tag', '-a', 'v1', '-m', 'v1', 'main'], { cwd: work });
    await shareRelease(repo, 'v1', 'origin');
    assert.ok(await remoteSha(origin, 'refs/tags/v1'));
    const removed = await removeRelease(repo, 'v1', { fromShared: true });
    assert.deepEqual(removed, { removed: true, sharedError: null });
    assert.equal(await remoteSha(origin, 'refs/tags/v1'), '');

    await removeRemoteBranch(repo, { remote: 'origin', branch: 'feature', sha: await localSha(work, 'feature') });
    assert.equal(await remoteSha(origin, 'refs/heads/feature'), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when they cannot sign in either way, they say how to fix it', async () => {
  const { dir, work, repo } = await setup({ ghSignedIn: false });
  try {
    const clear = (re) => (err) => {
      assert.match(err.message, re);
      assert.match(err.message, /gh auth setup-git/);
      assert.doesNotMatch(err.message, /terminal prompts disabled/);
      return true;
    };
    await assert.rejects(sendBranch(repo, 'feature', 'origin', { ownBranch: true }), clear(/^Git couldn't sign in to GitHub, so feature wasn't sent/));
    await git([...ID, 'tag', '-a', 'v1', '-m', 'v1', 'main'], { cwd: work });
    await assert.rejects(shareRelease(repo, 'v1', 'origin'), clear(/so v1 wasn't sent/));
    const removed = await removeRelease(repo, 'v1', { fromShared: true });
    assert.equal(removed.removed, false);
    assert.match(removed.sharedError, /^Git couldn't sign in to GitHub, so v1 wasn't taken off GitHub/);
    await assert.rejects(removeRemoteBranch(repo, { remote: 'origin', branch: 'main', sha: await localSha(work, 'main') }), clear(/so origin\/main wasn't removed/));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
