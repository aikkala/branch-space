// Run with: npm test
// Shift+Enter (or Ctrl/Cmd+Enter) sends a message to Claude; plain Enter (and Enter while composing text) keeps typing,
// and is what makes the hint under the box stand out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNewLineKey, isSendKey } from '../web/src/sendKey.js';

const key = (k, extra = {}) => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, nativeEvent: { isComposing: false }, ...extra });

test('Shift+Enter sends', () => {
  assert.equal(isSendKey(key('Enter', { shiftKey: true })), true);
});

test('Ctrl+Enter and Cmd+Enter send too, as in many other apps', () => {
  assert.equal(isSendKey(key('Enter', { ctrlKey: true })), true);
  assert.equal(isSendKey(key('Enter', { metaKey: true })), true);
});

test('plain Enter does not send (new line instead), and is the key that makes the hint stand out', () => {
  assert.equal(isSendKey(key('Enter')), false);
  assert.equal(isNewLineKey(key('Enter')), true);
  assert.equal(isNewLineKey(key('Enter', { shiftKey: true })), false);
  assert.equal(isNewLineKey(key('a')), false);
});

test('Enter while an input method is composing does not send, even with Shift', () => {
  assert.equal(isSendKey(key('Enter', { shiftKey: true, nativeEvent: { isComposing: true } })), false);
  assert.equal(isNewLineKey(key('Enter', { nativeEvent: { isComposing: true } })), false);
});

test('other keys never send', () => {
  assert.equal(isSendKey(key('a', { shiftKey: true })), false);
});
