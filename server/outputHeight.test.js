// Run with: npm test
// How tall a job's output is once its bottom edge was dragged (web/src/outputHeight.js), and how it sits in a split Console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { draggedHeight, heldSpace, keepHeight, keptHeight, MIN_HEIGHT } from '../web/src/outputHeight.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

const memory = (start = {}) => {
  const all = new Map(Object.entries(start));
  return { getItem: (k) => all.get(k) ?? null, setItem: (k, v) => all.set(k, v), removeItem: (k) => all.delete(k) };
};

test('the height in a split Console is remembered apart from the one used elsewhere', () => {
  const store = memory({ 'branch-space:job-output-height': '500' });
  assert.equal(keptHeight('full', store), 500, 'a height kept before there were two still counts outside the split view');
  assert.equal(keptHeight('half', store), null, '…but not in it');
  keepHeight('half', 220, store);
  assert.deepEqual([keptHeight('full', store), keptHeight('half', store)], [500, 220]);
  keepHeight('half', null, store);
  assert.deepEqual([keptHeight('full', store), keptHeight('half', store)], [500, null], 'back to the usual height, for that view only');
  keepHeight('half', 220, store);
  keepHeight('full', null, store);
  assert.deepEqual([keptHeight('full', store), keptHeight('half', store)], [null, 220]);
});

test('an unreadable or too small kept height is the usual height, and a browser that keeps nothing is fine', () => {
  for (const v of ['', 'tall', '12', 'Infinity']) assert.equal(keptHeight('half', memory({ 'branch-space:job-output-height:split': v })), null, v);
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); }, removeItem() { throw new Error('no'); } };
  assert.equal(keptHeight('half', broken), null);
  assert.doesNotThrow(() => { keepHeight('half', 200, broken); keepHeight('half', null, broken); });
});

test('the output gets as much taller or shorter as the pointer moved, down to its least height', () => {
  assert.equal(draggedHeight(129.4, 150), 279);
  assert.equal(draggedHeight(300, -120), 180);
  assert.equal(draggedHeight(130, -400), MIN_HEIGHT);
});

test('in a half scrolled down, room is held while dragging up, so the edge stays under the pointer', () => {
  assert.equal(heldSpace(70, 0, 0), 0, 'not scrolled: nothing slides');
  assert.equal(heldSpace(70, 27, 0), 70, 'at the very end: all of it');
  assert.equal(heldSpace(70, 200, 50), 20, 'with some left below: only what is missing');
  assert.equal(heldSpace(70, 200, 500), 0);
  assert.equal(heldSpace(-70, 200, 0), 0, 'dragged down: none');
});

test('a dragged height holds in a half once the job has ended, and the pictures never squeeze the output out', () => {
  const css = read('styles.css');
  const rule = (end) => css.match(new RegExp(`\\.console-halves:not\\(\\.single\\) ${end.replace(/[.()>]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
  assert.match(rule('.console-job:not(.live) > .job-output-wrap.sized > .job-output'), /flex: none/);
  assert.match(css, /\.console-job:not\(\.live\) > \.job-output-wrap\.sized,/);
  assert.match(rule('.console-job > .msg-made'), /max-height: 50%/);
  assert.match(rule('.console-job > .job-output-wrap'), /flex: 0 1 auto/, 'while it runs it gives way to the answer box');
  assert.match(rule('.console-job > .job-output-wrap.sized > .job-output'), new RegExp(`min-height: ${MIN_HEIGHT}px`), 'the same least height as when dragging');
  assert.match(read('Console.jsx'), /half=\{two\}/);
  assert.match(read('Console.jsx'), /<JobOutput [^>]*half=\{half\}/);
});
