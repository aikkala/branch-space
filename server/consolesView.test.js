// Run with: npm test
// The page's plain-words and list helpers for consoles (web/src/consoles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EARLIER_MS, LONG_MS, consoleChat, consoleFilePath, consoleGroups, consoleState, consolesButtonText, followOutput, isLong, withConsole, withoutConsole } from '../web/src/consoles.js';

const now = 1_000_000_000_000;

test('the list puts running consoles first (long-running ones on top), then finished ones, and older ones under "Earlier"', () => {
  const list = [
    { id: 'new-run', status: 'running', startedAt: now - 5000 },
    { id: 'long-run', status: 'running', startedAt: now - LONG_MS - 1 },
    { id: 'just-done', status: 'done', startedAt: now - 9000, endedAt: now - 1000 },
    { id: 'failed', status: 'failed', startedAt: now - 9000, endedAt: now - 2000 },
    { id: 'old', status: 'stopped', startedAt: now - EARLIER_MS * 3, endedAt: now - EARLIER_MS - 1 },
  ];
  const g = consoleGroups(list, now);
  assert.deepEqual(g.running.map((c) => c.id), ['long-run', 'new-run']);
  assert.deepEqual(g.recent.map((c) => c.id), ['just-done', 'failed']);
  assert.deepEqual(g.earlier.map((c) => c.id), ['old']);
  assert.equal(isLong(list[1], now), true);
  assert.equal(isLong(list[0], now), false);
  assert.equal(isLong({ ...list[1], status: 'done' }, now), false, 'only running ones');
  assert.deepEqual(consoleGroups([], now), { running: [], recent: [], earlier: [] });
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
