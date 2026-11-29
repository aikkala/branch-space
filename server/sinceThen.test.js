// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockTime, commandOutcome, sinceThen, sinceThenLine } from '../web/src/sinceThen.js';

const at = (h, m) => new Date(2026, 10, 29, h, m).getTime();
const job = { status: 'done', endedAt: at(14, 0) };

test('only the chat after the latest task ended counts', () => {
  const chat = {
    messages: [
      { role: 'user', text: 'during', at: at(13, 50), duringBuild: true },
      { role: 'claude', text: 'before', at: at(13, 55) },
      { role: 'user', text: 'run it', at: at(14, 10) },
      { role: 'run', command: 'npm test', status: 'failed', exitCode: 1, output: 'boom', at: at(14, 11), startedAt: at(14, 11), endedAt: at(14, 12) },
      { role: 'claude', text: 'Fixed **it**', at: at(14, 20) },
      { role: 'run', command: 'npm test', status: 'done', output: 'ok', at: at(14, 21), startedAt: at(14, 21), endedAt: at(14, 32) },
      { role: 'run', command: 'npm run build', status: 'asking', output: '', at: at(14, 25) },
    ],
  };
  const s = sinceThen(chat, job);
  assert.equal(s.messages, 2);
  assert.equal(s.commands.length, 3);
  assert.equal(s.ran, 2);
  assert.equal(s.reply.text, 'Fixed **it**');
  assert.equal(s.lastAt, at(14, 32));
  assert.equal(sinceThenLine(s, at(15, 0)), '2 more messages · 2 commands run · 1 command not run yet · last at 14:32');
});

test('nothing shows without activity after the end, or while Claude still works', () => {
  const chat = { messages: [{ role: 'claude', text: 'x', at: at(13, 0) }] };
  assert.equal(sinceThen(chat, job), null);
  assert.equal(sinceThen({ messages: [] }, job), null);
  assert.equal(sinceThen(undefined, job), null);
  assert.equal(sinceThen({ messages: [{ role: 'user', text: 'x', at: at(15, 0) }] }, { status: 'running', endedAt: null }), null);
  assert.equal(sinceThen({ messages: [{ role: 'user', text: 'x', at: at(15, 0) }] }, { status: 'running', endedAt: at(14, 0) }), null);
});

test('a single message reads in the singular', () => {
  const s = sinceThen({ messages: [{ role: 'user', text: 'hi', at: at(14, 5) }] }, job);
  assert.equal(sinceThenLine(s, at(14, 6)), '1 more message · last at 14:05');
  assert.equal(s.reply, null);
});

test('times from another day carry the date', () => {
  assert.equal(clockTime(at(9, 7), at(20, 0)), '09:07');
  assert.equal(clockTime(new Date(2026, 10, 28, 14, 32).getTime(), at(9, 0)), '28 Nov, 14:32');
  assert.equal(clockTime(new Date(2025, 0, 3, 8, 0).getTime(), at(9, 0)), '3 Jan 2025, 08:00');
});

test('each command says plainly how it went', () => {
  assert.deepEqual(commandOutcome({ status: 'done' }), { word: 'Worked', tone: 'ok' });
  assert.deepEqual(commandOutcome({ status: 'failed', exitCode: 2 }), { word: 'Failed (error code 2)', tone: 'failed' });
  assert.equal(commandOutcome({ status: 'failed' }).word, "Couldn't start");
  assert.equal(commandOutcome({ status: 'running' }).tone, 'running');
  assert.equal(commandOutcome({ status: 'asking' }).word, 'Waiting for your OK');
  assert.equal(commandOutcome({ role: 'later', status: 'waiting' }).word, 'Will run by itself later');
});
