// Run with: npm test — counting the background commands Claude starts and how often it is woken again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BackgroundWaits, countWaits, tooManyWaits, waitsFlag, waitsWarning, MAX_BACKGROUND_TASKS, MAX_WAKE_UPS,
} from './backgroundWaits.js';
import { Jobs, systemPrompt, WAIT_RULES } from './jobs.js';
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

test('the job setup prompt tells Claude how to wait', () => {
  const text = systemPrompt({ branch: 'feature/x', base: 'main', kind: 'task', prompt: 'x' });
  assert.ok(text.includes(WAIT_RULES.join('\n')));
  assert.match(text, /never start a second watcher/);
  assert.match(text, /poll in a loop/);
});
