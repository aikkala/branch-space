// Run with: npm test — which branch the chat is about.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatBranchFor, chatTitle } from '../web/src/chatBranch.js';

const branches = [{ name: 'main' }, { name: 'feature/a' }, { name: 'feature/b' }];

test('the top button asks for the main line and gets it', () => {
  assert.equal(chatBranchFor('main', branches, 'main'), 'main');
});

test('a branch asked for from its side panel is kept', () => {
  assert.equal(chatBranchFor('feature/a', branches, 'main'), 'feature/a');
});

test('nothing asked for: the main line', () => {
  assert.equal(chatBranchFor(null, branches, 'main'), 'main');
  assert.equal(chatBranchFor(undefined, branches, 'main'), 'main');
});

test('a branch that is gone falls back to the main line', () => {
  assert.equal(chatBranchFor('feature/gone', branches, 'main'), 'main');
});

test('no project state yet', () => {
  assert.equal(chatBranchFor('feature/a', [], undefined), null);
});

test('the chat about the main line is titled just "Chat"', () => {
  assert.equal(chatTitle('main', 'main'), 'Chat');
  assert.equal(chatTitle('trunk', 'trunk'), 'Chat'); // whatever the main line is called
});

test('a chat about another branch says which branch', () => {
  assert.equal(chatTitle('feature/a', 'main'), 'Chat about feature/a');
  assert.equal(chatTitle('main', 'trunk'), 'Chat about main');
});
