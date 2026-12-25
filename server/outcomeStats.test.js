// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_SAMPLES, FOLLOW_UP_DAYS, areaOf, branchLine, followUpsOf, keptText, pickHint, pickKey, pickLabel, plannerLines, rateText,
  roundsText, shapeSlices, signalsOf, summarize,
} from './outcomeStats.js';
import { modelSuggestPrompt, planPrompt } from './tasks.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2027-03-01T12:00:00Z');

/** A merged record a month ago, built with `model`/`effort`, picked by `by`; `extra` changes it. */
function rec(key, extra = {}) {
  return {
    key, branch: `feature/${key}`, title: `Task ${key}`, model: 'sonnet', effort: 'low', by: 'plan',
    startedAt: NOW - 40 * DAY, endedAt: NOW - 39 * DAY, outcome: 'merged', mergedAt: NOW - 30 * DAY,
    shape: { files: 2, lines: 40, area: 'web' }, files: ['web/src/layout.js'], targets: [`web/src/layout.js#${key}`],
    ...extra,
  };
}
const asRecords = (list) => Object.fromEntries(list.map((r) => [r.key, r]));

test('a share is a percentage only from 5 cases on, counts below', () => {
  assert.equal(MIN_SAMPLES, 5);
  assert.equal(rateText({ count: 3, of: 4 }), '3 of 4');
  assert.equal(rateText({ count: 1, of: 5 }), '20%');
  assert.equal(rateText({ count: 0, of: 0 }), '–');
  assert.equal(keptText({ kept: 98, total: 120, tasks: 4 }), '98 of 120');
  assert.equal(keptText({ kept: 98, total: 120, tasks: 5 }), '82%');
  assert.equal(keptText({ kept: 0, total: 0, tasks: 0 }), null);
  assert.equal(roundsText({ n: 3, rounds: 2 }), '2 in 3');
  assert.equal(roundsText({ n: 5, rounds: 2 }), '0.4/task');
});

test('picks and where a change is, in words', () => {
  assert.equal(pickKey('sonnet', 'low'), 'sonnet/low');
  assert.equal(pickKey('', ''), '/');
  assert.equal(pickLabel('sonnet', 'low'), 'Sonnet/low');
  assert.equal(pickLabel('', 'high'), 'Default/high');
  assert.equal(areaOf(['web/src/a.js', 'web/b.css']), 'web');
  assert.equal(areaOf(['web/src/a.js', 'server/b.js']), '*');
  assert.equal(areaOf(['README.md']), '.');
  assert.equal(areaOf([]), null);
  assert.deepEqual(shapeSlices({ files: 12, lines: 30, area: 'server' }).map((s) => s.label), ['in server/', '10+ files', 'under 50 lines']);
});

test('rework counts discarded, started over and switched picks, only once a task is settled', () => {
  const s = (r) => signalsOf(r, [], NOW);
  assert.deepEqual(s(rec('a')).rework, []);
  assert.equal(s(rec('a')).reworkSettled, true);
  assert.deepEqual(s(rec('b', { outcome: 'discarded' })).rework, ['discarded']);
  assert.deepEqual(s(rec('c', { outcome: null, rebuilt: true })).rework, ['rebuilt']);
  assert.deepEqual(s(rec('d', { outcome: null, switchedModel: true })).rework, ['switched']);
  // Still open (not merged, nothing wrong yet): in neither share.
  const open = s(rec('e', { outcome: null, mergedAt: null }));
  assert.equal(open.reworkSettled, false);
  assert.equal(open.followUpsSettled, false);
});

test('follow-ups: later work on the branch, or a task within a week of the merge touching the same functions', () => {
  const merged = rec('a', { mergedAt: NOW - 20 * DAY, targets: ['web/src/layout.js#place', 'web/src/layout.js#fit'] });
  const records = asRecords([
    merged,
    // Started 3 days after the merge, changing one of the same functions: a follow-up.
    rec('b', { startedAt: merged.mergedAt + 3 * DAY, targets: ['web/src/layout.js#fit'] }),
    // Same function, but 9 days later: outside the window.
    rec('c', { startedAt: merged.mergedAt + (FOLLOW_UP_DAYS + 2) * DAY, targets: ['web/src/layout.js#fit'] }),
    // Within the window, other functions: not one.
    rec('d', { startedAt: merged.mergedAt + 1 * DAY, targets: ['server/jobs.js#start'] }),
    // Started before the merge: not one.
    rec('e', { startedAt: merged.mergedAt - DAY, targets: ['web/src/layout.js#place'] }),
  ]);
  const ups = followUpsOf(records);
  assert.deepEqual(ups.a.map((f) => [f.kind, f.title]), [['touches', 'Task b']]);
  // Same-branch work kept on the record counts too, even before the merge.
  const onBranch = rec('f', { outcome: null, mergedAt: null, branchFollowUps: [{ id: 'feature/f#1', title: 'Fix the toggle', at: NOW - DAY }] });
  const s = signalsOf(onBranch, followUpsOf(asRecords([onBranch])).f, NOW);
  assert.equal(s.followUps.length, 1);
  assert.equal(s.followUpsSettled, true);
  // A merge less than a week ago without a follow-up isn't settled yet.
  const recent = rec('g', { mergedAt: NOW - 2 * DAY });
  assert.equal(signalsOf(recent, [], NOW).followUpsSettled, false);
});

test('adding up: one row per pick, split by who picked it, slices only with enough tasks', () => {
  const list = [
    rec('a', { outcome: 'discarded' }),
    rec('b', { by: 'person', survival: { 14: { kept: 8, total: 10 } } }),
    rec('c', { survival: { 14: { kept: 10, total: 10 }, 30: { kept: 9, total: 10 } } }),
    rec('d', { continues: 1, answers: 1, failedTests: 2 }),
    rec('e', { model: 'opus', effort: 'high', by: 'chat', shape: { files: 20, lines: 900, area: '*' } }),
  ];
  const sum = summarize(asRecords(list), { now: NOW });
  assert.equal(sum.total, 5);
  const [sonnet, opus] = sum.rows;
  assert.equal(sonnet.key, 'sonnet/low');
  assert.equal(sonnet.n, 4);
  assert.deepEqual(sonnet.rework, { count: 1, of: 4 });
  assert.equal(rateText(sonnet.rework), '1 of 4'); // under 5: counts, never 25%
  assert.equal(sonnet.by.plan.n, 3);
  assert.equal(sonnet.by.person.n, 1);
  assert.deepEqual(sonnet.kept[14], { kept: 18, total: 20, tasks: 2 });
  assert.equal(sonnet.rounds, 2);
  assert.equal(sonnet.failedTests, 2);
  assert.deepEqual(sonnet.slices, [], 'no slice has 5 tasks yet');
  assert.equal(opus.key, 'opus/high');
  assert.equal(opus.by.chat.n, 1);
  // Each branch's own signals for its side panel.
  assert.deepEqual(sum.branches['feature/a'].rework, ['discarded']);
  assert.equal(branchLine(sum.branches['feature/b']), '80% of lines kept after 14 days');
  assert.equal(branchLine(sum.branches['feature/d']), '2 extra rounds · 2 failed test runs');
  assert.equal(branchLine(sum.branches['feature/e']), 'No rework or follow-up fixes so far');

  // With five tasks in one slice, the slice shows (and the share turns into a percentage).
  const more = summarize(asRecords([...list, rec('f'), rec('g')]), { now: NOW });
  const web = more.rows[0].slices.find((x) => x.dim === 'area');
  assert.equal(web.id, 'web');
  assert.equal(web.n, 6);
  assert.equal(rateText(more.rows[0].rework), '17%');
});

test('the chip hint and the planner lines only speak of picks with enough settled tasks', () => {
  const few = summarize(asRecords([rec('a'), rec('b'), rec('c', { outcome: 'discarded' })]), { now: NOW });
  assert.deepEqual(plannerLines(few), [], 'three tasks are not enough for the planner');
  assert.match(pickHint(few.rows[0]), /When Sonnet\/low was picked here \(3 tasks\): needed rework 1 of 3/);
  assert.match(pickHint(few.rows[0]), /not model quality/);

  // Six Sonnet/low tasks on layout.js, four of which needed follow-ups.
  const list = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => rec(k, { branchFollowUps: ['a', 'b', 'c', 'd'].includes(k) ? [{ id: `${k}#1`, title: 'fix', at: NOW }] : [] }));
  const lines = plannerLines(summarize(asRecords(list), { now: NOW }));
  assert.ok(lines.length > 2 && lines.length <= 6, lines.join('\n'));
  assert.match(lines.join('\n'), /calibration/);
  assert.match(lines.join('\n'), /Sonnet\/low \(6 tasks\): needed rework in 0 of 6, needed follow-up fixes in 4 of 6/);
  assert.match(lines.join('\n'), /Sonnet\/low tasks touching web\/src\/layout\.js needed follow-ups in 4 of 6 cases\./);
});

test('the planner gets the lines only when given: without them its prompts are unchanged', () => {
  const task = { id: 1, title: 'Fix the layout', prompt: 'Fix the layout' };
  const plain = modelSuggestPrompt({ task });
  assert.equal(modelSuggestPrompt({ task, modelStats: [] }), plain);
  const withStats = modelSuggestPrompt({ task, modelStats: ['  - Sonnet/low (6 tasks): needed rework in 1 of 6.'] });
  assert.notEqual(withStats, plain);
  assert.match(withStats, /Sonnet\/low \(6 tasks\)/);
  const base = { tasks: [{ ...task, base: 'main' }], defaultBranch: 'main', planModels: { suggest: true } };
  assert.equal(planPrompt({ ...base, modelStats: [] }), planPrompt(base));
  assert.match(planPrompt({ ...base, modelStats: ['  - X'] }), /\n {2}- X\n/);
  // With model suggestions off in Settings the planner gets no model rules, so no stats either.
  assert.doesNotMatch(planPrompt({ ...base, planModels: { suggest: false }, modelStats: ['  - X'] }), /\n {2}- X\n/);
});
