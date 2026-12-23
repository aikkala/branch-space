// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { isRemoteUrl, displayUrl, scrubCredentials, repoNameFromUrl, cloneDirFor, ensureClone, syncFromRemote } from './remote.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

async function head(cwd, branch) {
  return (await git(['rev-parse', branch], { cwd })).stdout.trim();
}

test('recognises remote URLs', () => {
  for (const u of ['https://github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@host/a/b', 'file:///tmp/x']) {
    assert.ok(isRemoteUrl(u), u);
  }
  for (const p of ['/home/me/repo', './repo', 'repo', 'C:\\repo', '']) assert.ok(!isRemoteUrl(p), p);
  // (An address starting with a dash would be read by git clone as an option: -u is --upload-pack.)
  for (const p of ['-u@host:x', '-uid@h:repo', '--upload-pack=touch@h:x']) assert.ok(!isRemoteUrl(p), p);
  assert.equal(repoNameFromUrl('https://github.com/a/project.git'), 'project');
  assert.equal(repoNameFromUrl('git@github.com:a/project.git'), 'project');
  assert.equal(displayUrl('https://user:secret@github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(scrubCredentials("fatal: 'https://u:t@h/x' not found"), "fatal: 'https://h/x' not found");
  assert.equal(cloneDirFor('https://x/a/b.git', '/base'), cloneDirFor('https://x/a/b.git', '/base'));
  assert.notEqual(cloneDirFor('https://x/a/b.git', '/base'), cloneDirFor('https://y/a/b.git', '/base'));
});

test('clones a remote and keeps branches up to date without losing local work', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-remote-'));
  try {
    // The "remote": a bare repository, filled from a separate working copy.
    const bare = path.join(tmp, 'origin.git');
    const upstream = path.join(tmp, 'upstream');
    await git(['init', '-q', '--bare', '-b', 'main', bare]);
    await git(['init', '-q', '-b', 'main', upstream]);
    await commit(upstream, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: upstream });
    await commit(upstream, 'f.txt', '1');
    await git(['checkout', '-q', 'main'], { cwd: upstream });
    await git(['push', '-q', bare, 'main', 'feature'], { cwd: upstream });

    const url = `file://${bare}`;
    const clone = await ensureClone(url, path.join(tmp, 'clone'));
    let s = await syncFromRemote(clone);
    assert.deepEqual(s.created, ['feature']); // main came with the clone

    // Upstream moves on: main and feature get new commits, and a new branch appears.
    await commit(upstream, 'a.txt', '2');
    await git(['checkout', '-q', 'feature'], { cwd: upstream });
    await commit(upstream, 'f.txt', '2');
    await git(['checkout', '-q', '-b', 'other'], { cwd: upstream });
    await git(['push', '-q', bare, 'main', 'feature', 'other'], { cwd: upstream });

    // Meanwhile the clone made its own commit on `feature` (e.g. a merge done in Branch Space).
    const wt = path.join(tmp, 'wt');
    await git(['worktree', 'add', '-q', wt, 'feature'], { cwd: clone });
    await commit(wt, 'local.txt', 'mine');
    const localFeature = await head(clone, 'feature');
    await git(['worktree', 'remove', wt], { cwd: clone });

    s = await syncFromRemote(clone);
    assert.deepEqual(s.created, ['other']);
    assert.deepEqual(s.updated, ['main']); // checked out in the clone: files move too
    assert.deepEqual(s.kept, ['feature']);
    assert.equal(await head(clone, 'main'), await head(upstream, 'main'));
    assert.equal(fs.readFileSync(path.join(clone, 'a.txt'), 'utf8'), '2');
    assert.equal(await head(clone, 'feature'), localFeature); // local work untouched

    // A branch can be protected from moving (Claude is working on it).
    await commit(upstream, 'f.txt', '3'); // on `other`
    await git(['push', '-q', bare, 'other'], { cwd: upstream });
    s = await syncFromRemote(clone, { skip: (b) => b === 'other' });
    assert.deepEqual(s.skipped, ['other']);

    // Re-opening the same folder works; opening it for a different URL does not.
    assert.equal(await ensureClone(url, clone), clone);
    await assert.rejects(ensureClone('file:///somewhere/else.git', clone), /different repository/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a remote branch git won't take as a branch name doesn't stop the others coming in", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-remote-'));
  try {
    const bare = path.join(tmp, 'origin.git');
    const upstream = path.join(tmp, 'upstream');
    await git(['init', '-q', '--bare', '-b', 'main', bare]);
    await git(['init', '-q', '-b', 'main', upstream]);
    await commit(upstream, 'a.txt', '1');
    await git(['push', '-q', bare, 'main'], { cwd: upstream });
    const clone = await ensureClone(`file://${bare}`, path.join(tmp, 'clone'));
    // Someone pushes a branch whose name starts with a dash (git accepts it as a ref, not as a branch name to make),
    // and a normal one.
    await git(['push', '-q', bare, 'main:refs/heads/-x', 'main:refs/heads/feature'], { cwd: upstream });
    const s = await syncFromRemote(clone);
    assert.deepEqual(s.created, ['feature']);
    assert.deepEqual(s.skipped, ['-x']);
    assert.equal(await head(clone, 'feature'), await head(upstream, 'main'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
