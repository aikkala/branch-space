// Run with: npm test
// A job's two views, Log and Terminal (see web/src/jobView.js and JobTerminal.jsx): which jobs can show a terminal,
// which view each job shows, keys sent in the order they were pressed, and the terminal's colours from the theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANSI_NAMES, canTerminal, cutKeys, jobViewOf, keySender, LOG, MAX_SEND, onJobViews, rememberView, setJobView, TERMINAL, termTheme, usualView } from '../web/src/jobView.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** A stand-in for the browser's sessionStorage. */
function store() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}

test('only a job that runs or ran in a pseudo-terminal can show a Terminal view (not one still waiting in the queue)', () => {
  assert.equal(canTerminal({ pty: true, status: 'running' }), true);
  assert.equal(canTerminal({ pty: true, status: 'done' }), true, 'a finished one shows how it ended');
  assert.equal(canTerminal({ pty: false, status: 'running' }), false, 'plain pipes (Windows, no Python 3): no terminal to show');
  assert.equal(canTerminal({ pty: false, status: 'queued' }), false);
  assert.equal(canTerminal(null), false);
});

test('each job remembers its view, Log by default; the same choice shows wherever the job is, and only the latest are kept', () => {
  const s = store();
  let heard = 0;
  const stop = onJobViews(() => heard++);
  assert.equal(jobViewOf('j-1', s), LOG);
  setJobView('j-1', TERMINAL, s);
  assert.equal(jobViewOf('j-1', s), TERMINAL);
  assert.equal(jobViewOf('j-2', s), LOG);
  assert.equal(heard, 1, 'every place showing the job hears of it');
  setJobView('j-1', LOG, s);
  assert.equal(jobViewOf('j-1', s), LOG);
  stop();
  setJobView('j-1', TERMINAL, s);
  assert.equal(heard, 2);
  assert.deepEqual(JSON.parse(s.getItem('branch-space:job-views')), [['j-1', TERMINAL]]);
  // Only the latest choices are kept, the Log view (the usual one) never.
  let list = [];
  for (let i = 0; i < 5; i++) list = rememberView(list, `j-${i}`, TERMINAL, 3);
  assert.deepEqual(list.map((e) => e[0]), ['j-2', 'j-3', 'j-4']);
  assert.deepEqual(rememberView(list, 'j-3', LOG, 3).map((e) => e[0]), ['j-2', 'j-4']);
  assert.deepEqual(rememberView(list, 'j-2', TERMINAL, 3).map((e) => e[0]), ['j-3', 'j-4', 'j-2'], 'picked again: now the latest');
});

test('keys go to the job in the order pressed: one request at a time, what is pressed meanwhile with the next, a big paste in pieces', async () => {
  const sent = [];
  const waits = [];
  const sender = keySender((data) => {
    sent.push(data);
    return new Promise((resolve, reject) => waits.push({ resolve, reject }));
  });
  sender.push('l');
  await Promise.resolve();
  sender.push('s');
  sender.push(' -l\r');
  assert.deepEqual(sent, ['l'], 'the next waits for the one before');
  waits.shift().resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['l', 's -l\r']);
  // A failed request (the job had just ended) doesn't stop the rest.
  sender.push('x');
  waits.shift().reject(new Error('That job has finished.'));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, ['l', 's -l\r', 'x']);
  waits.shift().resolve();
  await new Promise((r) => setTimeout(r, 0));
  // A paste bigger than one request takes goes in pieces, in order.
  sender.push('a'.repeat(MAX_SEND + 5));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.at(-1).length, MAX_SEND);
  waits.shift().resolve();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.at(-1).length, 5);
  waits.shift().resolve();
  await new Promise((r) => setTimeout(r, 0));
  // Stopped (the view closed): nothing more goes.
  sender.push('later');
  sender.stop();
  sender.push('more');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.at(-1), 'later', 'what was already on its way goes; nothing after');
});

test('a paste is never cut in the middle of a character', () => {
  const smile = '\u{1F600}';
  const [a, b] = cutKeys(`ab${smile}`, 3);
  assert.equal(a, 'ab');
  assert.equal(b, smile);
  assert.deepEqual(cutKeys('short', 10), ['short', '']);
});

test('the terminal\'s colours come from the page\'s theme, as CSS variables in styles.css', () => {
  const vars = { '--c-term-bg': ' #0a0d18', '--c-term-fg': '#c9d1e8', '--c-term-cursor': '#fff', '--c-term-selection': 'rgba(1, 2, 3, 0.3)', '--c-ansi-1': '#f2777a', '--c-ansi-12': '#a4c4ff' };
  const theme = termTheme((name) => vars[name] ?? '');
  assert.equal(theme.background, '#0a0d18');
  assert.equal(theme.cursorAccent, '#0a0d18');
  assert.equal(theme.foreground, '#c9d1e8');
  assert.equal(theme.selectionBackground, 'rgba(1, 2, 3, 0.3)');
  assert.equal(theme.red, '#f2777a');
  assert.equal(theme.brightBlue, '#a4c4ff');
  assert.equal('green' in theme, false, 'what the theme doesn\'t set is left to xterm.js');
  // Every variable it reads is set in styles.css.
  const css = fs.readFileSync(path.join(here, '..', 'web', 'src', 'styles.css'), 'utf8');
  for (const name of ['--c-term-bg', '--c-term-fg', '--c-term-cursor', '--c-term-selection', '--c-term-scrollbar', '--c-term-scrollbar-hover', ...ANSI_NAMES.map((_, i) => `--c-ansi-${i}`)]) {
    assert.match(css, new RegExp(`${name}:`), name);
  }
});

test('a job waiting to be typed to says where: the answer box below in the Log view, its terminal in the Terminal view', async () => {
  const { jobCard } = await import('../web/src/chatRun.js');
  const m = { status: 'running', startedAt: 0 };
  const job = { status: 'running', waiting: { question: 'Go on?' } };
  assert.match(jobCard(m, job, 5000).state, /Waiting for your answer below/);
  assert.match(jobCard(m, job, 5000, [], false, true).state, /Waiting for you to type in its terminal/);
  assert.match(jobCard(m, { ...job, password: { prompt: 'Password' } }, 5000, [], false, true).state, /password below/, 'a password still has its box');
});

test('a terminal shows its Terminal view until the person picks Log; other jobs their Log view', () => {
  assert.equal(usualView({ id: 'j-t', terminal: 'bash' }), TERMINAL);
  assert.equal(usualView({ id: 'j-c', command: 'npm test' }), LOG);
  assert.equal(usualView(null), LOG);
  const s = store();
  assert.equal(jobViewOf('j-t', s, TERMINAL), TERMINAL, 'a terminal starts in its Terminal view');
  setJobView('j-t', LOG, s, TERMINAL);
  assert.equal(jobViewOf('j-t', s, TERMINAL), LOG, 'Log, once picked, is remembered for it');
  setJobView('j-t', TERMINAL, s, TERMINAL);
  assert.equal(jobViewOf('j-t', s, TERMINAL), TERMINAL);
  assert.ok(!JSON.parse(s.getItem('branch-space:job-views')).some((e) => e[0] === 'j-t'), 'its usual view isn\'t kept');
  assert.deepEqual(rememberView([], 'j-t', LOG, 3, TERMINAL), [['j-t', LOG]]);
});
