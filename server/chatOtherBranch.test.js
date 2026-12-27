// Run with: npm test
// A chat can run a command on another branch's code than its own (issue #23): Claude names the branch on the run
// block (```run branch="feature/tool"```), the person approves it as usual, the card says which branch it runs on, it
// runs in that branch's folder, and its output comes back to the chat it was asked in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { OTHER_BRANCH_WHY, branchAsked, busyBuildingWords, jobBlock, otherBranchesNote, queueAsked, runBlock, runHowTo, runReport, takeRuns } from './chatRuns.js';
import { runOnLine, runWhere } from '../web/src/chatRun.js';

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

/**
 * A project on main (its folder on main, with results.txt), and a branch feature/tool that adds tool.sh, which reads
 * the results: the tool only exists on that branch.
 */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-otherbranch-'));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  fs.writeFileSync(path.join(repoDir, 'where.sh'), 'echo "main line"\n');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  await git(['checkout', '-q', '-b', 'feature/tool'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'tool.sh'), 'echo "tool on feature"; pwd\n');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'add the tool');
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return { dir, repoDir, fake };
}

const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);
const runsOf = (view) => view.messages.filter((m) => m.role === 'run');
const lastRun = (view) => runsOf(view).at(-1);

function until(chats, branch, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const done = (fn, value) => {
      clearTimeout(timer);
      chats.off('chat', listen);
      fn(value);
    };
    const listen = (b) => {
      if (b === branch && check(chats.viewOf(branch))) done(resolve, chats.viewOf(branch));
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify(chats.viewOf(branch)).slice(0, 1500)}`)), ms);
    chats.on('chat', listen);
    listen(branch);
  });
}

test('a run block can name the branch its command runs on; other words are never taken for one', () => {
  assert.equal(branchAsked('branch="feature/tool"'), 'feature/tool');
  assert.equal(branchAsked("queue branch='feature/tool' name=\"plots\""), 'feature/tool');
  assert.equal(branchAsked('branch=feature/tool'), 'feature/tool');
  assert.equal(branchAsked(''), null);
  assert.equal(branchAsked('name="branch=x"'), null, 'inside a name it is not a branch');
  assert.equal(branchAsked('branch="two words"'), null);
  assert.equal(branchAsked('branch="../etc"'), null);
  assert.equal(branchAsked('branch="-rf"'), null);
  assert.equal(branchAsked('branch="a..b"'), null);
  assert.deepEqual(runBlock({ info: 'queue branch="feature/tool"', body: 'bash tool.sh\n' }), { command: 'bash tool.sh', name: null, type: null, branch: 'feature/tool' });
  assert.deepEqual(jobBlock({ info: 'name="t" branch="feature/tool"', body: 'bash tool.sh\n' }), { command: 'bash tool.sh', name: 't', type: null, branch: 'feature/tool', job: true });
  assert.equal(runBlock({ info: '', body: 'bash tool.sh' }).branch, undefined, 'no branch named: the chat\'s own');
  assert.equal(queueAsked('branch="queue"'), false, 'a branch called queue doesn\'t put it in the queue');
  const { runs } = takeRuns('Using the new tool on these results.\n\n```run branch="feature/tool"\nbash tool.sh\n```');
  assert.equal(runs[0].branch, 'feature/tool');
});

test('Claude is told how to run a command on another branch, and which branches there are', () => {
  const how = runHowTo();
  assert.match(how, /```run branch="feature\/new-plots"```/);
  assert.match(how, /its output comes back to this chat/);
  assert.match(how, /asked about every time/);
  assert.equal(otherBranchesNote(['main'], 'main'), '', 'no other branches: nothing to say');
  const note = otherBranchesNote(['feature/tool', 'main', 'fix/x'], 'main');
  assert.match(note, /`feature\/tool`, `fix\/x`/);
  assert.doesNotMatch(note, /`main`/, 'the chat\'s own branch is left out');
  assert.match(otherBranchesNote(['a', 'b', 'c', 'd'], 'z', 2), /`a`, `b` and 2 more/);
  assert.match(runReport([{ command: 'bash tool.sh', status: 'skipped', branch: 'main', runOn: 'feature/tool' }]), /chose not to run `bash tool.sh` on branch `feature\/tool`/);
  assert.match(runReport([{ command: 'bash tool.sh', status: 'failed', exitCode: null, error: 'no such branch', branch: 'main', runOn: 'gone' }]), /`bash tool.sh` on branch `gone` could not be started/);
  assert.match(runReport([{ command: 'bash tool.sh', status: 'done', exitCode: 0, output: 'ok', branch: 'main', runOn: 'feature/tool' }]), /Ran `bash tool.sh` on branch `feature\/tool` \(not this chat's branch\)/);
});

test('the card says which branch the command runs on, in plain words, before and after', () => {
  const m = { status: 'asking', runOn: 'feature/tool' };
  // One line, "Runs on [branch]", saying the output comes back here only when it isn't the chat's branch.
  assert.deepEqual(runOnLine(m, 'main'), { lead: 'Runs on', on: 'feature/tool', back: 'output comes back to this chat', why: '', folder: false });
  assert.deepEqual(runOnLine({ status: 'asking' }, 'main'), { lead: 'Runs on', on: 'main', back: '', why: '', folder: false }, 'the chat\'s own branch: said once, nothing to add');
  assert.deepEqual(runOnLine({ status: 'asking', runOn: 'main' }, 'main'), { lead: 'Runs on', on: 'main', back: '', why: '', folder: false });
  assert.deepEqual(runOnLine({ ...m, status: 'queued' }, 'main'), { lead: 'Runs on', on: 'feature/tool', back: 'output comes back to this chat', why: '', folder: false });
  assert.deepEqual(runOnLine({ ...m, status: 'running' }, 'main'), { lead: 'Running on', on: 'feature/tool', back: 'output comes back to this chat', why: '', folder: false });
  // Afterwards it still says plainly where it ran, or was meant to.
  assert.deepEqual(runOnLine({ ...m, status: 'done' }, 'main'), { lead: 'Ran on', on: 'feature/tool', back: '', why: '', folder: false });
  assert.deepEqual(runOnLine({ ...m, status: 'skipped' }, 'main'), { lead: 'Meant to run on', on: 'feature/tool', back: '', why: '', folder: false });
  assert.equal(runOnLine({ status: 'done' }, 'main'), null, 'one that ran on the chat\'s own branch needs no line');
  assert.equal(runWhere(m, 'main', 'main'), "Runs in feature/tool's own copy.");
  assert.equal(runWhere({ ...m, runOn: 'main' }, 'feature/tool', 'main'), 'Runs in your project folder.', 'the main line runs in the project folder');
  assert.equal(busyBuildingWords('main', 'feature/tool'), 'Claude is working on feature/tool right now, the branch this command runs on. It can run there once Claude has finished.');
  assert.match(busyBuildingWords('main'), /^Claude is working on this branch right now/);
});

test('from the main line\'s chat, a command on a feature branch runs on that branch\'s code and reports back to the chat', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'The new tool is on feature/tool.\n\n```run branch="feature/tool"\nbash tool.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    // (Even "Always allow" for that command doesn't let one on another branch run without asking.)
    chats.allowed.add('bash tool.sh');
    await chats.send('use the new tool on these results', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.match(runsLog(dir)[0], /other branches, which a command can run on .*`feature\/tool`/, 'Claude is told the other branches');
    let run = lastRun(view);
    assert.equal(run.status, 'asking', 'it waits for the person');
    assert.equal(run.runOn, 'feature/tool');
    assert.equal(run.branch, 'main', 'it stays in the main line\'s chat');
    assert.equal(run.canAlways, false);
    assert.equal(run.why, OTHER_BRANCH_WHY);
    assert.equal(run.where, 'copy', 'the feature branch is not open in the project folder: it runs in its own copy');
    assert.equal(run.mismatch, null);
    assert.equal(chats.chats.has('feature/tool'), false, 'no empty chat is made for the other branch');

    await chats.approveRun('main', run.id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done' || lastRun(v).status === 'failed');
    run = lastRun(view);
    assert.equal(run.status, 'done', run.output);
    assert.match(run.output, /^tool on feature\n/, 'it ran the tool that only the feature branch has');
    const ranIn = run.output.trim().split('\n').at(-1);
    assert.equal(path.resolve(ranIn), path.resolve(chats.ownRunFolder('feature/tool')), 'in the feature branch\'s own copy');
    assert.equal(run.folder, chats.ownRunFolder('feature/tool'));
    const job = chats.jobs.get(run.jobId);
    assert.equal(job.branch, 'feature/tool', 'the job ran on the feature branch');
    assert.equal(job.chat.branch, 'main', 'and belongs to the main line\'s chat');
    assert.equal((await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoDir })).stdout.trim(), 'main', 'the project folder stayed on main');

    // Claude hears how it went in the same chat, with which branch it ran on.
    await chats.send('how did it go?', 'main');
    await until(chats, 'main', (v) => v.status === 'idle');
    const told = runsLog(dir).at(-1);
    assert.match(told, /bash tool.sh/);
    assert.match(told, /on branch `feature\/tool`/);
    assert.match(told, /tool on feature/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command on the chat\'s own branch still runs where it did, and may still run without asking', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash where.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    chats.allowed.add('bash where.sh');
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => lastRun(v)?.status === 'done');
    assert.equal(lastRun(view).auto, true);
    assert.equal(lastRun(view).runOn, undefined);
    assert.equal(lastRun(view).output, 'main line\n');
    assert.equal(chats.jobs.get(lastRun(view).jobId).branch, 'main');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('from a feature branch\'s chat, a command on the main line runs in the project folder', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run branch="main"\nbash where.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('run it on the main line', 'feature/tool', { defaultBranch: 'main' });
    let view = await until(chats, 'feature/tool', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).runOn, 'main');
    assert.equal(lastRun(view).where, 'project');
    await chats.approveRun('feature/tool', lastRun(view).id);
    view = await until(chats, 'feature/tool', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'main line\n');
    assert.equal(path.resolve(lastRun(view).folder), path.resolve(repoDir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a branch that doesn\'t exist: the card says so and nothing runs', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run branch="feature/nope"\nbash tool.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('use the tool', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).status, 'failed');
    assert.match(lastRun(view).error, /there is no branch called 'feature\/nope'/);
    assert.equal(lastRun(view).jobId, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a command on another branch can go in the queue: it runs there when its turn comes, and its card in the chat shows it', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run queue branch="feature/tool"\nbash tool.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('queue the tool', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).status, 'asking', 'even marked for the queue, it waits for the person');
    await chats.approveRun('main', lastRun(view).id, { queue: true });
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done' || lastRun(v).status === 'failed');
    assert.equal(lastRun(view).status, 'done', lastRun(view).output);
    assert.match(lastRun(view).output, /^tool on feature\n/);
    assert.equal(chats.jobs.get(lastRun(view).jobId).branch, 'feature/tool');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while Claude builds the branch a command would run on, approving it is refused in plain words', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run branch="feature/tool"\nbash tool.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('use the tool', 'main', { defaultBranch: 'main' });
    const view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    chats.building = async (b) => (b === 'feature/tool' ? { folder: '/somewhere' } : null);
    await assert.rejects(chats.approveRun('main', lastRun(view).id), /Claude is working on feature\/tool right now, the branch this command runs on/);
    assert.equal(lastRun(chats.viewOf('main')).status, 'asking');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the person can pick another branch for a waiting command, and back to the chat\'s own', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    // Claude picks the wrong branch (the main line) for a tool that only the feature branch has.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run\nbash tool.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('use the tool', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    const id = lastRun(view).id;
    assert.equal(lastRun(view).runOn, undefined);

    view = await chats.editRun('main', id, 'bash tool.sh', 'feature/tool');
    let run = lastRun(view);
    assert.equal(run.runOn, 'feature/tool');
    assert.equal(run.command, 'bash tool.sh', 'the command is as it was');
    assert.equal(run.suggested, undefined);
    assert.equal(run.canAlways, false, 'on another branch it is asked about every time');
    assert.equal(run.why, OTHER_BRANCH_WHY);
    assert.equal(run.where, 'copy');
    assert.equal(run.status, 'asking', 'it still waits for the person');

    await assert.rejects(() => chats.editRun('main', id, 'bash tool.sh', 'feature/nope'), /no branch called 'feature\/nope'/);
    assert.equal(lastRun(chats.viewOf('main')).runOn, 'feature/tool', 'a refused pick changes nothing');

    await chats.approveRun('main', id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done' || lastRun(v).status === 'failed');
    assert.match(lastRun(view).output, /^tool on feature\n/);
    assert.equal(chats.jobs.get(lastRun(view).jobId).branch, 'feature/tool');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('picking the chat\'s own branch again clears the other branch', async () => {
  const { dir, repoDir, fake } = await setup();
  try {
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), '```run branch="feature/tool"\nbash where.sh\n```');
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    await chats.send('run it', 'main', { defaultBranch: 'main' });
    let view = await until(chats, 'main', (v) => v.status === 'idle' && lastRun(v) && !lastRun(v).checking);
    assert.equal(lastRun(view).runOn, 'feature/tool');
    view = await chats.editRun('main', lastRun(view).id, 'bash where.sh', 'main');
    assert.equal(lastRun(view).runOn, undefined);
    assert.equal(lastRun(view).where, 'project');
    assert.equal(lastRun(view).canAlways, true);
    await chats.approveRun('main', lastRun(view).id);
    view = await until(chats, 'main', (v) => lastRun(v).status === 'done');
    assert.equal(lastRun(view).output, 'main line\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
