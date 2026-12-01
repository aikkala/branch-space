// Run with: npm test
// Usage limits for one model only (e.g. a weekly limit for Fable): told apart from the general ones (5-hour, weekly),
// named in plain words, shown as "other models can still work" rather than "Claude limit reached", marked in the
// model pickers, and kept out of Claude's model suggestions until they start over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fullModels, generalFull, modelLabel, nextModel, splitWindow, windowModel } from './modelLimits.js';
import { RateLimits } from './limits.js';
import { cleanPlanModels, mayPlanModel, readPlanModels, replaceUsedUp, ruledOutSuggestion, savePlanModels, suggestableModels, withUsedUp } from './models.js';
import { Tasks, modelSuggestPrompt, parseModelSuggestion, parsePlan, planPrompt } from './tasks.js';
import { LimitWatch, Notifier } from './notify.js';
import { leftoverChance } from './leftover.js';
import { asOf, buttonText, clockTime, limitsView, usedUpModels, windowNames, windowText } from '../web/src/limits.js';
import { continueChoice } from '../web/src/taskModel.js';

const H = 60 * 60000;
const NOW = Date.UTC(2026, 11, 1, 12, 0);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-modellimits-'));

/** Limits as limits.js keeps them: general 5-hour and weekly windows plus `extra` ones. */
function limits({ fiveHour = 0.3, week = 0.4, extra = {}, seenAt = NOW, status = 'allowed', type = null } = {}) {
  return {
    status,
    type,
    seenAt,
    windows: {
      five_hour: { used: fiveHour, resetsAt: NOW + 2 * H, status: fiveHour >= 1 ? 'rejected' : 'allowed' },
      seven_day: { used: week, resetsAt: NOW + 72 * H, status: week >= 1 ? 'rejected' : 'allowed' },
      ...extra,
    },
  };
}
const fableOut = (over = {}) => ({ seven_day_fable: { used: 1, resetsAt: NOW + 6 * H, status: 'rejected', ...over } });

// ---- names ------------------------------------------------------------------------------------------------------

test('every model gets a plain name, also in a limit\'s label', () => {
  assert.equal(windowNames('seven_day_fable').long, 'This week, Fable model');
  assert.equal(windowNames('seven_day_opus').long, 'This week, Opus model');
  assert.equal(windowNames('seven_day_sonnet').long, 'This week, Sonnet model');
  assert.equal(windowNames('seven_day_haiku').long, 'This week, Haiku model');
  assert.equal(windowNames('seven_day_haiku').short, 'week (Haiku)');
  assert.equal(windowNames('five_hour_opus').long, 'Next few hours, Opus model');
  assert.equal(windowNames('seven_day_fable').model, 'fable');
  assert.equal(windowNames('five_hour').long, 'Next few hours');
  assert.equal(windowNames('seven_day').model, null);
});

test('an unknown future model is named from its name, and nothing shows raw underscores', () => {
  assert.equal(windowNames('seven_day_mythos').long, 'This week, Mythos model');
  assert.equal(windowNames('seven_day_mythos_2').long, 'This week, Mythos model', 'a version number is left out');
  assert.equal(modelLabel('mythos'), 'Mythos');
  assert.equal(windowModel('seven_day_oauth_apps'), null, 'not a model');
  for (const key of ['seven_day_oauth_apps', 'thirty_day_opus', 'something_else', 'seven_day_mythos']) {
    const n = windowNames(key);
    for (const text of [n.short, n.long, n.what]) assert.doesNotMatch(text, /_/, `${key}: ${text}`);
  }
  assert.equal(windowNames('thirty_day_opus').long, 'Thirty day, Opus model');
  assert.deepEqual(splitWindow('seven_day_opus'), { period: 'seven_day', model: 'opus', rest: '' });
});

// ---- the top bar ------------------------------------------------------------------------------------------------

test('only one model\'s limit used up: a warning that other models can still work, not "Claude limit reached"', () => {
  const view = limitsView(limits({ extra: fableOut() }), NOW);
  assert.equal(view.level, 'warning');
  assert.deepEqual(view.modelsOut.map((m) => [m.model, m.name]), [['fable', 'Fable']]);
  const text = buttonText(view, NOW);
  assert.equal(text, `Fable's limit is used up until ${clockTime(NOW + 6 * H, NOW)} · other models can still work`);
  assert.doesNotMatch(text, /limit reached/);
  const row = view.windows.find((w) => w.key === 'seven_day_fable');
  assert.equal(row.level, 'blocked', 'its own row still shows it full');
  assert.match(windowText(row, NOW), /Fable can't work until this starts over, in 6 h \(at .+\)$/);
  // The general limits come first, then each model's.
  assert.deepEqual(view.windows.map((w) => w.key), ['five_hour', 'seven_day', 'seven_day_fable']);
});

test('a general limit used up still says "Claude limit reached", whatever the models\' own limits say', () => {
  const view = limitsView(limits({ fiveHour: 1, extra: fableOut() }), NOW);
  assert.equal(view.level, 'blocked');
  assert.equal(view.top.key, 'five_hour');
  assert.equal(buttonText(view, NOW), 'Claude limit reached · back in 2 h');
  const week = limitsView(limits({ week: 1 }), NOW);
  assert.equal(week.level, 'blocked');
  assert.match(buttonText(week, NOW), /^Claude limit reached/);
});

test('several models used up are listed; a model\'s limit whose reset time has passed is available again', () => {
  const two = limitsView(limits({ extra: { ...fableOut(), seven_day_opus: { used: 1, resetsAt: NOW + H, status: 'rejected' } } }), NOW);
  assert.equal(buttonText(two, NOW), 'Fable and Opus limits are used up · other models can still work');
  const later = NOW + 7 * H; // after Fable's reset time
  const view = limitsView(limits({ extra: fableOut() }), later);
  assert.deepEqual(view.modelsOut, []);
  assert.match(buttonText(view, later), /^Claude usage · /);
  assert.deepEqual(fullModels(limits({ extra: fableOut() }), later), {});
  assert.deepEqual(usedUpModels(limits({ extra: fableOut() }), later), {});
});

test('a model\'s limit nearly full is only a warning, as before', () => {
  const view = limitsView(limits({ extra: { seven_day_opus: { used: 0.8, resetsAt: NOW + 6 * H, status: 'allowed_warning' } } }), NOW);
  assert.equal(view.level, 'warning');
  assert.deepEqual(view.modelsOut, []);
  assert.match(buttonText(view, NOW), /week \(Opus\) 80%/);
});

test('how fresh: each limit remembers when Claude last reported it, and old figures say "as of … ago"', () => {
  const store = new RateLimits();
  const event = (windows) => ({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: windows } });
  const sec = (ms) => Math.round(ms / 1000);
  store.record(event({
    five_hour: { utilization: 0.2, resetsAt: sec(NOW + 4 * H), status: 'allowed' },
    seven_day_fable: { utilization: 1, resetsAt: sec(NOW + 6 * H), status: 'rejected' },
  }), NOW - 2 * H);
  // A later run with another model doesn't report Fable's limit: it keeps when it was said.
  store.record(event({ five_hour: { utilization: 0.3, resetsAt: sec(NOW + 4 * H), status: 'allowed' } }), NOW);
  const saved = store.get();
  assert.equal(saved.windows.five_hour.seenAt, NOW);
  assert.equal(saved.windows.seven_day_fable.seenAt, NOW - 2 * H);
  assert.deepEqual(fullModels(saved, NOW).fable, { resetsAt: NOW + 6 * H, seenAt: NOW - 2 * H, key: 'seven_day_fable' });
  const view = limitsView(saved, NOW);
  assert.equal(view.level, 'warning');
  assert.match(windowText(view.windows.find((w) => w.model === 'fable'), NOW), /as of 2 h ago/);
  const marks = usedUpModels(saved, NOW);
  assert.equal(marks.fable.text, `used up until ${clockTime(NOW + 6 * H, NOW)} (as of 2 h ago)`);
  assert.equal(asOf(NOW - 60000, NOW), '', 'a figure from a minute ago is as good as current');
  assert.equal(generalFull(saved, NOW), false);
});

// ---- the model pickers' starting choice -------------------------------------------------------------------------

test('"Continue with another model…" skips other models that are used up too', () => {
  assert.deepEqual(continueChoice({ model: 'fable', effort: 'high' }, 'fable', null, ['opus']), { model: 'sonnet', effort: 'high' });
  assert.deepEqual(continueChoice({ model: 'fable', effort: '' }, 'fable', null, []), { model: 'opus', effort: '' });
  assert.deepEqual(continueChoice({ model: 'haiku', effort: '' }, 'haiku', null, ['sonnet', 'opus', 'fable']), { model: 'sonnet', effort: '' }, 'all used up: the usual next one');
});

// ---- Claude's suggestions ---------------------------------------------------------------------------------------

test('a used-up model is not suggested; the person\'s own pick never changes', () => {
  const pm = withUsedUp({ suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] }, limits({ extra: fableOut() }), NOW);
  assert.deepEqual(pm.full, ['fable']);
  assert.deepEqual(suggestableModels(pm), ['opus', 'sonnet', 'haiku']);
  assert.equal(mayPlanModel('fable', pm), false);
  assert.equal(mayPlanModel('opus', pm), true);
  assert.equal(ruledOutSuggestion({ model: 'fable', by: 'plan' }, pm), true);
  assert.equal(ruledOutSuggestion({ model: 'fable', by: 'person' }, pm), false);
  assert.equal(replaceUsedUp({ model: 'fable', effort: 'high', by: 'person' }, pm), null);
  assert.deepEqual(replaceUsedUp({ model: 'fable', effort: 'high', by: 'plan' }, pm),
    { model: 'opus', effort: 'high', by: 'plan', why: 'Fable\'s usage limit is used up, so the next best model' });
  // "Models Claude may use" still counts: with Opus unticked, the next best is Sonnet.
  const ticked = withUsedUp({ suggest: true, allowed: ['fable', 'sonnet'] }, limits({ extra: fableOut() }), NOW);
  assert.equal(replaceUsedUp({ model: 'fable', effort: '', by: 'plan' }, ticked).model, 'sonnet');
  assert.equal(nextModel('haiku', ['fable', 'opus', 'sonnet', 'haiku'], ['sonnet']), 'opus', 'nothing further down: the nearest one up');
  // Once its reset time has passed, it may be suggested again.
  assert.equal(withUsedUp({}, limits({ extra: fableOut() }), NOW + 7 * H).full, undefined);
  assert.equal(cleanPlanModels({}).full, undefined, 'nothing extra when no model is used up');
});

test('the used-up list is never saved with Settings', () => {
  const dir = tmp();
  try {
    savePlanModels(dir, { suggest: true });
    assert.deepEqual(readPlanModels(dir), { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('planning and "let Claude suggest" are told not to name a used-up model, and drop it if Claude does', () => {
  const pm = withUsedUp({ suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] }, limits({ extra: fableOut() }), NOW);
  const task = { id: '1', title: 'Redesign', prompt: 'A big redesign', base: 'main' };
  for (const prompt of [modelSuggestPrompt({ task, planModels: pm }), planPrompt({ tasks: [task], defaultBranch: 'main', planModels: pm })]) {
    assert.match(prompt, /Only these models may be used: "opus" \(Opus\), "sonnet"/);
    assert.match(prompt, /Not now: "fable" \(its own usage limit is used up/);
  }
  assert.deepEqual(parseModelSuggestion('{"model":"fable","effort":"high","modelWhy":"hard"}', pm).model, { model: '', effort: 'high', by: 'plan', why: 'hard' });
  const plan = parsePlan(JSON.stringify({ order: [{ id: '1', model: 'fable', effort: 'high' }] }), ['1'], pm);
  assert.equal(plan.order[0].model.model, '');
  // Every allowed model used up: Claude keeps the usual choice.
  const none = withUsedUp({ suggest: true, allowed: ['fable'] }, limits({ extra: fableOut() }), NOW);
  assert.match(modelSuggestPrompt({ task, planModels: none }), /No model may be named right now/);
});

test('"let Claude suggest" on one task never lands on a used-up model', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir, {
      planModels: () => withUsedUp({}, limits({ extra: fableOut() }), NOW),
      askModel: async () => '{"model":"fable","effort":"high","modelWhy":"tricky"}',
    });
    const task = list.add({ prompt: 'A tricky change', base: 'main' });
    const after = await list.suggestModel(task.id);
    assert.notEqual(after.model?.model, 'fable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('starting a task: Claude\'s used-up suggestion becomes the next best model; the person\'s pick stays', async () => {
  const dir = tmp();
  try {
    let report = limits({ extra: fableOut() });
    const list = new Tasks(null, dir, { planModels: () => withUsedUp({ suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] }, report, NOW) });
    const suggested = list.add({ prompt: 'Suggested Fable', base: 'main' });
    suggested.model = { model: 'fable', effort: 'high', by: 'plan', why: 'tricky' };
    const mine = list.add({ prompt: 'Picked Fable', base: 'main', model: { model: 'fable', effort: 'high' } });
    const started = [];
    const startJob = async (job) => started.push(job);
    await list.start(suggested.id, { startJob, taken: [] });
    assert.equal(started[0].model.model, 'opus');
    assert.equal(started[0].model.effort, 'high');
    assert.match(started[0].model.why, /Fable's usage limit is used up/);
    await list.start(mine.id, { startJob, taken: [suggested.branch] });
    assert.deepEqual(started[1].model, { model: 'fable', effort: 'high', by: 'person' }, 'the person\'s own pick is never changed');
    // When Fable's limit has reset, Claude's suggestion is used as it is.
    report = limits();
    const again = list.add({ prompt: 'Suggested Fable again', base: 'main' });
    again.model = { model: 'fable', effort: '', by: 'plan' };
    await list.start(again.id, { startJob, taken: [suggested.branch, mine.branch] });
    assert.equal(started[2].model.model, 'fable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- notifications and leftover allowance -----------------------------------------------------------------------

test('a notification about one model\'s limit says other models can still work, once', () => {
  const dir = tmp();
  try {
    const n = new Notifier({ stateDir: dir, fetchImpl: async () => ({ ok: true }) });
    const sent = [];
    n.on('notify', (e) => sent.push(e));
    const watch = new LimitWatch(n, { now: () => NOW, describe: () => ({ name: null, projects: [] }), setTimer: () => 0, clearTimer: () => {} });
    watch.report('default', { status: 'rejected', type: 'seven_day_fable', resetsAt: NOW + 6 * H });
    assert.equal(watch.hit('default', NOW + 6 * H, 'fable'), false, 'said once');
    assert.equal(sent.length, 1);
    assert.match(sent[0].what, /^Fable's usage limit is used up until .*Other models can still work/);
    assert.equal(watch.limited.size, 0, 'Claude as a whole isn\'t counted as stopped');
    assert.equal(watch.hit('default', null, null), true, 'a general limit is still said as before');
    assert.match(sent[1].what, /^Claude's usage limit is used up/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('leftover allowance says which model\'s own limit holds it back', () => {
  const settings = { withinHours: 6, minUnused: 20 };
  assert.match(leftoverChance(limits({ extra: fableOut() }), settings, NOW).reason, /^Fable's own usage limit is used up/);
  assert.equal(leftoverChance(limits({ fiveHour: 1, extra: fableOut() }), settings, NOW).reason, "Claude's usage limit is used up right now.");
});
