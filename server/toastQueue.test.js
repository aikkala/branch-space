// Run with: npm test
// The notices' line (web/src/toastQueue.js): how many show at once, which wait, errors and notices with a button going
// first, repeats merged into one with a count, and closing that fades a notice out before it is removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToast, badgeToastId, fillToasts, leaveToast, removeToast, toastLimit, urgentToast, waitingCount } from '../web/src/toastQueue.js';

let n = 0;
const add = (list, text, kind = 'info', action = null, limit = 3) => addToast(list, { id: ++n, text, kind, action }, limit);
const shown = (list) => list.filter((t) => t.shown && !t.leaving).map((t) => t.text);
const waiting = (list) => list.filter((t) => !t.shown).map((t) => t.text);
const undo = { label: 'Undo', run: () => {} };

test('one notice at once on a phone, three otherwise', () => {
  assert.equal(toastLimit(true), 1);
  assert.equal(toastLimit(false), 3);
});

test('notices beyond the limit wait in line, in order', () => {
  let l = [];
  for (const t of ['a', 'b', 'c', 'd', 'e']) l = add(l, t);
  assert.deepEqual(shown(l), ['a', 'b', 'c']);
  assert.deepEqual(waiting(l), ['d', 'e']);
  assert.equal(waitingCount(l), 2);
  const p = ['a', 'b'].reduce((acc, t) => add(acc, t, 'info', null, 1), []);
  assert.deepEqual(shown(p), ['a']);
  assert.deepEqual(waiting(p), ['b']);
});

test('closing a notice marks it leaving and lets the next one on screen at once', () => {
  let l = [];
  for (const t of ['a', 'b', 'c', 'd']) l = add(l, t);
  const a = l.find((t) => t.text === 'a');
  l = leaveToast(l, a.id, 3);
  assert.equal(l.find((t) => t.id === a.id).leaving, true, 'still there while it fades');
  assert.deepEqual(shown(l), ['b', 'c', 'd']);
  assert.equal(waitingCount(l), 0);
  l = removeToast(l, a.id, 3);
  assert.equal(l.some((t) => t.id === a.id), false);
});

test('closing a leaving or gone notice twice changes nothing', () => {
  let l = add([], 'a');
  const id = l[0].id;
  l = leaveToast(l, id, 3);
  assert.equal(leaveToast(l, id, 3), l);
  l = removeToast(l, id, 3);
  assert.equal(leaveToast(l, id, 3), l);
  assert.equal(removeToast(l, id, 3), l);
});

test('a waiting notice that is closed just goes', () => {
  let l = add(add([], 'a', 'info', null, 1), 'b', 'info', null, 1);
  const b = l.find((t) => t.text === 'b');
  l = leaveToast(l, b.id, 1);
  assert.deepEqual(l.map((t) => t.text), ['a']);
});

test('errors and notices with a button skip the line ahead of ordinary ones; the rest keep their order', () => {
  let l = [];
  for (const t of ['a', 'b', 'c', 'd', 'e']) l = add(l, t);
  l = add(l, 'boom', 'error');
  l = add(l, 'moved', 'ok', undo);
  // The screen was full of ordinary notices: the two oldest leave to make room.
  assert.deepEqual(shown(l), ['c', 'boom', 'moved']);
  assert.deepEqual(l.filter((t) => t.leaving).map((t) => t.text), ['a', 'b']);
  assert.deepEqual(waiting(l), ['d', 'e']);
});

test('an urgent notice waits when the screen holds only urgent ones, but goes first in line', () => {
  let l = [];
  for (const t of ['e1', 'e2', 'e3']) l = add(l, t, 'error');
  l = add(l, 'x');
  l = add(l, 'y');
  l = add(l, 'e4', 'error');
  assert.deepEqual(shown(l), ['e1', 'e2', 'e3']);
  assert.deepEqual(waiting(l), ['x', 'y', 'e4'], 'the line keeps arrival order; the urgent one is picked first when there is room');
  l = leaveToast(l, l[0].id, 3);
  assert.deepEqual(shown(l), ['e2', 'e3', 'e4']);
  assert.deepEqual(waiting(l), ['x', 'y']);
});

test('on a phone an error pushes the ordinary notice off screen', () => {
  let l = add([], 'a', 'info', null, 1);
  l = add(l, 'b', 'info', null, 1);
  l = add(l, 'boom', 'error', null, 1);
  assert.deepEqual(shown(l), ['boom']);
  assert.deepEqual(waiting(l), ['b']);
});

test('a repeat with the same text and kind counts up instead of adding a copy', () => {
  let l = add([], 'Copied');
  l = add(l, 'Copied');
  l = add(l, 'Copied');
  assert.equal(l.length, 1);
  assert.equal(l[0].count, 3);
  assert.equal(l[0].bump, 2, 'its timer restarts each time');
  l = add(l, 'Copied', 'warn');
  assert.equal(l.length, 2, 'another kind is another notice');
});

test('a repeat of a waiting notice counts up where it waits; the newest button wins', () => {
  let l = add([], 'a', 'error', null, 1);
  l = add(l, 'b', 'info', null, 1);
  l = add(l, 'c', 'info', null, 1);
  const again = { label: 'Undo', run: () => 'newer' };
  l = add(l, 'b', 'info', again, 1);
  assert.deepEqual(waiting(l), ['b', 'c']);
  const b = l.find((t) => t.text === 'b');
  assert.equal(b.count, 2);
  assert.equal(b.action, again);
});

test('a repeat of a notice that is fading out is a new notice', () => {
  let l = add([], 'a');
  l = leaveToast(l, l[0].id, 3);
  l = add(l, 'a');
  assert.equal(l.length, 2);
  assert.deepEqual(shown(l), ['a']);
  assert.equal(l.find((t) => !t.leaving).count, 1);
});

test('the newest notice on screen carries the badge while others wait', () => {
  let l = [];
  for (const t of ['a', 'b', 'c']) l = add(l, t);
  assert.equal(badgeToastId(l), null, 'nothing waits');
  l = add(l, 'd');
  assert.equal(badgeToastId(l), l.find((t) => t.text === 'c').id);
});

test('a smaller limit keeps what is on screen but shows nothing new until there is room', () => {
  let l = [];
  for (const t of ['a', 'b', 'c']) l = add(l, t);
  l = add(l, 'd', 'info', null, 1);
  assert.deepEqual(shown(l), ['a', 'b', 'c']);
  l = fillToasts(l, 3);
  assert.deepEqual(waiting(l), ['d']);
});

test('urgent means an error or a button', () => {
  assert.equal(urgentToast({ kind: 'error' }), true);
  assert.equal(urgentToast({ kind: 'ok', action: undo }), true);
  assert.equal(urgentToast({ kind: 'warn' }), false);
});
