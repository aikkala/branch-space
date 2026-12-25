// Run with: npm test — Claude's jobs, and carrying on with an unfinished one on the same branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs, skipReason, skippable, unfinishedReason, usageOf, FALLBACK_IDENTITY } from './jobs.js';
import { SIGNED_OUT_TEXT } from './claude.js';
import { unfinishedWork, canContinue as pageCanContinue } from '../web/src/unfinished.js';
import { PICK_UP } from './continue.js';
import { questionFrom, questionPictures, talkText, LET_CLAUDE_DECIDE } from './question.js';
import { storeDir } from './evidence.js';
import { STAMP_MESSAGE } from './codespace.js';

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
 * limit; if the file `suggest` exists it does its work and suggests another task; if the file `skip` exists it changes nothing and skips the task (with `elsewhere`: as meant for the project "website"); if the file `ask` exists it does its work
 * and then stops to ask a question; if the file `slow` exists it commits its work, leaves another file uncommitted and
 * keeps working for a long time (until it is stopped); asked to resume session "gone", it fails without doing anything (the conversation can't be found).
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
if [ -e "${dir}/elsewhere" ]; then
  echo '{"type":"system","subtype":"init","session_id":"'$session'"}'
  printf '%s\\n' '{"type":"result","result":"This asks for a page of the website, and this project is a library.\\n\\nOTHER-PROJECT: website\\nSKIPPED: This seems meant for the website project."}'
  exit 0
fi
if [ -e "${dir}/skip" ]; then
  echo '{"type":"system","subtype":"init","session_id":"'$session'"}'
  printf '%s\\n' '{"type":"result","result":"I looked around: the project already has a dark mode.\\n\\n**SKIPPED:** There is already a dark mode in the settings."}'
  exit 0
fi
echo work > "work-$n.txt"
echo '{"type":"system","subtype":"init","session_id":"'$session'"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/slow" ]; then
  git add -A >/dev/null 2>&1; git -c user.name=T -c user.email=t@example.com commit -q -m "half way" >/dev/null 2>&1
  echo more > "more-$n.txt"
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Half way"}]}}'
  sleep 30
fi
if [ -e "${dir}/askpics" ]; then
  printf '%s\\n' '{"type":"result","result":"I made both.\\n\\nQUESTION: Which design do you like?\\n\\n![Option A: round](a.png)\\n![Option B](made-up.png)"}'
  exit 0
fi
if [ -e "${dir}/ask" ]; then
  printf '%s\\n' '{"type":"result","result":"I made the page.\\n\\n**QUESTION:** Should the button be blue or green?\\n- blue\\n- green"}'
  exit 0
fi
if [ -e "${dir}/unfinished" ]; then
  git add -A >/dev/null 2>&1; git -c user.name=T -c user.email=t@example.com commit -q -m "most of it" >/dev/null 2>&1
  printf '%s\\n' '{"type":"result","result":"I made the page.\\n\\n**UNFINISHED:** The save button still crashes and I could not find why."}'
  exit 0
fi
if [ -e "${dir}/suggest" ]; then
  printf '%s\\n' '{"type":"result","result":"Added the page.\\n\\nSUGGESTED-TASK: Fix the login typo | The login page says Pasword."}'
  exit 0
fi
if [ -e "${dir}/limit" ]; then
  echo '{"type":"result","is_error":true,"result":"Claude AI usage limit reached"}'
  exit 1
fi
echo '{"type":"result","result":"All done","total_cost_usd":0.5,"num_turns":7,"usage":{"input_tokens":10,"cache_creation_input_tokens":200,"cache_read_input_tokens":3000,"output_tokens":40}}'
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
    assert.equal(first.status, 'limit', 'stopped by the usage limit: its own state, not failed');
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
    assert.deepEqual(job.attempts.map((a) => [a.n, a.status, a.summary, a.log, a.sessionId]), [[1, 'limit', 'Claude AI usage limit reached', firstLog, 's1']]);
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

test('"keep working on this branch": a new request goes on the same branch, building on its work, and keeps the earlier task', async () => {
  const { dir, repo, repoDir, jobs, cleanup } = await setup();
  try {
    let done = ended(jobs, 'feature/dark');
    await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
    const first = await done;
    assert.equal(first.status, 'done');

    done = ended(jobs, 'feature/dark');
    const job = await jobs.workOn({ branch: 'feature/dark', prompt: 'Also make the toggle remember its setting', mainBranch: 'main' });
    assert.equal(job.branch, 'feature/dark', 'no new branch');
    assert.equal(job.followUp, true);
    assert.equal(job.prompt, 'Also make the toggle remember its setting');
    assert.equal(job.base, 'main');
    assert.equal(job.baseSha, first.baseSha, 'changes are still counted from where the branch\'s work started');
    assert.notEqual(job.startSha, first.baseSha);
    assert.deepEqual(job.earlier.map((e) => [e.status, e.prompt, e.summary, e.log]), [['done', 'Add a dark mode', 'All done', first.log]]);
    assert.equal(job.attempts, undefined, 'a new request, not another attempt');
    const second = await done;
    assert.equal(second.status, 'done');

    const run2 = runs(dir)[1];
    assert.match(run2, /stdin: Also make the toggle remember its setting/);
    assert.match(run2, /on the existing branch `feature\/dark`/);
    assert.match(run2, /already has earlier work[\s\S]*Add a dark mode/);
    assert.doesNotMatch(run2, /--resume/);
    assert.deepEqual(await filesOn(repoDir, 'feature/dark'), ['README.md', 'work-1.txt', 'work-2.txt'], 'both tasks\' work is on the branch');
    assert.equal((await repo.branches()).filter((b) => b.name.startsWith('feature/dark')).length, 1);

    // A third request keeps both earlier ones, oldest first, also after a restart.
    done = ended(jobs, 'feature/dark');
    await jobs.workOn({ branch: 'feature/dark', prompt: 'Make it the default', mainBranch: 'main' });
    await done;
    const reloaded = new Jobs(repo, path.join(dir, 'data'));
    assert.deepEqual(reloaded.list()['feature/dark'].earlier.map((e) => e.prompt), ['Add a dark mode', 'Also make the toggle remember its setting']);
  } finally {
    cleanup();
  }
});

test('"keep working on this branch" also works on a branch Claude never worked on, and refuses where it makes no sense', async () => {
  const { dir, repoDir, jobs, cleanup } = await setup();
  try {
    await git(['checkout', '-q', '-b', 'mine'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'mine.txt'), 'x');
    await git(['add', '.'], { cwd: repoDir });
    await commit(repoDir, 'my own work');
    await git(['checkout', '-q', 'main'], { cwd: repoDir });
    const mainSha = (await git(['rev-parse', 'main'], { cwd: repoDir })).stdout.trim();

    await assert.rejects(jobs.workOn({ branch: 'main', prompt: 'x', mainBranch: 'main' }), /new branch/);
    await assert.rejects(jobs.workOn({ branch: 'nope', prompt: 'x', mainBranch: 'main' }), /no branch/);
    await assert.rejects(jobs.workOn({ branch: 'mine', prompt: '  ', mainBranch: 'main' }), /Describe/);

    const done = ended(jobs, 'mine');
    const job = await jobs.workOn({ branch: 'mine', prompt: 'Tidy it up', mainBranch: 'main' });
    assert.equal(job.base, 'main');
    assert.equal(job.baseSha, mainSha, 'changes count from where it left main');
    assert.equal(job.earlier, undefined);
    await assert.rejects(jobs.workOn({ branch: 'mine', prompt: 'more', mainBranch: 'main' }), /already working/);
    await done;
    assert.match(runs(dir)[0], /already has earlier work/);

    // Waiting for an answer: answer it rather than start something else there.
    fs.writeFileSync(path.join(dir, 'ask'), '');
    const asked = ended(jobs, 'mine');
    await jobs.workOn({ branch: 'mine', prompt: 'Add a button', mainBranch: 'main' });
    assert.equal((await asked).status, 'question');
    await assert.rejects(jobs.workOn({ branch: 'mine', prompt: 'more', mainBranch: 'main' }), /answer/);

    // Open in the person's own folder: Claude can't use it from here.
    fs.rmSync(path.join(dir, 'ask'));
    await git(['checkout', '-q', '-b', 'here'], { cwd: repoDir });
    await assert.rejects(jobs.workOn({ branch: 'here', prompt: 'x', mainBranch: 'main' }), /is open in the folder/);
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
    assert.equal(second.status, 'limit');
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

test('branches that differ only in non-ASCII characters get folders of their own, and can be built at the same time', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'slow'), '');
    const busyA = working(jobs, 'fix/ä');
    const busyO = working(jobs, 'fix/ö');
    const doneA = ended(jobs, 'fix/ä');
    const doneO = ended(jobs, 'fix/ö');
    const a = await jobs.start({ branch: 'fix/ä', base: 'main', prompt: 'Fix ä' });
    const o = await jobs.start({ branch: 'fix/ö', base: 'main', prompt: 'Fix ö' });
    await Promise.all([busyA, busyO]);
    assert.notEqual(a.worktree, o.worktree);
    assert.notEqual(a.log, o.log);
    assert.match(path.basename(a.worktree), /^fix_-[0-9a-f]{8}$/);
    jobs.stop('fix/ä');
    jobs.stop('fix/ö');
    await Promise.all([doneA, doneO]);
  } finally {
    cleanup();
  }
});

test('an interrupted job\'s folder named before the hash (fix_ for fix/ä) is still used, with its uncommitted work', async () => {
  const { dir, repo, repoDir, jobs, cleanup } = await setup();
  try {
    let done = ended(jobs, 'fix/ä');
    await jobs.start({ branch: 'fix/ä', base: 'main', prompt: 'Fix ä' });
    const job = await done;
    const folder = path.join(dir, 'data', 'worktrees', 'fix_');
    await repo.run(['worktree', 'add', '--force', folder, 'fix/ä']);
    fs.writeFileSync(path.join(folder, 'unsaved.txt'), 'half done');
    Object.assign(job, { status: 'interrupted' });

    done = ended(jobs, 'fix/ä');
    const again = await jobs.continueOn({ branch: 'fix/ä' });
    assert.equal(path.resolve(again.worktree), path.resolve(folder));
    assert.equal((await done).status, 'done');
    assert.ok((await filesOn(repoDir, 'fix/ä')).includes('unsaved.txt'));
    // A folder of that old name that is another branch's is never taken for this one.
    assert.equal(jobs.ownOpenFolder('fix/ä', { path: path.join(dir, 'data', 'worktrees', 'fix_a'), branch: 'fix/ä' }), null);
  } finally {
    cleanup();
  }
});

test('Claude may suggest other tasks it noticed: they are kept with the finished job', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'suggest'), '');
    const done = ended(jobs, 'feature/page');
    await jobs.start({ branch: 'feature/page', base: 'main', prompt: 'Add a page' });
    const job = await done;
    assert.equal(job.status, 'done');
    assert.deepEqual(job.suggestions, [{ title: 'Fix the login typo', prompt: 'Fix the login typo\n\nThe login page says Pasword.' }]);
    assert.match(runs(dir)[0], /SUGGESTED-TASK: <short title>/, 'Claude is told it may suggest tasks');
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

test('Claude may skip a task as meant for another open project: the project is kept with it', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'elsewhere'), '');
    const done = ended(jobs, 'feature/contact');
    await jobs.start({ branch: 'feature/contact', base: 'main', prompt: 'Add a contact page', otherProjects: ['website', 'app'] });
    const job = await done;
    assert.equal(job.status, 'skipped');
    assert.equal(job.belongsIn, 'website');
    assert.equal(job.skipReason, 'This seems meant for the website project.');
    assert.match(runs(dir)[0], /other projects open in Branch Space: `website`, `app`/, 'Claude is told which other projects are open');
  } finally {
    cleanup();
  }
});

test('Claude may say its work is not finished: the branch is marked unfinished and can be continued', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'unfinished'), '');
    const done = ended(jobs, 'feature/save');
    await jobs.start({ branch: 'feature/save', base: 'main', prompt: 'Add a save button' });
    const job = await done;
    assert.equal(job.status, 'failed');
    assert.equal(job.unfinishedReason, 'The save button still crashes and I could not find why.');
    assert.equal(jobs.isUnfinished('feature/save'), true);
    assert.match(runs(dir)[0], /UNFINISHED:/, 'Claude is told how to flag unfinished work');
    assert.equal(unfinishedWork(job).reason, 'flagged');
    assert.match(unfinishedWork(job).long, /save button still crashes/);
    assert.equal(pageCanContinue(job), true);

    // Carrying on: Claude is told why the last attempt ended, and finishes this time.
    fs.rmSync(path.join(dir, 'unfinished'));
    const again = ended(jobs, 'feature/save');
    await jobs.continueOn({ branch: 'feature/save' });
    const next = await again;
    assert.equal(next.status, 'done');
    assert.equal(next.unfinishedReason, undefined);
    assert.equal(next.attempts[0].unfinishedReason, 'The save button still crashes and I could not find why.');
    assert.match(runs(dir)[1], /not finished/);
  } finally {
    cleanup();
  }
});

test('unfinishedReason reads the UNFINISHED line at the end of Claude\'s message', () => {
  assert.equal(unfinishedReason('All done'), null);
  assert.equal(unfinishedReason('Most of it.\n\n- **UNFINISHED:** Tests fail\non Windows.'), 'Tests fail on Windows.');
  assert.equal(skipReason('UNFINISHED: x'), null);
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

test('Claude can stop to ask a question, and carries on in the same conversation and branch once answered', async () => {
  const { dir, repo, repoDir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'ask'), '');
    let done = ended(jobs, 'feature/button');
    const started = await jobs.start({ branch: 'feature/button', base: 'main', prompt: 'Add a button' });
    const first = await done;
    assert.equal(first.status, 'question');
    assert.equal(first.question, 'Should the button be blue or green?\n- blue\n- green');
    assert.equal(jobs.isAsking('feature/button'), true);
    assert.equal(jobs.isUnfinished('feature/button'), true, 'merging it asks first');
    assert.deepEqual(await filesOn(repoDir, 'feature/button'), ['README.md', 'work-1.txt'], 'the work so far is kept');
    assert.match(runs(dir)[0], /You may stop and ask the person a question/, 'Claude is told it may ask');
    await assert.rejects(jobs.continueOn({ branch: 'feature/button' }), /nothing to continue/);
    await assert.rejects(jobs.answer({ branch: 'feature/button', answer: '  ' }), /Write an answer/);

    fs.rmSync(path.join(dir, 'ask'));
    done = ended(jobs, 'feature/button');
    const job = await jobs.answer({ branch: 'feature/button', answer: 'Green, please' });
    assert.equal(job.branch, 'feature/button');
    assert.equal(job.log, first.log, 'the log goes on in the same file');
    assert.equal(job.baseSha, started.baseSha);
    assert.equal(job.originalPrompt, 'Add a button');
    assert.deepEqual(job.questions.map((q) => [q.question, q.answer, q.decided]), [[first.question, 'Green, please', false]]);
    const second = await done;
    assert.equal(second.status, 'done');
    assert.equal(second.question, undefined);
    const run2 = runs(dir)[1];
    assert.match(run2, /--resume s1/);
    assert.match(run2, /stdin: The person answered your question:\n\nGreen, please/);
    assert.deepEqual(await filesOn(repoDir, 'feature/button'), ['README.md', 'work-1.txt', 'work-2.txt']);
    await assert.rejects(jobs.answer({ branch: 'feature/button', answer: 'x' }), /isn't waiting for an answer/);
    assert.equal((await repo.branches()).filter((b) => b.name.startsWith('feature/button')).length, 1);
  } finally {
    cleanup();
  }
});

test('the person can let Claude decide; a fresh start gets the task with the questions and answers', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'ask'), '');
    fs.writeFileSync(path.join(dir, 'session'), 'gone');
    let done = ended(jobs, 'feature/b');
    await jobs.start({ branch: 'feature/b', base: 'main', prompt: 'Add a button' });
    await done;
    fs.rmSync(path.join(dir, 'ask'));
    done = ended(jobs, 'feature/b');
    const job = await jobs.answer({ branch: 'feature/b', decide: true });
    assert.equal(job.questions[0].decided, true);
    const second = await done;
    assert.equal(second.status, 'done');
    assert.equal(second.resumed, false);
    const fresh = runs(dir)[2];
    assert.match(fresh, /stdin: Add a button\n[\s\S]*stopped to ask[\s\S]*Should the button be blue or green\?[\s\S]*Decide for yourself/);
    assert.doesNotMatch(fresh, /You may skip the task/, 'work may be on the branch already, so it is not skipped');
    assert.ok(LET_CLAUDE_DECIDE.startsWith('Decide for yourself'));
  } finally {
    cleanup();
  }
});

test('a conflict fix is not told it may ask', async () => {
  const { dir, repo, jobs, cleanup } = await setup();
  try {
    await repo.run(['branch', 'other', 'main']);
    const done = ended(jobs, 'resolve/y');
    await jobs.start({ branch: 'resolve/y', base: 'main', prompt: 'Fix it', kind: 'resolve', mergeSource: 'other' });
    await done;
    assert.doesNotMatch(runs(dir)[0], /You may stop and ask/);
    assert.match(runs(dir)[0], /do not stop to ask questions/);
  } finally {
    cleanup();
  }
});

test('questionFrom reads the QUESTION line at the end of Claude\'s message', () => {
  assert.equal(questionFrom('All done'), null);
  assert.equal(questionFrom(null), null);
  assert.equal(questionFrom('Did A.\n\nQUESTION: Keep the old page?'), 'Keep the old page?');
  assert.equal(questionFrom('**QUESTION:** Which one?\n1. this\n2. that**'), 'Which one?\n1. this\n2. that');
  assert.equal(questionFrom('QUESTION:'), null);
  assert.equal(questionFrom('Open question: none'), null, 'an ordinary mention is not a question');
});

test('in a project with a .branch-space folder, Claude is told about it and its descriptions are stamped afterwards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobs-cs-'));
  const before = process.env.CLAUDE_BIN;
  // Changes app.py, describes run(), and checks that `branch-space` is on its PATH.
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
echo "args: $*" > "${dir}/args.log"
command -v branch-space > "${dir}/which.log"
printf 'def run():\\n    return 2\\n' > app.py
mkdir -p .branch-space/code
printf 'symbols:\\n  run:\\n    description: Runs the app.\\n' > .branch-space/code/app.py.yaml
git add -A && git -c user.name=T -c user.email=t@example.com commit -q -m "Describe run"
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  process.env.CLAUDE_BIN = fake;
  try {
    const repoDir = await makeRepo(dir);
    fs.writeFileSync(path.join(repoDir, 'app.py'), 'def run():\n    return 1\n');
    fs.mkdirSync(path.join(repoDir, '.branch-space', 'code'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.branch-space', 'system.yaml'), 'summary: An app.\n');
    await git(['add', '-A'], { cwd: repoDir });
    await commit(repoDir, 'describe');
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    const done = ended(jobs, 'feature/run');
    await jobs.start({ branch: 'feature/run', base: 'main', prompt: 'Make run return 2' });
    const job = await done;
    assert.equal(job.status, 'done');
    assert.match(fs.readFileSync(path.join(dir, 'args.log'), 'utf8'), /branch-space map confirm/);
    assert.match(fs.readFileSync(path.join(dir, 'which.log'), 'utf8'), /data\/bin\/branch-space/);
    const log = (await git(['log', '--format=%s', 'feature/run'], { cwd: repoDir })).stdout.split('\n');
    assert.equal(log[0], STAMP_MESSAGE);
    assert.equal(log[1], 'Describe run');
    const yaml = (await git(['show', 'feature/run:.branch-space/code/app.py.yaml'], { cwd: repoDir })).stdout;
    assert.match(yaml, /fingerprint: [0-9a-f]{8}/);
    assert.equal(job.stampedFingerprints, 1);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job keeps the tokens it used, and a task started from Code Space gets its starting point and the map', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    const done = ended(jobs, 'feature/here');
    const focus = { id: 'src/a.js#run', kind: 'function', name: 'run', path: 'src/a.js' };
    await jobs.start({ branch: 'feature/here', base: 'main', prompt: 'Make run faster', focus, digest: 'What the project is: A DIGEST TEXT' });
    const job = await done;
    assert.equal(job.status, 'done');
    assert.deepEqual(job.usage, { input: 10, cacheWrite: 200, cacheRead: 3000, output: 40, turns: 7 });
    assert.equal(job.costUsd, 0.5);
    assert.deepEqual(job.focus, focus);
    const args = runs(dir)[0];
    assert.match(args, /A DIGEST TEXT/);
    assert.match(args, /---- The map ----/);

    // Without the digest, the starting point is still named.
    const done2 = ended(jobs, 'feature/plain');
    await jobs.start({ branch: 'feature/plain', base: 'main', prompt: 'Something', focus });
    await done2;
    assert.match(runs(dir)[1], /This task was started from the function `run` in `src\/a\.js`/);
    assert.doesNotMatch(runs(dir)[1], /---- The map ----/);
  } finally {
    cleanup();
  }
});

/** Wait until Claude's (slow) job on `branch` is half way. */
function working(jobs, branch) {
  return new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.activity === 'Half way') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });
}

test('Claude can be stopped part-way: the work so far is kept, and the task can be continued', async () => {
  const { dir, repoDir, jobs, cleanup } = await setup();
  try {
    assert.throws(() => jobs.stop('feature/dark'), /isn't working/);
    fs.writeFileSync(path.join(dir, 'slow'), '');
    const busy = working(jobs, 'feature/dark');
    let done = ended(jobs, 'feature/dark');
    await jobs.start({ branch: 'feature/dark', base: 'main', prompt: 'Add a dark mode' });
    await busy;
    const t0 = Date.now();
    jobs.stop('feature/dark');
    const stopped = await done;
    assert.ok(Date.now() - t0 < 4000, 'stops at once, without waiting for Claude to finish');
    assert.equal(stopped.status, 'stopped');
    assert.equal(stopped.activity, 'Stopped');
    assert.equal(stopped.stopRequested, undefined);
    assert.match(stopped.summary, /You stopped Claude/);
    assert.equal(jobs.isUnfinished('feature/dark'), true);
    assert.deepEqual(await filesOn(repoDir, 'feature/dark'), ['README.md', 'more-1.txt', 'work-1.txt'], 'committed and uncommitted work is kept');
    assert.ok(!fs.existsSync(stopped.worktree), 'its folder is tidied away');

    fs.rmSync(path.join(dir, 'slow'));
    done = ended(jobs, 'feature/dark');
    const job = await jobs.continueOn({ branch: 'feature/dark' });
    assert.equal(job.attempts[0].status, 'stopped');
    const again = await done;
    assert.equal(again.status, 'done');
    assert.match(runs(dir)[1], /stopped part-way by the person/);
  } finally {
    cleanup();
  }
});

test('usageOf reads the tokens from Claude\'s result', () => {
  assert.equal(usageOf({ type: 'result' }), null);
  assert.deepEqual(usageOf({ usage: { input_tokens: 1, output_tokens: 2 }, num_turns: 3 }), { input: 1, cacheWrite: 0, cacheRead: 0, output: 2, turns: 3 });
});

test("saying a branch doesn't use another project drops it from the job's record, and it stays dropped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-dropdep-'));
  try {
    const data = path.join(dir, 'data');
    const jobs = new Jobs(new Repo(dir), data);
    const deps = [{ path: '/work/lib', name: 'lib', branch: 'main' }, { path: '/work/other', name: 'other', branch: 'dev' }];
    jobs.restore({ branch: 'feature/a', status: 'done', prompt: 'x', deps });
    jobs.restore({ branch: 'feature/busy', status: 'running', prompt: 'x', deps: [deps[0]] });

    assert.equal(jobs.dropDep('feature/a', '/work/lib/'), true);
    assert.deepEqual(jobs.list()['feature/a'].deps.map((d) => d.name), ['other']);
    assert.equal(jobs.dropDep('feature/a', '/work/lib'), false, 'already gone');
    assert.equal(jobs.dropDep('feature/none', '/work/lib'), false);
    assert.throws(() => jobs.dropDep('feature/busy', '/work/lib'), /working on feature\/busy/);
    assert.equal(jobs.dropDep('feature/a', '/work/other'), true);
    assert.equal(jobs.list()['feature/a'].deps, undefined, 'no projects left: no lines');

    assert.equal(new Jobs(new Repo(dir), data).list()['feature/a'].deps, undefined, 'saved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude may show screenshots with its question, and gets the chat about it with the answer', async () => {
  const { dir, jobs, cleanup } = await setup();
  try {
    // A screenshot Claude saved in the branch's evidence storage (the other one it names isn't there).
    fs.mkdirSync(storeDir(path.join(dir, 'data'), 'feature/pics'), { recursive: true });
    fs.writeFileSync(path.join(storeDir(path.join(dir, 'data'), 'feature/pics'), 'a.png'), 'png');
    fs.writeFileSync(path.join(dir, 'askpics'), '');
    let done = ended(jobs, 'feature/pics');
    await jobs.start({ branch: 'feature/pics', base: 'main', prompt: 'Make a logo' });
    const first = await done;
    assert.equal(first.status, 'question');
    assert.equal(first.question, 'Which design do you like?\n\n(Option B)');
    assert.deepEqual(first.questionPictures, [{ name: 'a.png', caption: 'Option A: round' }]);
    assert.ok(first.askedAt);
    const told = runs(dir)[0];
    assert.match(told, /you can actually run the app here and take screenshots/, 'Claude is told it may show screenshots');
    assert.match(told, /If you cannot run the app, ask in text only/);

    fs.rmSync(path.join(dir, 'askpics'));
    done = ended(jobs, 'feature/pics');
    const talk = [{ role: 'user', text: 'What is option B?' }, { role: 'claude', text: 'The square one.' }];
    const job = await jobs.answer({ branch: 'feature/pics', answer: 'A', talk });
    assert.equal(job.questions[0].askedAt, first.askedAt);
    assert.deepEqual(job.questions[0].pictures, first.questionPictures, 'the pictures stay with the earlier question');
    assert.match(job.questions[0].talk, /Person: What is option B\?/);
    await done;
    const run2 = runs(dir)[1];
    assert.match(run2, /talked your question over in the chat[\s\S]*Person: What is option B\?[\s\S]*Claude \(in the chat\): The square one\.[\s\S]*The person answered your question:\n\nA/);
  } finally {
    cleanup();
  }
});

test('questionPictures takes only the pictures Claude really saved out of the question', () => {
  assert.deepEqual(questionPictures('Which?\n![A](a.png)\n![B](sub/b.jpg "title")', ['a.png', 'b.jpg']), {
    text: 'Which?',
    pictures: [{ name: 'a.png', caption: 'A' }, { name: 'b.jpg', caption: 'B' }],
  });
  assert.deepEqual(questionPictures('Which? ![](gone.png)', ['a.png']), { text: 'Which?', pictures: [] });
  assert.deepEqual(questionPictures('Which? ![A](notes.txt)', ['notes.txt']).pictures, [], 'only pictures');
  assert.equal(talkText([]), '');
  assert.equal(talkText([{ role: 'user', text: 'Hm?' }, { role: 'task', text: 'x' }]), 'Person: Hm?');
});

/** Run one job with `script` as the claude CLI (or, with `bin`, that path) in a fresh repo; resolves to the ended job. */
async function oneJob({ script = null, bin = null, beforeStart = async () => {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-jobs-first-'));
  const before = process.env.CLAUDE_BIN;
  let fake = bin;
  if (script) {
    fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh\ncat > /dev/null\n${script}\n`, { mode: 0o755 });
  }
  process.env.CLAUDE_BIN = fake;
  try {
    const repoDir = await makeRepo(dir);
    await beforeStart(repoDir);
    const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
    const done = ended(jobs, 'feature/first');
    await jobs.start({ branch: 'feature/first', base: 'main', prompt: 'Add a hello file' });
    return { job: await done, repoDir, dir };
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
  }
}

test('a task with Claude signed out says where to sign in, not Claude Code\'s "/login"', async () => {
  const { job, dir } = await oneJob({
    script: `echo '{"type":"result","is_error":true,"result":"Not logged in · Please run /login"}'\nexit 1`,
  });
  try {
    assert.equal(job.status, 'signedout');
    assert.equal(job.summary, SIGNED_OUT_TEXT);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task when the claude command is missing says Claude Code is not installed, not an exit code', async () => {
  const { job, dir } = await oneJob({ bin: path.join(os.tmpdir(), 'no-such-claude-here') });
  try {
    assert.equal(job.status, 'failed');
    assert.match(job.summary, /Claude Code is not installed/);
    assert.doesNotMatch(job.summary, /exited with code/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when git does not know who is committing, the work Claude left uncommitted is still saved on the branch', async () => {
  // No identity anywhere: no global or system settings, none in the repo, and git told not to make one up.
  const names = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const n of names) delete process.env[n];
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  let result;
  try {
    result = await oneJob({
      script: `echo hello > hello.txt\necho '{"type":"result","result":"Added hello.txt"}'`,
      beforeStart: async (repoDir) => {
        await git(['config', '--unset', 'user.name'], { cwd: repoDir });
        await git(['config', '--unset', 'user.email'], { cwd: repoDir });
        await git(['config', 'user.useConfigOnly', 'true'], { cwd: repoDir });
      },
    });
    const { repoDir } = result;
    assert.ok((await filesOn(repoDir, 'feature/first')).includes('hello.txt'), 'the file is on the branch');
    const author = (await git(['log', '-1', '--format=%an <%ae>', 'feature/first'], { cwd: repoDir })).stdout.trim();
    assert.equal(author, `${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>`);
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
    if (result) fs.rmSync(result.dir, { recursive: true, force: true });
  }
});
