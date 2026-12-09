// Run with: npm test — what the page says about test copies ("Try in a test copy", see web/src/testCopy.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barCopies, barText, firstParagraph, testCopyOf, testCopyUrl, REAL_PROJECTS_NOTE, SWITCH_NOTE, TEST_COPY_NOTE } from '../web/src/testCopy.js';

const copies = [
  { branch: 'feature/a', projectName: 'branch-space', status: 'running', port: 3002 },
  { branch: 'feature/b', status: 'preparing', step: 'Building its web page' },
  { branch: 'feature/c', status: 'failed', error: 'It broke.\n\nLast lines it printed:\nboom' },
  { branch: 'feature/d', status: 'stopped', folder: '/x' },
];

test('the test copy opens on the same computer name the page uses, on its own port', () => {
  assert.equal(testCopyUrl(3002, { protocol: 'http:', hostname: '127.0.0.1' }), 'http://127.0.0.1:3002/');
  assert.equal(testCopyUrl(3005, { protocol: 'http:', hostname: 'pi.local' }), 'http://pi.local:3005/');
});

test('the top bar shows test copies starting, running or that didn\'t start, not stopped ones', () => {
  assert.deepEqual(barCopies(copies).map((c) => c.branch), ['feature/a', 'feature/b', 'feature/c']);
  assert.deepEqual(barCopies(undefined), []);
  assert.equal(testCopyOf(copies, 'feature/d').status, 'stopped');
  assert.equal(testCopyOf(copies, 'nope'), null);
});

test('what the top bar says', () => {
  assert.equal(barText(copies[0]).text, 'Test copy: feature/a');
  assert.match(barText(copies[0]).title, /branches it makes and merges there are real/);
  assert.equal(barText(copies[1]).text, 'Test copy of feature/b: building its web page…');
  assert.equal(barText(copies[2]).text, "Test copy of feature/c didn't start");
  assert.equal(firstParagraph(copies[2].error), 'It broke.');
});

test('the two ways to try a branch are told apart in plain words, with the warning about real projects', () => {
  assert.match(TEST_COPY_NOTE, /^Safe: opens separately/);
  assert.match(SWITCH_NOTE, /Your Branch Space itself/);
  assert.match(REAL_PROJECTS_NOTE, /real ones: branches it makes and merges there are real/);
});
