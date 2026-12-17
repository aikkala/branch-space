// Run with: npm test
// Tasks Claude suggests while working on another task: read from its final message, put on the list as
// suggestions, and never built (not by autopilot either) until the person accepts them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tasks, startable } from './tasks.js';
import { suggestedTasks, skipReason, unfinishedReason, systemPrompt, SUGGEST_MARK, MAX_SUGGESTIONS } from './jobs.js';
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
