// Autopilot gathers finished tasks on one branch, end to end with a stand-in for Claude. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

test('autopilot adds each finished task to its gathering branch, and lets Claude sort out a clash', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-gather-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });

    // Stand-in for Claude: both tasks change a.txt (so the second one clashes); asked to fit a branch in, it
    // keeps both lines and finishes the merge.
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
prompt=$(cat)
if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
  printf 'from A\\nfrom B\\n' > a.txt
  git add -A && git commit -q -m "Fit in"
else
  case "$prompt" in
    *"Task A"*) printf 'from A\\n' > a.txt ;;
    *) sleep 1; printf 'from B\\n' > a.txt ;;
  esac
  git add -A && git commit -q -m "$prompt"
fi
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
    Object.assign(process.env, {
      CLAUDE_BIN: fake,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });

    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    };

    await call('/tasks', { prompt: 'Task A', base: 'main' });
    await call('/tasks', { prompt: 'Task B', base: 'main' });
    // Planning guessed they change separate files (so they run side by side), but both change a.txt.
    project.tasks.tasks.forEach((t, i) => { t.touches = [`part${i}.txt`]; });
    const { tasks: view } = await call('/tasks/autopilot', { on: true, maxParallel: 2 });
    const g = view.autopilot.gatherBranch;
    assert.match(g, /^autopilot\//, 'the gathering branch is made when autopilot is switched on');

    await until(() => project.tasks.tasks.every((t) => t.gathered === 'merged'));
    const [a, b] = project.tasks.tasks;
    assert.equal(a.gatherInto, g);
    assert.equal(b.gatherTried, true, 'the second task clashed and Claude fitted it in');
    const { stdout } = await git(['show', `${g}:a.txt`], { cwd: repoDir });
    assert.equal(stdout, 'from A\nfrom B\n', 'both tasks\' work is on the gathering branch');
    assert.equal((await git(['show', 'main:a.txt'], { cwd: repoDir })).stdout, 'hello\n', 'main is left alone');
    await until(() => !project.tasks.autopilot.on);
    assert.match(project.tasks.autopilot.note, new RegExp(`together on ${g}`));
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with "Combine into one step", each feature joins the round as one step, and the round keeps them apart', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-gather-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });

    // Stand-in for Claude: each task makes two steps in a file of its own. Asked for a combined step's message, it
    // answers with one summary (and changes nothing).
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(fake, `#!/bin/sh
prompt=$(cat)
case "$prompt" in
  *"ONE combined commit"*)
    case "$prompt" in *"Task A"*) t="Summary of A" ;; *) t="Summary of B" ;; esac
    printf '{"type":"result","result":"{\\\\"title\\\\": \\\\"%s\\\\", \\\\"body\\\\": \\\\"What it does.\\\\"}"}\\n' "$t"
    exit 0 ;;
  *"Task A"*) f=a1.txt ;;
  *) f=b1.txt ;;
esac
echo one > $f; git add -A && git commit -q -m "$prompt (1)"
echo two >> $f; git add -A && git commit -q -m "$prompt (2)"
echo '{"type":"result","result":"done"}'
`, { mode: 0o755 });
    Object.assign(process.env, {
      CLAUDE_BIN: fake,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    });

    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, body === undefined ? undefined : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    };

    await call('/merge-method', { method: 'squash' });
    await call('/tasks', { prompt: 'Task A', base: 'main' });
    await call('/tasks', { prompt: 'Task B', base: 'main' });
    const { tasks: view } = await call('/tasks/autopilot', { on: true, maxParallel: 1 });
    const g = view.autopilot.gatherBranch;
    await until(() => project.tasks.tasks.every((t) => t.gathered === 'merged'));

    // The round holds one step per feature, each with Claude's summary and only one parent (nothing combined across).
    const { stdout: log } = await git(['log', '--format=%P|%s', `main..${g}`], { cwd: repoDir });
    const steps = log.trim().split('\n').map((l) => l.split('|'));
    assert.deepEqual(steps.map(([, s]) => s).sort(), ['Summary of A', 'Summary of B']);
    assert.ok(steps.every(([parents]) => parents.split(' ').length === 1), 'each feature is one plain step');
    // The features count as being in the round.
    let state = await call('/state');
    const [a, b] = project.tasks.tasks;
    assert.deepEqual(state.mergedInto[a.branch], [g]);
    assert.deepEqual(state.mergedInto[b.branch], [g]);

    // The round itself joins the main line with a normal merge, even with combining switched on.
    const preview = await call(`/merge-preview?source=${encodeURIComponent(g)}&target=main`);
    assert.equal(preview.method, 'merge');
    await until(() => !project.tasks.autopilot.on);
    const merged = await call('/merge', { source: g, target: 'main', method: 'squash' });
    assert.equal(merged.method, 'merge');
    const { stdout: count } = await git(['rev-list', '--count', '--first-parent', `${merged.before}..main`], { cwd: repoDir });
    assert.equal(count.trim(), '1');
    // Now the features count as finished in the main line too, through their combined steps.
    state = await call('/state');
    assert.equal(state.vsDefault[a.branch].status, 'merged');
    assert.equal(state.vsDefault[b.branch].status, 'merged');
    assert.equal(state.vsDefault[g].status, 'merged');
    assert.equal(state.combined.length, 2);
  } finally {
    server?.close();
    project?.close();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
