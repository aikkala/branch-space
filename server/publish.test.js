// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { compareWithRemote, sendBranch, explainRefusal, sharedCopyName } from './publish.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

/** A working repository whose "origin" claims to be on GitHub but is a bare folder, with main sent there once. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-publish-'));
  const work = path.join(dir, 'work');
  const origin = path.join(dir, 'origin.git');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(work);
  await git(['init', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', '1');
  await git(['remote', 'add', 'origin', 'https://github.com/owner/project.git'], { cwd: work });
  await git(['config', `url.${origin}.insteadOf`, 'https://github.com/owner/project.git'], { cwd: work });
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  await git(['fetch', '-q', 'origin'], { cwd: work });
  return { dir, work, origin, repo: new Repo(work) };
}

const remoteSha = async (bare, branch) =>
  (await git([`--git-dir=${bare}`, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`], { allowFail: true })).stdout.trim();

test('names the shared copy', () => {
  assert.equal(sharedCopyName('git@github.com:owner/project.git'), 'GitHub');
  assert.equal(sharedCopyName('https://gitlab.com/owner/project.git'), 'the shared copy');
});

test('sees when main is ahead of GitHub and sends it', async () => {
  const { work, origin, repo } = await setup();
  assert.deepEqual(await compareWithRemote(repo, 'main'), { remote: 'origin', label: 'GitHub', ahead: 0, behind: 0, missing: false });
  await commit(work, 'b.txt', '2');
  await commit(work, 'c.txt', '3');
  assert.equal((await compareWithRemote(repo, 'main')).ahead, 2);

  const result = await sendBranch(repo, 'main');
  assert.equal(result.sent, 2);
  assert.equal(result.ahead, 0);
  assert.equal(await remoteSha(origin, 'main'), (await git(['rev-parse', 'main'], { cwd: work })).stdout.trim());

  // Nothing new: nothing to do.
  assert.equal((await sendBranch(repo, 'main')).sent, 0);
});

test('explains plainly when GitHub has newer changes, and downloads them', async () => {
  const { dir, work, origin, repo } = await setup();
  // Someone else adds a change on GitHub.
  const other = path.join(dir, 'other');
  await git(['clone', '-q', origin, other]);
  await commit(other, 'theirs.txt', 'x');
  await git(['push', '-q', 'origin', 'main'], { cwd: other });

  await commit(work, 'mine.txt', 'y');
  await assert.rejects(sendBranch(repo, 'main'), /GitHub has newer changes on main.*origin\/main onto main/s);
  // The graph can now show what is on GitHub.
  const cmp = await compareWithRemote(repo, 'main');
  assert.equal(cmp.ahead, 1);
  assert.equal(cmp.behind, 1);
});

test('sends a branch GitHub has no copy of yet, then its new changes', async () => {
  const { work, origin, repo } = await setup();
  await git(['checkout', '-q', '-b', 'idea'], { cwd: work });
  await commit(work, 'idea.txt', '1');
  assert.deepEqual(await compareWithRemote(repo, 'idea'), { remote: 'origin', label: 'GitHub', ahead: 0, behind: 0, missing: true });

  const first = await sendBranch(repo, 'idea');
  assert.equal(first.sent, null); // a new copy there: no count of changes
  assert.equal(first.missing, false);
  assert.equal(await remoteSha(origin, 'idea'), (await git(['rev-parse', 'idea'], { cwd: work })).stdout.trim());

  await commit(work, 'idea.txt', '2');
  assert.equal((await compareWithRemote(repo, 'idea')).ahead, 1);
  const second = await sendBranch(repo, 'idea');
  assert.equal(second.sent, 1);
  assert.equal(second.ahead, 0);
  // Main was left as it was.
  assert.equal((await compareWithRemote(repo, 'main')).ahead, 0);
});

test('no shared copy: says so', async () => {
  const { work, repo } = await setup();
  await git(['remote', 'remove', 'origin'], { cwd: work });
  assert.equal(await compareWithRemote(repo, 'main'), null);
  await assert.rejects(sendBranch(repo, 'main'), /no shared copy/);
});

test('turns push refusals into plain advice', () => {
  const opts = { branch: 'main', label: 'GitHub' };
  assert.match(explainRefusal('remote: error: GH006: Protected branch update failed for refs/heads/main.', opts), /only lets main change through a PR/);
  assert.match(explainRefusal(' ! [rejected]        main -> main (fetch first)', opts), /newer changes/);
  assert.match(explainRefusal(' ! [rejected]        main -> main (non-fast-forward)', opts), /newer changes/);
  assert.match(explainRefusal('fatal: could not read Username for \'https://github.com\': terminal prompts disabled', opts), /doesn't know who you are/);
  assert.match(explainRefusal('remote: Permission to owner/project.git denied to someone.\nfatal: unable to access: The requested URL returned error: 403', opts), /don't have permission/);
  // The customised copy of Branch Space offers no PRs: the advice is to suggest the changes.
  for (const refusal of ['remote: error: GH006: Protected branch update failed.', 'The requested URL returned error: 403']) {
    const advice = explainRefusal(refusal, { ...opts, customisation: true });
    assert.match(advice, /Suggest this to Branch Space/);
    assert.doesNotMatch(advice, /create a PR/i);
  }
  // A branch sent on its own ("Send this branch to GitHub"): it is a branch already, and "Create a PR…" still works
  // without permission (it goes through the person's own copy), so the advice says that instead.
  const own = { branch: 'idea', label: 'GitHub', ownBranch: true };
  const protectedBranch = explainRefusal('remote: error: GH006: Protected branch update failed for refs/heads/idea.', own);
  assert.match(protectedBranch, /doesn't let idea be sent there directly/);
  assert.doesNotMatch(protectedBranch, /make a branch/i);
  const noPermission = explainRefusal('remote: Permission to owner/project.git denied to someone.\nfatal: The requested URL returned error: 403', own);
  assert.match(noPermission, /permission to add branches.*Create a PR….*your own fork of the project/);
  assert.doesNotMatch(noPermission, /from a branch instead/);
  assert.match(explainRefusal('remote: Permission to owner/project.git denied', { ...own, customisation: true }), /Suggest this to Branch Space/);
  assert.match(explainRefusal('fatal: https://user:secret@example.com broke', opts), /^Couldn't send main to GitHub: fatal: https:\/\/example\.com broke/);
});
