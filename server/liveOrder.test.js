// Run with: npm test — the page's reloads of its state, in order (web/src/liveOrder.js): a button waiting for its
// click's result isn't let go by a reload that was already on its way, an older answer never replaces a newer one,
// and the update's state from the server's answer goes straight into the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reloadOrder, withUpdate } from '../web/src/liveOrder.js';

// Whether a promise has settled yet (after letting pending callbacks run).
const settled = async (p) => {
  let done = false;
  p.then(() => (done = true));
  await new Promise((r) => setTimeout(r, 0));
  return done;
};

test('a reload already on its way when the button asked does not let the button go', async () => {
  const o = reloadOrder();
  const before = o.start(); // e.g. a reload because Claude's job changed
  const button = o.wait(); // "Check for updates" was clicked, and asks for a reload
  assert.equal(o.answered(before), true, 'its answer is still the newest, so it is shown');
  assert.equal(await settled(button), false, 'but it carries the state from before the click');
  const after = o.start();
  assert.equal(o.answered(after), true);
  assert.equal(await settled(button), true, 'the reload started after the click lets it go');
});

test('an older answer arriving after a newer one is not shown', async () => {
  const o = reloadOrder();
  const first = o.start();
  const second = o.start();
  assert.equal(o.answered(second), true);
  assert.equal(o.answered(first), false, 'the older answer would bring the old state back');
});

test('waiting callers are let go by the first reload newer than their call, whichever comes back first', async () => {
  const o = reloadOrder();
  const a = o.wait();
  const one = o.start();
  const b = o.wait();
  const two = o.start();
  assert.equal(o.answered(two), true);
  assert.equal(await settled(a), true);
  assert.equal(await settled(b), true);
  assert.equal(o.answered(one), false);
  assert.equal(o.waiting, 0);
});

test('a failed reload lets its callers go, and leaves the state shown as it was', async () => {
  const o = reloadOrder();
  const button = o.wait();
  const n = o.start();
  o.failed(n); // the server is away (restarting)
  assert.equal(await settled(button), true, 'the button does not stay locked forever');
  const later = o.start();
  assert.equal(o.answered(later), true, 'the next answer is shown as usual');
});

test('after the page puts the update in itself, reloads already on their way are older', async () => {
  const o = reloadOrder();
  const onTheWay = o.start(); // asked before "Update now" was answered: says "Update now"
  o.shownLocally(); // the page shows "Restarting…" from the answer to /api/update
  const waiter = o.wait(); // and asks for the rest of the state
  assert.equal(o.answered(onTheWay), false, '"Restarting…" is not replaced by "Update now"');
  assert.equal(await settled(waiter), false);
  const next = o.start();
  assert.equal(o.answered(next), true);
  assert.equal(await settled(waiter), true);
});

test("the update's state from the server's answer replaces the page's, keeping what is about this project", () => {
  const state = {
    repo: { name: 'x' },
    update: { available: true, pending: false, restarting: false, canSwitch: true, canTryRefs: true, running: 'abc' },
  };
  const next = withUpdate(state, { update: { available: true, pending: true, restarting: true, canSwitch: false, canTryRefs: false } });
  assert.equal(next.update.restarting, true);
  assert.equal(next.update.pending, true);
  assert.equal(next.update.canSwitch, true, 'the app-wide answer does not know about this project');
  assert.equal(next.update.canTryRefs, true);
  assert.equal(next.update.running, 'abc');
  assert.equal(next.repo, state.repo);
  assert.equal(state.update.restarting, false, 'the old state is left as it was');
});

test('a cancel answer (only the status) keeps the rest of the update', () => {
  const state = { update: { available: true, pending: true, restarting: false, behind: 3 } };
  const next = withUpdate(state, { update: { pending: false, restarting: false, target: null, action: null } });
  assert.equal(next.update.pending, false);
  assert.equal(next.update.available, true);
  assert.equal(next.update.behind, 3);
});

test('an answer without an update, or no state yet, changes nothing', () => {
  const state = { update: { available: true } };
  assert.equal(withUpdate(state, {}), state);
  assert.equal(withUpdate(state, { update: null }), state);
  assert.equal(withUpdate(null, { update: { restarting: true } }), null);
});
