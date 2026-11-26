// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewSteps, itemLabel, mismatchGroups, totalsText } from '../web/src/reviewSteps.js';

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
