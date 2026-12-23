// Run with: npm test — the Node.js version check the command and the server start with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_NODE, nodeVersionProblem } from './nodeVersion.js';

test('nodeVersionProblem lets 18.17 and newer through and names the version that is too old', () => {
  assert.deepEqual(MIN_NODE, [18, 17]);
  for (const v of ['18.17.0', '18.20.4', '20.0.0', '24.14.1']) assert.equal(nodeVersionProblem(v), null, v);
  for (const v of ['16.20.2', '18.16.1', '14.0.0']) {
    const text = nodeVersionProblem(v);
    assert.match(text, /^Branch Space needs Node\.js 18\.17 or newer, and this is Node\.js /);
    assert.ok(text.includes(v), v);
  }
  assert.equal(nodeVersionProblem(), null, 'the Node.js running the tests is new enough');
});
