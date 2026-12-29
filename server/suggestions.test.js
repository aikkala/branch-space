// Run with: npm test — what the page says about suggestions sent to the official Branch Space.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchSuggestion, branchTag, canAddChanges, hasNewChanges, includedText, suggestOutcome, suggestionLabel, suggestionsSummary } from '../web/src/suggestions.js';

const r = (number, branch, state, extra = {}) => ({ number, branch, state, mine: true, sentSha: 'a', ...extra });

test('finds a branch\'s own suggestion from the customisation in progress', () => {
  const c = { suggestions: [r(1, 'x', 'turned-down'), r(2, 'x', 'waiting'), r(3, 'y', 'waiting', { mine: false }), r(4, null, 'waiting')] };
  assert.equal(branchSuggestion(c, 'x').number, 2);
  assert.equal(branchSuggestion(c, 'y'), null);
  assert.equal(branchSuggestion(null, 'x'), null);
});

test('new changes, labels and the tag after a branch\'s name', () => {
  assert.equal(hasNewChanges(r(1, 'x', 'waiting'), 'b'), true);
  assert.equal(hasNewChanges(r(1, 'x', 'waiting'), 'a'), false);
  assert.equal(hasNewChanges(r(1, 'x', 'accepted'), 'b'), false);
  assert.equal(suggestionLabel(r(1, 'x', 'turned-down')), 'Your suggestion was turned down');
  assert.equal(branchTag(null), null);
  assert.equal(branchTag(r(1, 'x', 'waiting')), 'suggested · waiting for review');
  assert.equal(branchTag(r(1, 'x', 'accepted', { included: 'running' })), 'suggestion accepted · in Branch Space now');
  assert.match(includedText(r(1, 'x', 'accepted', { included: 'running' })), /now included/);
  assert.match(includedText(r(1, 'x', 'accepted', { included: 'update' })), /next official update/);
  assert.match(includedText(r(1, 'x', 'accepted')), /with an official update/);
  assert.equal(includedText(r(1, 'x', 'waiting')), null);
});

test('the top bar\'s summary counts the branches\' suggestions, and says first when one has arrived', () => {
  assert.equal(suggestionsSummary([r(1, null, 'waiting')]), null);
  assert.deepEqual(
    (({ text, state }) => ({ text, state }))(suggestionsSummary([r(1, 'a', 'waiting'), r(2, 'b', 'waiting'), r(3, 'c', 'turned-down')])),
    { text: 'Suggestions: 2 waiting · 1 turned down', state: 'waiting' },
  );
  assert.equal(suggestionsSummary([r(1, 'a', 'accepted')]).text, 'Suggestion: 1 accepted');
  assert.equal(suggestionsSummary([r(1, 'a', 'accepted', { included: 'running' }), r(2, 'b', 'waiting')]).text, 'Your change is in Branch Space now');
});

test('"Add my latest changes" only with new changes on the tip; the Suggest window tells new, add and nothing-new apart', () => {
  assert.equal(canAddChanges(r(1, null, 'waiting'), 'a'), false);
  assert.equal(canAddChanges(r(1, null, 'waiting'), 'b'), true);
  assert.equal(canAddChanges(r(1, null, 'waiting', { mine: false }), 'b'), false);
  assert.equal(canAddChanges(r(1, 'x', 'turned-down'), 'b'), false);
  assert.equal(suggestOutcome({ waitingHere: true, unsent: false }), 'nothing-new');
  assert.equal(suggestOutcome({ waitingHere: true, unsent: true }), 'add');
  assert.equal(suggestOutcome({ waitingHere: false, unsent: false }), 'new');
  assert.equal(suggestOutcome(null), 'new');
});
