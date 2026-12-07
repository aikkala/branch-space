// Run with: npm test
// The page's plain-words and list helpers for consoles (web/src/consoles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LONG_MS, consoleFilePath, consoleState, consolesButtonText, followOutput, isLong, withConsole, withoutConsole } from '../web/src/consoles.js';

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

test('the top bar counts the running programs and says when one needs the password', () => {
  assert.equal(consolesButtonText([]), '0 running');
  assert.equal(consolesButtonText([{ status: 'running' }]), '1 running');
  assert.equal(consolesButtonText([{ status: 'running' }, { status: 'running' }, { status: 'done' }]), '2 running');
  assert.equal(consolesButtonText([{ status: 'running' }], 1), '2 running', 'an open full terminal counts too');
  assert.equal(consolesButtonText([{ status: 'running', password: { attempt: 1 } }]), 'Password needed');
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

// ---- each chat's consoles -----------------------------------------------------------------------------------------
import {
  FIRST_NAME, RUNNING_QUESTION, activeTerminal, chatRunning, chatTerminals, consoleEntries, isQuietStep, quietSummary,
  runningManyQuestion, runningMark, runningMergeWords, runningOn, runningPrograms, seenWords, terminalBusy, terminalOfRun,
  withTerminal, withoutTerminal,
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

test("a chat's consoles: only its own, its first one first, and one to show even before anything ran", () => {
  const terminals = [
    { id: 't2', branch: 'main', chat: 'c1', name: 'server', createdAt: 2 },
    { id: 't1', branch: 'main', chat: 'c1', name: FIRST_NAME, first: true, createdAt: 1 },
    { id: 't5', branch: 'main', chat: 'c2', name: FIRST_NAME, first: true, createdAt: 4 },
    { id: 't3', branch: 'feature/x', chat: 'c3', name: FIRST_NAME, first: true, createdAt: 3 },
    { id: 't4', branch: 'main', chat: 'c1', name: 'old', createdAt: 0, gone: { at: 5, merged: true } },
  ];
  assert.deepEqual(chatTerminals(terminals, 'main', 'c1').map((t) => t.id), ['t1', 't2'], 'first one first, closed ones and other chats left out');
  assert.deepEqual(chatTerminals(terminals, 'main', 'c2').map((t) => t.id), ['t5']);
  assert.deepEqual(chatTerminals([], 'feature/y', 'c9'), [{ id: null, branch: 'feature/y', chat: 'c9', name: FIRST_NAME, first: true, share: true, notes: [], createdAt: 0 }],
    'a new chat shows its first console, shared with Claude as a new one would be');
  assert.equal(chatTerminals(terminals, 'main', null)[0].id, null, 'a chat not made yet has none of its own');

  const list = chatTerminals(terminals, 'main', 'c1');
  assert.equal(activeTerminal(list, 't2').id, 't2');
  assert.equal(activeTerminal(list, 'gone-one').id, 't1', 'the first one when the one picked is gone');
  assert.equal(activeTerminal([], null), null);

  assert.deepEqual(withTerminal([terminals[0]], { ...terminals[0], name: 'web' }).map((t) => t.name), ['web']);
  assert.deepEqual(withTerminal([], terminals[0]).length, 1);
  assert.deepEqual(withoutTerminal(terminals, 't2').map((t) => t.id), ['t1', 't5', 't3', 't4']);
});

test('a chat with a running program is marked, and removing it asks first', () => {
  const terminals = [
    { id: 't1', branch: 'main', chat: 'c1', name: FIRST_NAME, first: true },
    { id: 't2', branch: 'main', chat: 'c1', name: 'server' },
    { id: 't3', branch: 'main', chat: 'c2', name: FIRST_NAME, first: true, full: { since: 3 } },
    { id: 't4', branch: 'feature/x', chat: 'c3', name: FIRST_NAME, first: true },
  ];
  const runs = [
    { id: 'a', terminal: 't2', branch: 'main', command: 'npm start', status: 'running', startedAt: 5 },
    { id: 'b', terminal: 't1', branch: 'main', command: 'npm test', status: 'done', startedAt: 4, endedAt: 6 },
    { id: 'c', terminal: 't4', branch: 'feature/x', command: 'ls', status: 'done', startedAt: 1, endedAt: 2 },
  ];
  assert.equal(chatRunning('c1', terminals, runs), 1);
  assert.equal(chatRunning('c2', terminals, runs), 1, 'an open full terminal counts');
  assert.equal(chatRunning('c3', terminals, runs), 0);
  assert.equal(chatRunning(null, terminals, runs), 0);
  assert.equal(runningMark(1), '1 running');
  assert.equal(runningMark(0), '');
  assert.equal(RUNNING_QUESTION, 'A program is still running in this chat. Stop it and remove the chat?');
  assert.equal(runningManyQuestion(0), null);
  assert.match(runningManyQuestion(1), /one of these chats/);
  assert.match(runningManyQuestion(3), /in 3 of these chats/);

  assert.equal(terminalBusy(terminals[1], runs).id, 'a');
  assert.equal(terminalBusy(terminals[0], runs), null);
  assert.equal(terminalOfRun('b', runs, terminals).id, 't1');
  assert.equal(terminalOfRun('nope', runs, terminals), null);
});

test('the overview of running programs: every chat\'s, oldest first, each knowing its chat', () => {
  const terminals = [
    { id: 't1', branch: 'main', chat: 'c1', name: 'server' },
    { id: 't2', branch: 'main', chat: 'old', name: FIRST_NAME, first: true, full: { since: 1 } },
    { id: 't3', branch: 'feature/x', chat: 'gone', name: FIRST_NAME, first: true },
  ];
  const runs = [
    { id: 'a', terminal: 't1', branch: 'main', command: 'npm start', status: 'running', startedAt: 5 },
    { id: 'b', terminal: 't3', branch: 'feature/x', command: 'sleep 100', status: 'running', startedAt: 3 },
    { id: 'c', terminal: 't1', branch: 'main', command: 'ls', status: 'done', startedAt: 1 },
  ];
  const rows = runningPrograms(terminals, runs, { main: { id: 'c1' } }, [{ id: 'old', branch: 'main' }]);
  assert.deepEqual(rows.map((r) => [r.key, r.chat.how]), [['full-t2', 'closed'], ['run-b', 'none'], ['run-a', 'open']]);
  assert.equal(rows[2].t.name, 'server');
  assert.deepEqual(runningPrograms([], []), []);
});

test('every console tab says whether Claude can see it', () => {
  assert.deepEqual([seenWords(true).on, seenWords(true).label], [true, 'Claude sees']);
  assert.deepEqual([seenWords(false).on, seenWords(false).label], [false, 'Private']);
  assert.match(seenWords(true).title, /blanked/);
});

test('merging into a branch where something runs, in any chat, asks first', () => {
  const runs = [
    { id: 'a', terminal: 't2', branch: 'main', chat: { id: 'c1' }, status: 'running' },
    { id: 'b', terminal: 't9', branch: 'main', chat: { id: 'c2' }, status: 'running' },
    { id: 'c', terminal: 't3', branch: 'feature/x', status: 'done' },
  ];
  assert.deepEqual(runningOn('main', runs).map((r) => r.id), ['a', 'b'], 'both chats count');
  assert.deepEqual(runningOn('feature/x', runs), []);
  const words = runningMergeWords('main', 'main', runningOn('main', runs).slice(0, 1));
  assert.equal(words.text, 'A command is still running on the main line. Merge anyway, or wait until it finishes?');
  assert.match(runningMergeWords('feature/y', 'main', [{}, {}]).text, /^2 commands are still running on feature\/y\. Merge anyway, or wait until they finish\?$/);
});
