// Run with: npm test
// The page's words for a task's model (web/src/taskModel.js): the tag in the task list and the branch panel's line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtWith, chatTaskModel, describeModel, modelName, taskModelTag } from '../web/src/taskModel.js';

const OPTIONS = {
  models: [{ id: '', name: 'Default' }, { id: 'opus', name: 'Opus' }, { id: 'haiku', name: 'Haiku (fastest, smallest)' }],
  efforts: [{ id: '', name: 'Default' }, { id: 'low', name: 'Low' }, { id: 'xhigh', name: 'Extra high' }],
  choices: { build: { model: 'opus', effort: 'xhigh' } },
};

test('each task in the list says which model builds it and where that choice comes from', () => {
  assert.deepEqual(taskModelTag({}, OPTIONS), { text: 'Opus · extra high reasoning', title: 'As in Settings → Claude models → Building branches', own: null });
  assert.deepEqual(taskModelTag({ model: { model: 'haiku', effort: '', by: 'person' } }, OPTIONS),
    { text: 'Haiku · extra high reasoning', title: 'You chose this model for the task', own: 'person' });
  const planned = taskModelTag({ model: { model: 'haiku', effort: 'low', by: 'plan', why: 'small text fix' } }, OPTIONS);
  assert.equal(planned.text, 'Haiku · low reasoning');
  assert.equal(planned.title, 'Claude suggested this when planning: small text fix');
  assert.equal(taskModelTag({}, null).text, 'Claude Code’s default model', 'before the options load, or nothing chosen anywhere');
  assert.equal(describeModel({ model: '', effort: 'low' }), 'Claude Code’s default model · low reasoning');
  // Where Claude Code's settings say which model its default is, that is named.
  assert.equal(describeModel({ model: '', effort: '' }, { ...OPTIONS, defaults: { model: 'opus' } }), 'Default (Opus)');
  assert.equal(describeModel({ model: '', effort: '' }, { ...OPTIONS, defaults: { model: 'claude-sonnet-5-5' } }), 'Default (Sonnet 5.5)');
});

test('the branch panel says which model built the branch', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5');
  assert.equal(modelName('claude-fable-5-2[1m]'), 'Fable 5.2');
  assert.equal(modelName('something-else'), 'something-else');
  assert.equal(builtWith({ modelUsed: 'claude-haiku-5-5', ranWith: { model: 'haiku', effort: 'xhigh' } }), 'built with Haiku 5.5 · extra high reasoning');
  assert.equal(builtWith({ ranWith: { model: 'sonnet', effort: '' } }), 'built with Sonnet', 'before Claude said which');
  assert.equal(builtWith({ ranWith: { model: '', effort: '' } }), 'built with the default model');
  assert.equal(builtWith({ costUsd: 1 }), null, 'work from before this was kept');
});

test('a model Claude suggested in the chat says so, in the task list and under the task in the chat', () => {
  const task = { id: '1', model: { model: 'opus', effort: 'high', by: 'chat', why: 'a tricky change' } };
  assert.deepEqual(taskModelTag(task, OPTIONS), { text: 'Opus · high reasoning', title: 'Suggested in the chat: a tricky change', own: 'chat' });
  assert.equal(chatTaskModel(task, null, OPTIONS).text, 'Opus · high reasoning');
  // The task as the list has it now wins over what the chat message kept (planning may have changed it).
  assert.equal(chatTaskModel({ id: '1', model: { model: 'haiku', effort: '', by: 'plan' } }, task.model, OPTIONS).own, 'plan');
  assert.equal(chatTaskModel({ id: '1' }, task.model, OPTIONS), null, 'back to Settings: nothing to say');
  assert.equal(chatTaskModel(null, task.model, OPTIONS).text, 'Opus · high reasoning', 'before the list has loaded');
  assert.equal(chatTaskModel(null, null, OPTIONS), null);
});
