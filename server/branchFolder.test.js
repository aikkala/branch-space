// Run with: npm test — a branch's name as a folder or file name (branchFolder.js), and folders named the old way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchSlug, branchSlugs, moveOldBranchFolders, oldBranchSlug } from './branchFolder.js';
import { manifestPath, storeDir } from './evidence.js';
import { outputsDir } from './outputs.js';
import { copiesFolder } from './deps.js';
import { pickCleanup, evidenceWasCleaned } from './diskUse.js';
import { Chats } from './chat.js';
import { Repo } from './repo.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-branch-folder-'));

test('ordinary branch names keep the folder names they always had', () => {
  assert.equal(branchSlug('main'), 'main');
  assert.equal(branchSlug('feature/give-non-ascii-branch-names'), 'feature_give-non-ascii-branch-names');
  assert.equal(branchSlug('release/v1.4-rc-2'), 'release_v1.4-rc-2');
  assert.equal(branchSlug(''), 'branch');
  assert.equal(branchSlug('..'), 'branch');
  assert.deepEqual(branchSlugs('feature/x'), ['feature_x']);
});

test('names that differ only in replaced characters get a short hash each, so they never share a folder', () => {
  const a = branchSlug('fix/ä');
  const o = branchSlug('fix/ö');
  assert.match(a, /^fix_-[0-9a-f]{8}$/);
  assert.match(o, /^fix_-[0-9a-f]{8}$/);
  assert.notEqual(a, o);
  assert.equal(branchSlug('fix/ä'), a, 'the same name always gives the same folder');
  // Other odd characters too: a space, emoji, a double slash.
  assert.notEqual(branchSlug('feature/a b'), branchSlug('feature/a!b'));
  assert.notEqual(branchSlug('a//b'), branchSlug('a/b'));
  assert.equal(oldBranchSlug('fix/ä'), 'fix_');
  assert.deepEqual(branchSlugs('fix/ä'), [a, 'fix_']);
});

test('a name with an underscore of its own gets a hash too, so fix/a and fix_a never share a folder', () => {
  assert.equal(branchSlug('fix/a'), 'fix_a', 'a lone / still gives the readable name');
  const u = branchSlug('fix_a');
  assert.match(u, /^fix_a-[0-9a-f]{8}$/);
  assert.notEqual(u, branchSlug('fix/a'));
  assert.notEqual(branchSlug('fix__a'), branchSlug('fix_/a'));
  assert.match(branchSlug('release/v1.4_rc-2'), /^release_v1\.4_rc-2-[0-9a-f]{8}$/);
  assert.deepEqual(branchSlugs('fix_a'), [u, 'fix_a'], 'its folders from before keep being found');
  for (const of of [(b) => outputsDir('/data', b), (b) => storeDir('/data', b), (b) => manifestPath(b), (b) => copiesFolder('/data', b)]) {
    assert.notEqual(of('fix/a'), of('fix_a'));
  }
  const chats = new Chats(new Repo(tmp()), tmp());
  assert.notEqual(chats.ownRunFolder('fix/a'), chats.ownRunFolder('fix_a'));
});

test('an old underscore folder moves to the new name only when fix/a does not own that name now', () => {
  const data = tmp();
  for (const name of ['fix_a', 'only_me']) {
    fs.mkdirSync(path.join(data, 'outputs', name), { recursive: true });
    fs.writeFileSync(path.join(data, 'outputs', name, 'f.txt'), name);
  }
  const moved = moveOldBranchFolders(data, ['fix/a', 'fix_a', 'only_me']);
  assert.deepEqual(moved.map((m) => path.relative(data, m.to)), [path.join('outputs', branchSlug('only_me'))]);
  assert.equal(fs.readFileSync(path.join(outputsDir(data, 'only_me'), 'f.txt'), 'utf8'), 'only_me');
  assert.ok(fs.existsSync(path.join(data, 'outputs', 'fix_a', 'f.txt')), "fix_a stays: it is fix/a's name now");
});

test('every folder and file named after a branch follows the rule', () => {
  const data = '/data';
  for (const [kind, of] of [
    ['results', (b) => outputsDir(data, b)],
    ['evidence storage', (b) => storeDir(data, b)],
    ['evidence file', (b) => manifestPath(b)],
    ['copies of other projects', (b) => copiesFolder(data, b)],
  ]) {
    assert.notEqual(of('fix/ä'), of('fix/ö'), kind);
    assert.ok(of('fix/ä').includes(branchSlug('fix/ä')), kind);
  }
  const chats = new Chats(new Repo(tmp()), tmp());
  assert.notEqual(chats.ownRunFolder('fix/ä'), chats.ownRunFolder('fix/ö'));
  assert.notEqual(chats.sideFolderFor('fix/ä'), chats.sideFolderFor('fix/ö'));
  assert.notEqual(chats.folderFor('fix/ä'), chats.folderFor('fix/ö'));
});

test('old results and evidence folders move to their new names only when one branch alone can own them', () => {
  const data = tmp();
  const put = (kind, name) => {
    fs.mkdirSync(path.join(data, kind, name), { recursive: true });
    fs.writeFileSync(path.join(data, kind, name, 'f.txt'), name);
  };
  put('outputs', 'fix_'); // only fix/ä can own it
  put('evidence', 'fix_');
  put('outputs', 'bug_'); // bug/ä and bug/ö could both own it
  put('outputs', 'ok_'); // there is a branch called ok_ itself
  put('outputs', 'new_'); // new/ä's new name is taken already
  put('outputs', branchSlug('new/ä'));
  put('outputs', 'feature_x'); // ordinary names stay as they are

  const moved = moveOldBranchFolders(data, ['main', 'fix/ä', 'bug/ä', 'bug/ö', 'ok/ä', 'ok_', 'new/ä', 'feature/x', 'fix/ä']);
  assert.deepEqual(moved.map((m) => path.relative(data, m.to)).sort(), [
    path.join('evidence', branchSlug('fix/ä')), path.join('outputs', branchSlug('fix/ä')),
  ]);
  assert.equal(fs.readFileSync(path.join(outputsDir(data, 'fix/ä'), 'f.txt'), 'utf8'), 'fix_');
  assert.ok(fs.existsSync(path.join(storeDir(data, 'fix/ä'), 'f.txt')));
  for (const stays of ['bug_', 'ok_', 'new_', 'feature_x']) assert.ok(fs.existsSync(path.join(data, 'outputs', stays)), stays);
  assert.deepEqual(moveOldBranchFolders(data, ['fix/ä']), [], 'only once');
});

test('Clean up keeps an old-named folder while a branch that may own it is still there', () => {
  const ev = (slug) => ({ kind: 'evidence', path: `/data/evidence/${slug}`, slug, bytes: 10 });
  const out = (slug) => ({ kind: 'outputs', path: `/data/outputs/${slug}`, slug, bytes: 10 });
  const plan = pickCleanup({
    items: [ev('fix_'), out('fix_'), ev('done_'), out('done_'), ev('gone_')],
    defaultBranch: 'main',
    branches: [{ name: 'main' }, { name: 'fix/ä', finished: false }, { name: 'done/ä', finished: true }],
  });
  assert.deepEqual(plan.remove.map((r) => `${r.kind}:${r.slug}:${r.why}:${r.branch}`).sort(), [
    'evidence:done_:finished:done/ä', 'evidence:gone_:removed:gone_',
  ]);

  const data = tmp();
  fs.writeFileSync(path.join(data, 'cleaned.json'), JSON.stringify({ evidence: ['fix_'] }));
  assert.equal(evidenceWasCleaned(data, 'fix/ä'), true, 'evidence cleaned under the old name counts');
});
