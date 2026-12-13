// The words of the "unsaved changes" window (web/src/unsavedChanges.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UNSAVED_CODE as SERVER_CODE } from './repo.js';
import { UNSAVED_CODE, filesWord, keptWords, kindWords, unsavedOf, unsavedWords } from '../web/src/unsavedChanges.js';

test('the page and the server agree on the code of a move refused for unsaved changes', () => {
  assert.equal(UNSAVED_CODE, SERVER_CODE);
  const info = { files: [], total: 0, stamp: 'x' };
  assert.equal(unsavedOf({ code: UNSAVED_CODE, data: { unsaved: info } }), info);
  assert.equal(unsavedOf({ code: null, data: {} }), null);
  assert.equal(unsavedOf(new Error('other')), null);
});

test('the window speaks plainly: what happened to each file, and what each button does', () => {
  assert.equal(kindWords({ kind: 'changed' }), 'changed');
  assert.equal(kindWords({ kind: 'deleted' }), 'deleted');
  assert.equal(kindWords({ kind: 'renamed', oldPath: 'a.txt' }), 'renamed from a.txt');
  assert.equal(kindWords({ kind: 'added' }), 'new');
  assert.equal(filesWord(1), '1 file');
  assert.equal(filesWord(4), '4 files');

  const one = unsavedWords({ branch: 'main', files: [{ path: 'a', kind: 'changed' }], total: 1 }, { where: 'to old' });
  assert.equal(one.title, 'Your project folder has unsaved changes');
  assert.match(one.intro, /^This file in your project folder on main was edited since the last saved version\. To move the folder to old,/);
  assert.equal(one.discard, 'Discard changes and move');
  assert.equal(one.keep, 'Keep them on a new branch and move');
  assert.match(one.confirm, /^These edits will be gone for good/);

  const chat = unsavedWords({ branch: null, files: [], total: 3 }, { where: 'to main', purpose: 'switch' });
  assert.match(chat.intro, /^These 3 files in your project folder were edited/);
  assert.equal(chat.keep, 'Keep them on a new branch, switch and run');
  assert.equal(chat.confirmButton, 'Discard for good, switch and run');
  for (const w of [...Object.values(one), ...Object.values(chat)]) {
    assert.doesNotMatch(w, /\b(git|commit|checkout|stash|HEAD|worktree|tracked)\b/i, 'no git words');
  }
  assert.equal(keptWords('saved/2026-12-13'), 'Your unsaved edits were kept on the new branch saved/2026-12-13.');
  assert.equal(keptWords(null), '');
});
