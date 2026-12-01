// Run with: npm test
// Each task's own Claude model and reasoning level: kept with the task, used when Claude builds it, continues it or
// carries on after a question, suggested by planning where the person chose none, and shown for the branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { Tasks, parsePlan, planPrompt } from './tasks.js';
import { cleanModelChoices, cleanTaskModel, effectiveModel, modelArgs } from './models.js';
import { setModelChoices } from './claude.js';
import { readModelChoices } from './models.js';

const SETTINGS = cleanModelChoices({ build: { model: 'opus', effort: 'high' }, plan: { model: 'sonnet' } });

test('a task\'s own model and reasoning level are checked, and an empty choice means Settings', () => {
  assert.deepEqual(cleanTaskModel({ model: 'haiku', effort: 'low' }), { model: 'haiku', effort: 'low', by: 'person' });
  assert.deepEqual(cleanTaskModel({ model: '', effort: '' }), { model: '', effort: '', by: 'person' }, 'the person chose "as in Settings": kept, so planning leaves it');
  assert.equal(cleanTaskModel(null), null);
  assert.throws(() => cleanTaskModel({ model: 'gpt-9' }), /Unknown model/);
  assert.throws(() => cleanTaskModel({ effort: 'huge' }), /Unknown reasoning level/);
  // Claude's suggestion: unknown ids are ignored, and "keep the usual" is no suggestion at all.
  assert.deepEqual(cleanTaskModel({ model: 'sonnet', effort: 'nope', why: '  small   text fix ' }, { by: 'plan', strict: false }), { model: 'sonnet', effort: '', by: 'plan', why: 'small text fix' });
  assert.equal(cleanTaskModel({ model: '', effort: '' }, { by: 'plan', strict: false }), null);
});

test('a task\'s own choice is used over Settings wherever it names one', () => {
  assert.deepEqual(effectiveModel('build', SETTINGS, { model: 'haiku', effort: '' }), { model: 'haiku', effort: 'high' });
  assert.deepEqual(modelArgs('build', SETTINGS, undefined, { model: 'haiku', effort: 'low' }), ['--model', 'haiku', '--effort', 'low']);
  assert.deepEqual(modelArgs('build', SETTINGS, undefined, { model: '', effort: 'max' }), ['--model', 'opus', '--effort', 'max']);
  assert.deepEqual(modelArgs('build', SETTINGS, undefined, null), ['--model', 'opus', '--effort', 'high']);
});

test('the task list keeps a task\'s model, lets the person change it, and planning never overrides it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskmodel-'));
  try {
    const list = new Tasks(null, dir);
    const mine = list.add({ prompt: 'Rework the whole sync engine', base: 'main', model: { model: 'fable', effort: 'xhigh' } });
    const plain = list.add({ prompt: 'Fix a typo on the start page', base: 'main' });
    const chat = list.add({ prompt: 'From a chat', base: 'main' });
    assert.deepEqual(mine.model, { model: 'fable', effort: 'xhigh', by: 'person' });
    assert.equal(plain.model, undefined, 'no choice: Settings');
    assert.throws(() => list.add({ prompt: 'x', base: 'main', model: { model: 'nope' } }), /Unknown model/);

    // Planning suggests models; the person's own choice stays.
    const reply = JSON.stringify({
      summary: 'Small fix first',
      order: [
        { id: plain.id, why: 'quick', model: 'haiku', effort: 'low', modelWhy: 'small text fix: a faster model is enough' },
        { id: mine.id, why: 'big', model: 'sonnet', effort: 'low', modelWhy: 'should not win' },
        { id: chat.id, why: 'last', model: '', effort: '' },
      ],
    });
    list.applyPlan(parsePlan(reply, [mine.id, plain.id, chat.id]));
    assert.deepEqual(plain.model, { model: 'haiku', effort: 'low', by: 'plan', why: 'small text fix: a faster model is enough' });
    assert.deepEqual(mine.model, { model: 'fable', effort: 'xhigh', by: 'person' }, 'never overrides the person');
    assert.equal(chat.model, undefined, 'kept on the usual choice');

    // A later plan may change its own suggestion.
    list.applyPlan(parsePlan(JSON.stringify({ order: [{ id: plain.id, model: 'sonnet', effort: 'medium', modelWhy: 'touches two pages' }] }), [plain.id]));
    assert.equal(plain.model.model, 'sonnet');

    // The person changes it in the task's details: from then on it is theirs.
    list.setModel(plain.id, { model: 'opus', effort: '' });
    assert.deepEqual(plain.model, { model: 'opus', effort: '', by: 'person' });
    list.applyPlan(parsePlan(JSON.stringify({ order: [{ id: plain.id, model: 'haiku' }] }), [plain.id]));
    assert.equal(plain.model.model, 'opus');
    list.setModel(plain.id, null);
    assert.equal(plain.model, undefined, 'back to Settings');

    plain.status = 'building';
    assert.throws(() => list.setModel(plain.id, { model: 'haiku' }), /working on this task/);

    // Remembered after a restart.
    assert.deepEqual(new Tasks(null, dir).get(mine.id).model, { model: 'fable', effort: 'xhigh', by: 'person' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the planning request asks for a model only for tasks without the person\'s choice', () => {
  const prompt = planPrompt({
    defaultBranch: 'main',
    buildDefault: { model: 'opus', effort: 'high' },
    tasks: [
      { id: '1', title: 'Mine', base: 'main', prompt: 'Big', model: { model: 'fable', effort: '', by: 'person' } },
      { id: '2', title: 'Open', base: 'main', prompt: 'Small' },
    ],
  });
  assert.match(prompt, /\[1\] Mine\nstarts from: main\n\(model chosen by the person\)/);
  assert.doesNotMatch(prompt, /\[2\] Open\nstarts from: main\n\(model chosen/);
  assert.match(prompt, /"haiku" \(Haiku/);
  assert.match(prompt, /keep the usual choice\s+\(Opus, high reasoning\)/);
  assert.match(prompt, /"modelWhy"/);
});

test('starting a task passes its model on; carrying on after the usage limit uses the task\'s current choice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskmodel-'));
  try {
    const list = new Tasks(null, dir);
    const t = list.add({ prompt: 'Do it', base: 'main', model: { model: 'haiku', effort: 'low' } });
    const started = [];
    await list.start(t.id, { startJob: async (job) => started.push(job), taken: [] });
    assert.deepEqual(started[0].model, { model: 'haiku', effort: 'low', by: 'person' });

    const u = list.add({ prompt: 'Carry on', base: 'main' });
    u.resumeFrom = 'feature/old';
    const continued = [];
    list.setModel(u.id, { model: 'sonnet', effort: '' });
    await list.start(u.id, { startJob: async () => {}, continueJob: async (job) => (continued.push(job), { attempt: 2 }), taken: [] });
    assert.deepEqual(continued[0].model, { model: 'sonnet', effort: '', by: 'person' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A stand-in for the claude CLI that writes its arguments to runs.log, says it is "claude-test-model", and maybe asks. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "args: $*"; } >> "${dir}/runs.log"
echo work-$(date +%s%N) > "work-$(date +%s%N).txt"
echo '{"type":"system","subtype":"init","session_id":"s1","model":"claude-test-model"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}'
if [ -e "${dir}/ask" ]; then
  rm "${dir}/ask"
  printf '%s\\n' '{"type":"result","result":"Made it.\\n\\nQUESTION: Blue or green?"}'
  exit 0
fi
echo '{"type":"result","result":"All done","total_cost_usd":0.25}'
`, { mode: 0o755 });
  return fake;
}

const ended = (jobs, branch) => new Promise((resolve) => {
  const on = (job) => {
    if (job.branch === branch && job.status !== 'running') {
      jobs.off('job', on);
      resolve(job);
    }
  };
  jobs.on('job', on);
});

test('Claude builds with the task\'s model, uses it again after a question, records the model it used, and conflict fixes use Settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-taskmodel-'));
  const before = process.env.CLAUDE_BIN;
  const beforeModel = process.env.CLAUDE_MODEL;
  delete process.env.CLAUDE_MODEL;
  process.env.CLAUDE_BIN = fakeClaude(dir);
  setModelChoices(() => SETTINGS);
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const repo = new Repo(repoDir);
    const jobs = new Jobs(repo, path.join(dir, 'data'));
    const args = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run').filter(Boolean).map((r) => r.trim());

    fs.writeFileSync(path.join(dir, 'ask'), '');
    let done = ended(jobs, 'feature/a');
    await jobs.start({ branch: 'feature/a', base: 'main', prompt: 'Do A', model: { model: 'haiku', effort: 'low', by: 'person' } });
    const asked = await done;
    assert.equal(asked.status, 'question');
    assert.match(args()[0], /--model haiku --effort low$/);
    assert.deepEqual(asked.ranWith, { model: 'haiku', effort: 'low' });
    assert.equal(asked.modelUsed, 'claude-test-model', 'the model Claude Code says it used');

    // Answering carries on with the same model (or the task's current one, when given).
    done = ended(jobs, 'feature/a');
    await jobs.answer({ branch: 'feature/a', answer: 'Green' });
    await done;
    assert.match(args()[1], /--model haiku --effort low$/);

    // No own choice: Settings → "Building branches".
    done = ended(jobs, 'feature/b');
    await jobs.start({ branch: 'feature/b', base: 'main', prompt: 'Do B' });
    const b = await done;
    assert.match(args()[2], /--model opus --effort high$/);
    assert.deepEqual(b.ranWith, { model: 'opus', effort: 'high' });

    // A conflict fix on a task's branch keeps to Settings, not the task's model.
    done = ended(jobs, 'feature/a');
    await jobs.catchUp({ branch: 'feature/a', mergeSource: 'main' });
    await done;
    assert.match(args()[3], /--model opus --effort high$/);
  } finally {
    setModelChoices(() => readModelChoices());
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    if (beforeModel !== undefined) process.env.CLAUDE_MODEL = beforeModel;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
