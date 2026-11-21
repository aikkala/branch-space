// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}

test('counts commits: all of them on the main line, only the new ones elsewhere', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-repo-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1');
    await commit(dir, 'a.txt', '2');
    await commit(dir, 'a.txt', '3');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, 'b.txt', '1');
    await commit(dir, 'b.txt', '2');
    await git(['branch', 'empty', 'main'], { cwd: dir });

    const repo = new Repo(dir);
    const branches = await repo.branches();
    assert.deepEqual(await repo.commitCounts(branches, 'main'), { main: 3, feature: 2, empty: 0 });

    // Main moves on; the cache must not return stale numbers.
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, 'c.txt', '1');
    assert.deepEqual(await repo.commitCounts(await repo.branches(), 'main'), { main: 4, feature: 2, empty: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
