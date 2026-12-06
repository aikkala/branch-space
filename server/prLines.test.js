import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadShowPrLines, saveShowPrLines } from '../web/src/forkPrs.js';

test('PR lines are shown unless turned off, and the choice is kept', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadShowPrLines(), true);
  saveShowPrLines(false);
  assert.equal(loadShowPrLines(), false);
  saveShowPrLines(true);
  assert.equal(loadShowPrLines(), true);
  delete globalThis.localStorage;
});
