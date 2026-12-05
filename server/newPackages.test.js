// Run with: npm test — the "New packages this branch needs:" line of Claude's summary is picked up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newPackages } from '../web/src/newPackages.js';

test('picks up the packages line, with or without markdown', () => {
  assert.equal(newPackages('Done.\n\nNew packages this branch needs: numpy 2.1, pandas 2.2\n'), 'numpy 2.1, pandas 2.2');
  assert.equal(newPackages('- **New packages this branch needs:** requests 2.32'), 'requests 2.32');
  assert.equal(newPackages('`New packages this branch needs: tqdm`'), 'tqdm');
});

test('nothing when there is no line or it says none', () => {
  assert.equal(newPackages('All done.'), null);
  assert.equal(newPackages(null), null);
  assert.equal(newPackages('New packages this branch needs: none'), null);
  assert.equal(newPackages('New packages this branch needs:'), null);
});
