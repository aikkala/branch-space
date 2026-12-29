// Run with: npm test — which stage the start screen's customisation card is in, and what it offers
// (web/src/customiseCard.js, shown by CustomiseCard in web/src/Customise.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { customisationCardState as card } from '../web/src/customiseCard.js';

const mine = { inProgress: true, name: 'my-copy', path: '/x/copy', startedAt: '2026-12-01T10:00:00Z', running: false };
const none = { inProgress: false };
const ids = (s) => s.buttons.map((b) => b.id);
const labels = (s) => s.buttons.map((b) => b.label);

test('nothing to show when the app cannot customise itself and runs the official version', () => {
  assert.equal(card(null, null), null);
  assert.equal(card(null, { running: false }), null);
});

test('not customising: the intro and one button to start', () => {
  const s = card(none, null);
  assert.equal(s.kind, 'start');
  assert.equal(s.heading, 'Help make Branch Space better');
  assert.deepEqual(labels(s), ['Customise Branch Space…']);
  assert.equal(s.buttons[0].primary, true);
  assert.equal(s.running, false);
});

test('customising on the official version: carry on and discard', () => {
  const s = card(mine, { running: false });
  assert.equal(s.kind, 'customising');
  assert.match(s.heading, /customising Branch Space/);
  assert.match(s.text, /^Started .+\. Carry on/);
  assert.deepEqual(ids(s), ['carryOn', 'discard']);
  assert.deepEqual(labels(s), ['Continue customising Branch Space', 'Discard this customisation']);
  assert.equal(s.buttons[0].primary, true);
  assert.equal(s.buttons[1].danger, true);
  assert.equal(s.running, false);
});

test('running your own version: carry on, the way back and discard, in the warning colour', () => {
  const s = card(mine, { running: true, accepted: false, trying: null });
  assert.equal(s.kind, 'running');
  assert.equal(s.heading, 'You are running your own version of Branch Space');
  assert.deepEqual(ids(s), ['carryOn', 'back', 'discard']);
  assert.equal(s.running, true);
});

test('running your own version with the customised copy gone: only the way back', () => {
  for (const customisation of [null, none]) {
    const s = card(customisation, { running: true, trying: null });
    assert.equal(s.kind, 'running');
    assert.deepEqual(ids(s), ['back']);
    assert.equal(s.buttons[0].primary, true);
  }
});

test('trying a branch: open the copy and go back', () => {
  const s = card(mine, { running: true, trying: { branch: 'feature/x' } });
  assert.equal(s.kind, 'trying');
  assert.equal(s.heading, 'Branch Space is trying the branch feature/x');
  assert.deepEqual(labels(s), ['Open your customised copy', 'Go back to the official version']);
  assert.equal(s.running, true);
  assert.deepEqual(ids(card(null, { running: true, trying: { branch: 'feature/x' } })), ['back']);
});

test('a suggestion accepted: switch to the official version first, and start another where that is possible', () => {
  const state = { running: true, accepted: true, trying: null };
  const s = card(none, state);
  assert.equal(s.kind, 'accepted');
  assert.deepEqual(labels(s), ['Switch to the official version', 'Customise Branch Space…']);
  assert.equal(s.buttons[0].primary, true);
  assert.equal(s.buttons[1].primary, undefined);
  // The finished copy is still there: it is opened to finish it before another one can start.
  assert.deepEqual(ids(card(mine, state)), ['back', 'carryOn']);
  // Nothing to customise (a test copy): only the switch.
  assert.deepEqual(ids(card(null, state)), ['back']);
});

test('trying a branch wins over accepted', () => {
  assert.equal(card(mine, { running: true, accepted: true, trying: { branch: 'b' } }).kind, 'trying');
});
