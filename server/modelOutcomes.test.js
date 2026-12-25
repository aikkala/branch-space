// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Tasks, modelSuggestPrompt } from './tasks.js';
import { BuildTimer, mergeTimes } from './buildTime.js';
import { ModelOutcomes, checkFailuresOf, cleanOutcomeSettings, countOwnLines, failedTestsOf, switchedModel } from './modelOutcomes.js';
import { followUpsOf, summarize } from './outcomeStats.js';

const DAY = 24 * 60 * 60 * 1000;
const D0 = Date.parse('2030-01-01T10:00:00Z'); // the merge (after the branch's own commits, made now)
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${name}-`));
const at = (ms) => {
  const d = `${Math.floor(ms / 1000)} +0000`;
  return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d };
};

async function commit(cwd, file, text, message = `edit ${file}`, when = null) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd, ...(when ? { env: at(when) } : {}) });
  await git(['commit', '-q', '-m', message], { cwd, ...(when ? { env: at(when) } : {}) });
}
const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();

const BASE = 'function base() {\n  return 0;\n}\n';
const FOO = (a = 'const a = 1;', b = 'const b = 2;', c = 'const c = 3;') =>
  `${BASE}\nfunction foo() {\n  ${a}\n  ${b}\n  ${c}\n  const d = 4;\n  return a + b + c + d;\n}\n`;

/** main with a.js; `feature` adds foo() (8 lines with its blank line before it) in a.js, and schema.sql. */
async function setup() {
  const dir = tmp('outcomes');
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'Test'], { cwd: dir });
  await git(['config', 'user.email', 'test@example.com'], { cwd: dir });
  await commit(dir, 'a.js', BASE, 'start');
  const baseSha = await sha(dir, 'main');
  await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
  await commit(dir, 'a.js', FOO(), 'Add foo');
  await commit(dir, 'schema.sql', 'create table t (id int);\n', 'Add the schema');
  await git(['checkout', '-q', 'main'], { cwd: dir });
  const repo = new Repo(dir);
  return { dir, repo, baseSha };
}

function job(extra = {}) {
  return {
    id: 'j1', kind: 'task', branch: 'feature', status: 'done', baseSha: null, startedAt: D0 - 2 * DAY, endedAt: D0 - DAY,
    ranWith: { model: 'sonnet', effort: 'low' }, model: { model: 'sonnet', effort: 'low', by: 'plan' }, ...extra,
  };
}

/** A git run counter on a Repo, to show nothing ran. */
function counting(repo) {
  const calls = [];
  const run = repo.run.bind(repo);
  repo.run = (args, opts) => {
    calls.push(args);
    return run(args, opts);
  };
  return calls;
}

test('a finished task gets a record: its pick, who picked it, the change\'s shape and functions', async () => {
  const { dir, repo, baseSha } = await setup();
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0 });
  const rec = await outcomes.noteJob(job({ baseSha, failedTests: 0, attempts: [], questions: [{ q: 1 }], time: { ms: 1, totals: {}, failedTests: 2 } }), { id: 7, title: 'Add foo' });
  assert.equal(rec.key, 'task:7');
  assert.equal(rec.title, 'Add foo');
  assert.equal(rec.by, 'plan');
  assert.equal(rec.model, 'sonnet');
  assert.equal(rec.effort, 'low');
  assert.equal(rec.answers, 1);
  assert.equal(rec.failedTests, 2);
  assert.equal(rec.tipSha, await sha(dir, 'feature'));
  assert.deepEqual(rec.files.sort(), ['a.js', 'schema.sql']);
  assert.deepEqual(rec.shape, { files: 2, lines: 9, area: '.' });
  // The function it changed (a.js#foo) and the non-code file as a whole (docs, styles and settings files never count); never base(), which it didn't touch.
  assert.deepEqual(rec.targets.sort(), ['a.js#foo', 'schema.sql']);
  // Kept in the project's data folder.
  const again = new ModelOutcomes(repo, path.join(dir, '.data'));
  assert.equal(again.records()['task:7'].title, 'Add foo');
  // Work skipped or still running isn't noted.
  assert.equal(await outcomes.noteJob(job({ status: 'skipped' }), { id: 8 }), null);
  assert.equal(await outcomes.noteJob(job({ status: 'running' }), { id: 9 }), null);
});

test('rework: a model switch partway counts, unless a usage limit forced it; starting over keeps the old build apart', async () => {
  assert.equal(switchedModel({ ranWith: { model: 'opus', effort: 'high' }, attempts: [{ ranWith: { model: 'sonnet', effort: 'low' }, status: 'failed' }] }), true);
  assert.equal(switchedModel({ ranWith: { model: 'opus', effort: 'high' }, attempts: [{ ranWith: { model: 'sonnet', effort: 'low' }, status: 'limit' }] }), false);
  assert.equal(switchedModel({ ranWith: { model: 'sonnet', effort: 'low' }, attempts: [{ ranWith: { model: 'sonnet', effort: 'low' }, status: 'failed' }] }), false);

  const { dir, repo, baseSha } = await setup();
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0 });
  await outcomes.noteJob(job({ baseSha, status: 'failed' }), { id: 1, title: 'Add foo' });
  // "Continue with another model…" after it failed: the record keeps the first pick and counts the switch.
  const rec = await outcomes.noteJob(job({ baseSha, ranWith: { model: 'opus', effort: 'high' }, attempts: [{ ranWith: { model: 'sonnet', effort: 'low' }, status: 'failed' }] }), { id: 1 });
  assert.equal(rec.model, 'sonnet');
  assert.equal(rec.switchedModel, true);
  assert.equal(rec.continues, 1);

  // Started over: the earlier build needed rework, and the next build gets its own record.
  outcomes.rebuilt({ taskId: 1 });
  assert.equal(outcomes.records()['task:1'], undefined);
  assert.equal(outcomes.records()['task:1#1'].rebuilt, true);
  await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  assert.equal(outcomes.records()['task:1'].rebuilt, undefined);
});

test('follow-ups and review fixes on the same branch are counted once per piece of work', async () => {
  const { dir, repo, baseSha } = await setup();
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0 });
  await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  // A task built right on the branch (Branch: this), then continued once: one follow-up, and a record of its own.
  const later = job({ baseSha, id: 'j2', followUp: true, earlier: [{}], ranWith: { model: 'opus', effort: 'high' }, model: { by: 'person' } });
  await outcomes.noteJob(later, { id: 2, title: 'Fix foo' });
  await outcomes.noteJob({ ...later, id: 'j3', attempts: [{ ranWith: later.ranWith, status: 'failed' }] }, { id: 2, title: 'Fix foo' });
  const first = outcomes.records()['task:1'];
  assert.deepEqual(first.branchFollowUps.map((f) => f.title), ['Fix foo']);
  assert.equal(outcomes.records()['task:2'].by, 'person');
  // Fixing a review's findings there is a review fix round, not a follow-up; work without a task makes no record.
  await outcomes.noteJob(job({ baseSha, id: 'j4', followUp: true, earlier: [{}, {}], purpose: 'review-fix' }), null);
  assert.equal(first.reviewFixes, 1);
  assert.equal(first.branchFollowUps.length, 1);
  assert.equal(Object.keys(outcomes.records()).length, 2);
});

test('merged and discarded are found in the background; a branch held by another one is neither', async () => {
  const { dir, repo, baseSha } = await setup();
  let now = D0;
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => now });
  await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  // Another branch, gathered into a round branch, then removed: its work isn't lost.
  await git(['checkout', '-q', '-b', 'held', baseSha], { cwd: dir });
  await commit(dir, 'held.txt', 'x\n');
  await git(['branch', 'round'], { cwd: dir });
  await outcomes.noteJob(job({ baseSha, branch: 'held' }), { id: 2, title: 'Held' });
  // And one that is simply thrown away.
  await git(['checkout', '-q', '-b', 'dead', baseSha], { cwd: dir });
  await commit(dir, 'dead.txt', 'x\n');
  await outcomes.noteJob(job({ baseSha, branch: 'dead' }), { id: 3, title: 'Dead' });
  await git(['checkout', '-q', 'main'], { cwd: dir });
  await git(['branch', '-D', 'held', 'dead'], { cwd: dir });
  await git(['merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature'], { cwd: dir, env: at(D0) });

  now = D0 + 60_000;
  assert.equal(await outcomes.refresh(), true);
  const r = outcomes.records();
  assert.equal(r['task:1'].outcome, 'merged');
  assert.equal(r['task:1'].mergedAt, now);
  assert.equal(r['task:2'].outcome, null);
  assert.equal(r['task:3'].outcome, 'discarded');
  const sum = summarize(r, { now });
  assert.deepEqual(sum.branches.dead.rework, ['discarded']);
});

test('line survival: lines a later merged branch rewrote count as superseded, measured 14 and 30 days after the merge', async () => {
  const { dir, repo, baseSha } = await setup();
  let now = D0 - DAY;
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => now });
  await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  await git(['merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature'], { cwd: dir, env: at(D0) });
  now = D0 + 60_000;
  await outcomes.refresh();
  assert.equal(outcomes.measured, 0, 'not measured before its day');

  // Day 5: a later branch rewrites two of foo's lines (and is a follow-up: it changed foo within a week).
  await git(['checkout', '-q', '-b', 'fix', 'main'], { cwd: dir });
  await commit(dir, 'a.js', FOO('const a = 10;', 'const b = 20;'), 'Tune foo', D0 + 4 * DAY);
  await outcomes.noteJob(job({ baseSha: await sha(dir, 'main'), branch: 'fix', id: 'j9', startedAt: D0 + 4 * DAY, endedAt: D0 + 4 * DAY }), { id: 2, title: 'Tune foo' });
  await git(['checkout', '-q', 'main'], { cwd: dir });
  await git(['merge', '-q', '--no-ff', '-m', 'Merge fix', 'fix'], { cwd: dir, env: at(D0 + 5 * DAY) });
  // Day 20: one more line goes.
  await commit(dir, 'a.js', FOO('const a = 10;', 'const b = 20;', 'const c = 30;'), 'Tune foo again', D0 + 20 * DAY);

  now = D0 + 40 * DAY;
  await outcomes.refresh();
  const rec = outcomes.records()['task:1'];
  // foo's eight lines and the schema line are the branch's own: 9 lines.
  assert.equal(rec.survival[14].total, 9);
  assert.equal(rec.survival[14].kept, 7, 'two lines rewritten by day 14');
  assert.equal(rec.survival[30].kept, 6, 'three lines rewritten by day 30');
  assert.deepEqual(followUpsOf(outcomes.records())['task:1'].map((f) => [f.kind, f.title]), [['touches', 'Tune foo']]);
  // Measured once and cached: the next round does no blame at all.
  const calls = counting(repo);
  await outcomes.refresh();
  assert.ok(!calls.some((a) => a[0] === 'blame'));
  const sum = summarize(outcomes.records(), { now });
  assert.equal(sum.branches.feature.kept[14].kept, 7);
});

test('tracking off: nothing is collected, measured or scheduled, and nothing is shown; the data stays until cleared', async () => {
  const { dir, repo, baseSha } = await setup();
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0 });
  await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  outcomes.setSettings({ track: false });
  assert.deepEqual(outcomes.settings, { track: false, suggest: true });
  const calls = counting(repo);
  assert.equal(await outcomes.noteJob(job({ baseSha, branch: 'feature' }), { id: 2, title: 'Other' }), null);
  assert.equal(await outcomes.refresh(), false);
  outcomes.soon(1);
  assert.equal(outcomes.soonTimer, null, 'no background round is scheduled');
  assert.equal(outcomes.rebuilt({ taskId: 1 }), null);
  assert.deepEqual(calls, [], 'no git ran');
  const view = outcomes.view();
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.branches, {});
  assert.equal(view.collected, 1, 'what was collected is kept');
  assert.deepEqual(outcomes.plannerLines(), []);
  // Switched back on, it is all there again; "Clear collected data" forgets it but keeps the switches.
  outcomes.setSettings({ track: true });
  assert.equal(outcomes.view().rows.length, 1);
  outcomes.clear();
  assert.equal(outcomes.view().collected, 0);
  assert.deepEqual(new ModelOutcomes(repo, path.join(dir, '.data')).settings, { track: true, suggest: true });
});

test('"Use in model suggestions" off: the numbers are kept and shown, and the planner\'s prompt is unchanged', async () => {
  assert.deepEqual(cleanOutcomeSettings(null), { track: true, suggest: true });
  const dir = tmp('outcomes-suggest');
  const outcomes = new ModelOutcomes(null, dir, { now: () => D0 });
  // Six Sonnet/low tasks, merged a month ago; four needed a follow-up on their branch.
  for (const k of [1, 2, 3, 4, 5, 6]) {
    outcomes.records()[`task:${k}`] = {
      key: `task:${k}`, branch: `b${k}`, model: 'sonnet', effort: 'low', by: 'plan', outcome: 'merged', mergedAt: D0 - 30 * DAY,
      startedAt: D0 - 31 * DAY, endedAt: D0 - 31 * DAY, branchFollowUps: k <= 4 ? [{ id: `b${k}#1`, title: 'fix', at: D0 - 29 * DAY }] : [],
    };
  }
  const asked = [];
  const tasks = new Tasks(null, dir, { askModel: async (prompt) => { asked.push(prompt); return '{"model": "", "effort": ""}'; }, modelStats: () => outcomes.plannerLines() });
  const task = tasks.add({ prompt: 'Fix the layout', base: 'main' });
  await tasks.suggestModel(task.id);
  assert.match(asked[0], /Sonnet\/low \(6 tasks\): needed rework in 0 of 6, needed follow-up fixes in 4 of 6/);

  outcomes.setSettings({ suggest: false });
  assert.equal(outcomes.view().rows[0].n, 6, 'still shown');
  await tasks.suggestModel(task.id);
  assert.equal(asked[1], modelSuggestPrompt({ task: tasks.get(task.id), planModels: tasks.planModels() }));
  assert.doesNotMatch(asked[1], /Sonnet\/low \(6 tasks\)/);
});

test('the cheap effort counters: failed test runs while building, failures in Branch Space\'s check', () => {
  const timer = new BuildTimer(null, 0);
  timer.event({ type: 'system', subtype: 'init' }, 0);
  const use = (id, command) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const result = (id, isError) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } });
  timer.event(use('1', 'npm test'), 10);
  timer.event(result('1', true), 20);
  timer.event(use('2', 'npm test'), 30);
  timer.event(result('2', false), 40);
  timer.event(use('3', 'ls nothing-here'), 50);
  timer.event(result('3', true), 60); // a failed command that isn't a test run
  assert.equal(timer.time.failedTests, 1);
  assert.equal(mergeTimes([timer.time, { ms: 5, totals: { tests: 5 }, failedTests: 2 }]).failedTests, 3);
  assert.equal(failedTestsOf({ time: { failedTests: 1 }, attempts: [{ time: { failedTests: 2 } }] }), 3);
  assert.equal(checkFailuresOf({ tests: [{ verdict: 'fails' }, { verdict: 'broke' }, { verdict: 'passes' }], commands: [{ passed: false }, { passed: false, missing: true }, { passed: true }] }), 3);
  const own = new Set(['a'.repeat(40)]);
  assert.equal(countOwnLines(`${'a'.repeat(40)} 1 1 2\nauthor x\n\tline\n${'a'.repeat(40)} 2 2\n\tline\n${'b'.repeat(40)} 3 3 1\n\tline\n`, own), 2);
});

test('a PR closed on GitHub without merging counts as discarded while its branch still exists', async () => {
  const { dir, repo, baseSha } = await setup();
  let pr = { state: 'open', headSha: null };
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0, prOf: (b) => (b === 'feature' ? pr : null) });
  const rec = await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  await outcomes.refresh();
  assert.equal(rec.outcome, null, 'an open PR says nothing yet');
  // Closed, but for older changes than the branch has now: not this work.
  pr = { state: 'closed', headSha: 'a'.repeat(40) };
  await outcomes.refresh();
  assert.equal(rec.outcome, null);
  pr = { state: 'closed', headSha: rec.tipSha };
  await outcomes.refresh();
  assert.equal(rec.outcome, 'discarded');
  assert.ok(await repo.branchExists('feature'));
  assert.deepEqual(summarize(outcomes.records(), { now: D0 }).branches.feature.rework, ['discarded']);
});

test('a PR that was merged is merged, not discarded', async () => {
  const { dir, repo, baseSha } = await setup();
  const outcomes = new ModelOutcomes(repo, path.join(dir, '.data'), { now: () => D0, prOf: () => ({ state: 'merged' }) });
  const rec = await outcomes.noteJob(job({ baseSha }), { id: 1, title: 'Add foo' });
  await git(['merge', '-q', '--no-ff', '-m', 'Merge feature', 'feature'], { cwd: dir, env: at(D0) });
  await outcomes.refresh();
  assert.equal(rec.outcome, 'merged');
});
