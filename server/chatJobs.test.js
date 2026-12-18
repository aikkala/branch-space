// Run with: npm test
// Jobs: each command approved in a chat runs as a job of its own (see server/chatJobs.js), in a pseudo-terminal behind
// the scenes, with its whole output saved; it can be typed to (its card offers an answer box when it seems to wait for
// one), nothing typed is ever saved or given to Claude, and Claude is told each of the chat's jobs with every message
// (jobsNote).
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatJobs, GUESS_QUIET_MS, JOB_COLS, JOB_ROWS, jobsNote, jobState, lastLine, scrubStream, seemsWaiting, SEEN_LINES, typedLines, VIEWER_MS, viewSize } from './chatJobs.js';
import { ptyUnavailable, readsTerminal } from './pty.js';

const posix = process.platform !== 'win32';
const noPty = ptyUnavailable();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chatjobs-'));
}

/** Wait until `check(job)` holds for job `id` (`job.text`: its output so far, as plain text). */
function until(jobs, id, check, ms = 10000) {
  return new Promise((resolve, reject) => {
    const look = () => {
      const j = jobs.get(id);
      return j && check({ ...j, text: jobs.tailText(id) }) ? j : null;
    };
    const done = (fn, v) => {
      clearTimeout(timer);
      jobs.off('job', listen);
      jobs.off('output', listen);
      fn(v);
    };
    const listen = () => {
      const j = look();
      if (j) done(resolve, j);
    };
    const timer = setTimeout(() => done(reject, new Error(`timed out: ${JSON.stringify({ ...jobs.get(id), text: jobs.tailText(id) }).slice(0, 1500)}`)), ms);
    jobs.on('job', listen);
    jobs.on('output', listen);
    listen();
  });
}

test('what is typed hidden is taken out of what a job prints, also when it comes in two pieces', () => {
  assert.deepEqual(scrubStream('', 'Password: hunter22\r\n', ['hunter22']), { out: 'Password: \r\n', held: '', used: [] });
  // Split over two pieces: the start is held back until the rest comes.
  const a = scrubStream('', 'Token: hun', ['hunter22']);
  assert.deepEqual(a, { out: 'Token: ', held: 'hun', used: [] });
  assert.deepEqual(scrubStream(a.held, 'ter22\r\nok\r\n', ['hunter22']), { out: '\r\nok\r\n', held: '', used: [] });
  // Something that only looks like its start is shown once more comes.
  const b = scrubStream('', 'a hu', ['hunter22']);
  assert.deepEqual(scrubStream(b.held, 'ge file', ['hunter22']), { out: 'huge file', held: '', used: [] });
  assert.deepEqual(scrubStream('', 'nothing hidden', []), { out: 'nothing hidden', held: '', used: [] });
});

test('a short answer\'s echo is taken out once, without taking the same letters out of the rest of the output', () => {
  const y = [{ text: 'y', all: false }];
  // The terminal echoes the answer and the Enter: only that copy goes, the line end stays.
  assert.deepEqual(scrubStream('', 'y\r\nThank you, yes\r\n', y), { out: '\r\nThank you, yes\r\n', held: '', used: [0] });
  // Letters inside words are left alone.
  assert.deepEqual(scrubStream('', 'Thank you', y), { out: 'Thank you', held: '', used: [] });
  // An echo split over two pieces: held back until its line end comes.
  const a = scrubStream('', 'ye', [{ text: 'yes', all: false }]);
  assert.deepEqual(a, { out: '', held: 'ye', used: [] });
  assert.deepEqual(scrubStream(a.held, 's\r\nok\r\n', [{ text: 'yes', all: false }]), { out: '\r\nok\r\n', held: '', used: [0] });
});

test('a job seems to wait for an answer: the computer\'s word decides; otherwise an unfinished line and a quiet moment', () => {
  // The computer says it reads from its terminal (a short quiet first, so a quick read doesn't flash the box).
  assert.equal(seemsWaiting({ reads: true, quietMs: 1000, midLine: false }), true);
  assert.equal(seemsWaiting({ reads: true, quietMs: 50, midLine: true }), false);
  // It says it doesn't: a progress bar that pauses partway through a line never counts.
  assert.equal(seemsWaiting({ reads: false, quietMs: 60_000, midLine: true }), false);
  // It can't tell: a line left unfinished with nothing more for a while counts; a finished one never does.
  assert.equal(seemsWaiting({ reads: null, quietMs: GUESS_QUIET_MS, midLine: true }), true);
  assert.equal(seemsWaiting({ reads: null, quietMs: GUESS_QUIET_MS - 100, midLine: true }), false);
  assert.equal(seemsWaiting({ reads: null, quietMs: 60_000, midLine: false }), false);
  // The question: its last line with something on it, as plain text.
  assert.equal(lastLine('Building…\r\n\x1b[1mContinue? [y/n]\x1b[0m '), 'Continue? [y/n]');
  assert.equal(lastLine('Enter your name:\r\n\r\n'), 'Enter your name:');
});

test('whether a job reads from its terminal is asked of Linux: its foreground processes and the call each waits in', { skip: process.platform === 'win32' && 'needs symbolic links' }, () => {
  const dir = tmp();
  try {
    const proc = path.join(dir, 'proc');
    // The helper (100) runs bash (101), whose foreground group is 102: python (102) and a pager (103) in it.
    const mk = (pid, { kids = '', state = 'S', group = 102, syscall = '230 0x0', fd = {} } = {}) => {
      fs.mkdirSync(path.join(proc, String(pid), 'task', String(pid)), { recursive: true });
      fs.mkdirSync(path.join(proc, String(pid), 'fd'), { recursive: true });
      fs.writeFileSync(path.join(proc, String(pid), 'task', String(pid), 'children'), kids);
      fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (a (b) c) ${state} 1 ${group} ${group} 34818 102 0 0`);
      fs.writeFileSync(path.join(proc, String(pid), 'syscall'), syscall);
      for (const [n, target] of Object.entries(fd)) fs.symlinkSync(target, path.join(proc, String(pid), 'fd', n));
    };
    mk(100, { kids: '101 ' });
    mk(101, { kids: '102 103', group: 101, syscall: '61 0xffffffff' });
    mk(102, { syscall: '0 0x0 0x5b7c 0x1000', fd: { 0: '/dev/pts/7' } });
    mk(103, { syscall: '0 0x3 0x5b7c', fd: { 3: 'pipe:[1162050]' } });
    const opts = { proc, arch: 'x64', platform: 'linux' };
    assert.equal(readsTerminal(100, opts), true, 'python reads its terminal');
    // Asleep (a progress bar paused), or reading a pipe only: not waiting for typing.
    fs.writeFileSync(path.join(proc, '102', 'syscall'), '230 0x0 0x0');
    assert.equal(readsTerminal(100, opts), false);
    // (Elsewhere, or where Linux doesn't say, it can't be told.)
    assert.equal(readsTerminal(100, { ...opts, platform: 'darwin' }), null);
    assert.equal(readsTerminal(100, { ...opts, arch: 'mips' }), null);
    for (const p of ['101', '102', '103']) fs.rmSync(path.join(proc, p, 'syscall'));
    assert.equal(readsTerminal(100, opts), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const linuxPty = process.platform === 'linux' && !noPty && ['x64', 'arm64'].includes(process.arch);

test('a job waiting to be typed to shows it, with its question; a progress bar that pauses partway through a line doesn\'t', { skip: !linuxPty && 'needs Linux with a pseudo-terminal', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    // (The question ends with a line break: only the computer can tell it waits.)
    const j = jobs.start({ command: 'echo "Your name?"; read n; echo "got ${#n} letters"', folder: dir });
    const asks = await until(jobs, j.id, (x) => !!x.waiting);
    assert.equal(asks.waiting.question, 'Your name?');
    jobs.send(j.id, 'Ada');
    assert.equal(jobs.get(j.id).waiting, null, 'answered: the box goes');
    const done = await until(jobs, j.id, (x) => x.status === 'done');
    assert.equal(jobs.tailText(j.id), 'Your name?\n\ngot 3 letters\n');
    for (const where of [jobs.output(j.id).text, fs.readFileSync(done.logFile, 'utf8'), fs.readFileSync(jobs.writeText(j.id), 'utf8')]) {
      assert.doesNotMatch(where, /Ada/, 'what was typed is not kept, not even its echo');
    }

    const bar = jobs.start({ command: 'printf "50%%"; sleep 2.5; echo " done"', folder: dir });
    let seen = false;
    jobs.on('job', (x) => {
      if (x.id === bar.id && x.waiting) seen = true;
    });
    await until(jobs, bar.id, (x) => x.status === 'done');
    assert.equal(seen, false, 'a paused progress bar is not a question');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Claude is told each of the chat\'s jobs: command, how it stands, the end of its output and where all of it is', () => {
  const now = Date.parse('2026-12-08T14:10:00');
  const many = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
  const note = jobsNote([
    { command: 'npm test', status: 'done', exitCode: 0, startedAt: now - 120_000, endedAt: now - 60_000, text: many, file: '/data/chat-jobs/text/a.txt', fresh: false },
    { command: 'python train.py --token=abc123secret', name: 'training', status: 'running', startedAt: now - 30_000, text: 'epoch 1\nepoch 2\n', file: '/data/chat-jobs/text/b.txt' },
    { command: 'make build', status: 'failed', exitCode: 2, startedAt: now - 20_000, endedAt: now - 5000, text: 'error: no rule\n', file: '/data/chat-jobs/text/c.txt', fresh: true, suggested: 'make', auto: false },
  ], now);
  assert.match(note, /Command 1: `npm test`, started \d\d:\d\d: finished OK \(exit code 0\) after 1 min\./);
  assert.match(note, new RegExp(`The last ${SEEN_LINES} lines of its output:\\n\`\`\`\\nline 26\\n`), 'one Claude heard of already: only its very end');
  assert.match(note, /Its full output \(40 lines\) is in \/data\/chat-jobs\/text\/a\.txt/);
  assert.match(note, /Command 2 \(named "training"\): `python train\.py --token=\[hidden\]`, started \d\d:\d\d: STILL RUNNING \(for 30 s\)/, 'secrets in the command are blanked');
  assert.match(note, /Its output so far:\n```\nepoch 1\nepoch 2\n```/);
  assert.match(note, /Command 3: `make build` \(the person changed it from your `make`\), started \d\d:\d\d: FAILED with exit code 2 after 15 s\. \(This is new to you\.\)/);
  assert.match(note, /you are not told when one changes, only with\s+the person's next message/);
  assert.match(note, /read it with the Read tool/);
  assert.equal(jobsNote([]), '');
  assert.match(jobState({ status: 'failed', exitCode: null, error: 'no such folder' }), /could not be started: no such folder/);
  assert.match(jobState({ status: 'running', startedAt: now, password: { prompt: 'Password' } }, now), /waiting for the person to type the password/);

  // Many jobs: the latest in full, older ones a line each.
  const lots = Array.from({ length: 15 }, (_, i) => ({ command: `echo ${i + 1}`, status: 'done', exitCode: 0, startedAt: now, endedAt: now, text: `${i + 1}\n` }));
  const short = jobsNote(lots, now);
  assert.match(short, /Earlier commands: `echo 1` \(\d\d:\d\d\): finished OK/);
  assert.match(short, /Command 4: `echo 4`/);
  assert.doesNotMatch(short, /Command 3:/);
});

test('a job runs in a terminal of its own: colours and progress bars come through, its whole output is saved, and so is how it ended', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const out = [];
    jobs.on('output', (o) => out.push(o));
    const j = jobs.start({ command: `[ -t 1 ] && echo "in a terminal"; printf '\\033[32mgreen\\033[0m\\n'; for i in 1 2 3; do printf "\\r%d%%" $((i*33)); done; echo; exit 3`, folder: dir, branch: 'main', chat: { id: 'c1', branch: 'main' }, runId: 'r1' });
    assert.equal(j.status, 'running');
    assert.equal(j.pty, true);
    assert.equal(jobs.chatBusy('c1'), 1);
    assert.equal(jobs.runningIn(dir), true);
    const done = await until(jobs, j.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'failed');
    assert.equal(done.exitCode, 3);
    assert.ok(done.endedAt >= done.startedAt);
    const raw = out.map((o) => o.data).join('');
    assert.match(raw, /in a terminal/, 'the command sees a terminal');
    assert.match(raw, /\x1b\[32mgreen\x1b\[0m/, 'colours are kept for the card');
    assert.match(raw, /\r33%\r66%\r99%/, 'a progress bar redraws in place');
    // Each piece says where it goes, so the card can tell if it missed some.
    let at = 0;
    for (const o of out) {
      assert.equal(o.at, at);
      at += o.data.length;
    }
    assert.deepEqual(jobs.output(j.id).text, raw);
    // Saved: the whole output, and a plain copy for Claude.
    assert.equal(fs.readFileSync(done.logFile, 'utf8'), raw);
    assert.equal(fs.readFileSync(jobs.writeText(j.id), 'utf8'), 'in a terminal\ngreen\n99%\n');
    // Kept across restarts, with its command, branch, folder, times and exit code.
    const again = new ChatJobs(path.join(dir, 'data'));
    const kept = again.get(j.id);
    for (const k of ['command', 'branch', 'folder', 'startedAt', 'endedAt', 'exitCode', 'status', 'runId']) assert.deepEqual(kept[k], done[k], k);
    assert.equal(again.output(j.id).text, raw, 'its output is read back from where it was saved');
    assert.deepEqual(again.forChat('c1').map((x) => x.id), [j.id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a running job can be typed to: a password is never shown, saved or put in Claude\'s copy, nor an answer\'s echo', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const asked = [];
    jobs.on('password', (x) => asked.push(x));
    // (`read` without -s: the terminal shows the password back, so it must be taken out.)
    const j = jobs.start({ command: 'read -p "Password: " pw; echo "got ${#pw} characters"; read -p "Continue? [y/n] " a; echo "answer=$a"', folder: dir });
    await until(jobs, j.id, (x) => !!x.password);
    assert.equal(asked.length, 1, 'the person is told it asks for a password');
    assert.equal(jobs.get(j.id).password.prompt, 'Password');
    jobs.send(j.id, 'hunter22-secret');
    await until(jobs, j.id, (x) => /Continue\? \[y\/n\]/.test(x.text));
    assert.equal(jobs.get(j.id).password, null);
    jobs.send(j.id, 'y');
    const done = await until(jobs, j.id, (x) => x.status === 'done');
    const text = jobs.tailText(j.id);
    assert.match(text, /got 15 characters/);
    assert.match(text, /Continue\? \[y\/n\] \nanswer=y/, 'an answer\'s echo is not kept (what the job made of it is)');
    for (const where of [text, jobs.output(j.id).text, fs.readFileSync(done.logFile, 'utf8'), fs.readFileSync(jobs.writeText(j.id), 'utf8'), JSON.stringify(jobs.list()), fs.readFileSync(path.join(dir, 'data', 'chat-jobs.json'), 'utf8')]) {
      assert.doesNotMatch(where, /hunter22/);
    }
    assert.throws(() => jobs.send(j.id, 'more'), /has finished/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Stop is Ctrl+C for the job; Force stop ends one that ignores it; a job that ran when the app stopped is stopped', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const data = path.join(dir, 'data');
    const jobs = new ChatJobs(data);
    const a = jobs.start({ command: "trap 'echo cleaning up; exit 5' INT; echo started; while true; do sleep 0.1; done", folder: dir });
    await until(jobs, a.id, (x) => /started/.test(x.text));
    jobs.stop(a.id);
    assert.equal(jobs.get(a.id).stopping, true);
    const stopped = await until(jobs, a.id, (x) => x.status !== 'running');
    assert.equal(stopped.status, 'stopped');
    assert.match(jobs.tailText(a.id), /cleaning up/, 'it could finish up');

    const b = jobs.start({ command: "trap '' INT; echo started; while true; do sleep 0.1; done", folder: dir });
    await until(jobs, b.id, (x) => /started/.test(x.text));
    jobs.stop(b.id);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(jobs.get(b.id).status, 'running', 'it ignored Ctrl+C');
    jobs.force(b.id);
    assert.equal((await until(jobs, b.id, (x) => x.status !== 'running')).status, 'stopped');

    const c = jobs.start({ command: 'sleep 30', folder: dir, chat: { id: 'c9', branch: 'x' } });
    assert.equal(jobs.runningCount, 1);
    const later = new ChatJobs(data);
    assert.equal(later.get(c.id).status, 'stopped');
    assert.equal(later.get(c.id).note, 'the app stopped while it ran');
    const gone = new Promise((resolve) => jobs.on('gone', (id) => id === c.id && resolve()));
    jobs.endChat('c9');
    await gone;
    assert.equal(jobs.get(c.id), null, 'a removed chat\'s job goes once it has ended');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a pseudo-terminal a job still runs with live output, seems to wait at an unfinished line and can be typed to', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false });
    const j = jobs.start({ command: 'echo hello; printf "Go on? "; read a; echo "you said $a"; exit 1', folder: dir });
    assert.equal(j.pty, false);
    const asks = await until(jobs, j.id, (x) => !!x.waiting);
    assert.equal(asks.waiting.question, 'Go on?');
    jobs.send(j.id, 'yes');
    const done = await until(jobs, j.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'failed');
    assert.equal(done.exitCode, 1);
    assert.equal(jobs.tailText(j.id), 'hello\nGo on? you said yes\n', 'what was typed isn\'t added to its output');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job that keeps waiting for an answer tells the person once per wait; a quick answer or a password prompt doesn\'t', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false, tellWaitMs: 1000 });
    const told = [];
    jobs.on('waiting', (x) => told.push(x));
    const j = jobs.start({ command: 'printf "Go on? "; read a; echo; printf "Sure? "; read b; echo "ok $a $b"', folder: dir });
    await until(jobs, j.id, (x) => !!x.waiting);
    // Answered at once: nothing is sent.
    jobs.send(j.id, 'yes');
    await until(jobs, j.id, (x) => x.waiting?.question === 'Sure?');
    assert.equal(told.length, 0, 'answered quickly: no one is told');
    // Left waiting: told once, however long it waits.
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(told.length, 1);
    assert.equal(told[0].id, j.id);
    assert.equal(told[0].waitAsks, 2, 'each wait has its own number, so each is told once');
    assert.deepEqual(told[0].waiting, { question: 'Sure?' });
    jobs.send(j.id, 'no');
    await until(jobs, j.id, (x) => x.status === 'done');
    assert.equal(told.length, 1);

    // A password prompt is told as a password only.
    const p = jobs.start({ command: 'printf "Password: "; read pw; echo done', folder: dir });
    await until(jobs, p.id, (x) => !!x.password);
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(told.length, 1, 'a password prompt is not told again as an answer');
    jobs.send(p.id, 'hunter22');
    await until(jobs, p.id, (x) => x.status === 'done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('keys typed in a Terminal view are followed as a line, only to hide a password: Enter ends it, Backspace and Ctrl+U edit it, arrows don\'t count', () => {
  assert.deepEqual(typedLines('', 'hun'), { line: 'hun', done: [] });
  assert.deepEqual(typedLines('hun', 'ter\r'), { line: '', done: ['hunter'] });
  assert.deepEqual(typedLines('', 'ab\x7fc\rnext'), { line: 'next', done: ['ac'] });
  assert.deepEqual(typedLines('abc', '\x15x'), { line: 'x', done: [] });
  assert.deepEqual(typedLines('abc', '\x03'), { line: '', done: [] });
  assert.deepEqual(typedLines('a', '\x1b[A\x1bOB\tb'), { line: 'ab', done: [] }, 'arrows and Tab add nothing');
  assert.deepEqual(typedLines('', 'one\rtwo\n'), { line: '', done: ['one', 'two'] });
});

test('a job\'s terminal takes the size of the Terminal view that set it last, and goes back to the usual size once none is open', () => {
  assert.deepEqual(viewSize(new Map()), { cols: JOB_COLS, rows: JOB_ROWS });
  assert.deepEqual(viewSize(null), { cols: JOB_COLS, rows: JOB_ROWS });
  const views = new Map([['a', { cols: 80, rows: 20, n: 1 }], ['b', { cols: 140, rows: 40, n: 2 }]]);
  assert.deepEqual(viewSize(views), { cols: 140, rows: 40 });
  views.delete('b');
  assert.deepEqual(viewSize(views), { cols: 80, rows: 20 });
});

test('a Terminal view sizes the job\'s terminal and types to it key by key; closing it brings the usual size back, without restarting it', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const started = [];
    jobs.on('started', (x) => started.push(x.id));
    const j = jobs.start({ command: 'stty size; read -r a; stty size; IFS= read -rsn3 k; [ "$k" = $\'\\e[A\' ] && echo arrow-up; stty size', folder: dir });
    await until(jobs, j.id, (x) => /^30 100$/m.test(x.text));
    assert.deepEqual(jobs.terminalSize(j.id, 'view-1', { cols: 120, rows: 40 }), { cols: 120, rows: 40 });
    jobs.keys(j.id, 'go\r');
    await until(jobs, j.id, (x) => /^40 120$/m.test(x.text));
    // A second view, then closing it: the first one's size again; closing that too: the usual size.
    assert.deepEqual(jobs.terminalSize(j.id, 'view-2', { cols: 9000, rows: 2 }), { cols: 500, rows: 3 }, 'kept within bounds');
    assert.deepEqual(jobs.terminalSize(j.id, 'view-2', null), { cols: 120, rows: 40 });
    assert.deepEqual(jobs.terminalSize(j.id, 'view-1', null), { cols: JOB_COLS, rows: JOB_ROWS });
    assert.throws(() => jobs.terminalSize(j.id, '', { cols: 80, rows: 24 }), /Which view/);
    // Keys go through exactly as pressed (an arrow is an escape sequence).
    jobs.keys(j.id, '\x1b[A');
    const done = await until(jobs, j.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'done');
    assert.match(jobs.tailText(j.id), /arrow-up\n30 100\n?$/);
    assert.deepEqual(started, [j.id], 'it ran once, never restarted');
    assert.equal(jobs.terminalSize(j.id, 'view-1', { cols: 80, rows: 24 }), null, 'a finished job has no terminal to size');
    assert.throws(() => jobs.keys(j.id, 'x'), /has finished/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a password typed key by key in a Terminal view is never shown, saved or put in Claude\'s copy', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    // (`read` without -s: the terminal shows each key back as it is typed.)
    const j = jobs.start({ command: 'read -p "Password: " pw; echo "got ${#pw} characters"', folder: dir });
    await until(jobs, j.id, (x) => !!x.password);
    for (const key of ['h', 'u', 'n']) {
      jobs.keys(j.id, key);
      await new Promise((r) => setTimeout(r, 150));
    }
    jobs.keys(j.id, 'ter22-secret\r');
    const done = await until(jobs, j.id, (x) => x.status === 'done');
    const text = jobs.tailText(j.id);
    assert.match(text, /got 15 characters/);
    for (const where of [text, jobs.output(j.id).text, fs.readFileSync(done.logFile, 'utf8'), fs.readFileSync(jobs.writeText(j.id), 'utf8')]) {
      assert.doesNotMatch(where, /hun|ter22|secret/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a job with a Terminal view open doesn\'t tell the person it waits: they are at its screen', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false, tellWaitMs: 500 });
    const told = [];
    jobs.on('waiting', (x) => told.push(x));
    const j = jobs.start({ command: 'printf "Go on? "; read a; echo "ok $a"', folder: dir });
    jobs.terminalSize(j.id, 'view-1', { cols: 80, rows: 24 });
    await until(jobs, j.id, (x) => !!x.waiting);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(told.length, 0);
    jobs.terminalSize(j.id, 'view-1', null);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(told.length, 1, 'once it is closed, it is told as before');
    jobs.keys(j.id, 'yes\n');
    await until(jobs, j.id, (x) => x.status === 'done');
    assert.match(jobs.tailText(j.id), /ok yes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Terminal view not heard from for a while is forgotten, so a page that went away doesn\'t keep the job\'s terminal at its size', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    let clock = 1_000_000;
    const sizes = [];
    const fake = () => {
      const s = new (class extends EventEmitter {})();
      Object.assign(s, { exited: null, child: { pid: null }, write: () => true, resize: (c, r) => sizes.push(`${r} ${c}`), signalAll: () => true, end: () => {}, readsInput: () => null });
      return s;
    };
    const jobs = new ChatJobs(path.join(dir, 'data'), { now: () => clock, pty: fake });
    const j = jobs.start({ command: 'true', folder: dir });
    // (Its program starts a moment later, once its folder's files are listed.)
    for (let i = 0; i < 200 && jobs.live.get(j.id)?.handle?.resize?.length !== 2; i++) await new Promise((r) => setTimeout(r, 20));
    jobs.terminalSize(j.id, 'old', { cols: 80, rows: 20 });
    clock += VIEWER_MS / 2;
    jobs.terminalSize(j.id, 'new', { cols: 120, rows: 40 });
    jobs.terminalSize(j.id, 'old', { cols: 80, rows: 20 });
    assert.deepEqual(sizes, ['20 80', '40 120', '40 120'], 'the same size said again doesn\'t make it the latest');
    clock += VIEWER_MS * 0.75;
    jobs.noteWaiting(j.id);
    assert.equal(sizes.at(-1), '40 120', 'both still count');
    jobs.terminalSize(j.id, 'old', { cols: 80, rows: 20 });
    clock += VIEWER_MS * 0.5;
    jobs.noteWaiting(j.id);
    assert.equal(sizes.at(-1), '20 80', '"new" not heard from for a minute: "old" (heard from since) has its size again');
    clock += VIEWER_MS * 2;
    jobs.noteWaiting(j.id);
    assert.equal(sizes.at(-1), `${JOB_ROWS} ${JOB_COLS}`, 'none left: the usual size');
    jobs.end(j.id);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what a job gets ready first (a branch\'s own environment) writes into its output, then the job runs with what it gave', { skip: !posix && 'needs a POSIX shell' }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const seen = [];
    const prepare = async (write, env, used) => {
      seen.push(env.MARK);
      used(['rich']);
      write('Branch Space: getting this branch\'s own packages ready…\n');
      return { MARK: 'overlay' };
    };
    const j = jobs.start({ command: 'echo "MARK=$MARK"', folder: dir, env: { ...process.env, MARK: 'base' }, prepare });
    await until(jobs, j.id, (x) => x.status === 'done');
    assert.deepEqual(seen, ['base'], 'it gets the job\'s environment');
    assert.deepEqual(jobs.get(j.id).ranWith.overlay, ['rich'], 'its card learns the branch\'s own packages were used');
    assert.equal(jobs.tailText(j.id), 'Branch Space: getting this branch\'s own packages ready…\nMARK=overlay\n');

    // A queued job (a Console job's turn came) the same; and when getting ready fails, the job runs as it was.
    const q = jobs.enqueue({ command: 'echo "MARK=$MARK"', source: 'person' });
    jobs.begin(q.id, { folder: dir, env: { ...process.env, MARK: 'base' }, prepare: async () => { throw new Error('no'); } });
    await until(jobs, q.id, (x) => x.status === 'done');
    assert.equal(jobs.tailText(q.id), 'MARK=base\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
