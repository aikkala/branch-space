// Run with: npm test
// The shared Console's tabs (server/consoleTabs.js): a job moved there no longer belongs to its chat (removing the chat
// leaves it), the runs of open tabs are kept however old, closed tabs are kept up to a limit, and what Claude is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatJobs, KEEP_MS } from './chatJobs.js';
import { ConsoleTabs, MAX_CLOSED, cleanTabName, consoleNote, runChatWhere, whoRan } from './consoleTabs.js';
import { Chats } from './chat.js';
import { Repo } from './repo.js';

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
  assert.match(note, /Job 1 "tests": `npm test`/);
  assert.match(note, /Run 1, on branch `main` at commit abc1234; the branch is at fff0000 now, started \d\d:\d\d \(approved in a chat\): FAILED with exit code 1/);
  assert.match(note, /Run 2 \(the latest\), on branch `fix` at commit fff9999, still the branch's latest, started \d\d:\d\d \(the person ran it themselves\): finished OK.*\(This is new to you\.\)/);
  assert.match(note, /The latest run's output:\n```\nall 12 passed\n```/);
  assert.match(note, /Closed jobs .*Job 2: `python train\.py --token=\[hidden\]`, 1 run, the latest on branch `main` at commit abc1234 plus changes not committed yet/);
  assert.match(note, /Whole outputs: run 1 \(commit abc1234 plus changes\): \/d\/x\.txt/);
  assert.match(note, /cannot type to them or run them again yourself, and may only ask to\s+stop, close or remove one with a job block when the person asks for it/);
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

test('one finished run of a job can be removed on its own; running or queued ones are refused, and the last run takes the job along', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(dir, { pty: false });
    const tabs = new ConsoleTabs(dir, jobs);
    const gone = [];
    const changed = [];
    tabs.on('tabGone', (id) => gone.push(id));
    tabs.on('tab', (t) => changed.push(t.id));
    const run = async (tab, command) => {
      const j = jobs.start({ command, folder: dir, branch: 'main', source: 'person', tab });
      if (!command.startsWith('sleep')) await ended(jobs, j.id);
      return j.id;
    };
    // An open job with three runs (one still going) and one waiting in the queue.
    const r1 = await run('a', 'echo one');
    tabs.open({ id: 'a', jobId: r1 });
    const r2 = await run('a', 'echo two');
    tabs.addRun('a', r2);
    const queued = jobs.enqueue({ command: 'echo later', branch: 'main', source: 'person', tab: 'a' });
    tabs.addRun('a', queued.id);
    const saved = jobs.logFile(r1);
    assert.ok(fs.existsSync(saved));

    // Waiting in the queue or running: refused, nothing changes.
    assert.throws(() => tabs.removeRun('a', queued.id), /waiting in the queue/);
    jobs.unqueue(queued.id);
    const live = await run('a', 'sleep 30');
    tabs.addRun('a', live);
    assert.throws(() => tabs.removeRun('a', live), /still running/);
    assert.throws(() => tabs.removeRun('a', 'nope'), /isn't in this job/);
    assert.throws(() => tabs.removeRun('nope', r1), /isn't there/);
    assert.deepEqual(tabs.get('a').runs, [r1, r2, queued.id, live]);

    // A finished run goes, with its saved output; the job and its other runs stay, open.
    changed.length = 0;
    assert.deepEqual(tabs.removeRun('a', r1), { removed: r1, tab: 'a', tabGone: false });
    assert.equal(jobs.get(r1), null);
    assert.deepEqual(tabs.get('a').runs, [r2, queued.id, live]);
    assert.equal(tabs.get('a').closed, false);
    assert.ok(changed.includes('a'), 'the page is told the tab changed');
    assert.deepEqual(gone, []);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(fs.existsSync(saved), false, 'its saved output goes too');
    // (Kept so across a restart.)
    assert.deepEqual(new ConsoleTabs(dir, jobs).get('a').runs, [r2, queued.id, live]);

    // The job's last run: the job (its tab) goes with it, open or closed.
    jobs.force(live);
    await ended(jobs, live);
    tabs.removeRun('a', live);
    tabs.removeRun('a', queued.id);
    assert.deepEqual(tabs.removeRun('a', r2), { removed: r2, tab: 'a', tabGone: true });
    assert.equal(tabs.get('a'), null);
    assert.deepEqual(gone, ['a']);
    assert.equal(jobs.get(r2), null);

    // Files Claude made for the person are never removed run by run.
    const b1 = await run('b', 'echo b');
    tabs.open({ id: 'b', jobId: b1 });
    tabs.tabs.get('b').made = 'm-1';
    assert.throws(() => tabs.removeRun('b', b1), /files Claude made/);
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

test('Claude is told which chat a Console run came from, or that the chat was removed', () => {
  const open = [
    { id: 'c-x', branch: 'feature/x', messages: [{ role: 'run', id: 'r1' }, { role: 'later', id: 'l2' }] },
    { id: 'c-main', branch: 'main', messages: [] },
  ];
  const archive = [{ id: 'c-old', branch: 'feature/x' }];
  assert.deepEqual(runChatWhere({ runId: 'r1', chat: { id: 'c-x' } }, open, archive), { where: 'open', branch: 'feature/x' });
  assert.deepEqual(runChatWhere({ laterId: 'l2', chat: { id: 'c-old' } }, open, archive), { where: 'open', branch: 'feature/x' }, 'moved along into the new chat');
  assert.deepEqual(runChatWhere({ runId: 'r-old', chat: { id: 'c-main' } }, open, archive), { where: 'open', branch: 'main' }, 'its chat, though the message went');
  assert.deepEqual(runChatWhere({ runId: 'r5', chat: { id: 'c-old' } }, open, archive), { where: 'closed', branch: 'feature/x' });
  assert.deepEqual(runChatWhere({ runId: 'r7', chat: { id: 'c-gone', branch: 'feature/y' } }, open, archive), { where: 'gone', branch: 'feature/y' });
  assert.equal(runChatWhere({ source: 'person', branch: 'main' }, open, archive), null);

  assert.equal(whoRan({ runId: 'r1', fromChat: { where: 'open', branch: 'feature/x' } }), 'approved in the chat about feature/x');
  assert.equal(whoRan({ laterId: 'l1', fromChat: { where: 'open', branch: 'main' } }), 'set up in the chat about main to run by itself');
  assert.equal(whoRan({ runId: 'r5', fromChat: { where: 'closed', branch: 'feature/x' } }), 'approved in an earlier, closed chat about feature/x');
  assert.equal(whoRan({ runId: 'r7', fromChat: { where: 'gone', branch: 'feature/y' } }), 'approved in a chat that was removed since');
  assert.equal(whoRan({ laterId: 'l7', fromChat: { where: 'gone' } }), 'set up to run by itself in a chat that was removed since');
  assert.equal(whoRan({ source: 'person' }), 'the person ran it themselves');
  assert.equal(whoRan({ runId: 'r1' }), 'approved in a chat', 'where is not known');

  const note = consoleNote([{ n: 1, name: null, closed: false, runs: [
    { command: 'npm test', branch: 'feature/y', status: 'done', exitCode: 0, startedAt: 0, runId: 'r7', fromChat: { where: 'gone', branch: 'feature/y' } },
  ] }]);
  assert.match(note, /Run 1 \(the latest\), .*\(approved in a chat that was removed since\): finished OK/);
});

test('a Console run follows its chat: open, closed with "New chat", then removed (the run stays in the Console)', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  try {
    const dataDir = path.join(dir, 'data');
    const jobs = new ChatJobs(dataDir, { pty: false });
    const tabs = new ConsoleTabs(dataDir, jobs);
    const chats = new Chats(new Repo(dir), dataDir, { bin: 'claude', jobs, console: tabs });
    // The chat about feature/x, where the person approved `echo hi`; its job is then moved to the Console.
    const chat = chats.get('feature/x');
    chat.messages = [{ role: 'user', text: 'run it', at: 1 }, { role: 'run', id: 'r1', command: 'echo hi', status: 'running', at: 2 }];
    const j = jobs.start({ command: 'echo hi', folder: dir, branch: 'feature/x', chat: { id: chat.id, branch: 'feature/x' }, runId: 'r1' });
    await ended(jobs, j.id);
    chats.patchRun('feature/x', 'r1', { jobId: j.id, status: 'done' }, { quiet: true });
    chats.moveToConsole('feature/x', 'r1');
    const whoNow = async () => (await chats.consoleTabsFor())[0].runs[0].fromChat;
    assert.deepEqual(await whoNow(), { where: 'open', branch: 'feature/x' });

    // "New chat": the conversation is kept under Earlier chats.
    chats.reset('feature/x');
    assert.deepEqual(await whoNow(), { where: 'closed', branch: 'feature/x' });
    assert.equal(chats.archive[0].id, chat.id);
    assert.ok(chats.archive[0].messages.some((m) => m.role === 'run' && m.id === 'r1'), 'the message stays in the closed chat, to be found once it is opened again');

    // Removed for good: the job stays in the Console (as before), and Claude is told its chat was removed.
    chats.removeClosed(chat.id);
    assert.ok(jobs.get(j.id), 'the job moved to the Console stays');
    assert.equal(tabs.list().length, 1);
    assert.deepEqual(await whoNow(), { where: 'gone', branch: 'feature/x' });
    assert.match(consoleNote(await chats.consoleTabsFor()), /\(approved in a chat that was removed since\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
