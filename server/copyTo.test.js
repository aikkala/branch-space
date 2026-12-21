// Run with: npm test
// "Copy to…" on a command's "Other files" list (POST /chat-jobs/:id/copy-to and GET /folders in server/project.js, see
// server/copyTo.js): copies one of the job's own made files or folders to a folder on the computer Branch Space runs
// on. Only what the job made, nothing outside its folder, never a folder into itself, and nothing already there is
// overwritten unless the request says replace. Temporary folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { previewKind } from './consoles.js';
import { copyMade, copyPlan, copySource, expandHome, lastCopyFolder, listSubfolders, rememberCopyFolder, tildePath } from './copyTo.js';
import { git } from './git.js';
import { openProject } from './project.js';

const posix = process.platform !== 'win32';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-copy-to-')));
}

function put(dir, rel, content = 'x') {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

const job = (folder, paths) => ({ id: 'j', folder, otherFiles: paths.map((p) => ({ path: p, preview: previewKind(p), mtime: 1, size: 1 })) });

test('~ is the home folder, and paths in it are written with ~', () => {
  assert.equal(expandHome('~', '/home/me'), '/home/me');
  assert.equal(expandHome('~/results/', '/home/me'), '/home/me/results/');
  assert.equal(expandHome('  /data/x ', '/home/me'), '/data/x');
  assert.equal(expandHome('~other/x', '/home/me'), '~other/x', 'another user\'s ~ is left alone');
  assert.equal(tildePath('/home/me/results', '/home/me'), '~/results');
  assert.equal(tildePath('/home/me', '/home/me'), '~');
  assert.equal(tildePath('/home/meow/x', '/home/me'), '/home/meow/x');
});

test('the subfolders of a folder, for the destination field (links to folders too, never files)', { skip: !posix && 'needs symbolic links' }, async () => {
  const dir = tmp();
  try {
    put(dir, 'home/results/a.txt');
    put(dir, 'home/Runs 2/b.txt');
    put(dir, 'home/notes.txt');
    fs.mkdirSync(path.join(dir, 'home/.cache'));
    fs.symlinkSync(path.join(dir, 'home/results'), path.join(dir, 'home/linked'));
    fs.symlinkSync(path.join(dir, 'nowhere'), path.join(dir, 'home/broken'));
    const home = path.join(dir, 'home');
    const r = await listSubfolders('~', { home });
    assert.deepEqual(r, { path: home, folders: ['.cache', 'linked', 'results', 'Runs 2'], exists: true });
    assert.deepEqual(await listSubfolders(path.join(dir, 'missing'), { home }), { path: path.join(dir, 'missing'), folders: [], exists: false });
    await assert.rejects(listSubfolders('results', { home }), /full path/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('copies a file, or a folder with everything in it, under its own name; never over something without replace', async () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    put(folder, 'results/run1/metrics.json', '{"loss":1}');
    put(folder, 'results/run1/deep/er/model.pt', 'weights');
    put(folder, 'summary.csv', 'a,b\n1,2\n');
    const c = job(folder, ['results/run1/metrics.json', 'results/run1/deep/er/model.pt', 'summary.csv']);
    const out = path.join(dir, 'out');

    // A folder, recursively, into a folder that isn't there yet (it is made).
    const run1 = copySource(c, { folder: 'results/run1' });
    assert.deepEqual(await copyPlan(run1, out), { target: path.join(out, 'run1'), exists: false, newFolder: true });
    assert.deepEqual(await copyMade(run1, out), { path: path.join(out, 'run1'), replaced: false });
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), '{"loss":1}');
    assert.equal(fs.readFileSync(path.join(out, 'run1/deep/er/model.pt'), 'utf8'), 'weights');

    // Again: refused, and what is there is left alone.
    fs.writeFileSync(path.join(out, 'run1/metrics.json'), 'mine');
    assert.equal((await copyPlan(run1, out)).exists, true);
    await assert.rejects(copyMade(run1, out), (err) => err.status === 409 && err.exists && err.path === path.join(out, 'run1'));
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), 'mine');

    // With replace: what was there goes, the copy takes its place (no leftovers beside it).
    put(out, 'run1/stale.txt');
    assert.deepEqual(await copyMade(run1, out, { replace: true }), { path: path.join(out, 'run1'), replaced: true });
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), '{"loss":1}');
    assert.equal(fs.existsSync(path.join(out, 'run1/stale.txt')), false);
    assert.deepEqual(fs.readdirSync(out), ['run1']);

    // A file, with ~ for the home folder.
    const csv = copySource(c, { file: 'summary.csv' });
    assert.deepEqual(await copyMade(csv, '~/out', { home: dir }), { path: path.join(out, 'summary.csv'), replaced: false });
    await assert.rejects(copyMade(csv, '~/out', { home: dir }), /is there already/);
    fs.writeFileSync(path.join(folder, 'summary.csv'), 'new');
    await copyMade(csv, out, { replace: true });
    assert.equal(fs.readFileSync(path.join(out, 'summary.csv'), 'utf8'), 'new');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refused: anything not made by the job or outside its folder, a folder into itself, and not a full path', { skip: !posix && 'needs symbolic links' }, async () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    put(folder, 'results/run1/metrics.json');
    put(folder, 'summary.csv');
    put(folder, 'private/keys.txt');
    put(dir, 'outside/secret.txt');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'));
    const c = job(folder, ['results/run1/metrics.json', 'summary.csv', 'linked/secret.txt', '../outside/secret.txt']);
    for (const bad of [
      { file: 'private/keys.txt' }, { file: '../outside/secret.txt' }, { file: 'linked/secret.txt' }, { file: path.join(folder, 'summary.csv') },
      { folder: 'private' }, { folder: '..' }, { folder: '' }, { folder: '.' }, { folder: 'linked' }, { folder: '../outside' }, { folder: dir },
      { folder: 'results/../..' }, {},
    ]) {
      assert.throws(() => copySource(c, bad), /isn't there any more/, JSON.stringify(bad));
    }
    const results = copySource(c, { folder: 'results' });
    await assert.rejects(copyMade(results, path.join(folder, 'results')), /can't be copied into itself/);
    await assert.rejects(copyMade(results, path.join(folder, 'results/run1/new')), /can't be copied into itself/);
    // …also through a link to the folder itself.
    fs.symlinkSync(path.join(folder, 'results'), path.join(dir, 'to-results'));
    await assert.rejects(copyMade(results, path.join(dir, 'to-results/run1')), /can't be copied into itself/);
    // Onto itself, or replacing a folder it is in, would lose it.
    await assert.rejects(copyMade(results, folder, { replace: true }), /where it is already/);
    const run1 = copySource(c, { folder: 'results/run1' });
    fs.mkdirSync(path.join(dir, 'up/run1'), { recursive: true });
    fs.symlinkSync(path.join(folder, 'results'), path.join(dir, 'up2'));
    await assert.rejects(copyMade(copySource(c, { file: 'summary.csv' }), folder, { replace: true }), /where it is already/);
    await assert.rejects(copyMade(run1, path.join(dir, 'up2'), { replace: true }), /where it is already/);
    for (const to of ['results', 'relative/path', '', '   ', 'a\0b']) await assert.rejects(copyMade(run1, to), /full path|Say which folder/, JSON.stringify(to));
    put(dir, 'a-file');
    await assert.rejects(copyMade(run1, path.join(dir, 'a-file')), /is a file, not a folder/);
    assert.equal(fs.existsSync(path.join(folder, 'results/run1/metrics.json')), true, 'the source is untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the project remembers the last folder copied to', () => {
  const dir = tmp();
  try {
    assert.equal(lastCopyFolder(dir), null);
    rememberCopyFolder(dir, '~/results');
    assert.equal(lastCopyFolder(dir), '~/results');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('through the app\'s routes: copies only the job\'s own made files and folders, only from this computer', { skip: !posix && 'needs symbolic links', timeout: 60000 }, async () => {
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
    const port = server.address().port;
    const post = (id, body, headers = {}) => fetch(`http://127.0.0.1:${port}/api/chat-jobs/${id}/copy-to`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });

    const folder = path.join(dir, 'work');
    put(folder, 'results/run1/metrics.json', '{}');
    put(folder, 'results/run1/plots/loss.svg', '<svg/>');
    put(folder, 'summary.csv', 'a\n');
    put(folder, 'private/keys.txt', 'secret');
    put(dir, 'outside/metrics.json', '{}');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'));
    project.chats.jobs.items.set('job-1', { ...job(folder, ['results/run1/metrics.json', 'results/run1/plots/loss.svg', 'summary.csv', 'linked/metrics.json', '../outside/metrics.json']), id: 'job-1', status: 'done' });
    const out = path.join(dir, 'out');

    // A check says where it would go, copying nothing.
    let res = await post('job-1', { folder: 'results/run1', to: out, check: true });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { target: path.join(out, 'run1'), exists: false, newFolder: true, folder: true });
    assert.equal(fs.existsSync(out), false);

    // The folder, recursively.
    res = await post('job-1', { folder: 'results/run1', to: out });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { path: path.join(out, 'run1'), replaced: false });
    assert.equal(fs.readFileSync(path.join(out, 'run1/plots/loss.svg'), 'utf8'), '<svg/>');
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), '{}');

    // Already there: refused without replace, and it says so; replaced when asked.
    fs.writeFileSync(path.join(out, 'run1/metrics.json'), 'mine');
    res = await post('job-1', { folder: 'results/run1', to: out, check: true });
    assert.equal((await res.json()).exists, true);
    res = await post('job-1', { folder: 'results/run1', to: out });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: `${path.join(out, 'run1')} is there already.`, exists: true, path: path.join(out, 'run1') });
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), 'mine');
    res = await post('job-1', { folder: 'results/run1', to: out, replace: 'yes' });
    assert.equal(res.status, 409, 'only replace: true replaces');
    res = await post('job-1', { folder: 'results/run1', to: out, replace: true });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { path: path.join(out, 'run1'), replaced: true });
    assert.equal(fs.readFileSync(path.join(out, 'run1/metrics.json'), 'utf8'), '{}');

    // A file; the folder is remembered for the project and the folder list offers it.
    res = await post('job-1', { file: 'summary.csv', to: `${out}/files ` });
    assert.equal(res.status, 200);
    assert.equal(fs.readFileSync(path.join(out, 'files/summary.csv'), 'utf8'), 'a\n');
    res = await fetch(`http://127.0.0.1:${port}/api/folders?path=${encodeURIComponent(out)}`);
    assert.deepEqual(await res.json(), { path: out, folders: ['files', 'run1'], exists: true, home: os.homedir(), last: `${out}/files` });

    // Refused, and nothing copied: not made by the job, outside its folder (also through a link), into itself, not a
    // full path, another job.
    const before = fs.readdirSync(out).sort();
    for (const [id, body, status] of [
      ['job-1', { file: 'private/keys.txt', to: out }, 404], ['job-1', { file: '../outside/metrics.json', to: out }, 404],
      ['job-1', { file: 'linked/metrics.json', to: out }, 404], ['job-1', { folder: 'private', to: out }, 404],
      ['job-1', { folder: '..', to: out }, 404], ['job-1', { folder: '../outside', to: out }, 404], ['job-1', { folder: 'linked', to: out }, 404],
      ['job-1', { folder: dir, to: out }, 404], ['job-1', { folder: 'results/../../outside', to: out }, 404],
      ['job-1', { folder: 'results', to: path.join(folder, 'results/run1') }, 400], ['job-1', { folder: 'results/run1', to: 'out' }, 400],
      ['job-1', { folder: 'results/run1' }, 400], ['job-1', { to: out }, 404], ['nobody', { folder: 'results/run1', to: out }, 404],
    ]) {
      res = await post(id, body);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.ok((await res.json()).error, JSON.stringify(body));
    }
    assert.deepEqual(fs.readdirSync(out).sort(), before);
    assert.equal(fs.existsSync(path.join(folder, 'results/run1/results')), false);

    // From another device (through a proxy or tunnel on this computer): refused before anything is looked at.
    res = await post('job-1', { folder: 'results/run1', to: path.join(dir, 'phone') }, { 'X-Forwarded-For': '100.64.0.2' });
    assert.equal(res.status, 403);
    assert.equal(fs.existsSync(path.join(dir, 'phone')), false);
    res = await fetch(`http://127.0.0.1:${port}/api/folders?path=/`, { headers: { 'X-Forwarded-For': '100.64.0.2' } });
    assert.equal(res.status, 403);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
