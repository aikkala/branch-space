// Run with: npm test
// Only Shift+Enter sends a chat or report message; plain Enter (and Enter while composing text) keeps typing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSendKey } from '../web/src/sendKey.js';

const key = (k, extra = {}) => ({ key: k, shiftKey: false, nativeEvent: { isComposing: false }, ...extra });

test('Shift+Enter sends', () => {
  assert.equal(isSendKey(key('Enter', { shiftKey: true })), true);
});

test('plain Enter does not send (new line instead)', () => {
  assert.equal(isSendKey(key('Enter')), false);
});

test('Enter while an input method is composing does not send, even with Shift', () => {
  assert.equal(isSendKey(key('Enter', { shiftKey: true, nativeEvent: { isComposing: true } })), false);
});

test('other keys never send', () => {
  assert.equal(isSendKey(key('a', { shiftKey: true })), false);
});
