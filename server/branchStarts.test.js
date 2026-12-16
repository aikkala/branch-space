// Run with: npm test — where each branch was first made (Repo.branchStarts, from git's record of branch moves), and
// Repo.createBranch writing the branch it was made from into that record, so the picture can draw a just-made branch
// from its collecting branch even when both sit on the same commit (see claimOrder in web/src/layout.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Repo, parseBranchStart } from './repo.js';

const SEP = '\x1f';
const SHA = 'a'.repeat(40);

test('parseBranchStart reads the line that made the branch, and only that', () => {
  assert.deepEqual(parseBranchStart(`${SHA}${SEP}x@{1700000000}${SEP}branch: Created from autopilot/2026-12-16-3`), { sha: SHA, time: 1700000000, from: 'autopilot/2026-12-16-3' });
  assert.deepEqual(parseBranchStart(`${SHA}${SEP}x@{5}${SEP}branch: Created from refs/heads/main`), { sha: SHA, time: 5, from: 'main' });
  assert.deepEqual(parseBranchStart(`${SHA}${SEP}x@{5}${SEP}branch: Created from HEAD`), { sha: SHA, time: 5, from: null });
  assert.deepEqual(parseBranchStart(`${SHA}${SEP}x@{5}${SEP}branch: Created from ${'b'.repeat(40)}`), { sha: SHA, time: 5, from: null });
  // Not where it was made (older lines expired, or a commit on it): no answer rather than a wrong one.
  assert.equal(parseBranchStart(`${SHA}${SEP}x@{5}${SEP}commit: Fix things`), null);
  assert.equal(parseBranchStart(`${SHA}${SEP}x@{5}${SEP}merge feature: Fast-forward`), null);
  assert.equal(parseBranchStart(''), null);
});

test('branchStarts: where each branch was made and from which branch; createBranch names it even from a commit', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-starts-')));
  try {
    const g = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    g('init', '-q', '-b', 'main');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one');
    const repo = new Repo(dir);
    const tip = g('rev-parse', 'HEAD');

    g('branch', 'autopilot/r1', 'main');
    await repo.createBranch('feature/new', tip, 'autopilot/r1'); // what a job does: made on the commit, named from the branch
    await repo.createBranch('feature/plain', tip); // no branch to name: a plain `git branch`
    assert.match(g('reflog', 'show', '--format=%gs', 'refs/heads/feature/new'), /^branch: Created from autopilot\/r1$/);
    await assert.rejects(repo.createBranch('feature/new', tip, 'main'), 'an existing branch is not made again');

    const starts = await repo.branchStarts(await repo.branches());
    assert.deepEqual(starts['autopilot/r1'], { sha: tip, time: starts['autopilot/r1'].time, from: 'main' });
    assert.deepEqual(starts['feature/new'], { sha: tip, time: starts['feature/new'].time, from: 'autopilot/r1' });
    assert.equal(starts['feature/plain'].from, null);
    assert.equal(starts['feature/plain'].sha, tip);
    assert.ok(starts['feature/new'].time > 1e9);
    // main was made by its first commit, not by "branch: Created from": no answer for it.
    assert.equal(starts.main, undefined);

    // A branch git kept no record for: left out, nothing breaks.
    g('-c', 'core.logAllRefUpdates=false', 'update-ref', 'refs/heads/feature/unrecorded', tip);
    const again = await repo.branchStarts(await repo.branches());
    assert.equal(again['feature/unrecorded'], undefined);
    assert.equal(again['feature/new'].from, 'autopilot/r1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
