// Run with: npm test — the branch panel's console: steps from Claude's stream (tool_use + tool_result), the
// limits on what is kept, following long commands' log files, and the page's side of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { StepLog, keepLast, toolResultText, stepsFromLog, LiveTail, prepareRunFolder, RUN_FOLDER, LIVE_EVENT, MAX_LINES, SHORT_LINES } from './console.js';
import { systemPrompt } from './jobs.js';
import { applyConsole, emptyConsole, runningStep, outputPreview, keepLast as pageKeepLast, MAX_STEPS as PAGE_MAX_STEPS } from '../web/src/jobConsole.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const lines = (n, from = 1) => Array.from({ length: n }, (_, i) => `line ${i + from}`).join('\n');

const bash = (id, command, description) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, ...(description ? { description } : {}) } }] },
});
const result = (id, content, isError = false) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
});

test('a command and its tool_result become one step with the output', () => {
  const log = new StepLog({ now: () => 1234 });
  const started = log.add(bash('t1', 'npm test', 'Run the tests'));
  assert.equal(started.length, 1);
  assert.deepEqual(started[0], { id: 't1', kind: 'ran', tool: 'Bash', title: 'Run the tests', command: 'npm test', running: true, at: 1234 }, 'with when it came in');
  const ended = log.add(JSON.stringify(result('t1', 'ok 1\nok 2\n')));
  assert.equal(ended.length, 1);
  assert.equal(ended[0].output, 'ok 1\nok 2\n');
  assert.equal(ended[0].running, undefined);
  assert.equal(ended[0].error, undefined);
  assert.equal(log.steps.length, 1, 'the result fills in the same step');
});

test("Claude's messages, other tools, failures and results given as lists of parts", () => {
  const log = new StepLog({ now: () => 99 });
  log.add({
    type: 'assistant',
    message: { content: [
      { type: 'text', text: '  Let me look at the tests.  ' },
      { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'src/app.js' } },
    ] },
  });
  log.add(bash('b1', 'false'));
  log.add({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'r1', content: [{ type: 'text', text: 'const a = 1;' }, { type: 'image', source: {} }] },
    { type: 'tool_result', tool_use_id: 'b1', content: 'Exit code 1', is_error: true },
    { type: 'tool_result', tool_use_id: 'unknown', content: 'ignored' },
  ] } });
  const [said, read, failed] = log.steps;
  assert.deepEqual(said, { id: 'said-1', kind: 'said', text: 'Let me look at the tests.', at: 99 });
  assert.equal(read.title, 'Reading app.js');
  assert.equal(read.detail, 'Read: src/app.js', 'the technical wording stays as a detail');
  assert.equal(read.command, undefined);
  assert.equal(read.output, 'const a = 1;\n[a picture]');
  assert.equal(failed.error, true);
  assert.equal(failed.output, 'Exit code 1');
  assert.equal(log.steps.length, 3);
  // Lines that aren't JSON, and events of other kinds, are left alone.
  assert.deepEqual(log.add('not json'), []);
  assert.deepEqual(log.add({ type: 'result', result: 'done' }), []);
});

test('toolResultText reads strings, lists of parts and nothing', () => {
  assert.equal(toolResultText('plain'), 'plain');
  assert.equal(toolResultText([{ type: 'text', text: 'a' }, 'b', { type: 'text', text: 'c' }]), 'a\nb\nc');
  assert.equal(toolResultText(null), '');
  assert.equal(toolResultText(undefined), '');
});

test('keepLast keeps the last lines and characters, and says when it cut', () => {
  assert.deepEqual(keepLast('a\nb\nc', { lines: 2 }), { text: 'b\nc', cut: true });
  assert.deepEqual(keepLast('a\nb\nc\n', { lines: 2 }), { text: 'b\nc\n', cut: true });
  assert.deepEqual(keepLast('a\nb\nc', { lines: 3 }), { text: 'a\nb\nc', cut: false });
  assert.deepEqual(keepLast('', { lines: 3 }), { text: '', cut: false });
  assert.deepEqual(keepLast('\n\n\n', { lines: 1 }), { text: '\n', cut: true });
  const long = keepLast(`${'x'.repeat(50)}\nend`, { chars: 10 });
  assert.equal(long.text, 'end');
  assert.equal(long.cut, true);
  // The page clips the same way.
  assert.deepEqual(pageKeepLast('a\nb\nc', { lines: 2 }), { text: 'b\nc', cut: true });
});

test('a long command output keeps only its last few thousand lines; other tools only a few', () => {
  const log = new StepLog();
  log.add(bash('b', 'make'));
  log.add(result('b', lines(MAX_LINES + 500)));
  const step = log.steps[0];
  assert.equal(step.cut, true);
  assert.equal(step.output.split('\n').length, MAX_LINES);
  assert.ok(step.output.endsWith(`line ${MAX_LINES + 500}`));
  assert.ok(step.output.startsWith('line 501\n'));

  log.add({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: 'big.txt' } }] } });
  log.add(result('r', lines(1000)));
  assert.equal(log.steps[1].output.split('\n').length, SHORT_LINES);
  assert.equal(log.steps[1].cut, true);
});

test('the number of steps and the total output kept are limited', () => {
  const log = new StepLog({ maxSteps: 5, totalChars: 30_000 });
  for (let i = 0; i < 8; i++) {
    log.add(bash(`b${i}`, `step ${i}`));
    log.add(result(`b${i}`, lines(1000))); // ≈ 9 KB each
  }
  assert.equal(log.steps.length, 5);
  assert.equal(log.dropped, 3);
  assert.deepEqual(log.steps.map((s) => s.id), ['b3', 'b4', 'b5', 'b6', 'b7']);
  const total = log.steps.reduce((n, s) => n + s.output.length, 0);
  assert.ok(total <= 30_000, `total ${total}`);
  assert.equal(log.steps[4].output.split('\n').length, 1000, 'the newest output is kept whole');
  assert.equal(log.steps[0].cut, true, 'the oldest is cut down first');
});

test("stepsFromLog rebuilds a finished job's console from its log, with the last live output", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-'));
  const file = path.join(dir, 'job.jsonl');
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }),
    JSON.stringify(bash('a', 'npm test')),
    JSON.stringify(result('a', 'all passed')),
    JSON.stringify(bash('b', 'sleep 100')), // stopped before it ended
    JSON.stringify({ type: 'stderr', text: 'noise' }),
    JSON.stringify({ type: LIVE_EVENT, file: 'tests.log', text: 'live line' }),
    '',
  ].join('\n'));
  const view = stepsFromLog(file);
  assert.equal(view.steps.length, 2);
  assert.equal(view.steps[0].output, 'all passed');
  assert.equal(view.steps[1].running, undefined, 'nothing is still running in a finished log');
  assert.equal(view.steps[0].at, undefined, "when rebuilt steps happened isn't known (the console places them at the job's start)");
  assert.deepEqual(view.live, { file: 'tests.log', text: 'live line', cut: false });
  assert.deepEqual(stepsFromLog(path.join(dir, 'missing.jsonl')), { steps: [], dropped: 0, live: null });
});

test('LiveTail follows the newest log file, a few thousand lines at most', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-tail-'));
  const folder = prepareRunFolder(dir);
  assert.equal(folder, path.join(dir, RUN_FOLDER));
  assert.equal(fs.readFileSync(path.join(folder, '.gitignore'), 'utf8').trim().split('\n').pop(), '*');

  const tail = new LiveTail(folder, { maxLines: 5 });
  const got = [];
  tail.on('output', (o) => got.push(o));
  tail.poll();
  assert.equal(got.length, 0, 'no log file yet');
  assert.equal(tail.snapshot(), null);

  const one = path.join(folder, 'build.log');
  fs.writeFileSync(one, 'compiling\n');
  tail.poll();
  assert.deepEqual(got.pop(), { file: 'build.log', text: 'compiling\n', reset: true, cut: undefined });
  fs.appendFileSync(one, 'linking\n');
  tail.poll();
  assert.deepEqual(got.pop(), { file: 'build.log', text: 'linking\n', reset: false, cut: undefined });
  tail.poll();
  assert.equal(got.length, 0, 'nothing new');

  fs.appendFileSync(one, `${lines(10)}\n`);
  tail.poll();
  assert.equal(tail.snapshot().text, `${lines(5, 6)}\n`);
  assert.equal(tail.snapshot().cut, true);

  // A newer file takes over.
  const two = path.join(folder, 'tests.log');
  fs.writeFileSync(two, 'ok 1\n');
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(two, later, later);
  tail.poll();
  assert.deepEqual(got.pop(), { file: 'tests.log', text: 'ok 1\n', reset: true, cut: undefined });

  // A character cut in two between reads comes out whole.
  const euro = Buffer.from('€\n');
  fs.appendFileSync(two, euro.subarray(0, 1));
  fs.utimesSync(two, later, later);
  tail.poll();
  fs.appendFileSync(two, euro.subarray(1));
  fs.utimesSync(two, later, later);
  tail.poll();
  assert.equal(tail.snapshot().text, 'ok 1\n€\n');
  tail.stop();
});

test('jobs are told where to send the output of long commands', () => {
  const prompt = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', worktree: '/nowhere' });
  assert.match(prompt, /longer than about a minute/);
  assert.match(prompt, new RegExp(`tee ${RUN_FOLDER.replace('.', '\\.')}/`));
});

test('the page applies live updates within limits, and reloads for another job', () => {
  let view = { ...emptyConsole('j1') };
  view = applyConsole(view, { jobId: 'j1', steps: [{ id: 'a', kind: 'ran', command: 'npm test', running: true }] });
  assert.equal(runningStep(view.steps), 'a');
  view = applyConsole(view, { jobId: 'j1', live: { file: 'tests.log', text: 'ok 1\n', reset: true } });
  view = applyConsole(view, { jobId: 'j1', live: { file: 'tests.log', text: 'ok 2\n' } });
  assert.equal(view.live.text, 'ok 1\nok 2\n');
  view = applyConsole(view, { jobId: 'j1', steps: [{ id: 'a', kind: 'ran', command: 'npm test', output: 'done' }] });
  assert.equal(view.steps.length, 1);
  assert.equal(runningStep(view.steps), null);
  assert.equal(applyConsole(view, { jobId: 'j2', steps: [] }), null, 'another job: load again');
  assert.equal(applyConsole(view, { jobId: 'j1', reset: true }), null);

  let many = emptyConsole('j');
  for (let i = 0; i < PAGE_MAX_STEPS + 10; i++) many = applyConsole(many, { jobId: 'j', steps: [{ id: `s${i}`, kind: 'said', text: 'hi' }] });
  assert.equal(many.steps.length, PAGE_MAX_STEPS);
  assert.equal(many.dropped, 10);

  let live = applyConsole(emptyConsole('j'), { jobId: 'j', live: { file: 'x.log', text: '', reset: true } });
  live = applyConsole(live, { jobId: 'j', live: { file: 'x.log', text: `${lines(5000)}\n` } });
  assert.equal(live.live.text.split('\n').length - 1, 3000);
  assert.equal(live.live.cut, true);

  assert.deepEqual(outputPreview(lines(3), 12), { text: lines(3), hidden: 0, count: 3 });
  assert.deepEqual(outputPreview(`${lines(20)}\n`, 12), { text: lines(12, 9), hidden: 8, count: 20 });
});

/** A stand-in for the claude CLI: runs a "long" command whose output goes to a log in RUN_FOLDER, then reports it. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"./train.sh 2>&1 | tee ${RUN_FOLDER}/train.log","description":"Train the model"}}]}}'
echo 'epoch 1' > ${RUN_FOLDER}/train.log
i=0
while [ ! -e "${dir}/go" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done
echo 'epoch 2' >> ${RUN_FOLDER}/train.log
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"epoch 1\\\\nepoch 2"}]}}'
echo done > work.txt
echo '{"type":"result","result":"All done"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

test("a job's console: live output while a long command runs, the output afterwards, and nothing committed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-job-'));
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });

    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
    });
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const post = async (url, body) => {
      const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const consoleOf = async (branch) => (await fetch(`${base}/console?branch=${encodeURIComponent(branch)}`)).json();
    const until = async (check, what) => {
      for (let i = 0; i < 300 && !(await check()); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(await check(), what);
    };
    const events = [];
    project.jobs.on('console', (msg) => events.push(msg));

    const r = await post('/branches', { from: 'main', name: 'feature/train', prompt: 'Train it' });
    assert.equal(r.status, 200, JSON.stringify(r.data));

    // While the command runs: the step shows as running, and its log file comes in live.
    await until(() => events.some((e) => e.live?.text?.includes('epoch 1')), 'live output arrives while the command runs');
    let view = await consoleOf('feature/train');
    assert.equal(view.running, true);
    assert.equal(view.steps[0].command, './train.sh 2>&1 | tee .branch-space-run/train.log');
    assert.equal(view.steps[0].running, true);
    assert.equal(view.live.file, 'train.log');
    assert.match(view.live.text, /epoch 1/);

    fs.writeFileSync(path.join(dir, 'go'), '');
    await until(() => project.jobs.list()['feature/train']?.status === 'done', 'the job finishes');
    view = await consoleOf('feature/train');
    assert.equal(view.running, false);
    assert.equal(view.steps[0].output, 'epoch 1\nepoch 2');
    assert.match(view.live.text, /epoch 2/, 'the last live output stays readable');

    // The log files were never committed.
    const files = (await git(['ls-tree', '-r', '--name-only', 'feature/train'], { cwd: app })).stdout.split('\n').filter(Boolean);
    assert.deepEqual(files, ['a.txt', 'work.txt']);

    // After a restart, the console comes from the log.
    project.jobs.consoles.clear();
    view = await consoleOf('feature/train');
    assert.equal(view.steps[0].output, 'epoch 1\nepoch 2');
    assert.match(view.live.text, /epoch 2/);
    assert.equal(view.live.file, 'train.log');

    assert.deepEqual((await consoleOf('nope')).steps, []);
  } finally {
    server?.close();
    project?.close();
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
  }
});
