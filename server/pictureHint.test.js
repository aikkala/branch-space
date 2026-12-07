import test from 'node:test';
import assert from 'node:assert/strict';
import { pictureHintDone, markPictureHintDone } from '../web/src/pictureHint.js';

const fake = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test('the hint is not done until marked, and stays done', () => {
  const s = fake();
  assert.equal(pictureHintDone(s), false);
  markPictureHintDone(s);
  assert.equal(pictureHintDone(s), true);
});

test('broken storage never throws', () => {
  const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.equal(pictureHintDone(bad), false);
  markPictureHintDone(bad);
  assert.equal(pictureHintDone(undefined), false);
});
