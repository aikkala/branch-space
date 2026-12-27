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
  const { jobCard, runCard, runOnLine } = await import('../web/src/chatRun.js');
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
  // The "Runs on" line for the folder being on another branch speaks of what will happen, as before it ran.
  assert.deepEqual(runOnLine({ ...m, mismatch: { folderBranch: 'other' } }, 'main'), {
    lead: 'Runs on', on: 'other', back: '', folder: true, why: 'the branch your project folder has open (this chat is about main)',
  });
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
  assert.equal(queueLabel(jobs), 'Job queue: 3 queued');
  assert.equal(queueLabel([{ id: 'x', status: 'done' }]), '');
  assert.equal(queueLabel([{ id: 'r', status: 'running', queue: true }]), '');
  const { queueEmpty } = await import('../web/src/runQueue.js');
  assert.equal(queueEmpty([{ id: 'x', status: 'done' }]), true);
  assert.equal(queueEmpty([{ id: 'r', status: 'running', queue: true }]), false);
  assert.equal(queueEmpty([{ id: 'a', status: 'queued', queuedAt: 1 }]), false);
});

// ---- slots: lines of the queue that run side by side (see runQueue.js) --------------------------------------------

const inSlot = (id, slot, over = {}) => job(id, { slot, ...over });

test('slots: each slot runs one job at a time, in order, and the slots run side by side', async () => {
  const { queueStarts, slotOf, slotBusy, queueSpot } = await import('./runQueue.js');
  assert.equal(slotOf({}), 1, 'jobs from before there were slots are in slot 1');
  assert.equal(slotOf({ slot: 3 }), 3);
  assert.equal(slotOf({ slot: 0 }), 1);
  const jobs = [inSlot('a', 1, { queuedAt: 10 }), inSlot('b', 1, { queuedAt: 20 }), inSlot('c', 2, { queuedAt: 30 }), inSlot('d', 2, { queuedAt: 40 })];
  // Nothing runs: the first of each slot starts.
  assert.deepEqual(queueStarts(jobs).map((j) => j.id), ['a', 'c']);
  assert.equal(queueNext(jobs).id, 'a');
  // Slot 1 busy: only slot 2's first starts; b waits for a, however long it takes.
  const aRuns = [{ ...jobs[0], status: 'running' }, ...jobs.slice(1)];
  assert.equal(slotBusy(aRuns, 1), true);
  assert.deepEqual(queueStarts(aRuns).map((j) => j.id), ['c']);
  // Both busy: nothing starts.
  const both = [aRuns[0], aRuns[1], { ...jobs[2], status: 'running' }, jobs[3]];
  assert.deepEqual(queueStarts(both), []);
  // One being started holds its slot too.
  assert.deepEqual(queueStarts(jobs, new Set(['a'])).map((j) => j.id), ['c']);
  // A job never starts before the earlier ones in its slot have ended, whether they finished, failed or were stopped.
  for (const status of ['done', 'failed', 'stopped']) {
    assert.deepEqual(queueStarts([{ ...both[0], status }, both[1], both[2], both[3]]).map((j) => j.id), ['b'], `after one that ${status}`);
  }
  // Places are counted within the slot.
  assert.deepEqual(queueSpot(jobs, 'd'), { slot: 2, place: 2 });
  assert.equal(queuePlace(jobs, 'b'), 2);
  assert.equal(queueSpot(jobs, 'x'), null);
  // The order goes slot by slot.
  assert.deepEqual(queueOrder(jobs).map((j) => j.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(queueOrder(jobs, 2).map((j) => j.id), ['c', 'd']);
});

test('slots: a new job goes to the first empty slot, else the one with the fewest waiting (then the fewest running); a pick or a suggestion wins if it is a slot', async () => {
  const { defaultSlot, pickSlot } = await import('./runQueue.js');
  const page = await import('../web/src/runQueue.js');
  const cases = [
    [[], 3, 1],
    [[inSlot('a', 1, { status: 'running' })], 3, 2],
    [[inSlot('a', 1, { status: 'running' }), inSlot('b', 2)], 3, 3],
    [[inSlot('a', 1, { status: 'running' }), inSlot('b', 1), inSlot('c', 2, { status: 'running' })], 2, 2],
    [[inSlot('a', 1, { status: 'running' }), inSlot('c', 2, { status: 'running' })], 2, 1],
    [[inSlot('a', 1, { status: 'running' }), inSlot('b', 1), inSlot('c', 2, { status: 'running' }), inSlot('d', 2)], 2, 1],
    [[inSlot('a', 1, { status: 'running' })], 1, 1],
    // A tie on jobs waiting: the slot with nothing (or less) running wins, as with a paused queue.
    [[inSlot('a', 1, { status: 'running' }), inSlot('b', 1), inSlot('c', 2)], 2, 2],
    [[inSlot('a', 1, { status: 'running' }), inSlot('x', 1, { status: 'running' }), inSlot('b', 1), inSlot('c', 2, { status: 'running' }), inSlot('d', 2)], 2, 2],
  ];
  for (const [jobs, count, want] of cases) {
    assert.equal(defaultSlot(jobs, count), want, JSON.stringify([jobs.map((j) => [j.id, j.slot, j.status]), count]));
    assert.equal(page.defaultSlot(jobs, count), want, 'the page picks the same');
  }
  const busy = [inSlot('a', 1, { status: 'running' })];
  assert.equal(pickSlot(busy, 3, 1), 1, 'the person\'s (or Claude\'s) slot wins');
  assert.equal(pickSlot(busy, 3, '3'), 3);
  assert.equal(pickSlot(busy, 3, 4), 2, 'not one of the slots: the default');
  assert.equal(pickSlot(busy, 3, null), 2);
  assert.equal(page.startSlot(busy, 3, 1), 1, 'the card starts on Claude\'s suggestion');
  assert.equal(page.startSlot(busy, 3, 9), 2);
});

test('slots: a slot above the setting (left after it was lowered) is a temporary one: it runs what it has, gets no jobs by default; the setting is kept with the project', async () => {
  const { slotLines, defaultSlot, readSlotCount, saveSlotCount, cleanSlotCount } = await import('./runQueue.js');
  const jobs = [inSlot('a', 3, { status: 'running' }), inSlot('b', 3)];
  const lines = slotLines(jobs, 2);
  assert.deepEqual(lines.map((l) => [l.slot, l.running.length, l.waiting.length, l.temporary]), [[1, 0, 0, false], [2, 0, 0, false], [3, 1, 1, true]]);
  assert.equal(defaultSlot(jobs, 2), 1);
  assert.deepEqual(queueNext([{ ...jobs[0], status: 'done' }, jobs[1]])?.id, 'b', 'what waits there still runs');
  assert.deepEqual([cleanSlotCount(1), cleanSlotCount('4'), cleanSlotCount(8), cleanSlotCount(0), cleanSlotCount(9), cleanSlotCount(1.5), cleanSlotCount('x')], [1, 4, 8, null, null, null, null]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-slots-'));
  try {
    assert.equal(readSlotCount(dir), 1, 'one slot until the person picks more');
    assert.equal(saveSlotCount(dir, 3), 3);
    assert.equal(readSlotCount(dir), 3);
    assert.throws(() => saveSlotCount(dir, 0), /whole number from 1 to 8/);
    assert.equal(readSlotCount(dir), 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('slots: when a slot is free while jobs wait behind a running one elsewhere, moving the next one over is offered', async () => {
  const { slotOffers } = await import('./runQueue.js');
  const page = await import('../web/src/runQueue.js');
  const jobs = [
    inSlot('a', 1, { status: 'running' }), inSlot('b', 1, { queuedAt: 20 }), inSlot('c', 1, { queuedAt: 30 }),
    inSlot('d', 2, { status: 'running' }), inSlot('e', 2, { queuedAt: 10 }),
  ];
  // Nothing free: nothing offered.
  assert.deepEqual(slotOffers(jobs, 2), []);
  // Slot 3 free: the job that waited longest at the front of a line (e from slot 2) is offered for it.
  const three = slotOffers(jobs, 3);
  assert.deepEqual(three.map((o) => [o.slot, o.job.id, o.from, o.behind.id]), [[3, 'e', 2, 'd']]);
  assert.deepEqual(page.slotOffers(jobs, 3).map((o) => [o.slot, o.job.id]), [[3, 'e']], 'the page offers the same');
  // Two free slots: each front-of-line job once.
  assert.deepEqual(slotOffers(jobs, 4).map((o) => [o.slot, o.job.id]), [[3, 'e'], [4, 'b']]);
  // A line whose slot runs nothing is about to start by itself: nothing to offer for it.
  assert.deepEqual(slotOffers([inSlot('b', 1)], 2), []);
  // A free temporary slot (about to go away) is never offered.
  assert.deepEqual(slotOffers([inSlot('a', 1, { status: 'running' }), inSlot('b', 1), inSlot('c', 3)], 1), []);
});

test('slots: moving a waiting job up or down stays within its slot', async () => {
  const { queueMove } = await import('./runQueue.js');
  const { canMove } = await import('../web/src/runQueue.js');
  const jobs = [inSlot('a', 1, { queuedAt: 10 }), inSlot('b', 2, { queuedAt: 15 }), inSlot('c', 1, { queuedAt: 20 })];
  const moves = queueMove(jobs, 'c', 'first');
  assert.deepEqual(moves.map(([id]) => id).sort(), ['a', 'c'], 'the other slot is left alone');
  assert.deepEqual(queueMove(jobs, 'b', 'up'), [], 'alone in its slot');
  assert.equal(canMove(jobs, 'b', 'up'), false);
  assert.equal(canMove(jobs, 'c', 'up'), true);
  assert.equal(canMove(jobs, 'a', 'down'), true);
});

test('slots: Claude is told every slot, what runs and what waits in each, and can name a waiting job by slot and place', async () => {
  const { spotWords } = await import('./runQueue.js');
  const { findTarget, targetWords, targetLabel } = await import('./chatJobActions.js');
  const { slotAsked } = await import('./chatRuns.js');
  const now = new Date(2026, 11, 10, 14, 30).getTime();
  const jobs = [
    inSlot('r', 1, { command: 'python train.py', status: 'running', startedAt: now - 10 * 60_000, chat: { branch: 'main' } }),
    inSlot('w', 1, { command: 'python eval.py', queuedAt: now - 60_000, chat: { branch: 'main' }, name: 'eval' }),
    inSlot('p', 2, { command: 'python plots.py', queuedAt: now - 30_000, tab: 't-2' }),
  ];
  // With one slot nothing changes: an empty queue says nothing, and the old wording stays.
  assert.equal(queueNote([], { slots: 1 }), '');
  assert.match(queueNote(jobs.slice(0, 2), { now, slots: 1 }), /The project's queue[\s\S]*Waiting, 1 in line/);
  // With several, every slot is told, free ones too.
  assert.match(queueNote([], { now, slots: 2 }), /The project's job slots \(2 lines[\s\S]*- Slot 1: free\.\n- Slot 2: free\./);
  const note = queueNote(jobs, { now, slots: 3, tabN: (t) => (t === 't-2' ? 7 : null) });
  assert.match(note, /within a\s+slot, jobs run one at a time in order[\s\S]*so a job put in the same slot as another waits for its results/);
  assert.match(note, /- Slot 1:\n {2}Running now: `python train\.py` \(for 10 min, from the chat about `main`\)\n {2}1st waiting: `python eval\.py` \(from the chat about `main`, added at 14:29\)/);
  assert.match(note, /- Slot 2:\n {2}Nothing runs in it right now\.\n {2}1st waiting: `python plots\.py` \(from Job 7 in the Console, added at 14:29\)/);
  assert.match(note, /- Slot 3: free\./);
  assert.match(note, /naming it by its slot and place \(slot 2, 1st waiting\)/);
  // A job's place in words: as before with one slot, with its slot with several.
  assert.equal(spotWords({ slot: 1, place: 2 }, 1), '2nd in line');
  assert.equal(spotWords({ slot: 2, place: 1 }, 2), 'slot 2, 1st waiting');
  assert.equal(jobState({ status: 'queued', place: 1, slot: 2, slots: 2 }), 'WAITING IN THE QUEUE (slot 2, 1st waiting), not started yet');
  assert.equal(jobState({ status: 'queued', place: 2 }), 'WAITING IN THE QUEUE (2nd in line), not started yet');
  // Claude's suggestion in a job block.
  assert.equal(slotAsked('slot="2"'), 2);
  assert.equal(slotAsked("name=\"eval\" slot='1'"), 1);
  assert.equal(slotAsked('slot=3 type="desktop"'), 3);
  assert.equal(slotAsked('name="slot=2"'.replace(/"[^"]*"/, '"x"')), null);
  assert.equal(slotAsked('slot="two"'), null);
  assert.equal(slotAsked('slot="0"'), null);
  assert.equal(slotAsked(''), null);
  const { runs } = takeRuns('Needs the training\'s output, so slot 1.\n\n```job name="eval" slot="1"\npython eval.py\n```\n\n```job\npython other.py\n```');
  assert.equal(runs[0].slot, 1);
  assert.equal(runs[1].slot, undefined);
  assert.match(runHowTo(), /you may suggest a slot on the block's first line[\s\S]*```job slot="1"```/);
  assert.match(runHowTo(), /Put a job in the same slot\s+as the job whose results it needs/);
  assert.match(runHowTo(), /the person picks the slot when approving it/);
  // Naming a waiting job in a job-actions block: by slot and place.
  for (const words of ['slot 2, 1st waiting', 'slot 2 waiting 1', 'Slot 2: 1', 'slot 2 #1', 'slot 2, next']) {
    assert.deepEqual(targetWords(words), { kind: 'queue', slot: 2, n: 1 }, words);
  }
  assert.deepEqual(targetWords('slot 1, 2nd waiting'), { kind: 'queue', slot: 1, n: 2 });
  const queue = queueOrder(jobs);
  const found = findTarget('slot 2, 1st waiting', { action: 'unqueue', queue, slots: 3 });
  assert.equal(found.target.jobId, 'p');
  assert.equal(targetLabel(found.target), 'slot 2, 1st waiting `python plots.py`');
  assert.equal(findTarget('queue 1', { action: 'unqueue', queue, slots: 3 }).target.jobId, 'w', 'queue 1 is slot 1\'s first, as before');
  assert.match(findTarget('slot 2, 2nd waiting', { action: 'unqueue', queue, slots: 3 }).why, /Nothing is waiting at place 2 in slot 2 \(1 job waits there\)/);
  assert.match(findTarget('slot 5, 1st waiting', { action: 'unqueue', queue, slots: 3 }).why, /the project has 3 slots/);
  // By name, a waiting job is described by its slot and place too.
  const byName = findTarget('eval', { action: 'unqueue', queue, slots: 3 });
  assert.deepEqual([byName.target.slot, byName.target.place], [1, 1]);
});

test('slots: a waiting job\'s card and Console tab say which slot it waits in', async () => {
  const { jobCard } = await import('../web/src/chatRun.js');
  const { slotChoices, slotPickWords, slotLines, slotState } = await import('../web/src/runQueue.js');
  const jobs = [
    inSlot('r', 1, { status: 'running', name: 'train' }), inSlot('w', 1, { queuedAt: 20 }),
    inSlot('x', 2, { queuedAt: 30 }),
  ];
  assert.equal(queueWords(jobs, 'w'), 'Waiting in slot 1: next in line. It starts by itself when the queued job running now in slot 1 ends.');
  assert.equal(queueWords(jobs, 'x'), 'Waiting in slot 2: next in line. It is about to start.');
  assert.equal(queueWords([job('a'), job('b', { queuedAt: 5 })], 'b'), 'Waiting: 2nd in line. It starts by itself when the queued jobs before it have ended.', 'one slot: as before');
  assert.equal(queueWords([job('a')], 'a', 2), 'Waiting in slot 1: next in line. It is about to start.', 'the project has two slots');
  assert.match(jobCard(jobs[1], jobs[1], 0, jobs).state, /^Waiting in slot 1: next in line/);
  // The picker's choices and what picking one means.
  assert.deepEqual(slotChoices(jobs, 3), [
    { slot: 1, label: 'Slot 1: running “train”, 1 waiting', temporary: false }, { slot: 2, label: 'Slot 2: 1 waiting', temporary: false },
    { slot: 3, label: 'Slot 3: free', temporary: false },
  ]);
  assert.equal(slotPickWords(jobs, 3), 'Slot 3 is free, so it starts right away.');
  assert.equal(slotPickWords(jobs, 1), 'It waits in slot 1 until the 2 jobs before it there have ended, so it can use their results.');
  assert.equal(slotPickWords(jobs, 2), 'It waits in slot 2 until the job before it there has ended, so it can use its results.');
  assert.equal(slotState(slotLines([], 1)[0]), 'free');
});

test('temporary slots: a new one comes after the last slot; it works like any other while a job runs or waits in it, and goes away once it and those after it are empty', async () => {
  const { slotLines, slotTotal, newSlotNumber, defaultSlot, pickSlot, queueStarts, slotOffers, MAX_ALL_SLOTS, cleanSlot } = await import('./runQueue.js');
  const page = await import('../web/src/runQueue.js');
  const shape = (lines) => lines.map((l) => [l.slot, l.running.length, l.waiting.length, l.temporary]);
  // Three usual slots, all busy: "+ New slot" is slot 4.
  const busy = [inSlot('a', 1, { status: 'running' }), inSlot('b', 2, { status: 'running' }), inSlot('c', 3, { status: 'running' })];
  assert.equal(slotTotal(busy, 3), 3);
  assert.equal(newSlotNumber(busy, 3), 4);
  assert.equal(page.newSlotNumber(busy, 3), 4, 'the page numbers it the same');
  // A job in slot 4 makes it there; it starts right away, as it is free.
  const four = [...busy, inSlot('d', 4, { queuedAt: 10 })];
  assert.deepEqual(shape(slotLines(four, 3)), [[1, 1, 0, false], [2, 1, 0, false], [3, 1, 0, false], [4, 0, 1, true]]);
  assert.deepEqual(shape(page.slotLines(four, 3)), shape(slotLines(four, 3)), 'the page sees the same slots');
  assert.deepEqual(queueStarts(four).map((j) => j.id), ['d']);
  // Another one after it is slot 5.
  assert.equal(newSlotNumber(four, 3), 5);
  // While it is there, it is a slot like the others: a job can be put in it (by the person, or as Claude suggests)…
  const running4 = [...busy, inSlot('d', 4, { status: 'running' }), inSlot('e', 4, { queuedAt: 20 })];
  assert.equal(pickSlot(running4, 3, 4), 4);
  assert.equal(page.startSlot(running4, 3, 4), 4, 'the card starts on Claude\'s pick of it');
  // …and the next one there waits for the one running in it.
  assert.deepEqual(queueStarts(running4), []);
  // But Claude can't make one: a slot that isn't there is never picked, the job goes to the usual default instead.
  assert.equal(pickSlot(busy, 3, 4), 1, 'no slot 4: the default (all busy, the fewest waiting: slot 1)');
  assert.equal(pickSlot(running4, 3, 5), 1);
  // New jobs only go to a temporary slot when someone picks it: the default stays among the usual ones.
  const freeTemp = [inSlot('a', 1, { status: 'running' }), inSlot('f', 3, { status: 'running' })];
  assert.deepEqual(shape(slotLines(freeTemp, 1)), [[1, 1, 0, false], [2, 0, 0, true], [3, 1, 0, true]]);
  assert.equal(defaultSlot(freeTemp, 1), 1);
  assert.equal(page.defaultSlot(freeTemp, 1), 1);
  // The rule: a temporary slot goes away once it and every temporary slot after it are empty. Slot 4 empties while 5
  // still has a job: 4 stays (free), so slot 5 stays slot 5 and nothing waiting there changes slot.
  const fiveOnly = [...busy, inSlot('d', 4, { status: 'done' }), inSlot('g', 5, { status: 'running' }), inSlot('h', 5, { queuedAt: 30 })];
  assert.deepEqual(shape(slotLines(fiveOnly, 3)), [[1, 1, 0, false], [2, 1, 0, false], [3, 1, 0, false], [4, 0, 0, true], [5, 1, 1, true]]);
  assert.equal(newSlotNumber(fiveOnly, 3), 6);
  // Slot 5 empties too: both go; the usual slots are never touched.
  const allDone = [...busy, inSlot('d', 4, { status: 'done' }), inSlot('g', 5, { status: 'done' }), inSlot('h', 5, { status: 'stopped' })];
  assert.deepEqual(shape(slotLines(allDone, 3)), [[1, 1, 0, false], [2, 1, 0, false], [3, 1, 0, false]]);
  assert.equal(newSlotNumber(allDone, 3), 4, 'the next new one is slot 4 again');
  // A free usual slot is offered for a waiting job; a free temporary one is not (it is about to go away).
  const offer = [inSlot('a', 1, { status: 'running' }), inSlot('b', 1, { queuedAt: 5 }), inSlot('g', 3, { status: 'running' })];
  assert.deepEqual(slotOffers(offer, 1), []);
  assert.deepEqual(slotOffers(offer, 2).map((o) => [o.slot, o.job.id]), [[2, 'b']]);
  // There can't be more than MAX_ALL_SLOTS at once.
  const full = Array.from({ length: MAX_ALL_SLOTS }, (_, i) => inSlot(`j${i}`, i + 1, { status: 'running' }));
  assert.equal(newSlotNumber(full, 8), null);
  assert.equal(page.newSlotNumber(full, 8), null);
  assert.deepEqual([cleanSlot(16), cleanSlot('9'), cleanSlot(17), cleanSlot(0)], [16, 9, null, null]);
  // A job kept in slot 12 (a temporary slot above a setting of 8) stays in slot 12.
  const kept = new ChatJobs(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-temp-slot-')), { pty: false });
  try {
    assert.equal(kept.enqueue({ command: 'echo x', branch: 'main', slot: 12 }).slot, 12);
  } finally {
    kept.endAll();
  }
});

test('temporary slots: Claude is told which slots are temporary and that only the person adds one; the page marks them and words "+ New slot"', async () => {
  const { slotChoices, newSlotWords } = await import('../web/src/runQueue.js');
  const now = new Date(2026, 11, 15, 9, 0).getTime();
  const jobs = [inSlot('a', 1, { command: 'python train.py', status: 'running', startedAt: now }), inSlot('t', 2, { command: 'python extra.py', status: 'running', startedAt: now })];
  const note = queueNote(jobs, { now, slots: 1 });
  assert.match(note, /The project's job slots \(2 lines that run side by side/);
  assert.match(note, /- Slot 1:\n {2}Running now: `python train\.py`/);
  assert.match(note, /- Slot 2 \(temporary\):\n {2}Running now: `python extra\.py`/);
  assert.match(note, /A slot marked \(temporary\) is one the person added for now[\s\S]*goes away by itself once it and the temporary slots above it are empty\. Only the person can add a slot/);
  assert.doesNotMatch(queueNote([jobs[0]], { now, slots: 2 }), /temporary/, 'said only while there is one');
  assert.match(runHowTo(), /The person may also add a TEMPORARY slot[\s\S]*never a slot that isn't, as only the person can\s+add a slot/);
  // The page: temporary slots are choices too, marked so.
  assert.deepEqual(slotChoices(jobs, 1).map((c) => c.label), ['Slot 1: running “python train.py”', 'Slot 2 (temporary): running “python extra.py”']);
  assert.match(newSlotWords(4), /^Add it to a new slot 4, just for now\. It starts right away[\s\S]*goes away by itself once nothing runs or waits in it/);
  assert.match(newSlotWords(4, true), /The queue is paused, so it starts only once you resume the queue\./);
});

test('busySlotLine: a single busy slot says what runs and how many wait', async () => {
  const { busySlotLine } = await import('../web/src/runQueue.js');
  const run = { id: 'a', name: 'train', status: 'running', queue: true, slot: 1 };
  const wait = (id) => ({ id, status: 'queued', slot: 1, queuedAt: 1 });
  assert.equal(busySlotLine([], 1), '');
  assert.equal(busySlotLine([run, wait('b'), wait('c')], 1), 'Slot busy: running “train”, 2 waiting');
  assert.equal(busySlotLine([wait('b')], 1, [], true), 'Slot busy: 1 waiting (queue paused)');
  assert.equal(busySlotLine([run], 2), '');
});
