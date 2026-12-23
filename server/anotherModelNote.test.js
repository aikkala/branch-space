// Run with: npm test — what the out-of-usage box says about carrying on with another model (web/src/usageStop.js),
// and that the branch panel makes only one big button of the two ways to continue (web/src/SidePanel.jsx).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { anotherModelNote, continueChoice } from '../web/src/usageStop.js';

const soon = Date.now() + 3600_000;
const job = (extra = {}) => ({ status: 'limit', usageLimit: { resetsAt: soon, account: { id: 'default', name: 'Personal' } }, ...extra });

test('another model on the account that ran out would stop again at once', () => {
  const j = job();
  const note = anotherModelNote(j, continueChoice(j, { id: 'default', name: 'Personal' }));
  assert.match(note, /same account's limit/);
  assert.match(note, /stop again at once/);
});

test('when only one model\'s own limit ran out, another model can carry on', () => {
  const j = job({ limitedModel: 'fable' });
  assert.match(anotherModelNote(j, continueChoice(j, { id: 'default', name: 'Personal' })), /Only Fable's own limit ran out/);
});

test('nothing to warn about once the limit has started over or another account is used', () => {
  const past = job({ usageLimit: { resetsAt: Date.now() - 1000, account: { id: 'default' } } });
  assert.equal(anotherModelNote(past, continueChoice(past, { id: 'default' })), null);
  const j = job();
  assert.equal(anotherModelNote(j, continueChoice(j, { id: 'work', name: 'Work' })), null);
});

const panel = fs.readFileSync(new URL('../web/src/SidePanel.jsx', import.meta.url), 'utf8');
const box = panel.slice(panel.indexOf('function ContinueStopped('), panel.indexOf('function StartOver('));

test('the reason comes first, then the Continue split button, and the model choice opens under it, the button plain then', () => {
  const reason = box.indexOf('out-of-usage-text');
  const split = box.indexOf('<SplitButton ');
  const picker = box.indexOf('<ContinueWithModel ');
  assert.ok(reason > 0 && reason < split && split < picker, 'reason, button, picker');
  assert.match(box, /<SplitButton wide primary=\{!open\}/);
  // Another model is only in the menu (said to share the account's limit), never the main part while the account is used up.
  assert.match(box, /if \(canPick && !modelLeads\) items\.push\(\{ key: 'model', label: 'With another model…', hint: anotherModelHint\(job, choice\)/);
});

test('the box has a way to open Settings and says when "Continue now" helps', () => {
  assert.match(box, /To carry on now, <button type="button" className="link" onClick=\{onOpenSettings\}>use another account \(Settings\)<\/button>/);
  assert.match(box, /Only if you raised your limit just now; otherwise Claude stops again at once\./);
  assert.doesNotMatch(box, /Continue now anyway/);
});
