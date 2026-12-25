import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiUrl } from '../web/src/api.js';

test('an address already scoped to a project is left alone on a project page', () => {
  assert.equal(apiUrl('/api/p/x/branches/continue-stopped', 'cur'), '/api/p/x/branches/continue-stopped');
  assert.equal(apiUrl('/api/p/x/state?a=1', 'cur'), '/api/p/x/state?a=1');
});

test('a normal project request gets the page project prefix', () => {
  assert.equal(apiUrl('/api/state', 'cur'), '/api/p/cur/state');
  assert.equal(apiUrl('/api/p-thing', 'cur'), '/api/p/cur/p-thing');
});

test('app-wide requests are left alone', () => {
  for (const u of ['/api/hello', '/api/accounts', '/api/claude-login/start', '/api/projects/reopen']) assert.equal(apiUrl(u, 'cur'), u);
});

test('on the start screen nothing is prefixed', () => {
  assert.equal(apiUrl('/api/p/x/state', null), '/api/p/x/state');
  assert.equal(apiUrl('/api/state', null), '/api/state');
});
