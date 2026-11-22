// Run with: npm test — Claude's jobs, and carrying on with an unfinished one on the same branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs, skipReason, skippable } from './jobs.js';
import { PICK_UP } from './continue.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await git(['config', 'user.name', 'T'], { cwd: repoDir });
  await git(['config', 'user.email', 't@example.com'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  return repoDir;
}

/**
 * A stand-in for the claude CLI. Each run appends (cwd, args, stdin) to runs.log and leaves a file work-N.txt.
 * It reports the session id in the file `session` (default s1). If the file `limit` exists it stops at the usage
 * limit; if the file `skip` exists it changes nothing and skips the task; asked to resume session "gone", it fails without doing anything (the conversation can't be found).
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "cwd: $(pwd)"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
case "$*" in *"--resume gone"*) echo "No conversation found with session ID: gone" >&2; exit 1;; esac
session=$(cat "${dir}/session" 2>/dev/null || echo s1)
if [ -e "${dir}/skip" ]; then
  echo '{"type":"system","subtype":"init","session_id":"'$session'"}'
  printf '%s\\n' '{"type":"result","result":"I looked around: the project already has a dark mode.\\n\\n**SKIPPED:** There is already a dark mode in the settings."}'
  exit 0
fi
echo work > "work-$n.txt"
echo '{"type":"system","subtype":"init","session_id":"'$session'"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/limit" ]; then
  echo '{"type":"result","is_error":true,"result":"Claude AI usage limit reached"}'
  exit 1
fi
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

/** Wait until Claude has stopped working on `branch`. */
function ended(jobs, branch) {
  return new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobs-'));
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const repoDir = await makeRepo(dir);
  const repo = new Repo(repoDir);
  const jobs = new Jobs(repo, path.join(dir, 'data'));
  const cleanup = () => {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, repo, repoDir, jobs, cleanup };
}

const filesOn = async (repoDir, branch) => (await git(['ls-tree', '--name-only', branch], { cwd: repoDir })).stdout.split('\n').filter(Boolean);

test('an unfinished job carries on on the same branch, resuming its conversation, and keeps the earlier attempt', async () => {
  const { dir, repo, repoDir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'limit'), '');
    let done = ended(jobs, 'feature/dark');
    await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
    const first = await done;
    assert.equal(first.status, 'failed');
    assert.equal(first.sessionId, 's1');
    const firstLog = first.log;

    fs.rmSync(path.join(dir, 'limit'));
    fs.writeFileSync(path.join(dir, 'session'), 's2');
    done = ended(jobs, 'feature/dark');
    const job = await jobs.continueOn({ branch: 'feature/dark', reason: 'limit' });
    assert.equal(job.branch, 'feature/dark', 'no new branch');
    assert.equal(job.attempt, 2);
    assert.equal(job.originalPrompt, 'Add a dark mode');
    assert.equal(job.baseSha, first.baseSha, 'changes are still counted from where the task first started');
    assert.deepEqual(job.attempts.map((a) => [a.n, a.status, a.summary, a.log, a.sessionId]), [[1, 'failed', 'Claude AI usage limit reached', firstLog, 's1']]);
    const second = await done;
    assert.equal(second.status, 'done');
    assert.equal(second.resumed, true);

    const [run1, run2] = runs(dir);
    assert.match(run2, /--resume s1/, 'picks up the saved conversation');
    assert.equal(run2.match(/cwd: (.*)/)[1], run1.match(/cwd: (.*)/)[1], 'in the same folder, so Claude can find it');
    assert.match(run2, new RegExp(PICK_UP.replace('.', '\\.')));
    assert.doesNotMatch(run2, /stdin: Add a dark mode/, 'the conversation already has the task');
    assert.match(run2, /This is attempt 2/);
    assert.deepEqual(await filesOn(repoDir, 'feature/dark'), ['README.md', 'work-1.txt', 'work-2.txt'], 'both attempts\' work is on the branch');
    assert.equal((await repo.branches()).filter((b) => b.name.startsWith('feature/dark')).length, 1);
    assert.ok(fs.existsSync(firstLog), 'the first attempt\'s log is still there');

    // Remembered after a restart.
    const reloaded = new Jobs(repo, path.join(dir, 'data'));
    assert.equal(reloaded.list()['feature/dark'].attempts.length, 1);
    assert.equal(reloaded.list()['feature/dark'].gotWork, undefined);
  } finally {
    cleanup();
  }
});

test('when the conversation can\'t be resumed, Claude starts afresh with the task, still on the same branch', async () => {
  const { dir, repoDir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'limit'), '');
    fs.writeFileSync(path.join(dir, 'session'), 'gone');
    let done = ended(jobs, 'feature/search');
    await jobs.start({ branch: 'feature/search', base: 'main', prompt: 'Add search' });
    await done;

    // Continued once more after failing again: both earlier attempts are kept.
    done = ended(jobs, 'feature/search');
    await jobs.continueOn({ branch: 'feature/search' });
    const second = await done;
    assert.equal(second.status, 'failed');
    assert.equal(second.resumed, false);
    assert.match(runs(dir)[2], /stdin: Add search\n[\s\S]*on this same branch/, 'the fresh start gets the whole task');
    assert.doesNotMatch(runs(dir)[2], /--resume/);

    fs.rmSync(path.join(dir, 'limit'));
    fs.writeFileSync(path.join(dir, 'session'), 's3');
    done = ended(jobs, 'feature/search');
    const third = await jobs.continueOn({ branch: 'feature/search' });
    assert.deepEqual(third.attempts.map((a) => [a.n, a.resumed]), [[1, null], [2, false]]);
    assert.equal(third.attempt, 3);
    assert.equal((await done).status, 'done');
    assert.match(runs(dir)[3], /--resume gone|--resume s3/);
    assert.ok((await filesOn(repoDir, 'feature/search')).includes('work-1.txt'));

    await assert.rejects(jobs.continueOn({ branch: 'feature/search' }), /nothing to continue/, 'a finished job is not continued');
  } finally {
    cleanup();
  }
});

test('an interrupted job\'s folder, with its uncommitted work, is used as it is', async () => {
  const { repo, repoDir, jobs, cleanup } = await setup();
  try {
    let done = ended(jobs, 'feature/x');
    await jobs.start({ branch: 'feature/x', base: 'main', prompt: 'Do X' });
    const job = await done;
    // As if the app had stopped while Claude worked: the folder is still there with unsaved work.
    const folder = jobs.worktreeFor('feature/x');
    await repo.run(['worktree', 'add', '--force', folder, 'feature/x']);
    fs.writeFileSync(path.join(folder, 'unsaved.txt'), 'half done');
    Object.assign(job, { status: 'interrupted' });

    done = ended(jobs, 'feature/x');
    await jobs.continueOn({ branch: 'feature/x' });
    assert.equal((await done).status, 'done');
    assert.ok((await filesOn(repoDir, 'feature/x')).includes('unsaved.txt'));
  } finally {
    cleanup();
  }
});

test('Claude may skip a task: nothing is changed and its reason is kept', async () => {
  const { dir, repo, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'skip'), '');
    const done = ended(jobs, 'feature/dark');
    const started = await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
    const job = await done;
    assert.equal(job.status, 'skipped');
    assert.equal(job.skipReason, 'There is already a dark mode in the settings.');
    assert.equal(await repo.resolve('feature/dark'), started.baseSha, 'nothing was committed');
    assert.equal(jobs.isUnfinished('feature/dark'), false);
    assert.match(runs(dir)[0], /You may skip the task/, 'Claude is told it may skip');
  } finally {
    cleanup();
  }
});

test('a conflict fix is not offered the choice to skip', async () => {
  const { dir, repo, jobs, cleanup } = await setup();
  try {
    await repo.run(['branch', 'other', 'main']);
    const done = ended(jobs, 'resolve/x');
    await jobs.start({ branch: 'resolve/x', base: 'main', prompt: 'Fix it', kind: 'resolve', mergeSource: 'other' });
    await done;
    assert.doesNotMatch(runs(dir)[0], /You may skip the task/);
  } finally {
    cleanup();
  }
});

test('skipReason reads the SKIPPED line at the end of Claude\'s message', () => {
  assert.equal(skipReason('All done'), null);
  assert.equal(skipReason(null), null);
  assert.equal(skipReason('Looked.\n\nSKIPPED: Too vague to build.'), 'Too vague to build.');
  assert.equal(skipReason('Looked.\n**SKIPPED:** It exists\nalready in the menu.'), 'It exists already in the menu.');
  assert.equal(skipReason('- SKIPPED: `x` can\'t be done'), '`x` can\'t be done');
  assert.equal(skipReason('SKIPPED:'), 'Claude didn\'t say why.');
  assert.equal(skipReason('Tests: 3 passed\nSkipped: 2'), null, 'an ordinary "Skipped:" count is not a skip');
  assert.equal(skippable({ kind: 'task' }), true);
  assert.equal(skippable({ kind: 'task', attempts: [{ n: 1 }] }), false);
  assert.equal(skippable({ kind: 'resolve' }), false);
});
