import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-projects-'));
process.env.BRANCH_SPACE_HOME = path.join(tmp, 'state');
const { browse, inspectFolder, rememberProject, readRecent } = await import('./projects.js');

const gitInit = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
};

test('inspectFolder tells git projects, their top folder and remotes apart', async () => {
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  assert.deepStrictEqual(await inspectFolder(plain), { path: plain, exists: true, isRepo: false });
  assert.strictEqual((await inspectFolder(path.join(tmp, 'missing'))).exists, false);

  const local = path.join(tmp, 'local');
  gitInit(local);
  fs.mkdirSync(path.join(local, 'sub'));
  const inner = await inspectFolder(path.join(local, 'sub'));
  assert.strictEqual(inner.isRepo, true);
  assert.strictEqual(fs.realpathSync(inner.path), fs.realpathSync(local), 'a subfolder resolves to the project folder');
  assert.deepStrictEqual(inner.remotes, []);

  const linked = path.join(tmp, 'linked');
  gitInit(linked);
  execFileSync('git', ['-C', linked, 'remote', 'add', 'upstream', 'https://example.com/a/b.git']);
  execFileSync('git', ['-C', linked, 'remote', 'add', 'origin', 'https://user:token@example.com/me/b.git']);
  const { remotes } = await inspectFolder(linked);
  assert.strictEqual(remotes[0].name, 'origin', 'origin comes first');
  assert.ok(!remotes[0].url.includes('token'), 'credentials are not shown');
});

test('browse lists visible subfolders and marks git projects', () => {
  const root = path.join(tmp, 'browse');
  fs.mkdirSync(path.join(root, 'b-folder'), { recursive: true });
  fs.mkdirSync(path.join(root, '.hidden'));
  fs.writeFileSync(path.join(root, 'file.txt'), '');
  gitInit(path.join(root, 'a-project'));
  const res = browse(root);
  assert.deepStrictEqual(res.folders.map((f) => [f.name, f.isRepo]), [['a-project', true], ['b-folder', false]]);
  assert.strictEqual(res.parent, tmp);
  assert.throws(() => browse(path.join(root, 'nope')), /no folder/);
});

test('recent projects: newest first, no duplicates', () => {
  rememberProject('/one');
  rememberProject('/two');
  rememberProject('/one');
  assert.deepStrictEqual(readRecent().map((e) => e.path), ['/one', '/two']);
});
