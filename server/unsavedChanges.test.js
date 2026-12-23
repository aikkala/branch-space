// The words of the "unsaved changes" window (web/src/unsavedChanges.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { UNSAVED_CODE as SERVER_CODE, savedBranchBase } from './repo.js';
import { openProject } from './project.js';
import {
  UNSAVED_CODE, filesWord, keptWords, kindWords, resolvedWords, unsavedOf, unsavedWords, untrackedWords,
} from '../web/src/unsavedChanges.js';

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
  assert.equal(one.title, 'Your project folder has uncommitted changes');
  assert.match(one.intro, /^This file in your project folder on main was edited since the last commit\. To move the folder to old,/);
  assert.equal(one.discard, 'Discard changes and move');
  assert.equal(one.keep, 'Commit them on a new branch and move');
  assert.match(one.confirm, /^These changes will be gone for good/);

  const chat = unsavedWords({ branch: null, files: [], total: 3 }, { where: 'to main', purpose: 'switch' });
  assert.match(chat.intro, /^These 3 files in your project folder were edited/);
  assert.equal(chat.keep, 'Commit them on a new branch, switch and run');
  assert.equal(chat.confirmButton, 'Discard for good, switch and run');
  for (const w of [...Object.values(one), ...Object.values(chat)]) {
    assert.doesNotMatch(w, /unsaved|saved version|throw/i, 'git words: uncommitted changes, last commit, discard');
  }
  assert.equal(keptWords('saved/2026-12-13'), 'Your uncommitted changes were committed on the new branch saved/2026-12-13.');
  assert.equal(keptWords(null), '');
});

test('opened from the pin\'s note, the window only shows the edits: no moving or switching words', () => {
  const two = unsavedWords({ branch: 'main', files: [{ path: 'a', kind: 'changed' }, { path: 'b', kind: 'deleted' }], total: 2 }, { purpose: 'view' });
  assert.equal(two.title, 'Uncommitted changes in your project folder on main');
  assert.equal(two.intro, 'These 2 files were edited since the last commit. Pick a file to see its diff.');
  assert.equal(two.keep, 'Commit them on a new branch');
  assert.equal(two.discard, 'Discard changes…');
  assert.equal(two.confirmButton, 'Discard for good');
  assert.equal(two.cancel, 'Close');
  assert.match(two.confirm, /^These changes will be gone for good: the 2 files go back to how they were in the last commit\./);
  assert.match(two.keepHint, /new branch \(named like saved\/2026-12-13\).*the folder stays on main\./);
  // The same action has the same name whichever way the window was opened.
  const move = unsavedWords({ branch: 'main', files: [], total: 2 }, { where: 'to old' });
  assert.match(move.discard, /^Discard changes/);
  assert.match(move.confirmButton, /^Discard for good/);
  for (const w of Object.values(two)) assert.doesNotMatch(w, /\b(move|moving|switch|run)\b/i, `"${w}" says nothing about moving`);

  const loose = unsavedWords({ branch: null, files: [{ path: 'a', kind: 'changed' }], total: 1 }, { purpose: 'view' });
  assert.equal(loose.title, 'Uncommitted changes in your project folder');
  assert.match(loose.intro, /^This file was edited since the last commit\./);
  assert.match(loose.keepHint, /the folder stays where it is\./);
  assert.match(unsavedWords({ branch: 'main', files: [], total: 0 }, { purpose: 'view' }).intro, /Only untracked files/);
  assert.equal(unsavedWords({ branch: 'main', files: [], total: 0 }, { purpose: 'view' }).title, 'Untracked files in your project folder on main');

  // The move keeps its own words and buttons.
  assert.equal(unsavedWords({ branch: 'main', files: [], total: 1 }).cancel, 'Cancel');
  assert.equal(untrackedWords(1), '1 untracked file (left as it is)');
  assert.equal(untrackedWords(3), '3 untracked files (left as they are)');
  assert.equal(resolvedWords('saved/2026-12-19', 'main'), 'Your uncommitted changes were committed on the new branch saved/2026-12-19. Your project folder is back at the last commit on main.');
  assert.equal(resolvedWords(null), 'The uncommitted changes in your project folder were discarded.');
});

// ---- the routes behind the window opened from the pin's note: GET/POST /unsaved --------------------------------------

async function viewSetup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-unsaved-view-'));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: work }).toString();
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'T');
  g('config', 'user.email', 't@example.com');
  for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(work, f), `${f} 1\n`);
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  const project = await openProject(work, { dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use('/', project.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  // An edited and a deleted tracked file, and a new file git doesn't track.
  const edit = () => {
    fs.writeFileSync(path.join(work, 'a.txt'), 'a.txt edited\n');
    fs.rmSync(path.join(work, 'b.txt'), { force: true });
    fs.writeFileSync(path.join(work, 'notes.txt'), 'mine\n');
  };
  const read = (f) => (fs.existsSync(path.join(work, f)) ? fs.readFileSync(path.join(work, f), 'utf8') : null);
  const head = () => ({ sha: g('rev-parse', 'HEAD').trim(), branch: g('symbolic-ref', '-q', '--short', 'HEAD').trim() });
  const done = () => {
    server.close();
    project.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { work, g, call, edit, read, head, done };
}

test('GET /unsaved lists the edited files (and the new untracked ones) in the shape a refused move sends', async () => {
  const t = await viewSetup();
  try {
    const clean = await t.call('/unsaved');
    assert.equal(clean.status, 200);
    assert.deepEqual([clean.body.files, clean.body.total, clean.body.untracked], [[], 0, []]);
    t.edit();
    const { status, body } = await t.call('/unsaved');
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body).sort(), ['branch', 'files', 'sha', 'stamp', 'total', 'untracked', 'untrackedFolders', 'untrackedTotal']);
    assert.deepEqual(body.files, [{ path: 'a.txt', kind: 'changed' }, { path: 'b.txt', kind: 'deleted' }]);
    assert.equal(body.total, 2);
    assert.equal(body.branch, 'main');
    assert.equal(body.sha, t.head().sha);
    assert.deepEqual(body.untracked, [{ path: 'notes.txt', size: 5 }]);
    assert.deepEqual(body.untrackedFolders, []);
    assert.equal(body.untrackedTotal, 1);
    // The same stamp a refused move would carry for this list.
    const refused = await t.call('/move-here', { sha: body.sha, detach: true });
    assert.equal(refused.body.code, UNSAVED_CODE);
    assert.equal(refused.body.unsaved.stamp, body.stamp);
  } finally {
    t.done();
  }
});

test('POST /unsaved keep: the edits go onto saved/<date> and the folder stays on its branch, now clean', async () => {
  const t = await viewSetup();
  try {
    t.edit();
    const before = t.head();
    const { body: info } = await t.call('/unsaved');
    const { status, body } = await t.call('/unsaved', { how: 'keep', stamp: info.stamp });
    assert.equal(status, 200);
    assert.equal(body.saved, savedBranchBase());
    assert.deepEqual(body.here, before);
    assert.deepEqual(t.head(), before, 'no checkout: still on main, at the same commit');
    assert.equal(t.read('a.txt'), 'a.txt 1\n');
    assert.equal(t.read('b.txt'), 'b.txt 1\n');
    assert.equal(t.read('notes.txt'), 'mine\n', 'the untracked file is left alone');
    // The saved branch: one commit on top of where the folder is, with the edits.
    assert.equal(t.g('rev-parse', `${body.saved}^`).trim(), before.sha);
    assert.equal(t.g('show', `${body.saved}:a.txt`), 'a.txt edited\n');
    assert.equal(t.g('ls-tree', '--name-only', body.saved).trim(), 'a.txt');
    assert.equal(t.g('log', '-1', '--format=%s', body.saved).trim(), 'Changes saved from the project folder');
    const after = await t.call('/unsaved');
    assert.deepEqual([after.body.files, after.body.untracked.map((u) => u.path)], [[], ['notes.txt']]);
  } finally {
    t.done();
  }
});

test('POST /unsaved discard empties the list and makes no branch; a stale stamp is refused with the new list', async () => {
  const t = await viewSetup();
  try {
    t.edit();
    const before = t.head();
    const { body: info } = await t.call('/unsaved');
    // Another file edited after the window was opened: refused, nothing touched, and the new list comes back.
    fs.writeFileSync(path.join(t.work, 'b.txt'), 'b.txt back but edited\n');
    const stale = await t.call('/unsaved', { how: 'discard', stamp: info.stamp });
    assert.equal(stale.status, 400);
    assert.equal(stale.body.code, UNSAVED_CODE);
    assert.match(stale.body.error, /changed since you looked/);
    assert.deepEqual(stale.body.unsaved.files, [{ path: 'a.txt', kind: 'changed' }, { path: 'b.txt', kind: 'changed' }]);
    assert.equal(t.read('a.txt'), 'a.txt edited\n', 'nothing thrown away');
    // No stamp at all: refused too, never handled blindly.
    assert.equal((await t.call('/unsaved', { how: 'discard' })).body.code, UNSAVED_CODE);
    assert.match((await t.call('/unsaved', { how: 'move', stamp: info.stamp })).body.error, /discard the changes or commit them/);

    const { status, body } = await t.call('/unsaved', { how: 'discard', stamp: stale.body.unsaved.stamp });
    assert.equal(status, 200);
    assert.equal(body.saved, null);
    assert.deepEqual(t.head(), before);
    assert.equal(t.read('a.txt'), 'a.txt 1\n');
    assert.equal(t.read('b.txt'), 'b.txt 1\n');
    assert.equal(t.read('notes.txt'), 'mine\n');
    assert.equal((await t.call('/unsaved')).body.total, 0);
    assert.deepEqual(t.g('branch', '--format=%(refname:short)').trim().split('\n'), ['main'], 'no branch made');
    // Nothing left to throw away: said plainly.
    assert.match((await t.call('/unsaved', { how: 'discard', stamp: body.stamp ?? 'x' })).body.error, /no uncommitted changes/);
  } finally {
    t.done();
  }
});
