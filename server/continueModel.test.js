// Run with: npm test
// "Continue with another model…": when Claude stops part-way (say at a usage limit for one model only), the task
// carries on on the same branch with another model in one step, and that model becomes the task's own choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { limitedModel } from './continue.js';
import { Tasks } from './tasks.js';
import { setModelChoices } from './claude.js';
import { cleanModelChoices, readModelChoices } from './models.js';
import { continueChoice, limitHint } from '../web/src/taskModel.js';

test('the stop message says which model\'s limit ran out, when it names one', () => {
  assert.equal(limitedModel("You've reached your Fable limit · resets 3pm (Europe/Helsinki)"), 'fable');
  assert.equal(limitedModel('Opus 4.5 weekly limit reached ∙ resets Dec 3, 9am'), 'opus');
  assert.equal(limitedModel("You've hit your Sonnet limit"), 'sonnet');
  assert.equal(limitedModel('Usage limit for Claude Haiku reached'), 'haiku');
  assert.equal(limitedModel('Opus limit reached, now using Sonnet 4.5'), 'opus', 'the model that ran out, not the one it fell back to');
  // Not about one model: no hint.
  assert.equal(limitedModel("You've hit your 5-hour limit · resets 3pm"), null);
  assert.equal(limitedModel('Claude AI usage limit reached|1700000000'), null);
  assert.equal(limitedModel('Tests failed in the Sonnet export module'), null);
  assert.equal(limitedModel(null), null);
});

test('the picker names the used-up model and doesn\'t start on it', () => {
  const options = {
    models: [{ id: '' }, { id: 'fable' }, { id: 'opus' }, { id: 'sonnet' }, { id: 'haiku' }],
    choices: { build: { model: 'fable', effort: 'high' } },
  };
  assert.equal(limitHint('fable'), 'The Fable limit is used up; other models may still work.');
  assert.equal(limitHint(null), null);
  // Settings builds with Fable and Fable ran out: the next model down, the reasoning level kept.
  assert.deepEqual(continueChoice(null, 'fable', options), { model: 'opus', effort: '' });
  assert.deepEqual(continueChoice({ model: 'fable', effort: 'max' }, 'fable', options), { model: 'opus', effort: 'max' });
  assert.deepEqual(continueChoice({ model: 'haiku', effort: '' }, 'haiku', options), { model: 'sonnet', effort: '' });
  // The task's own choice isn't the used-up model: it stays.
  assert.deepEqual(continueChoice({ model: 'sonnet', effort: 'low' }, 'fable', options), { model: 'sonnet', effort: 'low' });
  // No hint: the task's current choice.
  assert.deepEqual(continueChoice({ model: 'fable', effort: '' }, null, options), { model: 'fable', effort: '' });
  assert.deepEqual(continueChoice(null, null, options), { model: '', effort: '' });
});

test('continuing with a model keeps it as the task\'s own choice; plain continuing leaves it alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-contmodel-'));
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Do it', base: 'main', model: { model: 'fable', effort: 'high' } });
    Object.assign(t, { status: 'failed', branch: 'feature/do-it' });
    list.continued({ from: 'feature/do-it', model: { model: 'opus', effort: 'medium' } });
    assert.deepEqual(t.model, { model: 'opus', effort: 'medium', by: 'person' });
    Object.assign(t, { status: 'failed' });
    list.continued({ from: 'feature/do-it' });
    assert.deepEqual(t.model, { model: 'opus', effort: 'medium', by: 'person' }, 'kept for later continues');
    // Work not started from the list gets a task, with the picked model.
    const made = list.continued({ from: 'feature/other', prompt: 'Other work', base: 'main', model: { model: 'haiku', effort: '' } });
    assert.deepEqual(made.model, { model: 'haiku', effort: '', by: 'person' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A stand-in for Claude: writes its arguments to runs.log; while the file `limit` exists it stops with Claude's
 * message that the Fable limit is used up (failing), otherwise it finishes.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
cat >/dev/null
{ echo "=== run"; echo "args: $*"; } >> "${dir}/runs.log"
echo work-$(date +%s%N) > "work-$(date +%s%N).txt"
echo '{"type":"system","subtype":"init","session_id":"s1","model":"claude-test-model"}'
if [ -e "${dir}/limit" ]; then
  echo '{"type":"result","is_error":true,"result":"You'"'"'ve reached your Fable limit · resets 3pm"}'
  exit 1
fi
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
  return fake;
}

async function until(check, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
}

test('"Continue with another model…" carries on on the same branch with the picked model, and later continues keep it', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-contmodel-')));
  const saved = { ...process.env };
  setModelChoices(() => cleanModelChoices({ build: { model: 'fable', effort: 'high' } }));
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    delete process.env.CLAUDE_MODEL;
    Object.assign(process.env, {
      CLAUDE_BIN: fakeClaude(dir),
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
      return { status: res.status, data: await res.json() };
    };
    const runs = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean).map((r) => r.trim());

    // The task stops at the Fable limit.
    fs.writeFileSync(path.join(dir, 'limit'), '');
    const added = await call('/tasks', { prompt: 'Add a greeting', base: 'main' });
    assert.equal(added.status, 200, added.data.error);
    const started = await call('/tasks/start', { id: added.data.task.id });
    assert.equal(started.status, 200, started.data.error);
    const branch = started.data.task.branch;
    await until(() => project.jobs.list()[branch]?.status === 'limit');
    assert.match(runs()[0], /--model fable --effort high/);
    assert.equal(project.jobs.list()[branch].limitedModel, 'fable', 'the page can say which model ran out');

    // An unknown model is refused, and nothing starts.
    const wrong = await call('/branches/continue', { branch, model: { model: 'gpt-9', effort: '' } });
    assert.notEqual(wrong.status, 200);
    assert.equal(runs().length, 1);

    // Continue with Opus: same branch, Claude's saved conversation resumed, and Opus is the task's model now.
    const cont = await call('/branches/continue', { branch, model: { model: 'opus', effort: 'medium' } });
    assert.equal(cont.status, 200, cont.data.error);
    assert.equal(cont.data.job.branch, branch, 'on the same branch');
    await until(() => project.jobs.list()[branch]?.status === 'limit' && runs().length >= 2);
    assert.match(runs()[1], /--resume s1/, 'Claude\'s saved conversation is picked up');
    // (It stops at the limit again: the conversation is kept, not swapped for a fresh one that would stop too.)
    assert.equal(runs().length, 2);
    for (const run of runs().slice(1)) assert.match(run, /--model opus --effort medium/);
    const task = () => project.tasks.view().tasks.find((t) => t.id === added.data.task.id);
    assert.deepEqual(task().model, { model: 'opus', effort: 'medium', by: 'person' }, 'kept as if picked in the task\'s details');

    // A plain "Continue this task" afterwards uses the picked model too.
    fs.rmSync(path.join(dir, 'limit'));
    const before = runs().length;
    const plain = await call('/branches/continue', { branch });
    assert.equal(plain.status, 200, plain.data.error);
    await until(() => project.jobs.list()[branch]?.status === 'done');
    assert.match(runs()[before], /--model opus --effort medium/);
    assert.equal(task().status, 'done');
  } finally {
    server?.close();
    project?.close();
    setModelChoices(() => readModelChoices());
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
