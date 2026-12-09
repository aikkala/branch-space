// Run with: npm test
// Settings → Claude models → "Let Claude choose a model for each task" and "Models Claude may use": planning only
// suggests ticked models, never changes a model the person picked, and suggests none at all when switched off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, parsePlan, planPrompt } from './tasks.js';
import { cleanPlanModels, readPlanModels, savePlanModels, saveModelChoices, readModelChoices, mayPlanModel, ruledOutSuggestion, replaceUsedUp } from './models.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-planmodels-'));

test('by default Claude may suggest every model; the choices are saved next to the per-kind models', () => {
  const dir = tmp();
  try {
    assert.deepEqual(readPlanModels(dir), { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] });
    saveModelChoices(dir, { build: { model: 'opus' } });
    assert.deepEqual(savePlanModels(dir, { allowed: ['haiku', 'sonnet'] }), { suggest: true, allowed: ['sonnet', 'haiku'] });
    assert.deepEqual(savePlanModels(dir, { suggest: false }), { suggest: false, allowed: ['sonnet', 'haiku'] });
    assert.equal(readModelChoices(dir).build.model, 'opus', 'saving these keeps the per-kind choices');
    saveModelChoices(dir, { chat: { model: 'haiku' } });
    assert.deepEqual(readPlanModels(dir), { suggest: false, allowed: ['sonnet', 'haiku'] }, 'and the other way round');
    assert.throws(() => savePlanModels(dir, { allowed: [] }), /at least one/);
    assert.throws(() => savePlanModels(dir, { allowed: ['gpt-9'] }), /Unknown model/);
    assert.deepEqual(readPlanModels(dir).allowed, ['sonnet', 'haiku'], 'a refused change leaves it as it was');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the rule: only ticked models, and only while suggesting is on; "" (usual choice) is always fine', () => {
  const pm = cleanPlanModels({ allowed: ['sonnet', 'haiku'] });
  assert.equal(mayPlanModel('haiku', pm), true);
  assert.equal(mayPlanModel('fable', pm), false);
  assert.equal(mayPlanModel('', pm), true);
  assert.equal(mayPlanModel('haiku', { suggest: false }), false);
  assert.equal(ruledOutSuggestion({ model: 'fable', by: 'plan' }, pm), true);
  assert.equal(ruledOutSuggestion({ model: 'fable', by: 'person' }, pm), false, 'the person\'s own pick is never ruled out');
  assert.equal(ruledOutSuggestion({ model: 'fable', by: 'plan' }, { suggest: false, allowed: ['haiku'] }), false, 'switched off: nothing changes');
  assert.deepEqual(cleanPlanModels({ allowed: [] }).allowed, ['fable', 'opus', 'sonnet', 'haiku'], 'never none');
});

test('planning never suggests an unticked model, and keeps models the person picked even when unticked', () => {
  const dir = tmp();
  try {
    const settings = { suggest: true, allowed: ['sonnet', 'haiku'] };
    const list = new Tasks(null, dir, { planModels: () => settings });
    const mine = list.add({ prompt: 'Big redesign', base: 'main', model: { model: 'fable', effort: 'xhigh' } });
    const big = list.add({ prompt: 'Tricky sync change', base: 'main' });
    const small = list.add({ prompt: 'Fix a typo', base: 'main' });
    const reply = JSON.stringify({
      order: [
        { id: small.id, model: 'haiku', effort: 'low', modelWhy: 'small' },
        { id: big.id, model: 'fable', effort: 'high', modelWhy: 'tricky' },
        { id: mine.id, model: 'haiku', effort: 'low' },
      ],
    });
    list.applyPlan(parsePlan(reply, [mine.id, big.id, small.id], settings));
    assert.equal(small.model.model, 'haiku');
    assert.equal(big.model.model, '', 'Fable is unticked: not suggested (the reasoning level still is)');
    assert.equal(big.model.effort, 'high');
    assert.deepEqual(mine.model, { model: 'fable', effort: 'xhigh', by: 'person' }, 'the person\'s Fable stays');
    for (const t of list.tasks) assert.ok(t.model?.by === 'person' || !t.model?.model || settings.allowed.includes(t.model.model));

    // Even if a suggestion slips past parsing, applying the plan refuses it.
    list.applyPlan({ summary: '', order: [{ id: small.id, why: '', after: null, model: { model: 'opus', effort: 'low', by: 'plan' } }] });
    assert.deepEqual(small.model, { model: '', effort: 'low', by: 'plan' }, 'opus is unticked: only the reasoning level is kept');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the planning request lists only the ticked models, and asks for none when switched off', () => {
  const tasks = [
    { id: '1', title: 'Mine', base: 'main', prompt: 'Big', model: { model: 'fable', effort: '', by: 'person' } },
    { id: '2', title: 'Open', base: 'main', prompt: 'Small' },
  ];
  const limited = planPrompt({ defaultBranch: 'main', tasks, planModels: { allowed: ['sonnet', 'haiku'] } });
  assert.match(limited, /Only these models may be used: "sonnet" \(Sonnet \(faster\)\), "haiku"/);
  assert.doesNotMatch(limited, /"fable"|"opus"/);
  const off = planPrompt({ defaultBranch: 'main', tasks, planModels: { suggest: false } });
  assert.doesNotMatch(off, /"modelWhy"|model chosen by the person|Only these models/);
  assert.match(off, /"after"/, 'still asks for the order and its reasons');
});

test('switched off: planning still orders the tasks but changes no model, and earlier suggestions stay', () => {
  const dir = tmp();
  try {
    let settings = { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] };
    const list = new Tasks(null, dir, { planModels: () => settings });
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main' });
    list.applyPlan(parsePlan(JSON.stringify({ order: [{ id: a.id, model: 'sonnet' }, { id: b.id }] }), [a.id, b.id], settings));
    assert.equal(a.model.model, 'sonnet');
    list.plan.plannedIds = [a.id, b.id];

    settings = { suggest: false, allowed: ['haiku'] };
    const reply = JSON.stringify({ order: [{ id: b.id, why: 'first now', model: 'haiku' }, { id: a.id, why: 'then', model: 'haiku' }] });
    list.applyPlan(parsePlan(reply, [a.id, b.id], settings));
    assert.deepEqual(list.tasks.map((t) => t.id), [b.id, a.id], 'ordered');
    assert.equal(b.why, 'first now', 'with its reasons');
    assert.equal(b.model, undefined, 'no model suggested: Settings');
    assert.equal(a.model.model, 'sonnet', 'the earlier suggestion is not wiped');
    assert.equal(list.needsPlan(), false, 'nothing to replan while switched off');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task left on a suggested model that is now unticked gets planned again, and is never built with it', async () => {
  const dir = tmp();
  try {
    let settings = { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] };
    const list = new Tasks(null, dir, { planModels: () => settings });
    const a = list.add({ prompt: 'A', base: 'main' });
    const b = list.add({ prompt: 'B', base: 'main', model: { model: 'fable', effort: '' } });
    list.applyPlan(parsePlan(JSON.stringify({ order: [{ id: a.id, model: 'fable' }, { id: b.id }] }), [a.id, b.id], settings));
    list.plan.plannedIds = [a.id, b.id];
    assert.equal(list.needsPlan(), false);

    settings = { suggest: true, allowed: ['sonnet', 'haiku'] };
    assert.equal(list.needsPlan(), true, 'autopilot plans again for the ruled-out suggestion');

    // Planning drops the ruled-out suggestion first (so it is gone even if the plan fails), never the person's pick.
    list.repo = { resolve: async () => { throw new Error('no repo here'); } };
    await assert.rejects(list.startPlan({ defaultBranch: 'main' }), /no repo here/);
    assert.equal(a.model, undefined, 'back to Settings until a new suggestion');
    assert.deepEqual(b.model, { model: 'fable', effort: '', by: 'person' });
    assert.equal(list.needsPlan(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a model Claude suggested in the chat is kept on the task, and planning treats it like its own suggestion', () => {
  const dir = tmp();
  try {
    const settings = { suggest: true, allowed: ['opus', 'sonnet', 'haiku'] };
    const list = new Tasks(null, dir, { planModels: () => settings });
    // Unknown values in a chat suggestion are dropped rather than refusing the task.
    const chat = list.add({ prompt: 'Fix a typo', base: 'main', model: { model: 'sonnet', effort: 'nonsense', by: 'chat', why: 'a tiny fix' } });
    assert.deepEqual(chat.model, { model: 'sonnet', effort: '', by: 'chat', why: 'a tiny fix' });
    const plain = list.add({ prompt: 'Something', base: 'main', model: { model: '', effort: '', by: 'chat' } });
    assert.equal(plain.model, undefined, 'a chat suggestion of nothing leaves the Settings choice');
    const mine = list.add({ prompt: 'Mine', base: 'main', model: { model: 'opus', effort: 'high' } });
    assert.equal(mine.model.by, 'person');
    // Planning is not told the chat's pick is the person's, and may revise it; the person's own stays.
    assert.doesNotMatch(planPrompt({ tasks: [chat], defaultBranch: 'main', planModels: settings }), /model chosen by the person/);
    list.applyPlan({ summary: '', order: [
      { id: chat.id, why: '', after: null, model: { model: 'haiku', effort: 'low', by: 'plan' } },
      { id: mine.id, why: '', after: null, model: { model: 'haiku', effort: 'low', by: 'plan' } },
    ] });
    assert.deepEqual(list.get(chat.id).model, { model: 'haiku', effort: 'low', by: 'plan' });
    assert.equal(list.get(mine.id).model.model, 'opus');
    // A chat suggestion of a model no longer allowed, or used up, is treated like planning's.
    assert.equal(ruledOutSuggestion({ model: 'fable', by: 'chat' }, settings), true);
    assert.equal(replaceUsedUp({ model: 'opus', effort: 'high', by: 'chat' }, { ...settings, full: ['opus'] }).model, 'sonnet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
