// Run with: npm test
// The page's words for a task's model (web/src/taskModel.js): the tag in the task list and the branch panel's line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtWith, describeModel, modelName, taskModelTag } from '../web/src/taskModel.js';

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
  assert.equal(taskModelTag({}, null).text, 'Default model', 'before the options load, or nothing chosen anywhere');
  assert.equal(describeModel({ model: '', effort: 'low' }), 'Default model · low reasoning');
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
