// Run with: npm test
// What the "Copy to…" window says and suggests (web/src/copyTo.js): the subfolders of what is typed, the full path the
// file or folder gets, the toast once copied and the button's label.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copiedWords, copyLabel, copyToPath, foldersPath, isFullPath, pickFolder, resultPath, splitTyped, suggestFolders, tidyFolder, tildePath } from '../web/src/copyTo.js';

test('the folder whose subfolders are suggested, and the start of a name typed after it', () => {
  assert.deepEqual(splitTyped('~/res'), { dir: '~/', prefix: 'res' });
  assert.deepEqual(splitTyped('~'), { dir: '~/', prefix: '' });
  assert.deepEqual(splitTyped('~/results/'), { dir: '~/results/', prefix: '' });
  assert.deepEqual(splitTyped('/data/runs/r'), { dir: '/data/runs/', prefix: 'r' });
  assert.deepEqual(splitTyped('/'), { dir: '/', prefix: '' });
  assert.deepEqual(splitTyped('results'), { dir: null, prefix: '' }, 'not a full path: nothing to suggest');
  assert.deepEqual(splitTyped(''), { dir: null, prefix: '' });
  for (const ok of ['~', '~/x', '/x', '  /x']) assert.equal(isFullPath(ok), true, ok);
  for (const bad of ['', 'x', './x', '~other/x', null]) assert.equal(isFullPath(bad), false, String(bad));
});

test('suggested: subfolders starting with what was typed, hidden ones only when a . was typed', () => {
  const folders = ['.cache', 'Results', 'results-old', 'runs', 'data'];
  assert.deepEqual(suggestFolders(folders, ''), ['Results', 'results-old', 'runs', 'data']);
  assert.deepEqual(suggestFolders(folders, 'res'), ['Results', 'results-old']);
  assert.deepEqual(suggestFolders(folders, '.'), ['.cache']);
  assert.deepEqual(suggestFolders(folders, 'runs'), [], 'not the one typed in full');
  assert.deepEqual(suggestFolders(folders, 'r', 1), ['Results']);
  assert.equal(pickFolder('~/', 'results'), '~/results/');
});

test('the full path the file or folder gets: the folder plus its own name', () => {
  assert.equal(resultPath('~/results', 'run-out', true), '~/results/run-out/');
  assert.equal(resultPath('~/results/', 'summary.csv'), '~/results/summary.csv');
  assert.equal(resultPath('~/results//  ', 'a.csv'), '~/results/a.csv');
  assert.equal(resultPath('/', 'a.csv'), '/a.csv');
  assert.equal(resultPath('~', 'run1', true), '~/run1/');
  assert.equal(resultPath('', 'a.csv'), '');
  assert.equal(tidyFolder('/data/'), '/data');
  assert.equal(tidyFolder('///'), '/');
});

test('the toast says where it went, in the home folder with ~; the button says Copy or Replace', () => {
  assert.equal(tildePath('/home/me/results/run1', '/home/me'), '~/results/run1');
  assert.equal(tildePath('/home/meow/x', '/home/me'), '/home/meow/x');
  assert.equal(tildePath('/x', null), '/x');
  assert.equal(copiedWords({ name: 'run1', folder: true, path: '/home/me/results/run1', home: '/home/me' }), 'Copied run1/ to ~/results/run1/');
  assert.equal(copiedWords({ name: 'a.csv', path: '/data/a.csv', home: '/home/me' }), 'Copied a.csv to /data/a.csv');
  assert.equal(copiedWords({ name: 'run1', folder: true, path: '/data/run1', replaced: true }), 'Replaced /data/run1/ with a fresh copy of run1/');
  assert.equal(copyLabel(), 'Copy');
  assert.equal(copyLabel({ busy: true }), 'Copying…');
  assert.equal(copyLabel({ exists: true }), 'Replace');
  assert.equal(copyLabel({ exists: true, busy: true }), 'Replacing…');
  assert.equal(copyToPath('j 1'), '/api/chat-jobs/j%201/copy-to');
  assert.equal(foldersPath('~/a b'), '/api/folders?path=~%2Fa%20b');
  assert.equal(foldersPath(), '/api/folders');
});
