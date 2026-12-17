// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSteps, itemLabel, mismatchGroups, totalsText, reviewVerdict, reviewNext } from '../web/src/reviewSteps.js';
import fs from 'node:fs';

const view = (over = {}) => ({
  design: { subsystems: [{ id: 'subsystem:a' }], files: [{ id: 'a.js' }], others: [{ path: 'README.md' }] },
  closer: { mismatches: [], moreMismatches: 0, affectedCount: { files: 0, symbols: 0 } },
  ...over,
});

test('the review view has its five steps in order, and step 4 asks for attention only when something stands out', () => {
  const quiet = reviewSteps(view());
  assert.deepEqual(quiet.map((s) => s.id), ['asked', 'evidence', 'design', 'closer', 'diffs']);
  assert.equal(quiet[2].count, 1);
  assert.equal(quiet[3].attention, false);
  assert.equal(quiet[4].count, 2, 'code files and other files');
  const busy = reviewSteps(view({ closer: { mismatches: [{ reason: 'code' }], moreMismatches: 0, affectedCount: { files: 2, symbols: 1 } } }));
  assert.equal(busy[3].count, 4);
  assert.equal(busy[3].attention, true);
});

test('plain words for the review view', () => {
  assert.equal(itemLabel({ kind: 'method', qualified: 'Store.get' }), 'Store.get()');
  assert.equal(itemLabel({ kind: 'class', name: 'Store' }), 'Store');
  assert.equal(itemLabel({ kind: 'file', path: 'src/a.js' }), 'src/a.js');
  assert.deepEqual(mismatchGroups([{ reason: 'undescribed' }, { reason: 'code' }]).map((g) => g.reason), ['code', 'undescribed']);
  assert.equal(totalsText({ files: { new: 1, changed: 2, removed: 0 }, symbols: { new: 0, changed: 0, removed: 3 }, lines: { added: 40, removed: 2 }, descriptions: 1 }),
    'Files: 1 new, 2 changed · Classes and functions: 3 taken out · +40 −2 lines · 1 description written or reworded');
  assert.equal(totalsText({ files: {}, symbols: {} }), 'No changes to the code.');
});

test('the Evidence step says what there is and when something needs a look', async () => {
  const { evidenceStep, evidenceSummary } = await import('../web/src/reviewSteps.js');
  assert.equal(evidenceSummary(null), 'Claude wrote down no evidence for this work.');
  assert.equal(evidenceStep({ hasManifest: false, counts: {} }).attention, true);
  const ev = { hasManifest: true, errors: [], counts: { claims: 2, checked: 1, failed: 0, proves: 1, gaps: 0, unexplained: 0 } };
  assert.deepEqual([evidenceStep(ev).count, evidenceStep(ev).attention], [2, false]);
  assert.equal(evidenceSummary(ev), '2 claims · 1 piece of evidence checked by Branch Space · 1 test failed before and passes now');
  assert.equal(evidenceStep({ ...ev, counts: { ...ev.counts, gaps: 1 } }).attention, true);
  assert.match(evidenceSummary({ ...ev, counts: { ...ev.counts, unexplained: 3 } }), /3 unexplained changes/);
});

test('step 3 sums the change up in a sentence and names its workflows and parts', async () => {
  const { designSummary } = await import('../web/src/reviewSteps.js');
  const design = {
    totals: { files: { new: 1, changed: 4, removed: 0 }, symbols: {}, lines: { added: 40, removed: 12 } },
    workflows: [{ id: 'start', name: 'Starting a task', status: 'touched' }, { id: 'merge', name: 'Merging', status: 'new' }, { id: 'x', name: 'Untouched', status: 'same' }],
    subsystems: [{ id: 'subsystem:claude', name: 'Claude’s work' }, { id: 'subsystem:git', name: 'Git' }, { id: 'subsystem:tests', name: 'Tests' }],
    files: [{ id: 'a.js' }],
    others: [{ path: 'README.md' }],
  };
  const s = designSummary(design);
  assert.equal(s.text, 'Touches 2 workflows and 3 parts of the app. In all: 1 new file and 4 changed, 1 other file (not code), +40 −12 lines.');
  assert.deepEqual(s.workflows.map((w) => w.id), ['start', 'merge'], 'untouched workflows are left out');
  assert.deepEqual(s.parts.map((p) => p.id), ['subsystem:claude', 'subsystem:git', 'subsystem:tests']);
  assert.equal(designSummary({ ...design, workflows: [], subsystems: [design.subsystems[0]] }).text.split('.')[0], 'Touches 1 part of the app');
  assert.equal(designSummary({ totals: {}, workflows: [], subsystems: [], files: [], others: [] }).text, 'Nothing in the code is changed.');
});

test('step 4 picks at most five spots, each with one plain sentence on why', async () => {
  const { lookCloselyTop } = await import('../web/src/reviewSteps.js');
  const mm = (id, reason, size = 0) => ({ id, kind: id.includes('#') ? 'function' : 'file', path: id.split('#')[0], qualified: id.includes('#') ? id.split('#')[1] : null, reason, size });
  const closer = {
    mismatches: [mm('a.js', 'code', 80), mm('b.js#run', 'code', 30), mm('c.js#go', 'code', 25), mm('d.js', 'description'), mm('e.js', 'undescribed')],
    moreMismatches: 3,
    affected: [
      { path: 'u.js', file: true, because: ['a.js'], symbols: [] },
      { path: 'v.js', file: false, because: [], symbols: [{ id: 'v.js#f', because: ['b.js#run'] }, { id: 'v.js#g', because: ['b.js#run', 'a.js'] }] },
      { path: 'w.js', file: true, because: ['a.js'], symbols: [] },
    ],
    affectedCount: { files: 3, symbols: 2 },
  };
  const byId = new Map([['b.js#run', { kind: 'function', qualified: 'run', path: 'b.js' }]]);
  const { items, more } = lookCloselyTop(closer, { byId });
  assert.deepEqual(items.map((i) => i.id), ['a.js', 'b.js#run', 'u.js', 'v.js', 'c.js#go'], 'two out-of-date descriptions, two affected, then the rest');
  assert.equal(more, 5 + 3 + 3 - 5);
  assert.equal(items[0].why, 'Its code changed (80 lines) but its description didn’t, so the description may be out of date.');
  assert.equal(items[2].why, 'It wasn’t changed, but it uses a.js, which was, so it may now behave differently.');
  assert.equal(items[3].why, 'It wasn’t changed, but 2 of its classes and functions use run() and a.js, which were, so it may now behave differently.');
  assert.ok(items.every((i) => i.why && !i.why.includes('undefined')));
  assert.equal(lookCloselyTop(closer, { max: 3 }).items.length, 3);
  assert.deepEqual(lookCloselyTop({ mismatches: [], moreMismatches: 0, affected: [] }), { items: [], more: 0 });
  assert.deepEqual(lookCloselyTop(null), { items: [], more: 0 });
});

test('the review ends with a short verdict summing up the evidence and what to watch out for', () => {
  const ev = (counts, hasManifest = true) => ({ hasManifest, counts: { claims: 0, checked: 0, failed: 0, proves: 0, gaps: 0, unexplained: 0, ...counts } });
  const good = reviewVerdict(view({ evidence: ev({ claims: 2, checked: 2, proves: 1 }) }));
  assert.equal(good.tone, 'good');
  assert.equal(good.headline, 'Looks ready to merge');
  assert.deepEqual(good.lines.map((l) => l.text), [
    'Branch Space ran 2 pieces of evidence again itself, and they held.',
    '1 test failed on the old code and passes on the new.',
    'Nothing in the code stands out (step 4).',
  ]);
  const none = reviewVerdict(view({ evidence: ev({}, false) }));
  assert.equal(none.tone, 'warn');
  assert.match(none.lines[0].text, /^No evidence: Claude wrote none down/);
  const onlyClaude = reviewVerdict(view({ evidence: ev({ claims: 3, gaps: 1 }), closer: { mismatches: [{}], moreMismatches: 0, affectedCount: { files: 1, symbols: 0 } } }));
  assert.equal(onlyClaude.headline, 'Worth a closer look before you merge it');
  assert.ok(onlyClaude.lines.some((l) => l.text === 'The evidence is Claude’s word only: Branch Space hasn’t run it again (step 2).'));
  assert.ok(onlyClaude.lines.some((l) => l.text === '1 done-condition has no evidence (step 2).'));
  assert.ok(onlyClaude.lines.some((l) => l.text === 'Watch out for 2 spots worth a close look (step 4).'));
  const failed = reviewVerdict(view({ evidence: ev({ claims: 1, checked: 1, failed: 1 }) }), { what: 'accept' });
  assert.equal(failed.tone, 'bad');
  assert.equal(failed.headline, 'Not ready: something didn’t hold');
  assert.equal(reviewVerdict(view({ evidence: ev({ claims: 1, checked: 1 }) }), { what: 'accept' }).headline, 'Looks ready to accept');
});

test('the review ends with what to do next: merge here, make or accept a PR, sort out a clash', () => {
  assert.deepEqual(reviewNext({ job: { status: 'running' } }), { kind: 'running' });
  assert.deepEqual(reviewNext({ vs: { status: 'merged' } }), { kind: 'merged' });
  const pr = { state: 'open', number: 6 };
  assert.deepEqual(reviewNext({ vs: { status: 'clean' }, pr }), { kind: 'pr', pr });
  assert.deepEqual(reviewNext({ vs: { status: 'conflict' } }), { kind: 'conflict' });
  assert.deepEqual(reviewNext({ vs: { status: 'clean' }, viaPr: true }), { kind: 'create' });
  assert.deepEqual(reviewNext({ vs: { status: 'clean' }, pr: { state: 'closed' } }), { kind: 'merge' });
});

test('the review uses one name for opening Code Space, says what each "Show …" shows, and plain words in step 4', () => {
  const src = fs.readFileSync(new URL('../web/src/ReviewView.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Show on the map|See it in Code Space/);
  assert.equal(src.split('{CODE_SPACE_WORDS}').length - 1, 2);
  assert.match(src, /const CODE_SPACE_WORDS = 'Show in Code Space';/);
  assert.doesNotMatch(src, /<Everything>/);
  assert.match(src, /<Everything label="Show every changed workflow, part, file, class and function">/);
  assert.match(src, /<Everything label="Show every description that may be out of date, and all code that may be affected">/);
  assert.doesNotMatch(src, /description kept up/);
  assert.match(src, /<Verdict view=\{view\} kind=\{kind\}>\{next\}<\/Verdict>/);
});
