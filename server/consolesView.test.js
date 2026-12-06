// Run with: npm test
// The page's plain-words and list helpers for consoles (web/src/consoles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LONG_MS, consoleChat, consoleFilePath, consoleState, consolesButtonText, followOutput, isLong, withConsole, withoutConsole } from '../web/src/consoles.js';

const now = 1_000_000_000_000;

test('a command counts as long-running after a while, and only while it runs', () => {
  const running = { id: 'long-run', status: 'running', startedAt: now - LONG_MS - 1 };
  assert.equal(isLong(running, now), true);
  assert.equal(isLong({ ...running, startedAt: now - 5000 }, now), false);
  assert.equal(isLong({ ...running, status: 'done' }, now), false, 'only running ones');
});

test('a console says plainly how it is doing', () => {
  assert.deepEqual(consoleState({ status: 'running', startedAt: now - 65_000 }, now), { state: 'Running for 1 min 5 s', tone: 'running' });
  assert.equal(consoleState({ status: 'running', startedAt: now, password: { prompt: 'x', attempt: 1 } }, now).tone, 'asking');
  assert.match(consoleState({ status: 'running', startedAt: now - 3000, stopping: true }, now).state, /Stopping/);
  assert.equal(consoleState({ status: 'done', startedAt: now - 3000, endedAt: now }, now).state, 'Finished in 3 s');
  assert.match(consoleState({ status: 'failed', exitCode: 2, startedAt: now - 3000, endedAt: now }, now).state, /error code 2/);
  assert.match(consoleState({ status: 'failed', exitCode: null, error: 'no such folder', startedAt: now, endedAt: now }, now).state, /no such folder/);
  assert.match(consoleState({ status: 'stopped', note: 'the app stopped while it ran', startedAt: now - 1000, endedAt: now }, now).state, /app stopped/);
});

test('the button counts the running consoles and says when one needs the password', () => {
  assert.equal(consolesButtonText([]), 'Consoles');
  assert.equal(consolesButtonText([{ status: 'done' }]), 'Consoles');
  assert.equal(consolesButtonText([{ status: 'running' }, { status: 'running' }, { status: 'done' }]), 'Consoles · 2 running');
  assert.equal(consolesButtonText([{ status: 'running', password: { attempt: 1 } }]), 'Consoles · password needed');
});

test('a console knows its chat: the one on show, a closed one to reopen, or one closed for good', () => {
  const c = { chat: { id: 'chat-1', branch: 'feature/x' }, branch: 'feature/x' };
  assert.equal(consoleChat(c, { 'feature/x': { id: 'chat-1' } }, []).how, 'open');
  assert.match(consoleChat(c, { 'feature/x': { id: 'chat-1' } }, []).words, /Started from the chat about feature\/x/);
  const closed = consoleChat(c, { 'feature/x': { id: 'chat-2' } }, [{ id: 'chat-1', branch: 'feature/x' }]);
  assert.equal(closed.how, 'closed');
  assert.equal(closed.chatId, 'chat-1');
  assert.match(closed.words, /earlier chat/);
  assert.equal(consoleChat(c, { 'feature/x': { id: 'chat-2' } }, []).how, 'gone');
  assert.match(consoleChat({ ...c, kind: 'later' }, { 'feature/x': { id: 'chat-1' } }).words, /Set up in the chat about feature\/x to run by itself/);
  assert.equal(consoleChat({}, {}).how, 'gone');
});

test('live updates keep the list and the whole output up to date', () => {
  const a = { id: 'a', status: 'running' };
  const b = { id: 'b', status: 'running' };
  let list = withConsole([], a);
  list = withConsole(list, b);
  assert.deepEqual(list.map((c) => c.id), ['b', 'a'], 'new ones on top');
  list = withConsole(list, { ...a, status: 'done' });
  assert.deepEqual(list.map((c) => c.status), ['running', 'done'], 'changed in place');
  assert.deepEqual(withoutConsole(list, 'b').map((c) => c.id), ['a']);
  assert.equal(withConsole(list, null), list);

  // The output grows: the new part is taken from the end sent along.
  assert.equal(followOutput('one\n', { tail: 'one\ntwo\n', outputSize: 8 }), 'one\ntwo\n');
  assert.equal(followOutput('one\n', { tail: 'ne\ntwo\n', outputSize: 8 }), 'one\ntwo\n', 'only the end of it is sent');
  assert.equal(followOutput('one\n', { tail: 'one\n', outputSize: 4 }), 'one\n');
  // It doesn't follow on: fetch it all again.
  assert.equal(followOutput('one\n', { tail: 'xx', outputSize: 100 }), null, 'too much came at once');
  assert.equal(followOutput('one\n', { tail: 'o', outputSize: 1 }), null, 'shorter than before');
  assert.equal(followOutput('one\n', { tail: 'one\ntwo', outputSize: 7, truncated: true }), null, 'its start was cut off');
  assert.equal(followOutput(null, { tail: '', outputSize: 0 }), null);
});

test('a picture\'s address names the console and the file, and changes when the file does', () => {
  assert.equal(consoleFilePath('k 1', { path: 'out/my plot.png', mtime: 42 }), '/api/consoles/k%201/files/out/my%20plot.png?v=42');
});

// ---- one console per branch -------------------------------------------------------------------------------------
import {
  FIRST_NAME, branchTerminals, consoleEntries, consoleLayout, isQuietStep, quietSummary, runningMergeWords, runningOn,
  sideBySide, terminalBusy, terminalGroups, terminalOfRun, withTerminal, withoutTerminal,
} from '../web/src/consoles.js';

test("a console shows, in order, the commands from the chat, notes and Claude's steps, folded so it isn't a firehose", () => {
  const runs = [{ id: 'r1', command: 'npm start', startedAt: now + 50, status: 'running' }];
  const notes = [{ id: 'n1', at: now + 80, text: 'Work from feature/x was added here.', kind: 'merge' }];
  const read = (id, at, file) => ({ id, kind: 'ran', tool: 'Read', title: `Read: ${file}`, at });
  const build = {
    jobId: 'j1',
    dropped: 0,
    steps: [
      { id: 's1', kind: 'said', text: 'Let me look around.', at: now + 10 },
      read('a', now + 11, 'a.js'),
      read('b', now + 12, 'b.js'),
      { id: 'g', kind: 'ran', tool: 'Grep', title: 'Search: items', at: now + 13 },
      { id: 'c1', kind: 'ran', tool: 'Bash', command: 'npm test', output: 'ok', at: now + 20 },
      { id: 'e', kind: 'ran', tool: 'Edit', title: 'Edit: a.js', at: now + 60 },
      read('c', now + 90, 'c.js'),
    ],
  };
  const entries = consoleEntries({ runs, notes, build, jobStart: now, task: 'Add search' });
  assert.deepEqual(entries.map((e) => e.kind), ['claude-start', 'said', 'quiet', 'step', 'run', 'quiet', 'note', 'quiet']);
  assert.equal(entries[0].task, 'Add search');
  assert.deepEqual(entries[2].steps.map((s) => s.id), ['a', 'b', 'g'], 'reading and searching fold into one line');
  assert.equal(quietSummary(entries[2].steps), 'looked at 2 files, searched once');
  assert.equal(entries[3].step.command, 'npm test', 'real commands each have their own line');
  assert.equal(entries[4].run.id, 'r1', 'a command from the chat sits where it happened');
  assert.equal(quietSummary(entries[5].steps), 'changed 1 file');
  assert.equal(isQuietStep(build.steps[4]), false);
  assert.equal(quietSummary([...Array(12)].map((_, i) => read(`r${i}`, 0, i))), 'looked at 12 files');

  // Steps rebuilt from a log (no time of their own) follow the start of the work, in order.
  const rebuilt = consoleEntries({ build: { jobId: 'j', steps: [{ id: 'x', kind: 'ran', tool: 'Bash', command: 'ls' }, { id: 'y', kind: 'said', text: 'done' }] }, jobStart: now, runs: [{ id: 'later', startedAt: now + 1 }] });
  assert.deepEqual(rebuilt.map((e) => e.kind), ['claude-start', 'step', 'said', 'run']);

  // Clearing leaves out what came before, but never a command still running.
  const cleared = consoleEntries({ runs: [...runs, { id: 'old', startedAt: now, status: 'done' }], notes, clearedAt: now + 100 });
  assert.deepEqual(cleared.map((e) => e.id), ['run-r1']);
  assert.deepEqual(consoleEntries({}), []);
});

test("a branch's consoles: its first one even before anything ran, side by side when they fit, else tabs", () => {
  const terminals = [
    { id: 't2', branch: 'main', name: 'server', createdAt: 2 },
    { id: 't1', branch: 'main', name: FIRST_NAME, first: true, createdAt: 1 },
    { id: 't3', branch: 'feature/x', name: FIRST_NAME, first: true, createdAt: 3 },
    { id: 't4', branch: 'main', name: 'old', createdAt: 0, gone: { at: 5, merged: true } },
  ];
  assert.deepEqual(branchTerminals(terminals, 'main').map((t) => t.id), ['t1', 't2'], 'first one first, closed ones left out');
  assert.deepEqual(branchTerminals([], 'feature/y'), [{ id: null, branch: 'feature/y', name: FIRST_NAME, first: true, notes: [], createdAt: 0 }]);

  assert.equal(sideBySide(380, false), 1, 'the branch panel is narrow');
  assert.equal(sideBySide(1100, false), 3);
  assert.equal(sideBySide(5000, false), 3, 'at most three');
  assert.equal(sideBySide(1100, true), 1, 'one at a time on a phone');
  const list = branchTerminals(terminals, 'main');
  assert.deepEqual(consoleLayout(list, null, 2), { tabs: false, shown: list, active: 't1' });
  assert.deepEqual(consoleLayout(list, 't2', 1), { tabs: true, shown: [list[1]], active: 't2' });
  assert.equal(consoleLayout([...list, { id: 'x' }, { id: 'y' }], 't2', 3).tabs, true, 'beyond three, tabs');

  assert.deepEqual(withTerminal([terminals[0]], { ...terminals[0], name: 'web' }).map((t) => t.name), ['web']);
  assert.deepEqual(withTerminal([], terminals[0]).length, 1);
  assert.deepEqual(withoutTerminal(terminals, 't2').map((t) => t.id), ['t1', 't3', 't4']);
});

test('the Consoles list: running ones first, then free ones, and those of closed branches under "Earlier"', () => {
  const terminals = [
    { id: 't1', branch: 'main', name: FIRST_NAME, first: true, createdAt: 1 },
    { id: 't2', branch: 'main', name: 'server', createdAt: 2 },
    { id: 't3', branch: 'feature/x', name: FIRST_NAME, first: true, createdAt: 3, gone: { at: 9, merged: true } },
  ];
  const runs = [
    { id: 'a', terminal: 't2', branch: 'main', command: 'npm start', status: 'running', startedAt: 5 },
    { id: 'b', terminal: 't1', branch: 'main', command: 'npm test', status: 'done', startedAt: 4, endedAt: 6 },
    { id: 'c', terminal: 't3', branch: 'feature/x', command: 'ls', status: 'done', startedAt: 1, endedAt: 2 },
  ];
  const g = terminalGroups(terminals, runs);
  assert.deepEqual(g.running.map((i) => [i.t.id, i.busy.id]), [['t2', 'a']]);
  assert.deepEqual(g.open.map((i) => i.t.id), ['t1']);
  assert.deepEqual(g.earlier.map((i) => i.t.id), ['t3']);
  assert.equal(terminalBusy(terminals[1], runs).id, 'a');
  assert.equal(terminalBusy(terminals[0], runs), null);
  assert.equal(terminalOfRun('b', runs, terminals).id, 't1');
  assert.equal(terminalOfRun('nope', runs, terminals), null);

  // Merging into a branch where something runs asks first.
  assert.deepEqual(runningOn('main', runs).map((r) => r.id), ['a']);
  assert.deepEqual(runningOn('feature/x', runs), []);
  const words = runningMergeWords('main', 'main', runningOn('main', runs));
  assert.equal(words.text, 'A command is still running on the main line. Merge anyway, or wait until it finishes?');
  assert.match(runningMergeWords('feature/y', 'main', [{}, {}]).text, /^2 commands are still running on feature\/y\. Merge anyway, or wait until they finish\?$/);
});
