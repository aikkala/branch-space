// Run with: npm test — Claude's jobs when something goes wrong around them: a folder that can't be made, the app
// restarting while Claude works, a turn after a handed-over command that fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';

/** A stand-in for the claude CLI that says it is done (a shell script). */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
cat >/dev/null
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
  return fake;
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-job-edges-'));
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const repo = new Repo(repoDir);
  const dataDir = path.join(dir, 'data');
  const cleanup = () => {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, repo, repoDir, dataDir, jobs: new Jobs(repo, dataDir), cleanup };
}

const ended = (jobs, branch) =>
  new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });

test("a job whose folder can't be made doesn't leave its new branch behind, so it can be started again", async () => {
  const { repo, jobs, cleanup } = await setup();
  try {
    // Something is already where the branch's folder goes (here: another branch's folder of the same name, as
    // `fix/ä` and `fix/ö` both get `fix_`).
    const folder = jobs.worktreeFor('fix/ö');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'other.txt'), 'another branch');
    await assert.rejects(jobs.start({ branch: 'fix/ö', base: 'main', prompt: 'Do it' }), /already exists/);
    assert.equal(await repo.branchExists('fix/ö'), false, 'the half-made branch went again');
    assert.equal(fs.readFileSync(path.join(folder, 'other.txt'), 'utf8'), 'another branch', 'what was there is left alone');

    // Once the folder is free, starting it again works (it isn't refused as "already exists").
    fs.rmSync(folder, { recursive: true, force: true });
    const done = ended(jobs, 'fix/ö');
    await jobs.start({ branch: 'fix/ö', base: 'main', prompt: 'Do it' });
    assert.equal((await done).status, 'done');
  } finally {
    cleanup();
  }
});
