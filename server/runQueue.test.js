// Run with: npm test
// The project's queue for jobs, heavy or long runs (see server/runQueue.js): how Claude asks for it (a ```job block; a
// ```run block is a command that always runs straight away), the order queued jobs run in, whose turn it is (one at a time; commands run straight away don't count), a command's
// place in the line, what Claude is told, and the jobs that wait in it (ChatJobs.enqueue, begin, unqueue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { queueAsked, runHowTo, takeRuns } from './chatRuns.js';
import { isQueued, ordinal, queueNext, queueNote, queueOrder, queuePlace, queueRunning } from './runQueue.js';
import { ChatJobs, jobState, jobsNote } from './chatJobs.js';
import { consoleNote } from './consoleTabs.js';
import { queueWords, queuePlace as pagePlace, ordinal as pageOrdinal } from '../web/src/runQueue.js';

const posix = process.platform !== 'win32';

test('a job block goes in the queue; a run block is a command that runs straight away, whatever older words it has', () => {
  const { runs, text } = takeRuns([
    'Training both, one after the other.',
    '```job\npython train.py --size small\n```',
    '```job name="big run" type="container"\npython train.py --size big\n```',
    '```run queue\npython plot.py\n```',
    '```run name="queue test"\npython check.py\n```',
    '```run\npython quick.py\n```',
  ].join('\n\n'));
  assert.equal(text.trim(), 'Training both, one after the other.');
  assert.deepEqual(runs.map((r) => !!r.job), [true, true, false, false, false]);
  assert.deepEqual(runs.map((r) => r.queue), [undefined, undefined, undefined, undefined, undefined], 'a block never says "queue" itself any more');
  assert.deepEqual(runs[1], { command: 'python train.py --size big', name: 'big run', type: 'container', job: true });
  assert.equal(runs[3].name, 'queue test', 'a name holding the word is only a name');
  // (How the word was read in older blocks, still used to read saved chats.)
  assert.equal(queueAsked('QUEUE'), true);
  assert.equal(queueAsked('queued name=x'), true);
  assert.equal(queueAsked('console="queue"'), false);
  assert.equal(queueAsked("name='my queue'"), false);
  assert.equal(queueAsked('name=queue'), false);
  assert.equal(queueAsked('queues'), false);
  assert.equal(queueAsked(''), false);
  assert.equal(queueAsked(null), false);
});

test('Claude is told to use a run block for quick commands and a job block for heavy or long ones, which wait in the queue', () => {
  const how = runHowTo();
  assert.match(how, /A ```run block is a COMMAND, for quick, simple things/);
  assert.match(how, /runs straight away and stays on its card in the chat/);
  assert.match(how, /A ```job block .* is a JOB, for long or heavy runs/);
  assert.match(how, /```job name="train-1"\n/);
  assert.match(how, /goes to the project's one shared Console .* and into the project's queue: queued jobs run one at a time/);
  assert.match(how, /The person may still start it at once instead/);
  assert.match(how, /Use a run block for quick commands and a job block for heavy or long ones/);
  assert.match(how, /suggest it as\s+a job and say why/);
  assert.match(how, /Anything can be either: when the person asks for a command, or for a job, use\s+the kind they asked for/);
  assert.match(how, /"Keep as a job" on its card/);
  assert.doesNotMatch(how, /```run queue|```run console/);
});

const job = (id, over = {}) => ({ id, command: `cmd ${id}`, branch: 'main', status: 'queued', queue: true, queuedAt: 0, ...over });

test('queued commands run in the order they were added, one at a time', () => {
  const jobs = [job('c', { queuedAt: 30 }), job('a', { queuedAt: 10 }), job('b', { queuedAt: 20 })];
  assert.deepEqual(queueOrder(jobs).map((j) => j.id), ['a', 'b', 'c']);
  assert.equal(queueNext(jobs).id, 'a', 'the first added starts first');
  assert.deepEqual([queuePlace(jobs, 'a'), queuePlace(jobs, 'b'), queuePlace(jobs, 'c'), queuePlace(jobs, 'x')], [1, 2, 3, null]);
  // While one from the queue runs, nothing else starts…
  const running = [{ ...jobs[1], status: 'running', startedAt: 100 }, jobs[0], jobs[2]];
  assert.equal(queueRunning(running[0]), true);
  assert.equal(queueNext(running), null);
  assert.deepEqual(queueOrder(running).map((j) => j.id), ['b', 'c'], 'the running one has left the line');
  assert.equal(queuePlace(running, 'b'), 1);
  // …nor while one is being started.
  assert.equal(queueNext(jobs, new Set(['a'])), null);
  // When it ended, however it ended, the next one's turn comes.
  for (const status of ['done', 'failed', 'stopped']) {
    assert.equal(queueNext([{ ...running[0], status }, jobs[0], jobs[2]]).id, 'b', `after one that ${status}`);
  }
  // Commands run straight away ("Run now") are not part of the queue and hold nothing up.
  const runNow = { id: 'n', command: 'heavy', status: 'running', startedAt: 5 };
  assert.equal(queueRunning(runNow), false);
  assert.equal(queueNext([runNow, ...jobs]).id, 'a');
  // One the person started with "Start now" left the line: it holds nothing up, even while it is being started.
  const skipped = { ...job('s', { queuedAt: 1 }), queue: false };
  assert.equal(queueNext([skipped, ...jobs], new Set(['s'])).id, 'a');
  assert.equal(queueNext([{ ...skipped, status: 'running' }, ...jobs]).id, 'a');
  // Nothing waiting: nothing to start.
  assert.equal(queueNext([]), null);
  assert.equal(isQueued({ status: 'running' }), false);
  // Same time: in a steady order all the same.
  assert.deepEqual(queueOrder([job('y'), job('x')]).map((j) => j.id), ['x', 'y']);
});

test('places in the line in words', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  assert.equal(pageOrdinal(2), '2nd');
  // The page works the place out the same way, and says it plainly on the card.
  const jobs = [job('a', { queuedAt: 10 }), job('b', { queuedAt: 20 }), { id: 'r', status: 'running', queue: true, command: 'x' }];
  assert.equal(pagePlace(jobs, 'b'), 2);
  assert.equal(queueWords(jobs, 'a'), 'Waiting: next in line. It starts by itself when the queued job running now ends.');
  assert.equal(queueWords(jobs, 'b'), 'Waiting: 2nd in line. It starts by itself when the queued jobs before it have ended.');
  assert.equal(queueWords([job('a')], 'a'), 'Waiting: next in line. It is about to start.');
  assert.equal(queueWords([], 'a'), '');
});

test('Claude is told what runs from the queue and what waits, in order', () => {
  const now = new Date(2026, 11, 10, 14, 30).getTime();
  assert.equal(queueNote([]), '');
  assert.equal(queueNote([{ id: 'n', status: 'running', command: 'not queued' }]), '', 'commands run straight away are not the queue');
  const jobs = [
    { id: 'r', command: 'python train.py --size small', status: 'running', queue: true, startedAt: now - 5 * 60_000, chat: { branch: 'main' } },
    job('w2', { command: 'python train.py --size big', queuedAt: now - 60_000, tab: 't-1', source: 'person' }),
    job('w1', { command: 'python eval.py', queuedAt: now - 120_000, chat: { branch: 'feature/x' } }),
  ];
  const note = queueNote(jobs, { now, tabN: (t) => (t === 't-1' ? 4 : null) });
  assert.match(note, /The project's queue/);
  assert.match(note, /Running now: `python train\.py --size small` \(for 5 min, from the chat about `main`\)/);
  assert.match(note, /Waiting, 2 in line:\n {2}1\. `python eval\.py` \(from the chat about `feature\/x`, added at 14:28\)\n {2}2\. `python train\.py --size big` \(from Job 4 in the Console/);
  const idle = queueNote([jobs[2]], { now });
  assert.match(idle, /Nothing from it runs right now/);
  assert.match(queueNote([jobs[0]], { now }), /Nothing else waits in it/);
  // A queued job in the chat's own list and in the Console says it waits, with its place.
  assert.equal(jobState({ status: 'queued', place: 2 }), 'WAITING IN THE QUEUE (2nd in line), not started yet');
  assert.equal(jobState({ status: 'stopped', queuedAt: 1, note: 'taken out of the queue' }), 'was taken out of the queue before it started (taken out of the queue)');
  const told = jobsNote([{ ...jobs[2], place: 1 }], now);
  assert.match(told, /Command 1: `python eval\.py`, added to the queue 14:28: WAITING IN THE QUEUE \(1st in line\)/);
  assert.doesNotMatch(told, /It printed nothing/);
  const tabs = consoleNote([{ id: 't-1', n: 4, closed: false, runs: [{ ...jobs[1], place: 2, text: '' }] }], now);
  assert.match(tabs, /Run 1 \(the latest\), on branch `main`, added to the queue 14:29 \(the person ran it themselves\): WAITING IN THE QUEUE \(2nd in line\)/);
  assert.match(tabs, /waits in the queue and hasn't started yet/);
});

test('a queued job waits without running, starts when told, and can be taken out of the queue; waiting ones survive a restart', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-queue-'));
  try {
    const data = path.join(dir, 'data');
    const jobs = new ChatJobs(data, { pty: false });
    const events = [];
    jobs.on('queued', (j) => events.push(['queued', j.id]));
    jobs.on('started', (j) => events.push(['started', j.id]));
    jobs.on('ended', (j) => events.push(['ended', j.id, j.status]));
    const a = jobs.enqueue({ command: 'echo first', branch: 'main', chat: { id: 'c1', branch: 'main' }, runId: 'r1' });
    const b = jobs.enqueue({ command: 'echo second', branch: 'main', tab: 't-9', source: 'person' });
    assert.equal(a.status, 'queued');
    assert.equal(a.queue, true);
    assert.ok(a.queuedAt);
    assert.equal(a.startedAt, null);
    assert.equal(a.folder, null, 'where it runs is only found when it starts');
    assert.deepEqual(jobs.queued().map((j) => j.id), [a.id, b.id]);
    assert.equal(jobs.runningCount, 0, 'waiting is not running');
    assert.equal(jobs.chatBusy('c1'), 1, 'the chat counts it as something still to do');
    // Claude hearing of the jobs doesn't mark a waiting one as told: it is told again when it has run.
    jobs.markTold([a.id]);
    assert.equal(jobs.get(a.id).told, false);
    // Begin: it runs where it is told, as any job.
    jobs.begin(a.id, { folder: dir, sha: 'abc1234', where: 'project' });
    assert.equal(jobs.get(a.id).status, 'running');
    assert.throws(() => jobs.begin(a.id, { folder: dir }), /isn't waiting in the queue/);
    await new Promise((resolve) => {
      const look = () => jobs.get(a.id).status !== 'running' && resolve();
      jobs.on('job', look);
      look();
    });
    const ranA = jobs.get(a.id);
    assert.equal(ranA.status, 'done');
    assert.equal(ranA.queue, true, 'it still says it came through the queue');
    assert.match(jobs.tailText(a.id), /first/);
    // Waiting ones keep waiting across a restart; the one that ran is kept as it ended.
    const again = new ChatJobs(data, { pty: false });
    assert.equal(again.get(b.id).status, 'queued');
    assert.equal(again.get(a.id).status, 'done');
    // Stop on a waiting job takes it out of the queue: it ends without having run, and says so.
    const out = jobs.stop(b.id);
    assert.equal(out.status, 'stopped');
    assert.equal(out.note, 'taken out of the queue');
    assert.equal(out.startedAt, null);
    assert.match(jobState(out), /taken out of the queue before it started/);
    assert.deepEqual(jobs.queued(), []);
    // One that couldn't start fails with the reason.
    const c = jobs.enqueue({ command: 'echo third', branch: 'gone' });
    assert.equal(jobs.unqueue(c.id, { error: 'Its branch is gone.' }).status, 'failed');
    assert.match(jobState(jobs.get(c.id)), /could not be started: Its branch is gone\./);
    // A chat removed for good takes its waiting jobs with it.
    const d = jobs.enqueue({ command: 'echo fourth', branch: 'main', chat: { id: 'c2', branch: 'main' } });
    jobs.endChat('c2');
    assert.equal(jobs.get(d.id), null);
    // The project closing leaves waiting ones waiting (for next time).
    const e = jobs.enqueue({ command: 'echo fifth', branch: 'main' });
    jobs.endAll();
    assert.equal(jobs.get(e.id).status, 'queued');
    assert.deepEqual(events.filter((x) => x[0] !== 'queued').map((x) => x.slice(0, 1).concat(x[2] ?? []).join(' ')), ['started', 'ended done', 'ended stopped', 'ended failed', 'ended stopped']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a queued command\'s card and Console tab say plainly that it waits its turn, and where it is in the line', async () => {
  const { jobCard, runCard, folderWarning } = await import('../web/src/chatRun.js');
  const { tabBusy } = await import('../web/src/consoleTabs.js');
  const jobs = [
    { id: 'r', status: 'running', queue: true, command: 'train big', startedAt: 1 },
    { id: 'j1', status: 'queued', queue: true, queuedAt: 10, command: 'train small' },
    { id: 'j2', status: 'queued', queue: true, queuedAt: 20, command: 'evaluate' },
  ];
  const m = { role: 'run', id: 'm2', jobId: 'j2', status: 'queued', queuedAt: 20, command: 'evaluate' };
  assert.deepEqual(jobCard(m, jobs[2], 100, jobs), {
    label: 'Approved, in the queue:', state: 'Waiting: 2nd in line. It starts by itself when the queued jobs before it have ended.', tone: 'queued',
  });
  assert.equal(runCard({ ...m, jobId: 'gone' }, 100, jobs).state, 'Waiting for its turn in the queue.');
  // The Console's tab shows the job itself the same way.
  assert.equal(jobCard(jobs[1], jobs[1], 100, jobs).state, 'Waiting: next in line. It starts by itself when the queued job running now ends.');
  // Taken out of the queue: it says it never ran.
  assert.deepEqual(jobCard({ ...m, status: 'stopped', note: 'taken out of the queue', startedAt: undefined }, null, 100), {
    label: 'Not run:', state: 'Taken out of the queue before its turn.', tone: 'off',
  });
  // Once it ran it reads as any other command.
  assert.equal(jobCard({ ...m, status: 'done', startedAt: 0, endedAt: 5000 }, null, 100).state, 'Finished OK in 5 s.');
  // The warning about the folder being on another branch speaks of what will happen, as before it ran.
  assert.match(folderWarning({ ...m, mismatch: { folderBranch: 'other' } }, 'main'), /currently has branch other open/);
  // A Console tab whose run waits in the queue counts as busy (it can't be closed or run again meanwhile).
  assert.equal(tabBusy({ runs: ['j1'] }, jobs), true);
});

test('a command running from the queue says so on its card', async () => {
  const { jobCard } = await import('../web/src/chatRun.js');
  const m = { role: 'run', id: 'm', jobId: 'j', status: 'running', startedAt: 0, command: 'train' };
  assert.equal(jobCard(m, { id: 'j', status: 'running', queue: true }, 3000).label, 'Running, from the queue:');
  assert.equal(jobCard(m, { id: 'j', status: 'running', queue: false }, 3000).label, 'Running:');
});

test('queueMove: moving a waiting job changes only the order and keeps the set of times', async () => {
  const { queueMove } = await import('./runQueue.js');
  const { queueLabel, canMove } = await import('../web/src/runQueue.js');
  const jobs = [
    { id: 'a', status: 'queued', queuedAt: 10 }, { id: 'b', status: 'queued', queuedAt: 20 },
    { id: 'c', status: 'queued', queuedAt: 20 }, { id: 'r', status: 'running', queue: true },
  ];
  const apply = (moves) => jobs.map((j) => ({ ...j, queuedAt: new Map(moves).get(j.id) ?? j.queuedAt }));
  assert.deepEqual(queueOrder(apply(queueMove(jobs, 'c', 'first'))).map((j) => j.id), ['c', 'a', 'b']);
  assert.deepEqual(queueOrder(apply(queueMove(jobs, 'a', 'down'))).map((j) => j.id), ['b', 'a', 'c']);
  assert.deepEqual(queueOrder(apply(queueMove(jobs, 'b', 'up'))).map((j) => j.id), ['b', 'a', 'c']);
  assert.deepEqual(queueMove(jobs, 'a', 'up'), []);
  assert.deepEqual(queueMove(jobs, 'c', 'down'), []);
  assert.deepEqual(queueMove(jobs, 'r', 'up'), []);
  assert.equal(canMove(jobs, 'a', 'up'), false);
  assert.equal(canMove(jobs, 'a', 'down'), true);
  assert.equal(queueLabel(jobs), 'Queue: 3 waiting');
  assert.equal(queueLabel([{ id: 'x', status: 'done' }]), '');
  assert.equal(queueLabel([{ id: 'r', status: 'running', queue: true }]), '');
  const { queueEmpty } = await import('../web/src/runQueue.js');
  assert.equal(queueEmpty([{ id: 'x', status: 'done' }]), true);
  assert.equal(queueEmpty([{ id: 'r', status: 'running', queue: true }]), false);
  assert.equal(queueEmpty([{ id: 'a', status: 'queued', queuedAt: 1 }]), false);
});
