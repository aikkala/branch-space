// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Links, linkedCheckout } from './links.js';
import { linkedText, linkAnchor, linkGeometry } from '../web/src/linked.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text, message = `edit ${file}`) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `branch-space-${name}-`));

test('links are saved per project, without duplicates or the project itself, and can be removed', () => {
  const dataDir = tmp('links');
  try {
    const self = path.join(dataDir, 'me');
    const links = new Links(dataDir, self);
    assert.deepEqual(links.list(), []);

    links.set(['/work/lib', '/work/lib/', '/work/other', self, '', 42]);
    assert.deepEqual(links.list(), ['/work/lib', '/work/other']);
    assert.ok(links.has('/work/lib/'));

    // Loaded again (e.g. after a restart): the same links.
    const again = new Links(dataDir, self);
    assert.deepEqual(again.list(), ['/work/lib', '/work/other']);

    again.remove('/work/lib');
    again.add('/work/third');
    assert.deepEqual(new Links(dataDir, self).list(), ['/work/other', '/work/third']);

    again.set([]);
    assert.deepEqual(new Links(dataDir, self).list(), []);

    // A damaged file means no links rather than a crash.
    fs.writeFileSync(path.join(dataDir, 'links.json'), '{not json');
    assert.deepEqual(new Links(dataDir, self).list(), []);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a linked project's current checkout: branch, exact save point, unsaved changes and Claude working elsewhere", async () => {
  const dir = tmp('linked');
  const jobDir = `${dir}-job`;
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, 'a.txt', '1', 'First version');
    await commit(dir, 'a.txt', '2', 'Second version');

    let info = await linkedCheckout(dir);
    assert.equal(info.name, path.basename(dir));
    assert.equal(info.defaultBranch, 'main');
    assert.equal(info.checkout.branch, 'main');
    assert.equal(info.checkout.subject, 'Second version');
    assert.equal(info.checkout.unsaved, 0);
    assert.deepEqual(info.working, []);

    // Unsaved changes are counted.
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed');
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new');
    info = await linkedCheckout(dir);
    assert.equal(info.checkout.unsaved, 2);
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: dir });
    fs.rmSync(path.join(dir, 'new.txt'));

    // Claude works on a branch in its own folder while the main folder stays on main: that is the mismatch.
    await git(['worktree', 'add', '-q', '-b', 'feature/y', jobDir], { cwd: dir });
    await commit(jobDir, 'b.txt', '1', 'Claude was here');
    const jobs = {
      'feature/y': { branch: 'feature/y', status: 'running', activity: 'Editing b.txt' },
      'old/done': { branch: 'old/done', status: 'done' },
    };
    info = await linkedCheckout(dir, { jobs });
    assert.equal(info.checkout.branch, 'main');
    assert.equal(info.checkout.subject, 'Second version', "Claude's commits elsewhere don't change what the main folder has");
    assert.deepEqual(info.working, [{ branch: 'feature/y', activity: 'Editing b.txt' }]);

    // The main folder on a bare commit: no branch, but which branch is at the same point.
    const { stdout: first } = await git(['rev-parse', 'HEAD~1'], { cwd: dir });
    await git(['checkout', '-q', '--detach', 'main'], { cwd: dir });
    info = await linkedCheckout(dir);
    assert.equal(info.checkout.branch, null);
    assert.equal(info.checkout.at, 'main');
    await git(['checkout', '-q', '--detach', first.trim()], { cwd: dir });
    info = await linkedCheckout(dir);
    assert.equal(info.checkout.subject, 'First version');
    assert.equal(info.checkout.at, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
});

test('a linked project whose folder is gone, or is not a project, is reported as missing', async () => {
  const dir = tmp('notrepo');
  try {
    assert.equal((await linkedCheckout(path.join(dir, 'nope'))).missing, true);
    // (A plain folder outside any git project.)
    if ((await git(['rev-parse', '--git-dir'], { cwd: dir, allowFail: true })).code !== 0) {
      assert.equal((await linkedCheckout(dir)).missing, true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the words on a linked project line say where it is and point out the mismatch with Claude', () => {
  const base = { name: 'lib', path: '/work/lib', working: [] };
  let t = linkedText({ ...base, checkout: { sha: 'abcdef1234', branch: 'feature/x', unsaved: 0, at: null, subject: 'Add things' } }, { project: 'app' });
  assert.equal(t.label, 'lib: on feature/x');
  assert.equal(t.warning, null);
  assert.match(t.title, /Add things/);
  assert.match(t.title, /No unsaved changes/);

  t = linkedText({ ...base, checkout: { sha: 'abcdef1234', branch: null, unsaved: 3, at: null, subject: 'Old' } }, { project: 'app' });
  assert.equal(t.label, 'lib: on a specific save point');
  assert.match(t.title, /3 files have changes/);

  t = linkedText({ ...base, checkout: { sha: 'abcdef1234', branch: null, unsaved: 0, at: 'main', subject: 'x' } });
  assert.equal(t.label, 'lib: on a specific save point (same as main)');

  t = linkedText(
    { ...base, checkout: { sha: 'abcdef1234', branch: 'main', unsaved: 0, at: null, subject: 'x' }, working: [{ branch: 'feature/y' }] },
    { project: 'app' },
  );
  assert.equal(t.warning, "Claude is changing lib on feature/y, but app uses lib's main folder on main");

  t = linkedText({ ...base, checkout: null, working: [{ branch: 'a' }, { branch: 'b' }] }, { project: 'app' });
  assert.match(t.warning, /on a and b, but app uses/);

  t = linkedText({ ...base, missing: true });
  assert.equal(t.label, "lib: can't be found");
});

test('linked project lines touch the branch Claude is working on, else the main line', () => {
  const lines = [
    { name: 'main', tip: { x: 100, y: 0 } },
    { name: 'feature', tip: { x: 200, y: 40 } },
    { name: 'origin/x', remote: true, tip: { x: 300, y: 80 } },
    { name: null, tip: { x: 1, y: 1 } },
  ];
  assert.deepEqual(linkAnchor(lines, { defaultBranch: 'main' }), { x: 100, y: 0, branch: 'main' });
  assert.deepEqual(linkAnchor(lines, { defaultBranch: 'main', jobs: { feature: { status: 'running' } } }), { x: 200, y: 40, branch: 'feature' });
  assert.equal(linkAnchor([], { defaultBranch: 'main' }), null);

  // The line comes in from above the view and touches just above the anchor; several lines don't overlap.
  const a = linkGeometry({ x: 500, y: 300 }, 0);
  const b = linkGeometry({ x: 500, y: 300 }, 1);
  assert.ok(a.start.y < 0);
  assert.equal(a.touch.x, 500);
  assert.ok(a.touch.y < 300);
  assert.notEqual(a.start.x, b.start.x);
  assert.notEqual(a.touch.y, b.touch.y);
  assert.match(a.d, /^M/);
});
