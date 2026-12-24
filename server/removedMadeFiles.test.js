// Run with: npm test
// The files a Console job or chat command made in its branch's folder are deleted when that folder goes (Tidy up, a
// deleted branch, project data removed), but the run still lists them. When the lists are served to the page (a job's
// view for the Console, a chat's run cards), each file is looked at then (withRemoved in server/consoles.js) and one
// that is gone is marked `removed: true`, kept on the list, so the page shows it as removed instead of a broken picture
// and links that lead nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withRemoved } from './consoles.js';
import { ChatJobs } from './chatJobs.js';
import { git } from './git.js';
import { openProject } from './project.js';
import { folderGone, folderTree } from '../web/src/otherFiles.js';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-removed-')));
}

function put(dir, rel, content = 'x') {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

/** A run that made a picture, a page and two other files in `folder`, and saved one picture outside it (`outside`). */
function madeRun(folder, outside) {
  return {
    pictures: [{ path: 'plots/loss.png', kind: 'image', mtime: 1, size: 3 }, { path: 'report.html', kind: 'page', mtime: 1, size: 3 }],
    otherFiles: [{ path: 'out/results.csv', preview: 'table', mtime: 1, size: 3 }, { path: 'out/log.txt', preview: 'text', mtime: 1, size: 3 }],
    outsidePictures: [{ path: outside, kind: 'image', mtime: 1, size: 3 }],
    madeIn: { branch: 'feature/x', folder },
  };
}

let clock = 1_000_000;
const fresh = () => (clock += 10_000); // (past withRemoved's short memory of what it saw)

test('files still there are left as they are; a deleted one is marked removed and kept on its list', () => {
  const dir = tmp();
  try {
    const copy = path.join(dir, 'copy');
    for (const f of ['plots/loss.png', 'report.html', 'out/results.csv', 'out/log.txt']) put(copy, f);
    const outside = put(dir, 'project/fig.png');
    const run = madeRun(copy, outside);

    const all = withRemoved(run, { now: fresh() });
    assert.deepEqual(all, { pictures: run.pictures, otherFiles: run.otherFiles, outsidePictures: run.outsidePictures }, 'nothing gone: nothing marked');

    fs.rmSync(path.join(copy, 'plots/loss.png'));
    fs.rmSync(path.join(copy, 'out/log.txt'));
    fs.rmSync(outside);
    const some = withRemoved(run, { now: fresh() });
    assert.deepEqual(some.pictures.map((p) => [p.path, !!p.removed]), [['plots/loss.png', true], ['report.html', false]]);
    assert.deepEqual(some.otherFiles.map((p) => [p.path, !!p.removed]), [['out/results.csv', false], ['out/log.txt', true]]);
    assert.equal(some.outsidePictures[0].removed, true);
    assert.equal(some.pictures[0].size, 3, 'the rest of what is known of it stays');

    // Back again (made anew): no longer marked, even from a list that had it marked.
    put(copy, 'plots/loss.png');
    assert.equal(withRemoved({ ...run, pictures: some.pictures }, { now: fresh() }).pictures[0].removed, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run whose folder was deleted reports every file it made there as removed', () => {
  const dir = tmp();
  try {
    const copy = path.join(dir, 'copy');
    for (const f of ['plots/loss.png', 'report.html', 'out/results.csv', 'out/log.txt']) put(copy, f);
    const outside = put(dir, 'project/fig.png');
    fs.rmSync(copy, { recursive: true, force: true });
    const gone = withRemoved(madeRun(copy, outside), { now: fresh() });
    assert.ok(gone.pictures.every((p) => p.removed) && gone.pictures.length === 2);
    assert.ok(gone.otherFiles.every((p) => p.removed) && gone.otherFiles.length === 2);
    assert.equal(gone.outsidePictures[0].removed, undefined, 'a picture saved outside the folder is still there');

    // Without a known folder (an old card), its own files are left as they are.
    const { madeIn, ...old } = madeRun(copy, outside);
    assert.equal(withRemoved(old, { now: fresh() }).pictures[0].removed, undefined);
    assert.deepEqual(withRemoved(null), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the Console\'s runs (a job\'s view) mark the files of a run whose folder was deleted as removed', () => {
  const dir = tmp();
  try {
    const copy = path.join(dir, 'copy');
    for (const f of ['plots/loss.png', 'report.html', 'out/results.csv', 'out/log.txt']) put(copy, f);
    const outside = put(dir, 'project/fig.png');
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const { madeIn, ...made } = madeRun(copy, outside);
    jobs.items.set('j1', { id: 'j1', folder: copy, status: 'done', command: 'python plot.py', startedAt: 1, ...made });
    fs.rmSync(copy, { recursive: true, force: true });
    for (const view of [jobs.get('j1'), jobs.list().find((j) => j.id === 'j1')]) {
      assert.ok(view.pictures.length === 2 && view.pictures.every((p) => p.removed), 'nothing is dropped from the lists');
      assert.ok(view.otherFiles.length === 2 && view.otherFiles.every((p) => p.removed));
      assert.equal(view.outsidePictures[0].removed, undefined);
    }
    assert.equal(jobs.items.get('j1').pictures[0].removed, undefined, 'the mark is only on what is served, never saved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a chat\'s command cards mark the files of a run whose folder was deleted as removed', async () => {
  const dir = tmp();
  let project;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });

    const copy = path.join(dir, 'gone-copy'); // (never made: the branch's folder was tidied up)
    const outside = put(dir, 'project/fig.png');
    const run = { role: 'run', id: 'r1', command: 'python plot.py', status: 'done', jobId: 'job-gone', ...madeRun(copy, outside) };
    project.chats.get('main').messages.push(run, { role: 'later', id: 'l1', command: 'make', status: 'done', jobId: 'job-later', ...madeRun(copy, outside) });
    const view = project.chats.viewOf('main');
    for (const id of ['r1', 'l1']) {
      const m = view.messages.find((x) => x.id === id);
      assert.ok(m.pictures.length === 2 && m.pictures.every((p) => p.removed), id);
      assert.ok(m.otherFiles.length === 2 && m.otherFiles.every((p) => p.removed), id);
      assert.equal(m.outsidePictures[0].removed, undefined, id);
    }
    assert.equal(run.pictures[0].removed, undefined, 'the saved card is left as it is');
  } finally {
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page: a folder of "Other files" whose files are all gone counts as gone', () => {
  const tree = folderTree([{ path: 'out/a.csv', removed: true, size: 1 }, { path: 'out/b.csv', removed: true, size: 1 }, { path: 'keep/c.txt', size: 1 }]);
  const byPath = Object.fromEntries(tree.folders.map((f) => [f.path, f]));
  assert.equal(folderGone(byPath.out), true);
  assert.equal(folderGone(byPath.keep), false);
  assert.equal(folderGone(tree), false, 'one file is still there');
});
