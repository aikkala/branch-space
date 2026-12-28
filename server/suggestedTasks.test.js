// Run with: npm test
// Tasks Claude suggests while working on another task: read from its final message, put on the list as
// suggestions, and never built (not by autopilot either) until the person accepts them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, startable } from './tasks.js';
import { Jobs, suggestedTasks, suggestionRules, skipReason, unfinishedReason, systemPrompt, SUGGEST_MARK, SUGGESTION_RULES, MAX_SUGGESTIONS } from './jobs.js';
import { hasOwnModel, ruledOutSuggestion } from './models.js';
import { taskModelTag } from '../web/src/taskModel.js';
import { taskListNote } from './chat.js';
import { canEditTask } from '../web/src/taskActions.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-suggested-'));
const quiet = { error() {}, log() {} };

test('reads the tasks Claude suggested from its final message', () => {
  const summary = [
    'Added the dark mode toggle and its tests.',
    '**SUGGESTED-TASK:** Fix the login typo | The login page says "Pasword"; it should say "Password".',
    '- SUGGESTED-TASK: Speed up the slow tests',
    'SUGGESTED-TASK: Fix the login typo | said twice',
  ].join('\n');
  assert.deepEqual(suggestedTasks(summary), [
    { title: 'Fix the login typo', prompt: 'Fix the login typo\n\nThe login page says "Pasword"; it should say "Password".' },
    { title: 'Speed up the slow tests', prompt: 'Speed up the slow tests' },
  ]);
  assert.deepEqual(suggestedTasks('All done, nothing else.'), []);
  assert.deepEqual(suggestedTasks(null), []);
  const many = Array.from({ length: 6 }, (_, i) => `${SUGGEST_MARK} Idea ${i} | Do thing ${i}`).join('\n');
  assert.equal(suggestedTasks(many).length, MAX_SUGGESTIONS);
});

test('suggestion lines do not leak into the SKIPPED or UNFINISHED reason', () => {
  assert.equal(skipReason('Looked.\nSKIPPED: already there\nSUGGESTED-TASK: Other | thing'), 'already there');
  assert.equal(unfinishedReason('UNFINISHED: tests fail\nSUGGESTED-TASK: Other | thing'), 'tests fail');
});

test('plain tasks are told they may suggest other tasks; clash fixes are not', () => {
  const task = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', prompt: 'Do it' });
  assert.match(task, /SUGGESTED-TASK: <short title> \|/);
  assert.match(task, /not part of this task/);
  const resolve = systemPrompt({ kind: 'resolve', branch: 'feature/x', base: 'main', mergeSource: 'main' });
  assert.doesNotMatch(resolve, /SUGGESTED-TASK/);
});

test('suggested tasks wait for the person: autopilot leaves them alone until they are accepted', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    list.add({ prompt: 'Mine', base: 'main' }).touches = ['mine.js'];
    const added = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', suggestions: suggestedTasks('SUGGESTED-TASK: Fix typo | The page says Pasword.') });
    assert.equal(added.length, 1);
    const s = added[0];
    assert.equal(s.status, 'suggested');
    assert.deepEqual(s.suggestedBy.branch, 'feature/x');
    assert.equal(s.base, 'main');
    // The same job's suggestions come only once, and a title already on the list is not added again.
    assert.deepEqual(list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', suggestions: [{ title: 'Other', prompt: 'Other' }] }), []);
    assert.deepEqual(list.addSuggestions({ key: 'job2', from: 'feature/y', base: 'main', suggestions: [{ title: 'fix typo', prompt: 'again' }] }), []);
    // Remembered after a restart, so a job's suggestions are never put back after the person said no.
    assert.deepEqual(new Tasks(null, dir).addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', suggestions: [{ title: 'New', prompt: 'New' }] }), []);

    assert.deepEqual(startable(list.tasks, 5).map((t) => t.id), ['1']);
    const started = [];
    list.setAutopilot({ on: true, maxParallel: 3 });
    await list.tick({ startJob: async (job) => { started.push(job); return job; }, taken: async () => [], log: quiet });
    assert.deepEqual(started.map((j) => j.prompt), ['Mine'], 'autopilot built only the person\'s own task');
    assert.equal(list.get(s.id).status, 'suggested');
    await assert.rejects(list.start(s.id, { startJob: async () => {}, taken: [] }), /already been started/);

    // Changing it first is allowed, then the person accepts it: it joins the waiting tasks.
    list.edit(s.id, { prompt: 'Fix the typo on the login page' });
    assert.equal(list.get(s.id).title, 'Fix the typo on the login page');
    list.acceptSuggestion(s.id);
    assert.equal(list.get(s.id).status, 'waiting');
    s.touches = ['login.js']; // planned: it changes other files than the task being built
    assert.deepEqual(startable(list.tasks, 5).map((t) => t.id), [s.id]);
    assert.throws(() => list.acceptSuggestion(s.id), /not a suggestion or a draft/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('saying no takes the suggestion off the list', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const [s] = list.addSuggestions({ key: 'j', from: 'feature/x', base: 'main', suggestions: [{ title: 'Idea', prompt: 'Idea' }] });
    list.remove(s.id);
    assert.equal(list.tasks.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page lets a suggestion be changed, and the chat knows it is only a suggestion', () => {
  assert.equal(canEditTask({ status: 'suggested' }), true);
  assert.match(taskListNote([{ id: '4', title: 'Idea', status: 'suggested', prompt: 'Idea' }]), /suggested by Claude, waiting for the person to accept it/);
});

// Claude may also say which model and reasoning level should build a suggestion (only while Settings lets it choose).
const ALL = { suggest: true, allowed: ['fable', 'opus', 'sonnet', 'haiku'] };

test('a suggestion may name a model and reasoning level in a middle part; lines without one read as before', () => {
  const summary = [
    'SUGGESTED-TASK: Fix the login typo | sonnet, low | The login page says "Pasword".',
    '**SUGGESTED-TASK:** Redesign the menu | Opus, high reasoning | It is hard to use on phones.**',
    'SUGGESTED-TASK: Tidy the logs | haiku | Too much noise.',
  ].join('\n');
  assert.deepEqual(suggestedTasks(summary), [
    { title: 'Fix the login typo', prompt: 'Fix the login typo\n\nThe login page says "Pasword".', model: { model: 'sonnet', effort: 'low' } },
    { title: 'Redesign the menu', prompt: 'Redesign the menu\n\nIt is hard to use on phones.', model: { model: 'opus', effort: 'high' } },
    { title: 'Tidy the logs', prompt: 'Tidy the logs\n\nToo much noise.', model: { model: 'haiku', effort: '' } },
  ]);
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Split the server | xhigh | It is too big.'), [
    { title: 'Split the server', prompt: 'Split the server\n\nIt is too big.', model: { model: '', effort: 'xhigh' } },
  ]);
  // Two parts, or no "|": exactly as before, with no model.
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Fix typo | sonnet, low'), [{ title: 'Fix typo', prompt: 'Fix typo\n\nsonnet, low' }]);
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Speed up the slow tests'), [{ title: 'Speed up the slow tests', prompt: 'Speed up the slow tests' }]);
});

test('a description that happens to contain " | " is not read as a model', () => {
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Fix the table | The header row | the body rows do not line up.'), [
    { title: 'Fix the table', prompt: 'Fix the table\n\nThe header row | the body rows do not line up.' },
  ]);
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Pipes | a | b | c'), [{ title: 'Pipes', prompt: 'Pipes\n\na | b | c' }]);
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Cap it | max of three, sorted | so the list stays short.')[0].model, undefined);
});

test('unknown model ids and levels are never kept', () => {
  // Nothing known: not a model part, so it stays in the description.
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Fix it | gpt-5, turbo | Do it.'), [{ title: 'Fix it', prompt: 'Fix it\n\ngpt-5, turbo | Do it.' }]);
  // An unknown word next to a known one is dropped.
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Fix it | gpt-5, low | Do it.')[0], { title: 'Fix it', prompt: 'Fix it\n\nDo it.', model: { model: '', effort: 'low' } });
  assert.deepEqual(suggestedTasks('SUGGESTED-TASK: Fix it | sonnet, ultra | Do it.')[0].model, { model: 'sonnet', effort: '' });
  // A model of the allowed list Settings has unticked, or used up, is dropped when the suggestion is added.
  const dir = tmp();
  try {
    const list = new Tasks(null, dir, { planModels: () => ({ suggest: true, allowed: ['sonnet', 'haiku'], full: ['haiku'] }) });
    const added = list.addSuggestions({ key: 'j', from: 'feature/x', base: 'main', suggestions: suggestedTasks([
      'SUGGESTED-TASK: A | fable, high | Do A.',
      'SUGGESTED-TASK: B | haiku | Do B.',
      'SUGGESTED-TASK: C | sonnet, low | Do C.',
    ].join('\n')) });
    assert.deepEqual(added.map((t) => t.model ?? null), [
      { model: '', effort: 'high', by: 'chat' },
      null,
      { model: 'sonnet', effort: 'low', by: 'chat' },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the model rules are in a task\'s prompt only while Settings lets Claude choose a model for each task', () => {
  const job = { kind: 'task', branch: 'feature/x', base: 'main', prompt: 'Do it' };
  const off = systemPrompt(job);
  assert.ok(off.includes(SUGGESTION_RULES.join('\n')));
  assert.doesNotMatch(off, /<model id>, <reasoning level>/);
  assert.equal(systemPrompt(job, { models: { planModels: { ...ALL, suggest: false } } }), off, 'suggesting off: exactly as before');
  assert.deepEqual(suggestionRules(null), SUGGESTION_RULES);

  const on = systemPrompt(job, { models: { planModels: { ...ALL, full: ['fable'] }, buildDefault: { model: 'sonnet', effort: 'medium' } } });
  assert.ok(on.includes(SUGGESTION_RULES.join('\n')), 'the usual rules stay');
  assert.match(on, /SUGGESTED-TASK: <short title> \| <model id>, <reasoning level> \| <what to do and why>/);
  assert.match(on, /It is optional: leave the middle part out/);
  assert.match(on, /Only these models may be used: "opus" \(Opus\), "sonnet"/, 'the allowed models');
  assert.match(on, /Not now: "fable"/, 'used-up models');
  assert.match(on, /Reasoning levels: "low", "medium", "high", "xhigh", "max"/);
  assert.match(on, /Leave the middle part out to keep the usual choice \(Sonnet \(faster\), medium reasoning\)/, 'Settings\' default');
  assert.doesNotMatch(on, /Use ""/);
  // Clash fixes still get none of it.
  assert.doesNotMatch(systemPrompt({ kind: 'resolve', branch: 'feature/x', base: 'main', mergeSource: 'main' }, { models: { planModels: ALL } }), /SUGGESTED-TASK/);
});

test('jobs ask the project for Settings\' model choices, and pass them on only while suggesting is on', () => {
  const jobs = Object.create(Jobs.prototype);
  jobs.taskModels = () => ({ planModels: ALL, buildDefault: { model: 'opus', effort: '' } });
  assert.deepEqual(jobs.suggestionModels(), { planModels: { suggest: true, allowed: ALL.allowed }, buildDefault: { model: 'opus', effort: '' } });
  jobs.taskModels = () => ({ planModels: { ...ALL, suggest: false }, buildDefault: null });
  assert.equal(jobs.suggestionModels(), null);
  jobs.taskModels = () => { throw new Error('unreadable'); };
  assert.equal(jobs.suggestionModels(), null);
});

test('a suggested model is kept as Claude\'s pick, like a chat task\'s, through accepting', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir, { planModels: () => ALL });
    const [s] = list.addSuggestions({ key: 'j', from: 'feature/x', base: 'main', suggestions: suggestedTasks('SUGGESTED-TASK: Fix typo | haiku, low | The page says Pasword.') });
    assert.deepEqual(s.model, { model: 'haiku', effort: 'low', by: 'chat' });
    assert.equal(hasOwnModel(s), true);
    assert.equal(taskModelTag(s, null).own, 'chat');
    assert.equal(taskModelTag(s, null).title, 'Claude suggested this while working on feature/x');
    list.acceptSuggestion(s.id);
    assert.deepEqual(list.get(s.id).model, { model: 'haiku', effort: 'low', by: 'chat' });
    assert.deepEqual(new Tasks(null, dir).get(s.id).model, { model: 'haiku', effort: 'low', by: 'chat' }, 'kept after a restart');
    // While Settings doesn't let Claude choose, a suggestion gets no model.
    const off = new Tasks(null, dir, { planModels: () => ({ ...ALL, suggest: false }) });
    const [t] = off.addSuggestions({ key: 'k', from: 'feature/y', base: 'main', suggestions: suggestedTasks('SUGGESTED-TASK: Other | opus, high | Do it.') });
    assert.equal(t.model, undefined);
    assert.equal(t.prompt, 'Other\n\nDo it.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a suggested model ruled out while the suggestion waited is handled like a chat task\'s', async () => {
  const dir = tmp();
  try {
    let settings = ALL;
    const list = new Tasks(null, dir, { planModels: () => settings });
    const added = list.addSuggestions({ key: 'j', from: 'feature/x', base: 'main', suggestions: suggestedTasks([
      'SUGGESTED-TASK: A | fable, high | Do A.',
      'SUGGESTED-TASK: B | opus, medium | Do B.',
    ].join('\n')) });
    for (const t of added) list.acceptSuggestion(t.id);
    list.plan.plannedIds = added.map((t) => t.id);
    assert.equal(list.needsPlan(), false);
    // Days later Fable is unticked in Settings: planning asks again, as for a chat task's model.
    settings = { suggest: true, allowed: ['opus', 'sonnet', 'haiku'] };
    assert.equal(ruledOutSuggestion(added[0].model, list.planModels()), true);
    assert.equal(list.needsPlan(), true);
    // Opus's usage limit used up: started anyway, it is built with the next best model (see replaceUsedUp).
    settings = { ...ALL, full: ['opus'] };
    const started = [];
    await list.start(added[1].id, { startJob: async (job) => { started.push(job); return { branch: 'b', ...job }; }, taken: [] });
    assert.equal(started[0].model.model, 'sonnet');
    assert.equal(started[0].model.effort, 'medium');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
