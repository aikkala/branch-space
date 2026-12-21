// Run with: npm test
// "Open this folder" and "Show in its folder" on a command's "Other files" list (POST /chat-jobs/:id/open-folder in
// server/project.js): opens a folder in the file manager of the computer Branch Space runs on. Only for a page on that
// computer, only a folder the job's listed files are in (or one of those files), and never a path from the request
// taken as it is: nothing outside the job's folder, not through a link, and nothing is run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { madeFile, madeFolder, madeFolders, previewKind } from './consoles.js';
import { fromThisComputer, openCommands } from './openFile.js';
import { git } from './git.js';
import { openProject } from './project.js';

const posix = process.platform !== 'win32';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-open-folder-')));
}

function put(dir, rel, content = 'x') {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

const job = (folder, paths) => ({ id: 'j', folder, otherFiles: paths.map((p) => ({ path: p, preview: previewKind(p), mtime: 1, size: 1 })) });

test('only the folders a job\'s listed files are in (and those above them, inside its folder) may be opened', { skip: !posix && 'needs symbolic links' }, () => {
  const dir = tmp();
  try {
    const folder = path.join(dir, 'work');
    put(folder, 'results/run1/metrics.json');
    put(folder, 'results/run2/metrics.json');
    put(folder, 'summary.csv');
    put(folder, 'private/keys.txt');
    put(dir, 'outside/metrics.json');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'));
    const c = job(folder, ['results/run1/metrics.json', 'results/run2/metrics.json', 'summary.csv', 'linked/metrics.json', '../outside/metrics.json']);
    assert.deepEqual([...madeFolders(c)].sort(), ['linked', 'results', 'results/run1', 'results/run2']);
    assert.equal(madeFolder(c, 'results/run1'), path.join(folder, 'results/run1'));
    assert.equal(madeFolder(c, 'results'), path.join(folder, 'results'), 'a folder above a listed file');
    assert.equal(madeFolder(c, 'results/./run2/'), path.join(folder, 'results/run2'), 'written another way, still the same folder');
    for (const bad of ['private', '', '.', '..', '../outside', '/', folder, path.join(folder, 'results'), 'results/run1/metrics.json', 'linked', 'results/../..', 'a\0b', null, 42]) {
      assert.equal(madeFolder(c, bad), null, String(bad));
    }
    // A folder that is gone, or is now a file, isn't opened.
    fs.rmSync(path.join(folder, 'results/run2'), { recursive: true });
    assert.equal(madeFolder(c, 'results/run2'), null);
    put(folder, 'results/run2', 'now a file');
    assert.equal(madeFolder(c, 'results/run2'), null);
    assert.equal(madeFolder({ otherFiles: [] }, 'results'), null, 'a job with no folder');
    // Files likewise: only listed ones, as listed, inside the folder.
    assert.equal(madeFile(c, 'summary.csv'), path.join(folder, 'summary.csv'));
    for (const bad of [path.join(folder, 'summary.csv'), 'private/keys.txt', 'linked/metrics.json', '../outside/metrics.json', 'results', null, ['summary.csv']]) {
      assert.equal(madeFile(c, bad), null, String(bad));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a request counts as from this computer only at a loopback address, and never through a proxy', () => {
  const req = (host, remoteAddress = '127.0.0.1', extra = {}) => ({ headers: { host, ...extra }, socket: { remoteAddress } });
  for (const [host, from] of [['127.0.0.1:3001', '127.0.0.1'], ['localhost:3001', '::1'], ['[::1]:3001', '::1'], ['LOCALHOST', '::ffff:127.0.0.1']]) {
    assert.equal(fromThisComputer(req(host, from)), true, host);
  }
  assert.equal(fromThisComputer(req('my-laptop.tailnet.ts.net', '127.0.0.1')), false, 'a phone through a tunnel on this computer');
  assert.equal(fromThisComputer(req('192.168.1.5:3001', '192.168.1.20')), false, 'another device on the network');
  assert.equal(fromThisComputer(req('127.0.0.1:3001', '192.168.1.20')), false);
  assert.equal(fromThisComputer(req('127.0.0.1:3001', '127.0.0.1', { 'x-forwarded-for': '100.64.0.2' })), false, 'through a proxy');
  assert.equal(fromThisComputer(req('127.0.0.1:3001', '127.0.0.1', { forwarded: 'for=100.64.0.2' })), false);
  assert.equal(fromThisComputer(req(undefined)), false);
  assert.equal(fromThisComputer(null), false);
});

test('a folder is opened with the computer\'s own opener, as one argument, never through a shell', () => {
  assert.deepEqual(openCommands('/w/results; rm -rf ~', 'linux')[0], { cmd: 'xdg-open', args: ['/w/results; rm -rf ~'] });
  assert.deepEqual(openCommands('/w/results', 'darwin'), [{ cmd: 'open', args: ['/w/results'] }]);
});

test('through the app\'s route: opens only the job\'s own made folders and files, only from this computer', { skip: !posix && 'needs symbolic links', timeout: 60000 }, async () => {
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
    const opened = [];
    const folders = { open: async (f) => opened.push(['open', f]), show: async (f) => opened.push(['show', f]) };
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, folders });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const post = (id, body, headers = {}) => fetch(`http://127.0.0.1:${port}/api/chat-jobs/${id}/open-folder`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });

    const folder = path.join(dir, 'work');
    put(folder, 'results/run1/metrics.json', '{}');
    put(folder, 'summary.csv', 'a\n');
    put(folder, 'private/keys.txt', 'secret');
    put(dir, 'outside/metrics.json', '{}');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'));
    project.chats.jobs.items.set('job-1', { ...job(folder, ['results/run1/metrics.json', 'summary.csv', 'linked/metrics.json', '../outside/metrics.json']), id: 'job-1', status: 'done' });

    let res = await post('job-1', { folder: 'results/run1' });
    assert.equal(res.status, 200);
    res = await post('job-1', { folder: 'results' });
    assert.equal(res.status, 200);
    res = await post('job-1', { file: 'summary.csv' });
    assert.equal(res.status, 200);
    assert.deepEqual(opened, [['open', path.join(folder, 'results/run1')], ['open', path.join(folder, 'results')], ['show', path.join(folder, 'summary.csv')]]);

    // Refused, and nothing opened: folders and files not on the list, outside the job's folder (also through a link),
    // the job's folder itself, another job, and a request that doesn't say what to open.
    opened.length = 0;
    for (const [id, body] of [
      ['job-1', { folder: 'private' }], ['job-1', { folder: '..' }], ['job-1', { folder: '../outside' }], ['job-1', { folder: dir }],
      ['job-1', { folder: '/' }], ['job-1', { folder: '' }], ['job-1', { folder: 'linked' }], ['job-1', { folder: 'results/../../outside' }],
      ['job-1', { file: 'private/keys.txt' }], ['job-1', { file: '../outside/metrics.json' }], ['job-1', { file: 'linked/metrics.json' }],
      ['job-1', { file: path.join(folder, 'summary.csv') }], ['job-1', {}], ['job-1', { folder: ['results'] }], ['nobody', { folder: 'results' }],
    ]) {
      res = await post(id, body);
      assert.equal(res.status, 404, JSON.stringify(body));
      assert.match((await res.json()).error, /isn't there any more/);
    }
    // From another device (through a proxy or tunnel on this computer): refused before anything is looked at.
    for (const headers of [{ 'X-Forwarded-For': '100.64.0.2' }, { Forwarded: 'for=100.64.0.2' }]) {
      res = await post('job-1', { folder: 'results/run1' }, headers);
      assert.equal(res.status, 403);
      assert.match((await res.json()).error, /only be opened from the computer Branch Space runs on/);
    }
    const viaOtherName = await new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port, path: '/api/chat-jobs/job-1/open-folder', method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'laptop.example.ts.net' } }, (out) => {
        out.resume();
        out.on('end', () => resolve(out.statusCode));
      });
      r.on('error', reject);
      r.end(JSON.stringify({ folder: 'results/run1' }));
    });
    assert.equal(viaOtherName, 403, 'opened at another address than this computer\'s own');
    assert.deepEqual(opened, []);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
