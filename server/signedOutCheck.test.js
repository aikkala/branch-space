import test from 'node:test';
import assert from 'node:assert/strict';
import { signedOutCheck } from '../web/src/signedOutCheck.js';

test('finds the failed Claude accounts check', () => {
  const bad = { label: 'Claude', accounts: true, ok: false, message: 'none signed in' };
  assert.equal(signedOutCheck([{ label: 'git', ok: true }, bad]), bad);
});
test('nothing when signed in, when another check failed, or without checks', () => {
  assert.equal(signedOutCheck([{ label: 'Claude', accounts: true, ok: true }]), null);
  assert.equal(signedOutCheck([{ label: 'git', ok: false }]), null);
  assert.equal(signedOutCheck(undefined), null);
});
