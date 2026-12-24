// Run with: npm test
// A job's card shows its output as its terminal would (see web/src/jobScreen.js): colours, progress bars redrawn in
// place, erased lines, and pieces that end mid-sequence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JobScreen, colour256, outputFits, styleLook } from '../web/src/jobScreen.js';
import { jobCard } from '../web/src/chatRun.js';
import { chatRunning } from '../web/src/consoles.js';

const shown = (...pieces) => {
  const s = new JobScreen();
  for (const p of pieces) s.write(p);
  return s;
};

test('a progress bar redrawn with carriage returns shows only its latest state', () => {
  assert.equal(shown('Downloading\r\n', '\r 10%', '\r 50%', '\r100%\r\n', 'done\r\n').text(), 'Downloading\n100%\ndone');
  // A shorter redraw erases the rest of the line with ESC[K.
  assert.equal(shown('loading model.....\r\x1b[Kready\n').text(), 'ready');
  // Without ESC[K, what was longer stays, as in a terminal.
  assert.equal(shown('abcdef\rxy\n').text(), 'xycdef');
  // Backspaces and tabs.
  assert.equal(shown('ab\bc\tx\n').text(), 'ac      x');
});

test('several progress bars redrawn in place by moving the cursor up stay on their lines', () => {
  const s = shown('a  0%\nb  0%\n', '\x1b[2A\ra 50%\n\rb 20%\n', '\x1b[2A\ra100%\n\rb100%\n', 'finished\n');
  assert.equal(s.text(), 'a100%\nb100%\nfinished');
});

test('colours and bold come through as styled runs; reset ends them', () => {
  const s = shown('\x1b[1;31mERROR\x1b[0m: bad \x1b[38;5;208morange\x1b[39m \x1b[38;2;10;20;30mexact\x1b[m\n');
  const parts = s.segments(s.lines[0]);
  assert.deepEqual(parts.map((p) => p.text), ['ERROR', ': bad ', 'orange', ' ', 'exact']);
  assert.deepEqual(styleLook(parts[0].style), { className: 'ansi-fg-1 ansi-bold', css: {} });
  assert.deepEqual(styleLook(parts[1].style), { className: '', css: {} });
  assert.deepEqual(styleLook(parts[2].style), { className: '', css: { color: colour256(208) } });
  assert.deepEqual(styleLook(parts[4].style), { className: '', css: { color: 'rgb(10,20,30)' } });
  assert.equal(colour256(9), 9, 'the basic colours are the theme\'s');
  assert.equal(colour256(232), 'rgb(8,8,8)');
  assert.deepEqual(styleLook(shown('\x1b[7mx').segments(shown('\x1b[7mx').lines[0])[0].style).className, 'ansi-inverse-fg ansi-inverse-bg');
});

test('a sequence split between two pieces of output is read whole; links and titles show only their text', () => {
  assert.equal(shown('\x1b[3', '2mgreen\x1b', '[0m\n').text(), 'green');
  assert.equal(shown('\x1b]0;my title\x07see \x1b]8;;https://example.com\x1b\\the docs\x1b]8;;\x1b\\\n').text(), 'see the docs');
});

test('clearing the screen starts a fresh one below, so what came before can still be read; old lines go beyond the limit', () => {
  const s = shown('first run\n', '\x1b[2J\x1b[H', 'second\n');
  assert.equal(s.text(), 'first run\nsecond');
  const small = new JobScreen({ maxLines: 3 });
  small.write('1\n2\n3\n4\n5\n');
  assert.equal(small.text(), '4\n5');
  assert.equal(small.dropped, 3);
});

test('the card adds new output only where it follows what it has, and fetches again when some went missing', () => {
  assert.equal(outputFits(null, 0, 5), 'wait');
  assert.equal(outputFits(10, 10, 5), 'add');
  assert.equal(outputFits(10, 2, 5), 'skip');
  assert.equal(outputFits(10, 8, 5), 'part');
  assert.equal(outputFits(10, 12, 5), 'reload');
});

test('a job\'s card says how it stands in plain words: running, finished OK, failed with its exit code, stopped', () => {
  const t = Date.parse('2026-12-08T10:00:00');
  const m = { role: 'run', jobId: 'j1', startedAt: t };
  assert.equal(jobCard({ ...m, status: 'running' }, null, t + 5000).state, 'Running… 5 s');
  // (Its label says "Stopping:" already, so the state doesn't say it again.)
  const stopping = jobCard({ ...m, status: 'running' }, { stopping: true }, t + 5000);
  assert.equal(stopping.label, 'Stopping:');
  assert.match(stopping.state, /^Asked to stop/);
  assert.match(jobCard({ ...m, status: 'running' }, { password: { prompt: 'Password' } }, t + 5000).state, /Waiting for you to type a password/);
  assert.match(jobCard({ ...m, status: 'running' }, { waiting: { question: 'Go on? [y/n]' } }, t + 5000).state, /Waiting for your answer below/);
  assert.deepEqual(jobCard({ ...m, status: 'done', endedAt: t + 3000 }), { label: 'Ran:', state: 'Finished OK in 3 s.', tone: 'ok' });
  assert.deepEqual(jobCard({ ...m, status: 'failed', exitCode: 2, endedAt: t + 4000 }), { label: 'Ran:', state: 'Failed (exit code 2) after 4 s.', tone: 'failed' });
  assert.equal(jobCard({ ...m, status: 'failed', exitCode: null, error: 'No such folder' }).state, 'No such folder');
  assert.equal(jobCard({ ...m, status: 'stopped', endedAt: t + 1000 }).tone, 'off');
  assert.equal(jobCard({ ...m, status: 'asking' }).label, 'Claude wants to run:');
});

test('"Earlier chats" counts a chat\'s running jobs as something still running there', () => {
  const jobs = [{ status: 'running', chat: { id: 'c1' } }, { status: 'done', chat: { id: 'c1' } }, { status: 'running', chat: { id: 'c2' } }];
  assert.equal(chatRunning('c1', jobs), 1);
  assert.equal(chatRunning('c3', jobs), 0);
  // A job moved to the Console no longer belongs to its chat.
  assert.equal(chatRunning('c2', [{ status: 'running', chat: { id: 'c2' }, tab: 't-1' }]), 0);
});
