// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { leftoverTestCopies, removeTestCopies, planView } from './diskUse.js';
import { cleanupSentence } from '../web/src/diskUse.js';

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-test-copies-'));

test('leftover test copy folders are found with their size, and nothing is found when there are none', async () => {
  const h = home();
  assert.deepEqual(await leftoverTestCopies(h), []);
  fs.mkdirSync(path.join(h, 'test-copies/a/worktrees'), { recursive: true });
  fs.writeFileSync(path.join(h, 'test-copies/a/worktrees/x'), 'x'.repeat(500));
  fs.mkdirSync(path.join(h, 'test-copies/b'), { recursive: true });
  fs.writeFileSync(path.join(h, 'test-copies/b/y'), 'y'.repeat(100));
  fs.writeFileSync(path.join(h, 'test-copies/stray.txt'), 'z');
  const found = await leftoverTestCopies(h);
  assert.deepEqual(found.map((c) => [c.name, c.bytes]), [['a', 500], ['b', 100]]);
});

test('Clean up removes the test copy folders but nothing else in the home folder', async () => {
  const h = home();
  fs.mkdirSync(path.join(h, 'test-copies/a'), { recursive: true });
  fs.writeFileSync(path.join(h, 'test-copies/a/x'), 'x'.repeat(40));
  fs.mkdirSync(path.join(h, 'proj'), { recursive: true });
  fs.writeFileSync(path.join(h, 'proj/keep'), 'k');
  const r = await removeTestCopies(h);
  assert.deepEqual(r, { removed: 1, bytes: 40 });
  assert.ok(!fs.existsSync(path.join(h, 'test-copies')));
  assert.ok(fs.existsSync(path.join(h, 'proj/keep')));
  assert.deepEqual(await removeTestCopies(h), { removed: 0, bytes: 0 });
});

test('the plan counts leftover test copies and the sentence mentions them, even when nothing else is to clean', () => {
  const view = planView({ bytes: 0, remove: [], branches: [] }, [], [{ bytes: 3000 }, { bytes: 2000 }]);
  assert.equal(view.bytes, 5000);
  assert.deepEqual(view.testCopies, { count: 2, bytes: 5000 });
  assert.match(cleanupSentence(view), /^Free 5 KB: 2 leftover test copy folders/);
  assert.equal(cleanupSentence(planView({ bytes: 0, remove: [], branches: [] })), null);
});
