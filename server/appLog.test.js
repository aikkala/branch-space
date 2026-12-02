import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  MAX_LOG_BYTES,
  appendLog,
  captureConsole,
  formatEntry,
  lineWriter,
  logFile,
  openLogFd,
  parseLog,
  readLog,
} from './appLog.js';
import { failedRequestMessage, logAsText, problemCount, sourceLabel, whenText } from '../web/src/appLog.js';

const tmpLog = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-applog-')), 'logs', 'app.log');

test('the log is kept in Branch Space\'s own folder', () => {
  const before = process.env.BRANCH_SPACE_LOG_FILE;
  delete process.env.BRANCH_SPACE_LOG_FILE;
  try {
    assert.equal(logFile('/home/x/.branch-space'), path.join('/home/x/.branch-space', 'logs', 'app.log'));
  } finally {
    if (before !== undefined) process.env.BRANCH_SPACE_LOG_FILE = before;
  }
});

test('entries are written with their time, source and level, and read back in order', () => {
  const file = tmpLog();
  appendLog({ source: 'server', text: 'branch-space: http://127.0.0.1:3001', at: new Date('2026-12-02T10:00:00Z') }, file);
  appendLog({ source: 'command', level: 'error', text: 'could not be installed', at: new Date('2026-12-02T10:01:00Z') }, file);
  assert.match(fs.readFileSync(file, 'utf8'), /^2026-12-02T10:00:00.000Z \[server\] info: branch-space/);
  assert.deepEqual(readLog({ file }), [
    { at: '2026-12-02T10:00:00.000Z', source: 'server', level: 'info', text: 'branch-space: http://127.0.0.1:3001' },
    { at: '2026-12-02T10:01:00.000Z', source: 'command', level: 'error', text: 'could not be installed' },
  ]);
  assert.deepEqual(readLog({ file, problems: true }).map((e) => e.text), ['could not be installed']);
  assert.deepEqual(readLog({ file, limit: 1 }).map((e) => e.text), ['could not be installed']);
});

test('an entry over several lines (a stack trace) stays one entry', () => {
  const text = formatEntry({ source: 'server', level: 'error', text: 'Error: boom\n    at x (a.js:1:1)', at: new Date(0) });
  const [e] = parseLog(text);
  assert.equal(e.text, 'Error: boom\n    at x (a.js:1:1)');
  // Written line by line (by the branch-space command or self-host.sh): indented lines join the entry before them.
  const lines = [
    '2026-12-02T10:00:00.000Z [server] error: Error: boom',
    '2026-12-02T10:00:00.000Z [server] error:     at x (a.js:1:1)',
    '2026-12-02T10:00:01.000Z [server] info: next',
  ].join('\n');
  assert.deepEqual(parseLog(lines).map((x) => x.text), ['Error: boom\n    at x (a.js:1:1)', 'next']);
  // Raw output (from git or npm during an update) belongs to the entry before it.
  assert.deepEqual(parseLog('2026-12-02T10:00:00.000Z [command] info: installing…\nnpm ERR! code E404\n').map((x) => x.text),
    ['installing…\nnpm ERR! code E404']);
});

test('a big log moves to app.log.1 and both are read', () => {
  const file = tmpLog();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatEntry({ source: 'server', text: 'old', at: new Date(0) }) + 'x'.repeat(MAX_LOG_BYTES));
  appendLog({ source: 'server', text: 'new' }, file);
  assert.ok(fs.existsSync(`${file}.1`));
  assert.ok(fs.statSync(file).size < 200);
  const texts = readLog({ file }).map((e) => e.text);
  assert.equal(texts[0].startsWith('old'), true);
  assert.equal(texts.at(-1), 'new');
});

test('a log that cannot be written does not stop the app', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-applog-')), 'not-a-dir');
  fs.writeFileSync(file, '');
  assert.doesNotThrow(() => appendLog({ source: 'server', text: 'x' }, path.join(file, 'app.log')));
  assert.equal(openLogFd(path.join(file, 'app.log')), null);
  assert.deepEqual(readLog({ file: path.join(file, 'nothing.log') }), []);
});

test('what the console prints goes to the log too, and still prints', () => {
  const file = tmpLog();
  const printed = [];
  const original = console.error;
  console.error = (...a) => printed.push(a.join(' '));
  const undo = captureConsole({ source: 'server', file });
  try {
    console.error('POST /api/update failed:', new Error('The app is already up to date'));
  } finally {
    undo();
    console.error = original;
  }
  assert.equal(printed.length, 1);
  const [e] = readLog({ file });
  assert.equal(e.level, 'error');
  assert.match(e.text, /^POST \/api\/update failed: Error: The app is already up to date/);
});

test('output arriving in pieces becomes one entry per line', () => {
  const file = tmpLog();
  const echoed = [];
  const write = lineWriter({ source: 'server', level: 'error', file, echo: (c) => echoed.push(String(c)) });
  write(Buffer.from('first li'));
  write('ne\n\nsecond');
  write.end();
  assert.deepEqual(readLog({ file }).map((e) => [e.level, e.text]), [['error', 'first line'], ['error', 'second']]);
  assert.equal(echoed.join(''), 'first line\n\nsecond');
});

test('a server that stops while starting has its error kept (as the branch-space command keeps it)', () => {
  const file = tmpLog();
  // What the command does with the server's stderr: a crash before any of the server's own code runs.
  const r = spawnSync(process.execPath, ['-e', 'throw new Error("Cannot find package express")'], { encoding: 'utf8' });
  const write = lineWriter({ source: 'server', level: 'error', file });
  write(r.stderr);
  write.end();
  const problems = readLog({ file, problems: true });
  assert.ok(problems.some((e) => e.text.includes('Cannot find package express')));
});

test('command output can go straight into the log file', () => {
  const file = tmpLog();
  appendLog({ source: 'command', text: 'branch-space: installing the new version…' }, file);
  const fd = openLogFd(file);
  spawnSync(process.execPath, ['-e', 'console.error("npm ERR! network")'], { stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  const [e] = readLog({ file });
  assert.equal(e.text, 'branch-space: installing the new version…\nnpm ERR! network');
});

test('the page says plainly when Branch Space did not answer', () => {
  assert.match(failedRequestMessage(502, 'Bad Gateway'), /^Branch Space didn't answer \(502 Bad Gateway\)\. It may be restarting/);
  assert.match(failedRequestMessage(502, 'Bad Gateway'), /Settings → App → App log/);
  assert.match(failedRequestMessage(0, 'no answer'), /didn't answer \(no answer\)/);
  // Branch Space's own error text is shown as it is.
  assert.equal(failedRequestMessage(400, 'Bad Request', { error: 'The app is already up to date' }), 'The app is already up to date');
  assert.equal(failedRequestMessage(404, 'Not Found'), '404 Not Found');
});

test('the page shows and copies entries in plain words', () => {
  const entries = [
    { at: '2026-12-02T10:00:00.000Z', source: 'command', level: 'info', text: 'starting the new version…' },
    { at: '2026-12-02T10:00:05.000Z', source: 'server', level: 'error', text: 'boom' },
    { at: null, source: null, level: 'info', text: 'older line' },
  ];
  assert.equal(sourceLabel('command'), 'Starting and updating');
  assert.equal(sourceLabel('server'), 'App');
  assert.equal(problemCount(entries), 1);
  assert.equal(logAsText(entries.slice(0, 2)),
    '2026-12-02T10:00:00.000Z [Starting and updating] info: starting the new version…\n2026-12-02T10:00:05.000Z [App] error: boom');
  assert.equal(whenText(null), '');
  const now = new Date('2026-12-02T12:00:00Z');
  assert.ok(!whenText('2026-12-02T11:00:00Z', now).match(/Dec/));
  assert.match(whenText('2026-11-20T11:00:00Z', now), /Nov/);
});
