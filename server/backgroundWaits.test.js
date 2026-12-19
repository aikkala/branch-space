// Run with: npm test — counting the background commands Claude starts and how often it is woken again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BackgroundWaits, countWaits, tooManyWaits, waitsFlag, waitsWarning, MAX_BACKGROUND_TASKS, MAX_WAKE_UPS,
} from './backgroundWaits.js';
import { Jobs, systemPrompt, HAND_OVER_RULES } from './jobs.js';
import { readLog } from './appLog.js';

// The shapes Claude Code's stream really has (see a job's log): started, listed, updated, notified, and a result per wake-up.
const started = (id) => ({ type: 'system', subtype: 'task_started', task_id: id, task_type: 'local_bash' });
const listed = (...ids) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: ids.map((task_id) => ({ task_id, task_type: 'local_bash' })) });
const updated = (id) => ({ type: 'system', subtype: 'task_updated', task_id: id, patch: { status: 'completed' } });
const notified = (id) => ({ type: 'system', subtype: 'task_notification', task_id: id, status: 'completed' });
const result = { type: 'result', subtype: 'success', result: 'done' };

/** A run that waits a normal way: one tour in the background, one wake-up when it ends. */
function normalStream() {
  return [started('t1'), listed('t1'), result, updated('t1'), listed(), notified('t1'), result];
}

/** A run that keeps starting watchers: each ends, reports, and wakes Claude again. */
function pileUp(n) {
  const events = [result];
  for (let i = 0; i < n; i++) events.push(started(`w${i}`), listed(`w${i}`), updated(`w${i}`), notified(`w${i}`), result);
  return events;
}

test('a normal run counts its one background command and one wake-up', () => {
  assert.deepEqual(countWaits(normalStream()), { tasks: 1, wakeUps: 1 });
  assert.equal(waitsFlag(countWaits(normalStream())), null);
});

test('the same command seen in several events counts once', () => {
  assert.deepEqual(countWaits([started('a'), listed('a', 'b'), updated('a'), updated('b'), notified('a')]), { tasks: 2, wakeUps: 0 });
});

test('the first result is the work finishing, not a wake-up', () => {
  assert.equal(countWaits([result]).wakeUps, 0);
  assert.equal(countWaits([result, result]).wakeUps, 1);
});

test('events without ids or of other kinds change nothing', () => {
  const w = new BackgroundWaits();
  for (const ev of [null, {}, { type: 'assistant' }, started(undefined), listed(), { type: 'system', subtype: 'init' }]) assert.equal(w.event(ev), false);
  assert.deepEqual(w.counts(), { tasks: 0, wakeUps: 0 });
});

test('a pile-up of 150 watchers is counted and flagged with a plain note', () => {
  const counts = countWaits(pileUp(150));
  assert.deepEqual(counts, { tasks: 150, wakeUps: 150 });
  assert.equal(tooManyWaits(counts), true);
  const flag = waitsFlag(counts);
  assert.equal(flag.tasks, 150);
  assert.equal(flag.wakeUps, 150);
  assert.match(flag.note, /Claude started 150 background waits here \(expected a few\)/);
  assert.match(flag.note, /woken 150 times/);
  assert.match(waitsWarning('feature/x', counts), /feature\/x.*150 background commands.*woken 150 times/);
});

test('the limits: up to a handful is fine, one more is not', () => {
  const ok = { tasks: MAX_BACKGROUND_TASKS, wakeUps: MAX_WAKE_UPS };
  assert.equal(tooManyWaits(ok), false);
  assert.equal(tooManyWaits({ ...ok, tasks: MAX_BACKGROUND_TASKS + 1 }), true);
  assert.equal(tooManyWaits({ ...ok, wakeUps: MAX_WAKE_UPS + 1 }), true);
  assert.equal(tooManyWaits({ tasks: 3, wakeUps: 9 }, { maxWakeUps: 10 }), false);
  // Only wake-ups past the limit: the note says that alone.
  assert.equal(waitsFlag({ tasks: 1, wakeUps: 7 }).note, 'Claude was woken 7 times after its work was done.');
});

test('Jobs flags a run that piles up, logs one warning, and leaves a normal run alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waits-'));
  const logFile = path.join(dir, 'app.log');
  const was = process.env.BRANCH_SPACE_LOG_FILE;
  process.env.BRANCH_SPACE_LOG_FILE = logFile;
  try {
    const jobs = new Jobs({ path: dir }, path.join(dir, 'data'));
    jobs.save = () => {};
    const feed = (job, events) => { for (const ev of events) jobs.onEvent(job, JSON.stringify(ev)); };

    const calm = { id: 'calm', branch: 'feature/calm' };
    feed(calm, normalStream());
    jobs.closeWaits(calm);
    assert.equal(calm.backgroundWaits, undefined);
    assert.deepEqual(readLog({ file: logFile }) ?? [], []);

    const busy = { id: 'busy', branch: 'feature/busy' };
    feed(busy, pileUp(150));
    jobs.closeWaits(busy);
    assert.equal(busy.backgroundWaits.tasks, 150);
    assert.equal(busy.backgroundWaits.wakeUps, 150);
    assert.match(busy.backgroundWaits.note, /150 background waits/);
    const warns = readLog({ file: logFile }).filter((e) => e.level === 'warn');
    assert.equal(warns.length, 1, 'one warning per run, not one per command');
    assert.match(warns[0].text, /feature\/busy/);
  } finally {
    if (was === undefined) delete process.env.BRANCH_SPACE_LOG_FILE;
    else process.env.BRANCH_SPACE_LOG_FILE = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the job setup prompt tells Claude to hand long commands over instead of waiting for them', () => {
  for (const kind of ['task', 'resolve', 'catch-up']) {
    const text = systemPrompt({ branch: 'feature/x', base: 'main', kind, prompt: 'x', mergeSource: 'main' });
    assert.ok(text.includes(HAND_OVER_RULES.join('\n')), kind);
    assert.match(text, /end your final message\s+with one line `RUN-AFTER: <command>`/);
    assert.match(text, /do not start it in the background, detach it/);
    assert.doesNotMatch(text, /phone tour/, 'generic, not about this project');
  }
});

// What a job's stream looked like when Claude set a ScheduleWakeup timer while the phone tour ran (from a real log).
const timer = (name = 'ScheduleWakeup') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name, input: { delaySeconds: 1500 } }] } });
const startedBg = (id) => ({ ...started(id), is_backgrounded: true });

test('a run is idle only once its turn ended and no background command it started still runs', () => {
  const w = new BackgroundWaits();
  const feed = (...events) => { for (const ev of events) w.event(ev); return w.idle; };
  assert.equal(feed({ type: 'system', subtype: 'init' }), false, 'not before any result');
  // A foreground command starts and ends inside the turn.
  assert.equal(feed(started('fg'), notified('fg')), false);
  // The tour goes into the background; Claude sets a timer and ends its turn: still waiting for the tour.
  assert.equal(feed(listed('tour'), startedBg('tour'), timer(), result), false, 'the tour still runs');
  // The tour ends: until Claude is woken by it, it counts as left waiting (the reports are Claude Code's, not Claude's).
  assert.equal(feed(updated('tour')), true, 'the last command ended and Claude did nothing since');
  assert.equal(feed(notified('tour'), listed()), true);
  // Woken by the tour (a new turn starts with init): busy again until its next result.
  assert.equal(feed({ type: 'system', subtype: 'init' }), false, 'woken by the tour, not done yet');
  assert.equal(feed({ type: 'assistant', message: { content: [] } }, result), true, 'done, with nothing left running');
  // A usage report afterwards changes nothing; anything else means Claude is at it again.
  assert.equal(feed({ type: 'rate_limit_event' }), true);
  assert.equal(feed({ type: 'assistant', message: { content: [] } }), false);
});

test('a background command the list no longer shows has ended, even without its own report', () => {
  const w = new BackgroundWaits();
  for (const ev of [listed('a', 'b'), result]) w.event(ev);
  assert.equal(w.idle, false);
  w.event(listed('b'));
  w.event(result);
  assert.equal(w.idle, false, 'b still runs');
  w.event(listed());
  w.event(result);
  assert.equal(w.idle, true);
  // Reported as still running (task_updated with a running status) counts as running again.
  w.event({ type: 'system', subtype: 'task_updated', task_id: 'c', patch: { status: 'running' } });
  w.event(result);
  assert.equal(w.idle, false);
});

test('a timer Claude sets to wake itself is named, even with the counts within the limits', () => {
  const counts = countWaits([timer(), result, timer('CronCreate'), timer()]);
  assert.deepEqual(counts, { tasks: 0, wakeUps: 0, timers: ['ScheduleWakeup', 'CronCreate'] });
  assert.equal(tooManyWaits(counts), true);
  const flag = waitsFlag(counts);
  assert.deepEqual(flag.timers, ['ScheduleWakeup', 'CronCreate']);
  assert.equal(flag.note, 'Claude set a timer to wake itself later (ScheduleWakeup and CronCreate), which keeps it open after its work is done.');
  assert.match(waitsWarning('feature/x', counts), /^Claude set a timer to wake itself later on feature\/x \(ScheduleWakeup and CronCreate\)/);
  assert.doesNotMatch(waitsWarning('feature/x', counts), /piled up/);
  // With a pile-up too, both are said.
  const both = { tasks: 9, wakeUps: 0, timers: ['ScheduleWakeup'] };
  assert.match(waitsFlag(both).note, /^Claude started 9 background waits here \(expected a few\)\. Claude set a timer/);
  assert.match(waitsWarning('feature/x', both), /piled up.*ScheduleWakeup/);
  // Other tools are no timers.
  assert.deepEqual(countWaits([timer('CronList'), timer('Bash')]), { tasks: 0, wakeUps: 0 });
});

test('Jobs flags a run that set a timer at once, with one warning naming it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waits-timer-'));
  const logFile = path.join(dir, 'app.log');
  const was = process.env.BRANCH_SPACE_LOG_FILE;
  process.env.BRANCH_SPACE_LOG_FILE = logFile;
  try {
    const jobs = new Jobs({ path: dir }, path.join(dir, 'data'));
    jobs.save = () => {};
    const job = { id: 'j', branch: 'feature/timer' };
    for (const ev of [startedBg('tour'), listed('tour'), timer(), result]) jobs.onEvent(job, JSON.stringify(ev));
    assert.deepEqual(job.backgroundWaits?.timers, ['ScheduleWakeup']);
    assert.match(job.backgroundWaits.note, /ScheduleWakeup/);
    jobs.onEvent(job, JSON.stringify(timer('CronCreate')));
    assert.deepEqual(job.backgroundWaits.timers, ['ScheduleWakeup', 'CronCreate'], 'a second kind of timer is noted at once');
    jobs.closeWaits(job);
    const warns = readLog({ file: logFile }).filter((e) => e.level === 'warn');
    assert.equal(warns.length, 1);
    assert.match(warns[0].text, /feature\/timer.*ScheduleWakeup/);
  } finally {
    if (was === undefined) delete process.env.BRANCH_SPACE_LOG_FILE;
    else process.env.BRANCH_SPACE_LOG_FILE = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
