// Run with: npm test
// The shared Console's tabs (server/consoleTabs.js): a job moved there no longer belongs to its chat (removing the chat
// leaves it), the runs of open tabs are kept however old, closed tabs are kept up to a limit, and what Claude is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatJobs, KEEP_MS } from './chatJobs.js';
import { ConsoleTabs, MAX_CLOSED, cleanTabName, consoleNote } from './consoleTabs.js';

const posix = process.platform !== 'win32';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-tabs-'));
const ended = (jobs, id) => new Promise((resolve) => {
  const check = () => (jobs.get(id)?.status !== 'running' ? resolve(jobs.get(id)) : setTimeout(check, 20));
  check();
});

test('a job moved to the Console stays there when its chat is removed, and its runs are kept while the tab is open', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  let clock = 1_000_000;
  try {
    const jobs = new ChatJobs(dir, { pty: false, now: () => clock });
    const tabs = new ConsoleTabs(dir, jobs, { now: () => clock });
    const a = jobs.start({ command: 'echo a', folder: dir, branch: 'main', chat: { id: 'c1', branch: 'main' }, runId: 'r1' });
    const b = jobs.start({ command: 'echo b', folder: dir, branch: 'main', chat: { id: 'c1', branch: 'main' }, runId: 'r2' });
    await ended(jobs, a.id);
    await ended(jobs, b.id);
    const t = tabs.open({ jobId: a.id, from: { chat: 'c1', branch: 'main' } });
    assert.equal(t.n, 1);
    assert.equal(jobs.get(a.id).tab, t.id);
    assert.deepEqual(jobs.forChat('c1').map((j) => j.id), [b.id], 'the moved one is the Console\'s now');
    jobs.endChat('c1');
    assert.ok(jobs.get(a.id), 'removing the chat leaves the Console\'s job');
    assert.equal(jobs.get(b.id), null);

    // Far later: finished jobs are tidied away, but not those of an open tab.
    clock += KEEP_MS * 2;
    jobs.tidy();
    assert.ok(jobs.get(a.id));
    // Once the tab is closed they may go, and a tab left with no runs goes too.
    tabs.close(t.id);
    jobs.tidy();
    assert.equal(jobs.get(a.id), null);
    assert.equal(tabs.get(t.id), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(`closed tabs are kept to reopen, the newest ${MAX_CLOSED} unless Settings says otherwise; tab numbers are never reused`, { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  let clock = 1;
  try {
    const jobs = new ChatJobs(dir, { pty: false, now: () => clock });
    const tabs = new ConsoleTabs(dir, jobs, { now: () => clock });
    const made = [];
    for (let i = 0; i < MAX_CLOSED + 2; i++) {
      const j = jobs.start({ command: `echo ${i}`, folder: dir, branch: 'main', source: 'person', tab: `t${i}` });
      await ended(jobs, j.id);
      made.push(tabs.open({ id: `t${i}`, jobId: j.id }));
      clock++;
      tabs.close(`t${i}`);
    }
    assert.equal(tabs.list().length, MAX_CLOSED);
    assert.equal(tabs.get('t0'), null, 'the oldest closed went, with its run');
    assert.equal(jobs.get(made[0].runs[0]), null);
    assert.equal(tabs.reopen('t5').closed, false);
    const j = jobs.start({ command: 'echo new', folder: dir, branch: 'main', source: 'person' });
    assert.equal(tabs.open({ jobId: j.id }).n, MAX_CLOSED + 3);
    assert.equal(cleanTabName('  my\nserver  '), 'my server');
    assert.equal(cleanTabName(''), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude is told each tab with its runs, the version each ran on, and the end of the latest one\'s output', () => {
  const now = Date.parse('2026-12-08T15:00:00');
  const run = (over) => ({ command: 'npm test', branch: 'main', sha: 'abc1234def', dirty: false, status: 'done', exitCode: 0, startedAt: now - 60_000, endedAt: now - 30_000, file: '/d/x.txt', ...over });
  const note = consoleNote([
    {
      n: 1, name: 'tests', closed: false,
      runs: [
        run({ status: 'failed', exitCode: 1, head: 'fff0000', runId: 'r1' }),
        run({ branch: 'fix', sha: 'fff9999aaa', head: 'fff9999aaa', source: 'person', text: 'all 12 passed\n', fresh: true }),
      ],
    },
    { n: 2, name: null, closed: true, runs: [run({ command: 'python train.py --token=s3cret', dirty: true })] },
  ], now);
  assert.match(note, /Tab 1 "tests": `npm test`/);
  assert.match(note, /Run 1, on branch `main` at commit abc1234; the branch is at fff0000 now, started \d\d:\d\d \(approved in a chat\): FAILED with exit code 1/);
  assert.match(note, /Run 2 \(the latest\), on branch `fix` at commit fff9999, still the branch's latest, started \d\d:\d\d \(the person ran it themselves\): finished OK.*\(This is new to you\.\)/);
  assert.match(note, /The latest run's output:\n```\nall 12 passed\n```/);
  assert.match(note, /Closed tabs .*Tab 2: `python train\.py --token=\[hidden\]`, 1 run, the latest on branch `main` at commit abc1234 plus changes not committed yet/);
  assert.match(note, /Whole outputs: run 1 \(commit abc1234 plus changes\): \/d\/x\.txt/);
  assert.match(note, /cannot type to\s+them, stop them or run them again yourself/);
});

test('closed tabs can be removed for good, one or all; open or running tabs are refused', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(dir, { pty: false });
    const tabs = new ConsoleTabs(dir, jobs);
    const gone = [];
    tabs.on('tabGone', (id) => gone.push(id));
    const make = async (id, command) => {
      const j = jobs.start({ command, folder: dir, branch: 'main', source: 'person', tab: id });
      if (!command.startsWith('sleep')) await ended(jobs, j.id);
      return tabs.open({ id, jobId: j.id });
    };
    const a = await make('a', 'echo a');
    const b = await make('b', 'echo b');
    const c = await make('c', 'echo c');
    const live = await make('live', 'sleep 30');
    const saved = jobs.logFile(a.runs[0]);
    assert.ok(fs.existsSync(saved), 'the run\'s output is saved');

    // An open tab can't be removed, nor can one that still runs.
    assert.throws(() => tabs.remove('a'), /Close this tab first/);
    assert.ok(tabs.get('a'));
    assert.throws(() => tabs.remove('live'), /Close this tab first/);
    assert.throws(() => tabs.close('live'), /still running/);
    assert.throws(() => tabs.remove('nope'), /isn't there/);

    // A closed tab goes with its runs, and the page is told.
    tabs.close('a');
    tabs.close('b');
    tabs.close('c');
    tabs.remove('a');
    assert.equal(tabs.get('a'), null);
    assert.equal(jobs.get(a.runs[0]), null, 'its run goes too');
    assert.deepEqual(gone, ['a']);
    assert.ok(tabs.get('b') && tabs.get('c'), 'the others stay');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.existsSync(saved), false, 'its saved output goes too');
    assert.ok(!tabs.list().some((t) => t.id === 'a'), 'Claude is told the Console\'s tabs from this list, so not that one');

    // A closed tab whose run is somehow still going is refused too.
    const running = jobs.start({ command: 'sleep 30', folder: dir, branch: 'main', source: 'person', tab: 'b' });
    tabs.tabs.get('b').runs.push(running.id);
    assert.throws(() => tabs.remove('b'), /still running/);
    assert.deepEqual(tabs.removeClosed(), ['c'], 'Remove all skips what still runs');
    assert.ok(tabs.get('b'));
    assert.ok(tabs.get('live'), 'open tabs are left alone');
    jobs.force(running.id);
    jobs.force(live.runs[0]);
    await ended(jobs, running.id);
    assert.deepEqual(tabs.removeClosed(), ['b']);
    assert.deepEqual(tabs.list().map((t) => t.id), ['live']);
    assert.deepEqual(tabs.removeClosed(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the number of closed tabs kept comes from Settings, and lowering it removes the extra oldest at once', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  let clock = 1;
  let keep = 8;
  try {
    const jobs = new ChatJobs(dir, { pty: false, now: () => clock });
    const tabs = new ConsoleTabs(dir, jobs, { now: () => clock, keepClosed: () => keep });
    const gone = [];
    tabs.on('tabGone', (id) => gone.push(id));
    const made = [];
    for (let i = 0; i < 10; i++) {
      const j = jobs.start({ command: `echo ${i}`, folder: dir, branch: 'main', source: 'person', tab: `t${i}` });
      await ended(jobs, j.id);
      made.push(tabs.open({ id: `t${i}`, jobId: j.id }));
      clock++;
      tabs.close(`t${i}`);
    }
    assert.equal(tabs.list().length, 8, 'the setting, not 40, limits the closed tabs');
    assert.equal(tabs.get('t1'), null);
    assert.ok(tabs.get('t2'));
    keep = 5;
    tabs.tidy(); // what the server does when Settings changes
    assert.deepEqual(tabs.list().map((t) => t.id), ['t5', 't6', 't7', 't8', 't9'], 'the oldest went straight away');
    assert.equal(jobs.get(made[2].runs[0]), null, 'with their saved output');
    assert.ok(gone.includes('t4'), 'and the page is told');
    // open tabs are never pruned, and a tab the person removes still goes on its own
    const j = jobs.start({ command: 'echo open', folder: dir, branch: 'main', source: 'person', tab: 'open' });
    await ended(jobs, j.id);
    tabs.open({ id: 'open', jobId: j.id });
    keep = 5;
    tabs.tidy();
    assert.equal(tabs.list().length, 6);
    assert.equal(tabs.remove('t5'), 't5');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
