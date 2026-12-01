// Run with: npm test
// "let Claude suggest" on one task: Claude is asked straight away, in a quick run on a small model, for the task's
// model and reasoning level, with the same rules and choices as planning; the page shows "Suggesting…" meanwhile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Tasks, SUGGEST_MODEL, modelSuggestPrompt, parseModelSuggestion, planPrompt } from './tasks.js';
import { askClaude } from './prText.js';
import { taskModelTag } from '../web/src/taskModel.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-suggestmodel-'));
const OPTIONS = { choices: { build: { model: 'opus', effort: 'high' } } };

test('the one-task request uses planning\'s rules and only the models Claude may use', () => {
  const pm = { suggest: true, allowed: ['sonnet', 'haiku'] };
  const task = { title: 'Fix a typo', prompt: 'The start page says "Brnach"; fix it.' };
  const prompt = modelSuggestPrompt({ task, buildDefault: { model: 'opus', effort: 'high' }, planModels: pm });
  assert.match(prompt, /Fix a typo/);
  assert.match(prompt, /"Brnach"/);
  assert.match(prompt, /Only these models may be used: "sonnet" \(Sonnet \(faster\)\), "haiku"/);
  assert.doesNotMatch(prompt, /"fable"/);
  assert.match(prompt, /keep the usual choice \(Opus, high reasoning\)/);
  assert.match(prompt, /small text fix: a faster model is enough/);
  // Planning says the same rules.
  const plan = planPrompt({ tasks: [{ id: '1', ...task, base: 'main' }], defaultBranch: 'main', buildDefault: { model: 'opus', effort: 'high' }, planModels: pm });
  for (const line of prompt.split('\n').filter((l) => l.startsWith('  '))) assert.ok(plan.includes(line), `planning has: ${line}`);
});

test('Claude\'s reply becomes the task\'s model with its reason; unticked models are dropped', () => {
  const pm = { suggest: true, allowed: ['sonnet', 'haiku'] };
  assert.deepEqual(parseModelSuggestion('{"model":"haiku","effort":"low","modelWhy":"small text fix: a faster model is enough"}', pm),
    { model: { model: 'haiku', effort: 'low', by: 'plan', why: 'small text fix: a faster model is enough' }, why: 'small text fix: a faster model is enough' });
  assert.deepEqual(parseModelSuggestion('Sure:\n```json\n{"model":"fable","effort":"high","modelWhy":"hard"}\n```', pm).model,
    { model: '', effort: 'high', by: 'plan', why: 'hard' }, 'Fable is not ticked: only the reasoning level is kept');
  assert.deepEqual(parseModelSuggestion('{"model":"","effort":"","modelWhy":"the usual is right"}', pm), { model: null, why: 'the usual is right' });
  assert.throws(() => parseModelSuggestion('I think Sonnet', pm), /did not reply with a model/);
});

test('asking shows "Suggesting…", then puts Claude\'s suggestion on the task over the person\'s old choice', async () => {
  const asked = [];
  let answer;
  const list = new Tasks(null, tmp(), { askModel: (prompt) => { asked.push(prompt); return new Promise((r) => { answer = r; }); } });
  const task = list.add({ prompt: 'Fix a typo on the start page', base: 'main', model: { model: 'fable', effort: 'max' } });
  const done = list.suggestModel(task.id, { buildDefault: { model: 'opus', effort: 'high' } });
  assert.equal(list.get(task.id).model, undefined, 'the person\'s choice is forgotten at once');
  assert.equal(list.get(task.id).modelAsk.status, 'thinking');
  assert.equal(taskModelTag(list.get(task.id), OPTIONS).text, 'Suggesting…');
  assert.match(asked[0], /Fix a typo on the start page/);
  // Asking again while Claude answers doesn't start a second question.
  await list.suggestModel(task.id);
  assert.equal(asked.length, 1);
  answer('{"model":"haiku","effort":"low","modelWhy":"small text fix: a faster model is enough"}');
  await done;
  const after = list.get(task.id);
  assert.deepEqual(after.model, { model: 'haiku', effort: 'low', by: 'plan', why: 'small text fix: a faster model is enough', asked: true });
  assert.equal(after.modelAsk, undefined);
  const tag = taskModelTag(after, OPTIONS);
  assert.equal(tag.text, 'Haiku · low reasoning');
  assert.equal(tag.title, 'Claude suggested this: small text fix: a faster model is enough');
});

test('when Claude fails, the task keeps Settings and says so in plain words', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => { throw new Error('Claude stopped unexpectedly (exit code 1)'); } });
  const task = list.add({ prompt: 'Add dark mode', base: 'main', model: { model: 'opus', effort: '' } });
  await list.suggestModel(task.id);
  const after = list.get(task.id);
  assert.equal(after.model, undefined, 'Settings model');
  assert.equal(after.modelAsk.status, 'failed');
  assert.match(after.modelAsk.error, /could not suggest a model just now, so the task keeps the Settings model/);
  assert.match(after.modelAsk.detail, /exit code 1/);
  // Picking a model by hand clears the message.
  list.setModel(task.id, { model: 'sonnet', effort: '' });
  assert.equal(list.get(task.id).modelAsk, undefined);
});

test('Claude may say the Settings model is right; the reason is kept', async () => {
  const list = new Tasks(null, tmp(), { askModel: async () => '{"model":"","effort":"","modelWhy":"a normal change"}' });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  await list.suggestModel(task.id);
  assert.equal(list.get(task.id).model, undefined);
  assert.deepEqual(list.get(task.id).modelAsk, { status: 'kept', why: 'a normal change' });
});

test('with Claude choosing models switched off in Settings, it only goes back to Settings', async () => {
  let asked = 0;
  const list = new Tasks(null, tmp(), { planModels: () => ({ suggest: false }), askModel: async () => { asked += 1; return '{}'; } });
  const task = list.add({ prompt: 'Add a button', base: 'main', model: { model: 'opus', effort: '' } });
  await list.suggestModel(task.id);
  assert.equal(asked, 0);
  assert.equal(list.get(task.id).model, undefined);
  assert.equal(list.get(task.id).modelAsk, undefined);
});

test('an answer that comes after the person picked a model, or after the task started, is not used', async () => {
  let answer;
  const list = new Tasks(null, tmp(), { askModel: () => new Promise((r) => { answer = r; }) });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  const done = list.suggestModel(task.id);
  list.setModel(task.id, { model: 'opus', effort: 'high' });
  answer('{"model":"haiku","effort":"low","modelWhy":"small"}');
  await done;
  assert.deepEqual(list.get(task.id).model, { model: 'opus', effort: 'high', by: 'person' });

  const other = list.add({ prompt: 'Something else', base: 'main' });
  const done2 = list.suggestModel(other.id);
  list.get(other.id).status = 'building';
  assert.throws(() => list.suggestModel(other.id), /working on this task/);
  answer('{"model":"haiku","effort":"low","modelWhy":"small"}');
  await done2;
  assert.equal(list.get(other.id).model, undefined);
  assert.equal(list.get(other.id).modelAsk, undefined);
});

test('a question still open when the app stopped is forgotten when it starts again', async () => {
  const dir = tmp();
  const list = new Tasks(null, dir, { askModel: () => new Promise(() => {}) });
  const task = list.add({ prompt: 'Add a button', base: 'main' });
  list.suggestModel(task.id);
  assert.equal(new Tasks(null, dir).get(task.id).modelAsk, undefined);
});

test('the quick run uses a small, fast model, no tools, and the project\'s account', async () => {
  assert.deepEqual(SUGGEST_MODEL, { model: 'haiku', effort: 'low' });
  let seen;
  const spawn = (args, opts) => {
    seen = { args, opts };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit('data', JSON.stringify({ is_error: false, result: '{"model":"haiku"}' }));
      child.emit('close', 0);
    });
    return child;
  };
  const reply = await askClaude('q', { cwd: '/tmp', spawn, use: 'plan', model: SUGGEST_MODEL, project: '/p' });
  assert.equal(reply, '{"model":"haiku"}');
  assert.equal(seen.opts.use, 'plan');
  assert.deepEqual(seen.opts.model, SUGGEST_MODEL);
  assert.equal(seen.opts.project, '/p');
  assert.ok(seen.args.includes('--disallowedTools'));
  assert.match(seen.args[seen.args.indexOf('--disallowedTools') + 1], /Read/);
});
