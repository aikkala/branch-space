// Run with: npm test
// "Other files": besides the pictures and web pages a command made, every other file it made or changed in its folder
// (a CSV, a PDF, a log, a saved model…) is listed under its output on its chat card and Console tab, newest first, at
// most MAX_OTHER_FILES then "and N more" (findMadeFiles in server/consoles.js). Only those files are served
// (consoleFile), and simple kinds get a quick look (previewFile): the start of a table or text file, and never one too
// big to preview. Also the page's words for them (web/src/otherFiles.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { consoleFile, findMadeFiles, findOutsidePictures, findPictures, isOtherFile, MAX_OTHER_FILES, MAX_PREVIEW_BYTES, previewFile, previewKind } from './consoles.js';
import express from 'express';
import { ChatJobs } from './chatJobs.js';
import { git } from './git.js';
import { openProject } from './project.js';
import { fileAction, fileHint, hasMadeFiles, moreText, otherFilePath, previewPath, previewProblem, stoppedNote } from '../web/src/otherFiles.js';
import { changeSkipFolders, DEFAULT_SKIP_DIRS, readSkipFolders, saveSkipFolders, SKIP_FOLDERS_FILE, skipFolderRows, skipRule } from './skipFolders.js';

const posix = process.platform !== 'win32';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-other-files-')));
}

/** Write `rel` in `dir` (folders made as needed), changed at time `at` (ms). */
function put(dir, rel, content = 'x', at = Date.now()) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  fs.utimesSync(full, at / 1000, at / 1000);
  return full;
}

test('the other files a run made are listed newest first with their sizes, apart from its pictures and pages', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    // From before the run: never listed.
    put(dir, 'old.csv', 'a,b\n', start - 10_000);
    put(dir, 'old.png', 'png', start - 10_000);
    // Made during it.
    put(dir, 'plot.png', 'png', start + 1000);
    put(dir, 'report.html', '<p>hi</p>', start + 2000);
    put(dir, 'results.csv', 'a,b\n1,2\n', start + 3000);
    put(dir, 'out/report.pdf', '%PDF-1.4', start + 5000);
    put(dir, 'model.pt', Buffer.alloc(300), start + 4000);
    // Tools', packages' and caches' folders are never looked in.
    put(dir, 'node_modules/pkg/index.js', 'x', start + 6000);
    put(dir, '.git/index', 'x', start + 6000);
    put(dir, '.venv/lib/site.py', 'x', start + 6000);
    put(dir, '__pycache__/a.pyc', 'x', start + 6000);
    put(dir, '.cache/thing.json', '{}', start + 6000);
    if (posix) fs.symlinkSync(path.join(dir, 'results.csv'), path.join(dir, 'link.csv'));

    const made = findMadeFiles(dir, start);
    assert.deepEqual(made.pictures.map((p) => p.path), ['report.html', 'plot.png']);
    assert.deepEqual(made.others.map((p) => p.path), ['out/report.pdf', 'model.pt', 'results.csv'], 'newest first; pictures, pages, old files, tool folders and links left out');
    assert.equal(made.othersMore, 0);
    const byPath = Object.fromEntries(made.others.map((p) => [p.path, p]));
    assert.equal(byPath['model.pt'].size, 300);
    assert.equal(byPath['model.pt'].preview, null, 'a saved model is only downloaded');
    assert.equal(byPath['out/report.pdf'].preview, 'pdf');
    assert.equal(byPath['results.csv'].preview, 'table');
    assert.equal(byPath['results.csv'].tooBig, undefined);
    // The pictures are just as before.
    assert.deepEqual(findPictures(dir, start), made.pictures);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a run that writes hundreds of files lists the newest few and says how many more there were', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 1_000_000;
    for (let i = 0; i < 230; i++) put(dir, `checkpoints/step-${String(i).padStart(3, '0')}.ckpt`, 'w', start + 1000 + i * 1000);
    const made = findMadeFiles(dir, start);
    assert.equal(made.others.length, MAX_OTHER_FILES);
    assert.equal(made.othersMore, 230 - MAX_OTHER_FILES);
    assert.equal(made.others[0].path, 'checkpoints/step-229.ckpt', 'the newest first');
    assert.equal(made.others.at(-1).path, `checkpoints/step-${230 - MAX_OTHER_FILES}.ckpt`);
    assert.equal(findMadeFiles(dir, start, { otherLimit: 5 }).othersMore, 225);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('which files can be previewed, and a big one is marked too big to preview', () => {
  assert.equal(previewKind('a/report.PDF'), 'pdf');
  for (const n of ['x.csv', 'x.tsv']) assert.equal(previewKind(n), 'table');
  for (const n of ['x.txt', 'x.log', 'x.json', 'x.md', 'x.yaml', 'x.yml']) assert.equal(previewKind(n), 'text');
  for (const n of ['x.pt', 'x.zip', 'x.parquet', 'Makefile']) assert.equal(previewKind(n), null);
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    const big = put(dir, 'huge.log', '', start + 1000);
    fs.truncateSync(big, MAX_PREVIEW_BYTES + 1);
    fs.utimesSync(big, (start + 1000) / 1000, (start + 1000) / 1000);
    const [f] = findMadeFiles(dir, start).others;
    assert.equal(f.tooBig, true);
    assert.equal(fileAction(f), 'tab');
    assert.equal(fileAction(f, true), 'app');
    const p = previewFile(big);
    assert.equal(p.tooBig, true);
    assert.equal(p.limit, MAX_PREVIEW_BYTES);
    assert.equal(p.text, undefined, 'nothing of it is read');
    assert.match(previewProblem(p), /too big to preview here \(25\.0 MB; previews are for files up to 25\.0 MB\)\. Download it/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('previews show the start of tables and text, say when there is more, and refuse files that are not text', () => {
  const dir = tmp();
  try {
    const csv = put(dir, 'r.csv', `﻿name,score,note\n"Smith, J",3,"said ""hi"""\nLee,4,\n`);
    assert.deepEqual(previewFile(csv), { kind: 'table', size: fs.statSync(csv).size, rows: [['name', 'score', 'note'], ['Smith, J', '3', 'said "hi"'], ['Lee', '4', '']], cut: false });
    const tsv = put(dir, 'r.tsv', 'a\tb\n1\t2\n');
    assert.deepEqual(previewFile(tsv).rows, [['a', 'b'], ['1', '2']]);
    const many = put(dir, 'many.csv', Array.from({ length: 500 }, (_, i) => `${i},x`).join('\n'));
    const m = previewFile(many);
    assert.equal(m.rows.length, 51, 'a heading row and 50 more');
    assert.equal(m.cut, true);
    const log = put(dir, 'run.log', Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n'));
    const l = previewFile(log);
    assert.equal(l.text.split('\n').length, 200);
    assert.equal(l.cut, true);
    const long = put(dir, 'long.txt', 'word '.repeat(40_000));
    const lt = previewFile(long);
    assert.ok(lt.text.length > 0 && lt.text.length <= 64 * 1024, 'only the start of a long one-line file');
    assert.equal(lt.cut, true);
    const json = put(dir, 'a.json', '{"ok":true}\n');
    assert.deepEqual(previewFile(json), { kind: 'text', size: 12, text: '{"ok":true}', cut: false });
    const bin = put(dir, 'weird.txt', Buffer.from([0x50, 0, 1, 2]));
    assert.equal(previewFile(bin).binary, true);
    assert.match(previewProblem(previewFile(bin)), /isn't plain text/);
    const empty = put(dir, 'empty.txt', '');
    assert.equal(previewProblem(previewFile(empty)), 'This file is empty.');
    // A PDF opens in the browser; other kinds have no quick look here.
    assert.deepEqual(previewFile(put(dir, 'a.pdf', '%PDF')), { kind: 'pdf', size: 4 });
    assert.match(previewProblem(previewFile(put(dir, 'm.pt', 'w'))), /no preview for this kind/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only files on the job\'s list and inside its folder are served', { skip: !posix && 'needs symbolic links' }, () => {
  const dir = tmp();
  const outside = tmp();
  try {
    const folder = path.join(dir, 'work');
    put(folder, 'results.csv', 'a\n');
    put(folder, 'out/report.pdf', '%PDF');
    put(folder, 'secret.env', 'TOKEN=1');
    put(outside, 'other.csv', 'x');
    fs.symlinkSync(path.join(outside, 'other.csv'), path.join(folder, 'escape.csv'));
    put(dir, 'next-door.csv', 'x');
    const job = {
      folder,
      pictures: [{ path: 'plot.png', kind: 'image' }],
      otherFiles: [{ path: 'results.csv' }, { path: 'out/report.pdf' }, { path: 'escape.csv' }, { path: '../next-door.csv' }],
    };
    assert.equal(consoleFile(job, 'results.csv'), path.join(folder, 'results.csv'));
    assert.equal(consoleFile(job, 'out/report.pdf'), path.join(folder, 'out/report.pdf'));
    assert.equal(consoleFile(job, './out/../results.csv'), path.join(folder, 'results.csv'), 'the same file however it is written');
    assert.equal(consoleFile(job, 'secret.env'), null, 'not on its list');
    assert.equal(consoleFile(job, 'escape.csv'), null, 'on the list, but a link to outside the folder');
    assert.equal(consoleFile(job, '../next-door.csv'), null, 'outside the folder');
    assert.equal(consoleFile(job, path.join(outside, 'other.csv')), null, 'a full path elsewhere');
    assert.equal(consoleFile(job, 'results.csv\0.png'), null);
    assert.equal(consoleFile({ ...job, otherFiles: undefined }, 'results.csv'), null, 'a job from before keeps serving only its pictures');
    assert.equal(consoleFile({ ...job, folder: null }, 'results.csv'), null);
    // Which list a file is on (the route serves the other files as downloads, opened PDFs or plain text).
    assert.equal(isOtherFile(job, 'results.csv'), true);
    assert.equal(isOtherFile(job, 'plot.png'), false);
    assert.equal(isOtherFile(job, 'secret.env'), false);
    assert.equal(isOtherFile(job, '../next-door.csv'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('a finished job keeps the other files it made, for its card and Console tab', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    put(folder, 'before.csv', 'old', Date.now() - 60_000);
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const j = jobs.start({ command: 'mkdir -p out && echo "a,b" > out/results.csv && echo done > run.log && printf png > plot.png', folder });
    const ended = await new Promise((resolve) => {
      const look = (v) => v.id === j.id && resolve(v);
      jobs.on('ended', look);
    });
    assert.equal(ended.status, 'done');
    assert.deepEqual(ended.pictures.map((p) => p.path), ['plot.png']);
    assert.deepEqual(ended.otherFiles.map((p) => p.path).sort(), ['out/results.csv', 'run.log']);
    assert.equal(ended.otherFilesMore, 0);
    assert.equal(consoleFile(jobs.items.get(j.id), 'out/results.csv'), path.join(folder, 'out/results.csv'));
    assert.equal(consoleFile(jobs.items.get(j.id), 'before.csv'), null, 'made before the run, so not served');
    // Kept across a restart.
    const again = new ChatJobs(path.join(dir, 'data'));
    assert.deepEqual(again.get(j.id).otherFiles.map((p) => p.path).sort(), ['out/results.csv', 'run.log']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a target/ folder is skipped only when it is Cargo\'s, beside a Cargo.toml', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    put(dir, 'rust/Cargo.toml', '[package]', start - 10_000);
    put(dir, 'rust/target/debug/app', 'bin', start + 1000);
    put(dir, 'rust/src/target/note.txt', 'not cargo\'s', start + 2000); // (a Cargo.toml one level up does not count)
    put(dir, 'sim/target/positions.csv', 'x,y', start + 3000);
    put(dir, 'target/report.pdf', '%PDF', start + 4000);
    const made = findMadeFiles(dir, start);
    assert.deepEqual(made.others.map((f) => f.path), ['target/report.pdf', 'sim/target/positions.csv', 'rust/src/target/note.txt'], 'only the target/ beside a Cargo.toml is skipped');
    // A target the person added themselves is skipped always.
    const always = skipRule(changeSkipFolders(changeSkipFolders({}, { remove: 'target' }), { add: 'target' }));
    assert.deepEqual(findMadeFiles(dir, start, { skip: always }).others, [], 'every target/ skipped');
    // Taken off the list: even Cargo's is looked in.
    const never = skipRule(changeSkipFolders({}, { remove: 'target' }));
    assert.equal(findMadeFiles(dir, start, { skip: never }).others.length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project\'s list of folders not looked in is followed: an added name is skipped, a removed default is looked in', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    put(dir, 'results.csv', 'a', start + 1000);
    put(dir, 'data_cache/chunk.bin', 'x', start + 2000);
    put(dir, '.cache/plot.png', 'png', start + 3000);
    put(dir, 'node_modules/pkg/index.js', 'x', start + 4000);
    put(dir, '.git/index', 'x', start + 4000);
    // The defaults.
    let made = findMadeFiles(dir, start);
    assert.deepEqual(made.others.map((f) => f.path), ['data_cache/chunk.bin', 'results.csv']);
    assert.deepEqual(made.pictures, []);
    // data_cache added, .cache taken off.
    const setting = changeSkipFolders(changeSkipFolders({}, { add: 'data_cache/' }), { remove: '.cache' });
    assert.deepEqual(setting, { removed: ['.cache'], added: ['data_cache'] });
    made = findMadeFiles(dir, start, { skip: skipRule(setting) });
    assert.deepEqual(made.others.map((f) => f.path), ['results.csv'], 'the added name is skipped');
    assert.deepEqual(made.pictures.map((f) => f.path), ['.cache/plot.png'], 'the removed default is looked in');
    // findOutsidePictures follows it too, in the project's main folder.
    const copy = path.join(dir, 'copy');
    fs.mkdirSync(copy);
    put(dir, 'data_cache/fig.png', 'png', start + 5000);
    const outside = (skip) => findOutsidePictures({ folder: copy, projectFolder: dir, since: start, skip }).pictures.map((p) => path.relative(dir, p.path)).sort();
    assert.deepEqual(outside(undefined), ['data_cache/fig.png']);
    assert.deepEqual(outside(skipRule(setting)), ['.cache/plot.png']);

    // The rows Settings shows, and what can't be done.
    const rows = skipFolderRows(setting);
    assert.deepEqual(rows.map((r) => r.name), [...DEFAULT_SKIP_DIRS.filter((n) => n !== '.cache'), 'data_cache']);
    assert.equal(rows.find((r) => r.name === '.git').fixed, true);
    assert.equal(rows.find((r) => r.name === 'target').cargo, true);
    assert.equal(rows.at(-1).own, true);
    assert.throws(() => changeSkipFolders(setting, { remove: '.git' }), /never looked in/);
    assert.throws(() => changeSkipFolders(setting, { add: 'node_modules' }), /already on the list/);
    assert.throws(() => changeSkipFolders(setting, { add: 'data/raw' }), /just its name, not a path/);
    assert.throws(() => changeSkipFolders(setting, { add: '..' }), /not a path/);
    assert.throws(() => changeSkipFolders(setting, { remove: 'nothing-here' }), /isn't on the list/);
    // A default taken off and written again is just the default again.
    assert.deepEqual(changeSkipFolders(setting, { add: '.cache' }), { removed: [], added: ['data_cache'] });
    assert.deepEqual(changeSkipFolders(setting, { reset: true }), { removed: [], added: [] });

    // Kept with the project's other settings; back at the defaults, the file goes.
    const data = path.join(dir, 'data');
    assert.deepEqual(readSkipFolders(data), { removed: [], added: [] });
    saveSkipFolders(data, setting);
    assert.deepEqual(readSkipFolders(data), setting);
    saveSkipFolders(data, { removed: [], added: [] });
    assert.equal(fs.existsSync(path.join(data, SKIP_FOLDERS_FILE)), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a scan that stops early at its entry or depth limit says so', () => {
  const dir = tmp();
  try {
    const start = Date.now() - 60_000;
    for (let i = 0; i < 30; i++) put(dir, `many/f${i}.txt`, 'x', start + 1000);
    assert.equal(findMadeFiles(dir, start).stopped, null, 'looked through whole');
    const many = findMadeFiles(dir, start, { maxEntries: 10 });
    assert.deepEqual(many.stopped, { entries: true, depth: false, maxEntries: 10, maxDepth: 8 });
    put(dir, 'a/b/c/deep.txt', 'x', start + 1000);
    const deep = findMadeFiles(dir, start, { maxDepth: 2 });
    assert.deepEqual(deep.stopped, { entries: false, depth: true, maxEntries: 20_000, maxDepth: 2 });
    assert.equal(deep.others.some((f) => f.path === 'a/b/c/deep.txt'), false);
    assert.equal(findMadeFiles(dir, start, { maxDepth: 3 }).stopped, null, 'deep enough');
    // A skipped folder doesn't count as stopping early.
    put(dir, 'x/y/node_modules/z/w.js', 'x', start + 1000);
    assert.equal(findMadeFiles(dir, start, { maxDepth: 3 }).stopped, null);
    // The page's note, with the limits in its hover text.
    const note = stoppedNote(many.stopped);
    assert.equal(note.text, 'Stopped looking early, so this list may be incomplete');
    assert.match(note.title, /at most 10 files and folders, 8 folders deep/);
    assert.match(note.title, /more files and folders than that/);
    assert.match(stoppedNote(deep.stopped, false).text, /may have been missed/);
    assert.match(stoppedNote(deep.stopped).title, /deeper than that/);
    assert.equal(stoppedNote(null), null);
    assert.equal(hasMadeFiles({ pictures: [], otherFiles: [], madeFilesStopped: many.stopped }), true, 'shown even when nothing was found');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a finished job follows the project\'s list and keeps the stopped-early flag on its record', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    fs.mkdirSync(folder, { recursive: true });
    const data = path.join(dir, 'data');
    saveSkipFolders(data, { added: ['scratch'], removed: [] });
    const jobs = new ChatJobs(data);
    const ended = (j) => new Promise((resolve) => jobs.on('ended', (v) => v.id === j.id && resolve(v)));
    const j = jobs.start({ command: 'mkdir -p scratch .cache && echo a > scratch/tmp.csv && echo b > keep.csv && echo c > .cache/c.csv', folder });
    const v = await ended(j);
    assert.deepEqual(v.otherFiles.map((f) => f.path), ['keep.csv'], 'scratch/ (added) and .cache/ (default) skipped');
    assert.equal(v.madeFilesStopped, null);
    // Deeper than the scan goes: the flag is kept, also across a restart.
    const deep = `${Array.from({ length: 10 }, (_, i) => `d${i}`).join('/')}`;
    const k = jobs.start({ command: `mkdir -p ${deep} && echo x > ${deep}/x.txt`, folder });
    const w = await ended(k);
    assert.equal(w.madeFilesStopped?.depth, true);
    assert.equal(new ChatJobs(data).get(k.id).madeFilesStopped?.depth, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page\'s words and links for the other files', () => {
  assert.equal(hasMadeFiles({ pictures: [], otherFiles: [{ path: 'a.csv' }] }), true);
  assert.equal(hasMadeFiles({ pictures: [{ path: 'a.png' }] }), true);
  assert.equal(hasMadeFiles({ pictures: [] }), false);
  assert.equal(hasMadeFiles(null), false);
  assert.equal(fileAction({ preview: 'pdf' }), 'open');
  assert.equal(fileAction({ preview: 'table' }), 'preview');
  assert.equal(fileAction({ preview: 'text' }), 'preview');
  assert.equal(fileAction({ path: 'a.zip', preview: null }), 'none');
  assert.equal(fileAction({ path: 'a.zip', preview: null }, true), 'app');
  assert.equal(fileAction({ path: 'a.pdf', preview: 'pdf', tooBig: true }), 'tab');
  assert.match(fileHint({ path: 'a.zip', preview: 'text', tooBig: true }), /too big to preview/);
  assert.equal(moreText(37), 'and 37 more');
  assert.equal(moreText(0), null);
  assert.equal(otherFilePath('j 1', { path: 'out/my file.csv', mtime: 5 }, 'open'), '/api/chat-jobs/j%201/files/out/my%20file.csv?v=5&as=open');
  assert.equal(previewPath('j1', { path: 'a#b.txt', mtime: 7 }), '/api/chat-jobs/j1/preview/a%23b.txt?v=7');
});

test('through the app\'s routes: listed files open, download or preview; anything else is refused', { skip: !posix && 'needs symbolic links', timeout: 60000 }, async () => {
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
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;

    // A finished job (as ChatJobs.finish leaves it) that made a table, a PDF, a model and a picture.
    const folder = path.join(dir, 'work');
    put(folder, 'results.csv', 'a,b\n1,2\n');
    put(folder, 'report.pdf', '%PDF-1.4');
    put(folder, 'model.pt', 'weights');
    put(folder, 'plot.png', 'png');
    put(folder, 'secret.env', 'TOKEN=1');
    put(dir, 'outside.csv', 'x');
    fs.symlinkSync(path.join(dir, 'outside.csv'), path.join(folder, 'link.csv'));
    const id = 'job-made';
    project.chats.jobs.items.set(id, {
      id, folder, status: 'done', command: 'python train.py',
      pictures: [{ path: 'plot.png', kind: 'image', mtime: 1, size: 3 }],
      otherFiles: ['results.csv', 'report.pdf', 'model.pt', 'link.csv', '../outside.csv'].map((p) => ({ path: p, preview: previewKind(p), mtime: 1, size: 1 })),
      otherFilesMore: 0,
    });

    const csvOpen = await fetch(url(`/chat-jobs/${id}/files/results.csv?as=open`));
    assert.equal(csvOpen.status, 200);
    assert.match(csvOpen.headers.get('content-type'), /^text\/plain/, 'a table opens as plain text, never as a page');
    assert.equal(await csvOpen.text(), 'a,b\n1,2\n');
    const csvDown = await fetch(url(`/chat-jobs/${id}/files/results.csv?as=download`));
    assert.match(csvDown.headers.get('content-disposition'), /attachment; filename="results.csv"/);
    const pdf = await fetch(url(`/chat-jobs/${id}/files/report.pdf?as=open`));
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(pdf.headers.get('content-disposition'), null, 'opens in the browser');
    const model = await fetch(url(`/chat-jobs/${id}/files/model.pt?as=open`));
    assert.match(model.headers.get('content-disposition'), /attachment/, 'no preview, so a download');
    const preview = await (await fetch(url(`/chat-jobs/${id}/preview/results.csv`))).json();
    assert.deepEqual(preview.rows, [['a', 'b'], ['1', '2']]);
    // Pictures are served as before.
    const png = await fetch(url(`/chat-jobs/${id}/files/plot.png`));
    assert.equal(png.status, 200);
    assert.equal(png.headers.get('content-disposition'), null);

    // Refused: not on the list, a link out of the folder, outside the folder, a picture's preview, another job.
    for (const u of [
      `/chat-jobs/${id}/files/secret.env?as=download`, `/chat-jobs/${id}/files/link.csv?as=download`,
      `/chat-jobs/${id}/files/..%2Foutside.csv?as=download`, `/chat-jobs/${id}/preview/secret.env`,
      `/chat-jobs/${id}/preview/plot.png`, `/chat-jobs/${id}/preview/link.csv`, '/chat-jobs/nobody/files/results.csv?as=open',
    ]) {
      const res = await fetch(url(u));
      assert.equal(res.status, 404, u);
    }

    // Settings → Project → "Folders not looked in for files a run made": one step at a time, kept for the project.
    const post = (body) => fetch(url('/skip-folders'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const first = await (await fetch(url('/skip-folders'))).json();
    assert.equal(first.changed, false);
    assert.deepEqual(first.rows.map((r) => r.name), DEFAULT_SKIP_DIRS);
    const added = await (await post({ add: 'build' })).json();
    assert.equal(added.changed, true);
    assert.deepEqual(added.rows.at(-1), { name: 'build', own: true, cargo: false, fixed: false });
    assert.deepEqual(readSkipFolders(path.join(dir, 'data')).added, ['build']);
    const bad = await post({ add: 'a/b' });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /not a path/);
    assert.equal((await (await post({ reset: true })).json()).changed, false);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('files of a copy made just before the command started are not listed as made by it', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    // Checked out a moment before the job starts (as a new branch copy's own files are).
    put(folder, 'README.md', 'hi', Date.now() - 300);
    put(folder, 'sub/.git', 'gitdir: x', Date.now() - 300);
    const jobs = new ChatJobs(path.join(dir, 'data'));
    const j = jobs.start({ command: 'echo done > run.log', folder });
    const ended = await new Promise((resolve) => jobs.on('ended', (v) => v.id === j.id && resolve(v)));
    assert.deepEqual(ended.otherFiles.map((p) => p.path), ['run.log']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page groups the files by folder, with how many and their size, and shows the first few of a long list', async () => {
  const { folderTree, listRows, openAtFirst, filesWord, openFolderPath, SHOW_FIRST } = await import('../web/src/otherFiles.js');
  const f = (p, size = 10) => ({ path: p, size, mtime: 1 });
  const files = [
    f('summary.csv', 100), f('results/run10/metrics.json'), f('results/run2/metrics.json'), f('results/run2/plot-data.csv', 30),
    f('logs/train.log', 5), f('deep/a/b/model.pt', 1000), f('notes.txt', 1),
  ];
  const tree = folderTree(files);
  assert.equal(tree.count, 7);
  assert.equal(tree.size, 1156);
  assert.deepEqual(tree.files.map((x) => x.path), ['summary.csv', 'notes.txt'], 'loose files keep their order (newest first)');
  assert.deepEqual(tree.folders.map((x) => x.name), ['deep/a/b', 'logs', 'results'], 'by name; a folder holding only one folder shown as one');
  const results = tree.folders[2];
  assert.deepEqual({ count: results.count, size: results.size }, { count: 3, size: 50 });
  assert.deepEqual(results.folders.map((x) => [x.name, x.path, x.count]), [['run2', 'results/run2', 2], ['run10', 'results/run10', 1]],
    'names from the folder they are shown in, numbers in order');
  // Two files with the same name in different folders are told apart by where they are.
  const rows = (opts) => listRows(tree, opts).map((r) => `${'  '.repeat(r.depth)}${r.kind === 'folder' ? `${r.folder.name}/${r.open ? ' (open)' : ''}` : r.kind === 'file' ? r.file.path : `Show all ${r.count}`}`);
  assert.deepEqual(rows(), ['deep/a/b/', 'logs/', 'results/', 'summary.csv', 'notes.txt'], 'closed folders first, then the loose files');
  assert.deepEqual(rows({ open: new Set(['results', 'results/run2']) }), [
    'deep/a/b/', 'logs/', 'results/ (open)', '  run2/ (open)', '    results/run2/metrics.json', '    results/run2/plot-data.csv', '  run10/', 'summary.csv', 'notes.txt',
  ]);

  // A long folder (and long loose files) shows the first few, then "Show all N"; one more than that isn't cut.
  const many = folderTree([...Array.from({ length: 12 }, (_, i) => f(`out/step-${i}.ckpt`)), ...Array.from({ length: SHOW_FIRST + 1 }, (_, i) => f(`file-${i}.txt`))]);
  const cut = listRows(many, { open: new Set(['out']) });
  assert.equal(cut.filter((r) => r.kind === 'file' && r.file.path.startsWith('out/')).length, SHOW_FIRST);
  assert.deepEqual(cut.filter((r) => r.kind === 'all').map((r) => [r.folder, r.count]), [['out', 12]]);
  assert.equal(cut.filter((r) => r.kind === 'file' && !r.file.path.includes('/')).length, SHOW_FIRST + 1, 'one more than the first few is shown whole');
  const whole = listRows(many, { open: new Set(['out']), all: new Set(['out']) });
  assert.equal(whole.filter((r) => r.kind === 'file').length, 12 + SHOW_FIRST + 1);
  assert.equal(whole.some((r) => r.kind === 'all'), false);
  const loose = folderTree(Array.from({ length: 9 }, (_, i) => f(`r-${i}.csv`)));
  assert.deepEqual(listRows(loose).map((r) => r.kind), ['file', 'file', 'file', 'file', 'file', 'all']);
  assert.deepEqual(listRows(loose, { all: new Set(['']) }).length, 9);

  // Everything in one folder: that folder is open at first; otherwise nothing is.
  assert.deepEqual([...openAtFirst(folderTree([f('out/a.csv'), f('out/b.csv')]))], ['out']);
  assert.deepEqual([...openAtFirst(tree)], []);
  assert.deepEqual(listRows(folderTree([])), []);
  assert.equal(filesWord(1), '1 file');
  assert.equal(filesWord(3), '3 files');
  assert.equal(openFolderPath('j 1'), '/api/chat-jobs/j%201/open-folder');
});

test('the "unsaved changes" window shows new files as the same tree: folders counted from summaries, small lists open, large ones collapsed', async () => {
  const { folderTree, listRows, openSmall, openAtFirst } = await import('../web/src/otherFiles.js');
  const f = (p, size = 10) => ({ path: p, size });
  // A few files: every folder starts open.
  const small = folderTree([f('out/run1/a.json'), f('out/run1/b.json'), f('out/run2/c.json'), f('top.txt')]);
  assert.deepEqual([...openSmall(small)].sort(), ['out', 'out/run1', 'out/run2']);
  // A long list starts collapsed, as the other tree does.
  const big = folderTree(Array.from({ length: 31 }, (_, i) => f(`out/run${i % 2}/f${i}.json`)));
  assert.deepEqual([...openSmall(big)], [...openAtFirst(big)]);
  assert.deepEqual([...openSmall(folderTree([]))], []);

  // Folders only counted (too many files to list): counts and sizes add up, nothing is listed one by one.
  const counted = folderTree([], [
    { path: '', count: 2, size: 5 }, { path: 'data/raw', count: 40000, size: 4000000 }, { path: 'data/raw/old', count: 10, size: 100 }, { path: 'logs', count: 3, size: 30 },
  ]);
  assert.equal(counted.count, 40015);
  assert.equal(counted.size, 4000135);
  assert.deepEqual(counted.folders.map((x) => [x.name, x.count, x.size]), [['data/raw', 40010, 4000100], ['logs', 3, 30]],
    '"data" holds only one folder, so it shows as data/raw; data/raw has files of its own counted, so it stays a folder with old inside');
  const rows = listRows(counted, { open: new Set(['data/raw', 'logs']) }).map((r) => `${r.depth}:${r.kind === 'folder' ? r.folder.name : r.kind === 'rest' ? `rest ${r.count}` : r.kind}`);
  assert.deepEqual(rows, ['0:data/raw', '1:old', '1:rest 40000', '0:logs', '1:rest 3', '0:rest 2']);
});

test('the files section says where it looked, and labels kinds only when there is more than one', async () => {
  const { madeWhere, madeLabels, MADE_HEADING } = await import('../web/src/otherFiles.js');
  assert.equal(MADE_HEADING, 'Files made or changed by this run');
  assert.deepEqual(madeWhere({ branch: 'feature/x', folder: '/w/x' }, true), { text: 'in the copy of feature/x', title: 'The files were looked for in the copy of feature/x: /w/x' });
  assert.equal(madeWhere({ branch: 'feature/x', folder: '/w/x' }, false).title, 'The files were looked for in the copy of feature/x');
  assert.equal(madeWhere({ project: true, folder: '/p' }, true).text, 'in the project folder');
  assert.equal(madeWhere(null), null);
  const l = (o) => Object.values(madeLabels(o)).filter(Boolean);
  assert.deepEqual(l({ others: [1] }), []);
  assert.deepEqual(l({ pictures: [1] }), []);
  assert.deepEqual(madeLabels({ pictures: [1], others: [1] }), { pictures: 'Pictures', pages: null, others: 'Other files' });
  assert.deepEqual(madeLabels({ pages: [1], outside: [1] }), { pictures: null, pages: 'Pages', others: null });
  // With pictures saved elsewhere too, the labels of the files in the copy say where they are, so the heading's "in the copy of
  // …" is not read as covering "Pictures saved elsewhere" as well; without any saved elsewhere nothing changes.
  const where = 'in the copy of feature/x';
  assert.deepEqual(madeLabels({ pictures: [1], others: [1], outside: [1], where }), { pictures: `Pictures ${where}`, pages: null, others: `Other files ${where}` });
  assert.deepEqual(madeLabels({ pictures: [1], others: [1], where }), { pictures: 'Pictures', pages: null, others: 'Other files' });
  assert.deepEqual(madeLabels({ outside: [1], where }), { pictures: null, pages: null, others: null }, 'only pictures elsewhere: nothing in the copy to label');
  // The card: "in the copy of …" stays beside the heading only when nothing was saved elsewhere.
  const chatRun = fs.readFileSync(new URL('../web/src/ChatRun.jsx', import.meta.url), 'utf8');
  assert.match(chatRun, /\{where && !elsewhere && <span className="msg-made-where" title=\{where\.title\}>\{where\.text\}<\/span>\}/);
  assert.match(chatRun, /madeLabels\(\{ pictures: images, pages, others, outside, where: where\?\.text \?\? null \}\)/);
});

test('a job keeps where its files were looked for: the project folder or the branch copy', async () => {
  const { madeInOf } = await import('./chatJobs.js');
  assert.deepEqual(madeInOf({ folder: '/p', branch: 'main' }, '/p'), { project: true, folder: '/p' });
  assert.deepEqual(madeInOf({ folder: '/w/x', branch: 'feature/x' }, '/p'), { branch: 'feature/x', folder: '/w/x' });
  assert.equal(madeInOf({ folder: null, branch: 'x' }, '/p'), null);
});
