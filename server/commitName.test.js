// Run with: npm test — commits are named as commits (short hash and message), and the newest on main says so (web/src/commitName.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { commitName } from '../web/src/commitName.js';

const state = { defaultBranch: 'main', branches: [{ name: 'main', sha: 'aaaaaaa1111' }, { name: 'feature', sha: 'bbbbbbb2222' }] };

test('a commit is named by its short hash and message, and as the newest commit on main when it is', () => {
  assert.equal(commitName('aaaaaaa1111', 'Document how to test', state), 'commit aaaaaaa “Document how to test”, the newest commit on main');
  assert.equal(commitName('bbbbbbb2222', 'Make the greeting excited', state), 'commit bbbbbbb “Make the greeting excited”');
  assert.equal(commitName('ccccccc3333', null, state), 'commit ccccccc');
  assert.equal(commitName('ccccccc3333', 'x'), 'commit ccccccc “x”');
});

test('the move-folder and release windows name the commit with it, not by its message alone', () => {
  const app = fs.readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /const unsavedWhere = \(m\) => \(m\.to\.branch \? `to \$\{m\.to\.branch\}` : m\.to\.sha \? `to \$\{commitName\(m\.to\.sha, m\.commit\?\.subject, state\)\}`/);
  assert.doesNotMatch(app, /`to “\$\{m\.commit\.subject\}”`/);
  const releases = fs.readFileSync(new URL('../web/src/Releases.jsx', import.meta.url), 'utf8');
  assert.match(releases, /At \{commitName\(sha, subject, state\)\}/);
});
