// Run with: npm test
// The branch's chat sees the Claude job on the branch: how it stands, whether it already gave its final result while
// its process stays open, a pending wakeup or background command, a compact end of its log, and the log's path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatStandingSections, chatSystemPrompt, duringBuildStandingSections, duringBuildSystemPrompt, JOB_LOG_RULE } from './chat.js';
import { Jobs } from './jobs.js';
import { readJobLog, jobLogNote, toolLine, TAIL_LINES } from './jobLogNote.js';

const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const WAKE_AT = T0 + 60 * 60_000; // what Claude Code answered: 11:00

/** A log like the one that prompted this: the work is done, a result came, and a ScheduleWakeup is still pending. */
function stuckLog(file, { fired = false, extra = [] } = {}) {
  const events = [
    { type: 'system', subtype: 'init', session_id: 's', timestamp: at(0) },
    { type: 'assistant', timestamp: at(1), message: { content: [{ type: 'text', text: 'Starting   the work.' }] } },
    { type: 'assistant', timestamp: at(2), message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test 2>&1 | tee log', description: 'Run the tests' } }] } },
    { type: 'system', subtype: 'task_started', task_id: 'bg1', description: 'Phone tour', is_backgrounded: true, timestamp: at(3) },
    { type: 'system', subtype: 'task_updated', task_id: 'bg1', patch: { status: 'completed' }, timestamp: at(10) },
    { type: 'assistant', timestamp: at(11), message: { content: [{ type: 'tool_use', id: 'w1', name: 'ScheduleWakeup', input: { delaySeconds: 2400, reason: 'Check the tour later', prompt: 'look' } }] } },
    { type: 'user', timestamp: at(11), message: { content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'Next wakeup scheduled' }] }, tool_use_result: { scheduledFor: WAKE_AT } },
    { type: 'assistant', timestamp: at(12), message: { content: [{ type: 'text', text: 'All done and committed.' }] } },
    { type: 'result', subtype: 'success', result: 'Done', timestamp: at(12) },
    ...(fired ? [{ type: 'command_lifecycle', state: 'started', wakeup_source: 'loop_wakeup', scheduled_for: WAKE_AT, timestamp: at(60) }] : []),
    ...extra,
  ];
  fs.writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
}

test("a job's log: final result, the pending wakeup and its time, background commands and a compact tail", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-joblog-'));
  try {
    const log = path.join(dir, 'feature_x-1.jsonl');
    stuckLog(log);
    const d = readJobLog(log);
    assert.equal(d.results, 1);
    assert.equal(d.afterResult, false);
    assert.equal(d.wakeup.scheduledFor, WAKE_AT);
    assert.equal(d.wakeup.estimated, false);
    assert.deepEqual(d.background, [], 'the background command ended (task_updated)');
    assert.equal(d.firstAt, T0);
    assert.deepEqual(d.tail, ['Said: Starting the work.', 'Bash: Run the tests', 'ScheduleWakeup: in 2400s (Check the tour later)', 'Said: All done and committed.', '[Turn ended: result success]']);

    // The process is still open: the note says the result came and names the pending wakeup with its time.
    const note = jobLogNote({ status: 'running', startedAt: T0, log, alive: true }, { now: T0 + 20 * 60_000 });
    assert.match(note, /Claude's job on this branch: running\./);
    assert.match(note, /already emitted its final result \(success\) but its process is still alive/);
    assert.match(note, /Pending wakeup: ScheduleWakeup set for 2026-12-19T11:00:00\.000Z \(in 40 min\), reason: "Check the tour later"/);
    assert.match(note, /keeps the process open until it fires/);
    assert.match(note, /Started: 2026-12-19T10:00:00\.000Z \(20 min ago\)/);
    assert.match(note, /Last event in its log: 2026-12-19T10:12:00\.000Z/);
    assert.match(note, /- Bash: Run the tests/);
    assert.ok(note.includes(`stream log (JSONL`) && note.includes(log), 'the full log path');
    assert.doesNotMatch(note, /npm test 2>&1/, 'a tool line keeps its description only');

    // Once it fired, it isn't pending any more, and Claude is working again.
    stuckLog(log, { fired: true });
    const fired = readJobLog(log);
    assert.equal(fired.wakeup, null);
    assert.equal(fired.afterResult, true);
    assert.match(jobLogNote({ status: 'running', log, alive: true }, { digest: fired }), /woken again since: it is working again/);

    // Cancelled with ScheduleWakeup { stop: true }; a background command still running is listed.
    stuckLog(log, {
      extra: [
        { type: 'assistant', timestamp: at(13), message: { content: [{ type: 'tool_use', id: 'w2', name: 'ScheduleWakeup', input: { stop: true } }] } },
        { type: 'system', subtype: 'task_started', task_id: 'bg2', description: 'Long training run', is_backgrounded: true, timestamp: at(14) },
      ],
    });
    const cancelled = readJobLog(log);
    assert.equal(cancelled.wakeup, null);
    assert.deepEqual(cancelled.background, [{ id: 'bg2', description: 'Long training run' }]);
    assert.match(jobLogNote({ status: 'running', log, alive: true }, { digest: cancelled }), /Background commands still running per its log: bg2 \(Long training run\)/);

    // A finished job: no process to keep open.
    stuckLog(log);
    const done = jobLogNote({ status: 'done', startedAt: T0, endedAt: T0 + 90 * 60_000, log, alive: false }, { now: T0 + 100 * 60_000 });
    assert.match(done, /Claude's job on this branch: finished\./);
    assert.match(done, /its process has ended, so this will not happen/);

    // No job, a missing log.
    assert.equal(jobLogNote(null), '');
    assert.equal(readJobLog(path.join(dir, 'missing.jsonl')), null);
    assert.match(jobLogNote({ status: 'failed', log: path.join(dir, 'missing.jsonl') }), /log is gone/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the compact tail keeps the last lines, each trimmed, never the raw events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-joblog-'));
  try {
    const log = path.join(dir, 'big.jsonl');
    const lines = [];
    for (let i = 0; i < 200; i++) lines.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `f${i}.js` } }] } }));
    lines.push(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x'.repeat(100_000) }] } }));
    lines.push(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(5000) }] } }));
    fs.writeFileSync(log, lines.join('\n'));
    const d = readJobLog(log);
    assert.equal(d.tail.length, TAIL_LINES);
    assert.equal(d.tail.at(-2), 'Read: f199.js');
    assert.ok(d.tail.at(-1).length <= 310);
    const note = jobLogNote({ status: 'done', log, alive: false }, { digest: d });
    assert.ok(note.length < 6000, `small: ${note.length}`);
    assert.doesNotMatch(note, /xxxxxxxxxx/);
    assert.equal(toolLine({ name: 'Bash', input: { command: 'echo hi' } }), 'Bash: echo hi');
    // Only the end of a huge log is read.
    assert.equal(readJobLog(log, { maxBytes: 200_000 }).tail.at(-2), 'Read: f199.js');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the system prompt says to look at the job state first, only when there is a job', () => {
  const told = (o) => chatStandingSections({ branch: 'feature/x', ...o }).map((s) => s.text).join('');
  assert.ok(told({ jobLog: true }).includes(JOB_LOG_RULE), 'with the message, only when there is a job');
  assert.ok(!told({}).includes(JOB_LOG_RULE));
  assert.ok(!chatSystemPrompt({ branch: 'feature/x', defaultBranch: 'main', jobLog: true }).includes(JOB_LOG_RULE));
  assert.ok(!duringBuildSystemPrompt({ branch: 'feature/x', folder: '/w', jobLog: true }).includes(JOB_LOG_RULE));
  const side = (o) => duringBuildStandingSections(o).map((s) => s.text).join('');
  assert.ok(side({ jobLog: true }).includes(JOB_LOG_RULE), 'the side chat too: with the message, only when there is a job');
  assert.ok(!side({}).includes(JOB_LOG_RULE));
  assert.match(JOB_LOG_RULE, /stuck/);
});

/** A stand-in for the claude CLI: records each run (args, stdin) in runs.log and replies "reply N". */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"c'$n'"}'
printf '%s\\n' '{"type":"result","result":"reply '$n'","session_id":"c'$n'"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

const lastRun = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean).at(-1);

async function project(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  await git(['branch', 'feature/x'], { cwd: repoDir });
  const repo = new Repo(repoDir);
  const dataDir = path.join(dir, 'data');
  const jobs = new Jobs(repo, dataDir);
  const log = path.join(dataDir, 'logs', 'feature_x-1.jsonl');
  stuckLog(log);
  return { repo, dataDir, jobs, log };
}

test("the branch's chat is told the job's state, its pending wakeup and log, and may read the log; not on main", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-joblog-'));
  try {
    const { repo, dataDir, jobs, log } = await project(dir);
    let job = { status: 'done', startedAt: T0, endedAt: T0 + 13 * 60_000, log, alive: true };
    const chats = new Chats(repo, dataDir, { bin: fakeClaude(dir), buildSession: () => null, folderFor: (b) => jobs.worktreeFor(b), buildJob: (b) => (b === 'feature/x' ? job : null) });

    await chats.send('Why is it still open?', 'feature/x', { defaultBranch: 'main' });
    await settle(chats, 'feature/x');
    let run = lastRun(dir);
    const said = run.split('stdin:')[1];
    assert.match(said, /About the Claude job that builds this branch/);
    assert.match(said, /finished \(but its process is still running\)/);
    assert.match(said, /already emitted its final result/);
    assert.match(said, /Pending wakeup: ScheduleWakeup set for 2026-12-19T11:00:00\.000Z/);
    assert.ok(said.includes(log), 'the log path');
    assert.ok(run.includes(`--add-dir ${path.dirname(log)}`), 'Claude may read the log folder');
    assert.ok(said.includes(JOB_LOG_RULE.slice(0, 60)), 'the message says to look there first');
    assert.ok(!run.split('stdin:')[0].includes(JOB_LOG_RULE.slice(0, 60)), 'not the system prompt, which stays the same');

    // A chat on main: nothing about a job (it may still read the project's logs folder, see chatJobLogs.test.js).
    await chats.send('Hi', 'main', { defaultBranch: 'main' });
    await settle(chats, 'main');
    run = lastRun(dir);
    assert.doesNotMatch(run, /About the Claude job/);
    assert.ok(!run.includes(log), 'no log named');

    // A branch without a job: nothing either.
    job = null;
    await chats.send('And now?', 'feature/x', { defaultBranch: 'main' });
    await settle(chats, 'feature/x');
    run = lastRun(dir);
    assert.doesNotMatch(run.split('stdin:')[1], /About the Claude job/);
    assert.ok(!run.includes(JOB_LOG_RULE.slice(0, 60)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('while the job still runs, the side chat is told it is done but kept open by its pending wakeup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-joblog-'));
  try {
    const { repo, dataDir, jobs, log } = await project(dir);
    const job = { status: 'running', startedAt: T0, endedAt: null, log, alive: true };
    const chats = new Chats(repo, dataDir, {
      bin: fakeClaude(dir),
      buildSession: () => null,
      folderFor: (b) => jobs.worktreeFor(b),
      building: () => ({ folder: dir, task: 'Build it', activity: null, steps: [], commits: '', changed: '' }),
      buildJob: () => job,
    });
    await chats.send('What is it doing?', 'feature/x', { defaultBranch: 'main' });
    await settle(chats, 'feature/x');
    const run = lastRun(dir);
    assert.match(run, /NOT finished yet/, 'the side chat answered');
    const said = run.split('stdin:')[1];
    assert.match(said, /Claude's job on this branch: running\./);
    assert.match(said, /already emitted its final result \(success\) but its process is still alive/);
    assert.match(said, /Pending wakeup: ScheduleWakeup set for 2026-12-19T11:00:00\.000Z/);
    assert.ok(run.includes(`--add-dir ${path.dirname(log)}`));
    assert.ok(said.includes(JOB_LOG_RULE.slice(0, 60)), 'how to look into the job, with the message');
    assert.ok(!run.split('stdin:')[0].includes(JOB_LOG_RULE.slice(0, 60)), 'not in the system prompt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
