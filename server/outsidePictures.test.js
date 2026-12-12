// Run with: npm test
// Issue #22: pictures a command saves outside the branch's copy it ran in (say, figures an analysis writes next to its
// data in the project's main folder, given to it as an absolute path) are found too (findOutsidePictures in
// server/consoles.js): those the command or its output names, those in folders they name, and those anywhere in the
// project's main folder. A finished job keeps them apart from its own files; the page shows them on its card and
// Console tab, marked as saved outside the copy, with "Show in folder"; Claude is told of them; and only pictures on a
// job's own list are ever served.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { findOutsidePictures, namedPaths, outsideFile } from './consoles.js';
import { ChatJobs } from './chatJobs.js';
import { runReport } from './chatRuns.js';
import { git } from './git.js';
import { openProject } from './project.js';
import { folderOf, hasMadeFiles, outsideHeading, outsidePicturePath } from '../web/src/otherFiles.js';

const posix = process.platform !== 'win32';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-outside-')));
}

/** Write `rel` in `dir` (folders made as needed), changed at time `at` (ms). */
function put(dir, rel, content = 'x', at = Date.now()) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  fs.utimesSync(full, at / 1000, at / 1000);
  return full;
}

test('the paths a command and its output name are picked out, quoted or not, without what follows them in a sentence', () => {
  const text = [
    'Saved figure to /data/runs/r1/loss.png.',
    "Wrote '/data/My Results/fig 2.png'",
    'python analyse.py --out=/data/runs/r2 --plots ~/plots',
    'see (../shared/summary.svg), and file:///data/runs/r3/a.jpg',
    'Traceback: /usr/lib/python3/site.py:42',
    'relative/only.png and https://example.com/x.png are not paths on this computer',
  ].join('\n');
  const got = namedPaths(text);
  for (const p of ['/data/runs/r1/loss.png', '/data/My Results/fig 2.png', '/data/runs/r2', '~/plots', '../shared/summary.svg', '/data/runs/r3/a.jpg', '/usr/lib/python3/site.py']) {
    assert.ok(got.includes(p), `${p} in ${JSON.stringify(got)}`);
  }
  assert.ok(!got.some((p) => p.includes('example.com')), 'web addresses are not taken for paths');
  assert.ok(!got.includes('relative/only.png'));
  assert.deepEqual(namedPaths(''), []);
});

test('pictures saved outside the copy are found where the command named them, in named folders and in the project folder', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    const project = path.join(dir, 'project');
    const copy = path.join(dir, 'copies', 'branch'); // the branch's copy, outside the project folder as Branch Space keeps them
    const data = path.join(dir, 'elsewhere', 'data'); // somewhere else on the computer
    put(copy, 'own.png', 'png', start + 1000); // its own picture: shown with its own files, not here
    put(project, 'runs/r1/loss.png', 'png', start + 2000); // in the project folder, named by nobody
    put(project, 'runs/r1/old.png', 'png', start - 10_000); // from before the command: never
    put(project, 'node_modules/pkg/logo.png', 'png', start + 2000); // tools' folders: never
    put(data, 'named.png', 'png', start + 3000); // named itself
    put(data, 'beside.jpg', 'jpg', start + 4000); // next to a file the output names
    put(data, 'metrics.csv', 'a,b', start + 3000);
    put(dir, 'elsewhere/plots/deep/sub/fig.svg', '<svg/>', start + 5000); // in a named folder
    put(dir, 'elsewhere/plots/notes.txt', 'x', start + 5000);
    put(dir, 'elsewhere/plots/page.html', '<p/>', start + 5000); // a page, not a picture: not served from outside

    const output = `Saved ${path.join(data, 'named.png')}\nmetrics in "${path.join(data, 'metrics.csv')}"\n`;
    const command = `python analyse.py --plots ${path.join(dir, 'elsewhere', 'plots')}`;
    const { pictures, more } = findOutsidePictures({ folder: copy, projectFolder: project, texts: [command, output], since: start });
    assert.deepEqual(pictures.map((p) => path.relative(dir, p.path)), [
      'elsewhere/plots/deep/sub/fig.svg', 'elsewhere/data/beside.jpg', 'elsewhere/data/named.png', 'project/runs/r1/loss.png',
    ], 'newest first, full paths');
    assert.equal(more, 0);
    assert.ok(pictures.every((p) => p.kind === 'image' && p.size > 0 && p.mtime >= start));

    // At most `limit`, saying how many more.
    const few = findOutsidePictures({ folder: copy, projectFolder: project, texts: [command, output], since: start, limit: 2 });
    assert.equal(few.pictures.length, 2);
    assert.equal(few.more, 2);

    // A command that ran in the project folder itself: its pictures are its own, so nothing is "outside".
    const inProject = findOutsidePictures({ folder: project, projectFolder: project, texts: [`ls ${path.join(project, 'runs')}`], since: start });
    assert.deepEqual(inProject.pictures, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('very general folders are never looked through, only pictures named in them', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    const home = path.join(dir, 'home');
    put(home, 'unrelated.png', 'png', start + 1000);
    const named = put(home, 'named.png', 'png', start + 1000);
    put(home, 'log.txt', 'x', start + 1000);
    const { pictures } = findOutsidePictures({ folder: path.join(dir, 'copy'), texts: [`wrote ${path.join(home, 'log.txt')} and ~/named.png`], since: start, home });
    assert.deepEqual(pictures.map((p) => p.path), [named], 'the home folder itself is too general to look through');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a finished job keeps the pictures it saved outside its folder, for its card and Console tab, and Claude hears of them', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const project = path.join(dir, 'project');
    const copy = path.join(dir, 'copy');
    fs.mkdirSync(path.join(project, 'runs'), { recursive: true });
    fs.mkdirSync(copy, { recursive: true });
    const out = path.join(project, 'runs', 'fig.png');
    const jobs = new ChatJobs(path.join(dir, 'data'), { pty: false, projectFolder: project });
    const j = jobs.start({ command: `printf png > ${out} && printf own > own.png && echo "Saved ${out}"`, folder: copy });
    const ended = await new Promise((resolve) => jobs.on('ended', (v) => v.id === j.id && resolve(v)));
    assert.equal(ended.status, 'done');
    assert.deepEqual(ended.pictures.map((p) => p.path), ['own.png'], 'its own picture stays with its own files');
    assert.deepEqual(ended.outsidePictures.map((p) => p.path), [out]);
    assert.equal(ended.outsideMore, 0);
    assert.equal(outsideFile(jobs.items.get(j.id), 0), out);
    // Kept across a restart.
    const again = new ChatJobs(path.join(dir, 'data'), { pty: false });
    assert.deepEqual(again.get(j.id).outsidePictures.map((p) => p.path), [out]);

    const report = runReport([{ command: 'python analyse.py', status: 'done', exitCode: 0, output: 'ok', outsidePictures: ended.outsidePictures }]);
    assert.match(report, /saved this picture outside the folder it ran in/);
    assert.ok(report.includes(out));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only pictures on a job\'s own list are served, and only while they are still pictures', { skip: !posix && 'needs symbolic links' }, () => {
  const dir = tmp();
  try {
    const pic = put(dir, 'fig.png', 'png');
    const job = { outsidePictures: [{ path: pic, kind: 'image', mtime: 1, size: 3 }, { path: path.join(dir, 'secret.env'), kind: 'image' }] };
    put(dir, 'secret.env', 'TOKEN=1');
    assert.equal(outsideFile(job, 0), pic);
    assert.equal(outsideFile(job, '0'), pic);
    for (const n of [1, 2, -1, 'x', '0.5', null]) assert.equal(outsideFile(job, n), null, String(n));
    assert.equal(outsideFile(null, 0), null);
    // Swapped for a link to something else since: refused.
    fs.rmSync(pic);
    fs.symlinkSync(path.join(dir, 'secret.env'), pic);
    assert.equal(outsideFile(job, 0), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the card\'s words and links for pictures saved outside the copy', () => {
  assert.equal(hasMadeFiles({ pictures: [], otherFiles: [], outsidePictures: [{ path: '/d/a.png' }] }), true);
  assert.equal(folderOf('/data/runs/fig.png'), '/data/runs');
  assert.equal(folderOf('/fig.png'), '/');
  assert.equal(outsideHeading([{ path: '/data/runs/a.png' }]), "1 picture saved outside this branch's copy, in /data/runs:");
  assert.equal(outsideHeading([{ path: '/data/runs/a.png' }, { path: '/data/runs/b.png' }], 3), "5 pictures saved outside this branch's copy, in /data/runs:");
  assert.equal(outsideHeading([{ path: '/a/x.png' }, { path: '/b/y.png' }]), "2 pictures saved outside this branch's copy (in 2 folders):");
  assert.equal(outsideHeading([]), '');
  assert.equal(outsidePicturePath('j 1', 2, { mtime: 9 }), '/api/chat-jobs/j%201/outside/2?v=9');
});

test('through the app\'s routes: a picture on the job\'s list is served; anything else is refused', { skip: !posix && 'needs a POSIX shell', timeout: 60000 }, async () => {
  const dir = tmp();
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;

    const pic = put(repoDir, 'runs/fig.png', 'png');
    put(repoDir, 'secret.env', 'TOKEN=1');
    const id = 'job-outside';
    project.chats.jobs.items.set(id, { id, folder: path.join(dir, 'copy'), status: 'done', command: 'python a.py', pictures: [], otherFiles: [], outsidePictures: [{ path: pic, kind: 'image', mtime: 1, size: 3 }] });

    const res = await fetch(url(`/chat-jobs/${id}/outside/0`));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'png');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    for (const u of [`/chat-jobs/${id}/outside/1`, `/chat-jobs/${id}/outside/..%2Fsecret.env`, '/chat-jobs/nobody/outside/0']) {
      assert.equal((await fetch(url(u))).status, 404, u);
    }
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
