// Run with: npm test
// Jobs: each command approved in a chat runs as a job of its own (see server/chatJobs.js), in a pseudo-terminal behind
// the scenes, with its whole output saved; it can be typed to, a password typed hidden is never shown, saved or given
// to Claude, and Claude is told each of the chat's jobs with every message (jobsNote).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatJobs, jobsNote, jobState, scrubStream, SEEN_LINES } from './chatJobs.js';
import { ptyUnavailable } from './pty.js';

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
  assert.deepEqual(scrubStream('', 'Password: hunter22\r\n', ['hunter22']), { out: 'Password: \r\n', held: '' });
  // Split over two pieces: the start is held back until the rest comes.
  const a = scrubStream('', 'Token: hun', ['hunter22']);
  assert.deepEqual(a, { out: 'Token: ', held: 'hun' });
  assert.deepEqual(scrubStream(a.held, 'ter22\r\nok\r\n', ['hunter22']), { out: '\r\nok\r\n', held: '' });
  // Something that only looks like its start is shown once more comes.
  const b = scrubStream('', 'a hu', ['hunter22']);
  assert.deepEqual(scrubStream(b.held, 'ge file', ['hunter22']), { out: 'huge file', held: '' });
  assert.deepEqual(scrubStream('', 'nothing hidden', []), { out: 'nothing hidden', held: '' });
});

test('Claude is told each of the chat\'s jobs: command, how it stands, the end of its output and where all of it is', () => {
  const now = Date.parse('2026-12-08T14:10:00');
  const many = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n');
  const note = jobsNote([
    { command: 'npm test', status: 'done', exitCode: 0, startedAt: now - 120_000, endedAt: now - 60_000, text: many, file: '/data/chat-jobs/text/a.txt', fresh: false },
    { command: 'python train.py --token=abc123secret', name: 'training', status: 'running', startedAt: now - 30_000, text: 'epoch 1\nepoch 2\n', file: '/data/chat-jobs/text/b.txt' },
    { command: 'make build', status: 'failed', exitCode: 2, startedAt: now - 20_000, endedAt: now - 5000, text: 'error: no rule\n', file: '/data/chat-jobs/text/c.txt', fresh: true, suggested: 'make', auto: false },
  ], now);
  assert.match(note, /Job 1: `npm test`, started \d\d:\d\d: finished OK \(exit code 0\) after 1 min\./);
  assert.match(note, new RegExp(`The last ${SEEN_LINES} lines of its output:\\n\`\`\`\\nline 26\\n`), 'one Claude heard of already: only its very end');
  assert.match(note, /Its full output \(40 lines\) is in \/data\/chat-jobs\/text\/a\.txt/);
  assert.match(note, /Job 2 \(named "training"\): `python train\.py --token=\[hidden\]`, started \d\d:\d\d: STILL RUNNING \(for 30 s\)/, 'secrets in the command are blanked');
  assert.match(note, /Its output so far:\n```\nepoch 1\nepoch 2\n```/);
  assert.match(note, /Job 3: `make build` \(the person changed it from your `make`\), started \d\d:\d\d: FAILED with exit code 2 after 15 s\. \(This is new to you\.\)/);
  assert.match(note, /you are not told when one changes, only with\s+the person's next message/);
  assert.match(note, /read it with the Read tool/);
  assert.equal(jobsNote([]), '');
  assert.match(jobState({ status: 'failed', exitCode: null, error: 'no such folder' }), /could not be started: no such folder/);
  assert.match(jobState({ status: 'running', startedAt: now, password: { prompt: 'Password' } }, now), /waiting for the person to type the password/);

  // Many jobs: the latest in full, older ones a line each.
  const lots = Array.from({ length: 15 }, (_, i) => ({ command: `echo ${i + 1}`, status: 'done', exitCode: 0, startedAt: now, endedAt: now, text: `${i + 1}\n` }));
  const short = jobsNote(lots, now);
  assert.match(short, /Earlier jobs: `echo 1` \(\d\d:\d\d\): finished OK/);
  assert.match(short, /Job 4: `echo 4`/);
  assert.doesNotMatch(short, /Job 3:/);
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

test('a running job can be typed to: answers show, a password typed hidden is never shown, saved or put in Claude\'s copy', { skip: !posix || noPty ? 'needs a pseudo-terminal' : false, timeout: 20000 }, async () => {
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
    jobs.send(j.id, 'hunter22-secret', { hidden: true });
    await until(jobs, j.id, (x) => /Continue\? \[y\/n\]/.test(x.text));
    assert.equal(jobs.get(j.id).password, null);
    jobs.send(j.id, 'y');
    const done = await until(jobs, j.id, (x) => x.status === 'done');
    const text = jobs.tailText(j.id);
    assert.match(text, /got 15 characters/);
    assert.match(text, /Continue\? \[y\/n\] y\nanswer=y/, 'an answer shows as typed');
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

test('without a pseudo-terminal a job still runs with live output and can be typed to', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false });
    const j = jobs.start({ command: 'echo hello; read a; echo "you said $a"; exit 1', folder: dir });
    assert.equal(j.pty, false);
    await until(jobs, j.id, (x) => /hello/.test(x.text));
    jobs.send(j.id, 'yes');
    const done = await until(jobs, j.id, (x) => x.status !== 'running');
    assert.equal(done.status, 'failed');
    assert.equal(done.exitCode, 1);
    assert.equal(jobs.tailText(j.id), 'hello\nyes\nyou said yes\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
