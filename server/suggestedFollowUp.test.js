// Run with: npm test
// A task Claude suggests as a follow-up to its own work ("[follow-up]" on its SUGGESTED-TASK line) builds on that work:
// it depends on the job's task (so Tasks.baseFor starts it from that task's branch, the gathering branch or the main
// line as the work moves on), or starts from the job's branch when no task is behind the job. Other suggestions start
// from the main line, as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, planPrompt } from './tasks.js';
import { suggestedTasks, systemPrompt, FOLLOW_UP_MARK, SUGGEST_MARK } from './jobs.js';
import { taskHowTo, taskListNote } from './chat.js';
import { followUpStart } from '../web/src/taskStart.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-followup-'));
const quiet = { error() {}, log() {} };
const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', msg], { cwd });

/** A repo with main and an unmerged feature/x (with work of its own). */
async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  await commit(repoDir, 'first');
  await git(['branch', 'feature/x'], { cwd: repoDir });
  await git(['checkout', '-q', 'feature/x'], { cwd: repoDir });
  await commit(repoDir, 'x work');
  await git(['checkout', '-q', 'main'], { cwd: repoDir });
  return repoDir;
}

/** A list with task #1 done on feature/x, as if its job just ended with `summary`'s suggestions. */
function listWithDoneTask(repo, dir) {
  const list = new Tasks(repo, dir);
  const earlier = list.add({ prompt: 'Add the x feature', base: 'main' });
  Object.assign(earlier, { status: 'done', branch: 'feature/x', startedFrom: 'main', endedAt: Date.now() });
  return { list, earlier };
}

const SUMMARY = [
  'Built the x feature.',
  `${SUGGEST_MARK} ${FOLLOW_UP_MARK} Add x to the settings | The settings page should let people switch x off.`,
  `${SUGGEST_MARK} Fix the login typo | The login page says "Pasword".`,
].join('\n');

test('reads the follow-up mark; a missing or malformed one is ignored', () => {
  const [follow, plain] = suggestedTasks(SUMMARY);
  assert.deepEqual(follow, { title: 'Add x to the settings', prompt: 'Add x to the settings\n\nThe settings page should let people switch x off.', followUp: true });
  assert.deepEqual(plain, { title: 'Fix the login typo', prompt: 'Fix the login typo\n\nThe login page says "Pasword".' });
  // Other spellings and markdown around it count too.
  for (const mark of ['[Follow-up]', '[followup]', '[follow up]', '**[follow-up]**', '[ follow-up ]']) {
    const [s] = suggestedTasks(`${SUGGEST_MARK} ${mark} Extend x | More x.`);
    assert.equal(s.followUp, true, mark);
    assert.equal(s.title, 'Extend x', mark);
  }
  // With the model part too.
  const [withModel] = suggestedTasks(`${SUGGEST_MARK} [follow-up] Extend x | sonnet, low | More x.`);
  assert.deepEqual(withModel, { title: 'Extend x', prompt: 'Extend x\n\nMore x.', model: { model: 'sonnet', effort: 'low' }, followUp: true });
  // Malformed or other marks: not a follow-up, and the text stays as it was.
  for (const text of ['[follow-up Extend x | More x.', '[later] Extend x | More x.', 'Extend x [follow-up] | More x.', 'follow-up Extend x | More x.']) {
    const [s] = suggestedTasks(`${SUGGEST_MARK} ${text}`);
    assert.equal(s.followUp, undefined, text);
    assert.equal(s.title, text.slice(0, text.indexOf(' | ')), text);
  }
  // A mark with nothing after it is no suggestion.
  assert.deepEqual(suggestedTasks(`${SUGGEST_MARK} [follow-up]`), []);
});

test('the builder is told where suggestions start, how to mark a follow-up, and never to advise merging for it', () => {
  const prompt = systemPrompt({ kind: 'task', branch: 'feature/x', base: 'main', prompt: 'Do it' });
  assert.match(prompt, /starts from the main line by default/);
  assert.ok(prompt.includes(`${SUGGEST_MARK} ${FOLLOW_UP_MARK} <short title>`));
  assert.match(prompt, /starts on top of this task's work/);
  assert.match(prompt, /can change where any suggestion starts on its card/);
  assert.match(prompt, /never advise merging/);
});

test('chat Claude knows suggestions start from the main line, the card changes it, and merging first is not needed', () => {
  const how = taskHowTo('feature/x');
  assert.match(how, /suggested\) start from the main line, except follow-ups/);
  assert.match(how, /Branch row on its card/);
  assert.match(how, /never advise merging a branch into the main line just so a task can build on its work/);
  const note = taskListNote([
    { id: '1', title: 'X', status: 'done', base: 'main', prompt: 'X' },
    { id: '2', title: 'More x', status: 'suggested', base: 'main', dependsOn: '1', suggestedBy: { branch: 'feature/x', followUp: true }, prompt: 'More x' },
    { id: '3', title: 'Typo', status: 'suggested', base: 'main', prompt: 'Typo' },
  ]);
  assert.match(note, /Task 2: "More x" \(suggested by Claude, waiting for the person to accept it; a follow-up that builds on task 1's work\)/);
  assert.match(note, /Task 3: "Typo" \(suggested by Claude, waiting for the person to accept it; starts from main\)/);
});

test('a marked suggestion from a task\'s job depends on that task; an unmarked one starts from the main line', () => {
  const dir = tmp();
  try {
    const { list, earlier } = listWithDoneTask(null, dir);
    const [follow, plain] = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    assert.equal(follow.dependsOn, earlier.id);
    assert.equal(follow.base, 'main', 'base stays the main line, like other dependent tasks');
    assert.deepEqual({ branch: follow.suggestedBy.branch, followUp: follow.suggestedBy.followUp }, { branch: 'feature/x', followUp: true });
    assert.equal(follow.status, 'suggested', 'still waits for the person');
    assert.equal(plain.dependsOn, null);
    assert.equal(plain.base, 'main');
    assert.equal(plain.suggestedBy.followUp, undefined);
    // Kept across a restart.
    const again = new Tasks(null, dir);
    assert.equal(again.get(follow.id).dependsOn, earlier.id);
    assert.equal(again.get(follow.id).suggestedBy.followUp, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a marked suggestion from a job with no task starts as a new branch from the job\'s branch', () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const [follow, plain] = list.addSuggestions({ key: 'chat-job', from: 'feature/x', base: 'main', task: null, suggestions: suggestedTasks(SUMMARY) });
    assert.equal(follow.base, 'feature/x');
    assert.equal(follow.dependsOn, null);
    assert.equal(follow.onBase, undefined, 'a new branch from it, not built right on it');
    assert.equal(follow.suggestedBy.followUp, true);
    assert.equal(plain.base, 'main');
    // A task id that isn't on the list any more falls back the same way.
    const [gone] = list.addSuggestions({ key: 'job2', from: 'feature/y', base: 'main', task: '99', suggestions: suggestedTasks(`${SUGGEST_MARK} [follow-up] Y more | More y.`) });
    assert.equal(gone.base, 'feature/y');
    assert.equal(gone.dependsOn, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without gathering, a follow-up starts from the earlier task\'s branch, and from the main line once that is merged', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const { list, earlier } = listWithDoneTask(new Repo(repoDir), path.join(dir, 'data'));
    const [follow] = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    list.acceptSuggestion(follow.id);
    assert.deepEqual(await list.baseFor(follow, { defaultBranch: 'main' }), { base: 'feature/x', gatherInto: null, movedFrom: null });

    // Built now: a new branch from feature/x.
    const started = [];
    await list.start(follow.id, { startJob: async (job) => started.push(job), taken: ['main', 'feature/x'], defaultBranch: 'main' });
    assert.equal(started[0].base, 'feature/x');
    assert.equal(follow.startedFrom, 'feature/x');

    // Once feature/x is merged into main, a follow-up starts from the main line (it has that work and newer).
    const [later] = list.addSuggestions({ key: 'job2', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(`${SUGGEST_MARK} [follow-up] Document x | Write the docs for x.`) });
    await git(['merge', '-q', '--no-ff', '-m', 'merge x', 'feature/x'], { cwd: repoDir });
    assert.deepEqual(await list.baseFor(later, { defaultBranch: 'main' }), { base: 'main', gatherInto: null, movedFrom: 'feature/x' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with gathering, a follow-up to a gathered task starts from the gathering branch and goes into it', async () => {
  const dir = tmp();
  try {
    const list = new Tasks(null, dir);
    const GB = 'autopilot/2026-12-28';
    Object.assign(list.autopilot, { on: true, gather: true, gatherBranch: GB, gatherBase: 'main' });
    const earlier = list.add({ prompt: 'Add the x feature', base: 'main' });
    Object.assign(earlier, { status: 'done', branch: 'feature/x', gatherInto: GB, gathered: 'merged' });
    const [follow] = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    assert.deepEqual(await list.baseFor(follow), { base: GB, gatherInto: GB, movedFrom: null });
    // Its work not in the gathering branch yet: from the earlier task's branch, still going into the batch.
    earlier.gathered = null;
    assert.deepEqual(await list.baseFor(follow), { base: 'feature/x', gatherInto: GB, movedFrom: null });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on autopilot, an accepted follow-up stays out of the run until switched on, then joins the batch on top of the earlier work', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    const started = [];
    const opts = {
      startJob: async (job) => {
        started.push(job);
        await git(['branch', job.branch, job.base], { cwd: repoDir });
      },
      taken: async () => (await new Repo(repoDir).branches()).map((b) => b.name),
      defaultBranch: async () => 'main',
      log: quiet,
    };
    const earlier = list.add({ prompt: 'Add the x feature', base: 'main' });
    earlier.touches = ['x.js'];
    // (Another task still being built keeps autopilot running after the earlier one is done.)
    const other = list.add({ prompt: 'Something else', base: 'main' });
    other.touches = ['other.js'];
    list.setAutopilot({ on: true, gather: true, maxParallel: 2 });
    await list.tick(opts);
    const GB = list.autopilot.gatherBranch;
    assert.ok(GB);
    assert.equal(earlier.gatherInto, GB);
    assert.equal(other.status, 'building');
    // The earlier task's work is done and added to the gathering branch.
    list.jobEnded({ branch: earlier.branch, status: 'done' });
    list.setGathered(earlier.id, 'merged');

    const [follow] = list.addSuggestions({ key: 'job1', from: earlier.branch, base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    follow.touches = ['settings.js'];
    list.acceptSuggestion(follow.id);
    await list.tick(opts);
    assert.equal(follow.status, 'waiting', 'accepted while autopilot runs: out of the run until switched on');

    list.setAutopilotTask(follow.id, true);
    await list.tick(opts);
    assert.equal(follow.status, 'building');
    assert.equal(started.at(-1).base, GB, 'starts from the gathering branch, which has the earlier work');
    assert.equal(follow.gatherInto, GB, 'and goes into the same batch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('in a later run, a follow-up starts from the main line if the batch was merged, or from the still-open gathering branch', async () => {
  const dir = tmp();
  try {
    const repoDir = await makeRepo(dir);
    const list = new Tasks(new Repo(repoDir), path.join(dir, 'data'));
    // The first run gathered the earlier task (feature/x) into GB, made from main.
    const GB = 'autopilot/first';
    await git(['branch', GB, 'feature/x'], { cwd: repoDir });
    const earlier = list.add({ prompt: 'Add the x feature', base: 'main' });
    Object.assign(earlier, { status: 'done', branch: 'feature/x', gatherInto: GB, gathered: 'merged' });
    Object.assign(list.autopilot, { gather: true, gatherBranch: GB, gatherBase: 'main' });
    const [follow] = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    list.acceptSuggestion(follow.id);

    // Not merged yet: the new run reuses the gathering branch, and the follow-up starts there.
    list.setAutopilot({ on: true });
    assert.equal(await list.ensureGatherBranch({ defaultBranch: 'main', fresh: true }), GB);
    assert.deepEqual(await list.baseFor(follow, { defaultBranch: 'main' }), { base: GB, gatherInto: GB, movedFrom: null });

    // Merged: a fresh run makes a new gathering branch from main, which has the work, and the follow-up starts there.
    await git(['merge', '-q', '--no-ff', '-m', 'merge first batch', GB], { cwd: repoDir });
    const next = await list.ensureGatherBranch({ defaultBranch: 'main', fresh: true });
    assert.notEqual(next, GB);
    assert.deepEqual(await list.baseFor(follow, { defaultBranch: 'main' }), { base: next, gatherInto: next, movedFrom: 'feature/x' });

    // Without gathering, from the main line itself.
    list.autopilot.gather = false;
    assert.deepEqual(await list.baseFor(follow, { defaultBranch: 'main' }), { base: 'main', gatherInto: null, movedFrom: 'feature/x' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('planning keeps a follow-up on its earlier task, and is told where it starts', () => {
  const dir = tmp();
  try {
    const { list, earlier } = listWithDoneTask(null, dir);
    const [follow] = list.addSuggestions({ key: 'job1', from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(SUMMARY) });
    list.acceptSuggestion(follow.id);
    const other = list.add({ prompt: 'Something else', base: 'main' });
    list.applyPlan({ summary: 'ok', order: [{ id: other.id, why: 'first', after: null }, { id: follow.id, why: 'then', after: null }] });
    assert.equal(follow.dependsOn, earlier.id, 'the plan can only name waiting tasks, so it keeps the earlier one');
    list.applyPlan({ summary: 'ok', order: [{ id: other.id, why: 'first', after: null }, { id: follow.id, why: 'then', after: other.id }] });
    assert.equal(follow.dependsOn, earlier.id, 'and never trades it for another task');
    const prompt = planPrompt({ tasks: [{ ...follow, buildsOn: 'the branch of task "Add the x feature" (feature/x)' }], defaultBranch: 'main' });
    assert.match(prompt, /starts from: the branch of task "Add the x feature" \(feature\/x\) \(it builds on that earlier task's work/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('picking a branch on the card replaces the follow-up\'s link; clearing the earlier task keeps its branch as the start', () => {
  const dir = tmp();
  try {
    const { list, earlier } = listWithDoneTask(null, dir);
    const add = (key) => list.addSuggestions({ key, from: 'feature/x', base: 'main', task: earlier.id, suggestions: suggestedTasks(`${SUGGEST_MARK} [follow-up] More x ${key} | More.`) })[0];
    // Switched back to the main line on the card.
    const a = add('a');
    list.edit(a.id, { base: 'main' });
    assert.equal(a.dependsOn, null);
    assert.equal(a.base, 'main');
    // "Continue" on the earlier task's branch.
    const b = add('b');
    list.edit(b.id, { base: 'feature/x', onBase: true });
    assert.deepEqual({ dependsOn: b.dependsOn, base: b.base, onBase: b.onBase }, { dependsOn: null, base: 'feature/x', onBase: true });
    // Editing only the description keeps it.
    const c = add('c');
    list.edit(c.id, { prompt: 'More x, and more' });
    assert.equal(c.dependsOn, earlier.id);
    // "Clear finished" takes the earlier task off the list: the follow-up starts from its branch from now on.
    list.clearFinished();
    assert.deepEqual({ dependsOn: c.dependsOn, base: c.base }, { dependsOn: null, base: 'feature/x' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card starts its Branch row from the earlier task\'s branch once that task is done', () => {
  const earlier = { id: '1', status: 'done', branch: 'feature/x' };
  const follow = { id: '2', base: 'main', dependsOn: '1', suggestedBy: { branch: 'feature/x', followUp: true } };
  assert.deepEqual(followUpStart(follow, earlier), { followUp: true, startBase: 'feature/x' });
  assert.deepEqual(followUpStart(follow, { ...earlier, status: 'question' }), { followUp: true, startBase: 'main' });
  assert.deepEqual(followUpStart({ ...follow, suggestedBy: { branch: 'feature/x' } }, earlier), { followUp: false, startBase: 'main' });
  assert.deepEqual(followUpStart({ id: '3', base: 'main', dependsOn: null }, null), { followUp: false, startBase: 'main' });
});
