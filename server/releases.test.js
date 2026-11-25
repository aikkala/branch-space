// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { describeMerge, listReleases, markRelease, nextName, releaseDraft, removeRelease } from './releases.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

async function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-releases-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'Test'], { cwd: dir });
  await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
  await commit(dir, 'a.txt', '1', 'Start');
  return dir;
}

test('next release name: the last number goes up', () => {
  assert.equal(nextName(null), 'v1.0');
  assert.equal(nextName('v1.4'), 'v1.5');
  assert.equal(nextName('2.0.9'), '2.0.10');
  assert.equal(nextName('v3-beta'), 'v4-beta');
  assert.equal(nextName('stable'), 'stable-2');
});

test('merge messages in plain words', () => {
  assert.equal(describeMerge("Merge branch 'feature/dark-mode' into main"), 'dark mode');
  assert.equal(describeMerge('Merge pull request #12 from someone/fix-login', 'Fix signing in\n'), 'Fix signing in (PR #12)');
  assert.equal(describeMerge("Merge remote-tracking branch 'origin/main' into main"), null);
  assert.equal(describeMerge("Merge branch 'main' into main"), null);
  assert.equal(describeMerge('Add a button'), 'Add a button');
});

test('marking releases: suggested name and notes, listing, removing', async () => {
  const dir = await project();
  try {
    const repo = new Repo(dir);
    assert.deepEqual(await listReleases(repo), []);

    // Some work merged into main.
    await git(['checkout', '-q', '-b', 'feature/search'], { cwd: dir });
    await commit(dir, 'b.txt', '1', 'Add search');
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await git([...ID, 'merge', '-q', '--no-ff', '--no-edit', 'feature/search'], { cwd: dir });
    const first = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();

    let draft = await releaseDraft(repo, first);
    assert.equal(draft.name, 'v1.0');
    assert.equal(draft.previous, null);
    assert.match(draft.notes, /^Changes:\n- search\n- Start$/);

    const made = await markRelease(repo, { sha: first, name: draft.name, notes: draft.notes });
    assert.equal(made.release.name, 'v1.0');
    assert.equal(made.release.sha, first);
    assert.equal(made.shared, false);
    await assert.rejects(markRelease(repo, { sha: first, name: 'v1.0' }), /already a release called v1.0/);
    await assert.rejects(markRelease(repo, { sha: first, name: 'v 2' }), /without spaces/);

    // More work: the next draft only lists what came after v1.0.
    await commit(dir, 'c.txt', '1', 'Fix the footer');
    const second = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
    draft = await releaseDraft(repo, second);
    assert.equal(draft.name, 'v1.1');
    assert.equal(draft.previous, 'v1.0');
    assert.equal(draft.notes, 'Changes since v1.0:\n- Fix the footer');

    // A plain tag (made outside Branch Space) counts too, without notes.
    await git(['tag', 'old', first], { cwd: dir });
    const releases = await listReleases(repo);
    assert.deepEqual(releases.map((r) => [r.name, r.sha]).sort(), [['old', first], ['v1.0', first]]);
    assert.match(releases.find((r) => r.name === 'v1.0').notes, /search/);
    assert.equal(releases.find((r) => r.name === 'old').notes, '');

    assert.deepEqual(await removeRelease(repo, 'v1.0'), { removed: true, sharedError: null });
    assert.deepEqual((await listReleases(repo)).map((r) => r.name), ['old']);
    await assert.rejects(removeRelease(repo, 'v1.0'), /no release called/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('marking a release can send it to the shared copy', async () => {
  const dir = await project();
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-releases-shared-'));
  try {
    await git(['init', '-q', '--bare', shared], { cwd: dir });
    await git(['remote', 'add', 'origin', shared], { cwd: dir });
    await git(['push', '-q', 'origin', 'main'], { cwd: dir });
    const repo = new Repo(dir);
    const sha = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();

    const made = await markRelease(repo, { sha, name: 'v1.0', notes: 'First', share: true });
    assert.equal(made.shared, true);
    assert.equal((await git(['rev-parse', 'v1.0^{commit}'], { cwd: shared })).stdout.trim(), sha);

    const removed = await removeRelease(repo, 'v1.0', { fromShared: true });
    assert.equal(removed.removed, true);
    assert.equal((await git(['tag', '--list'], { cwd: shared })).stdout.trim(), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(shared, { recursive: true, force: true });
  }
});
