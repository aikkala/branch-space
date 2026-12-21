// Clicking a made file's name opens it with the computer's own program (POST /chat-jobs/:id/open-file in
// server/project.js), and the rule that programs are never opened: by name or by execute bit (server/fileKinds.js).
// What a click does on the page is fileAction and fileHint (web/src/otherFiles.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openProject } from './project.js';
import { browserKind, isProgram, neverOpened } from './fileKinds.js';
import { findMadeFiles } from './consoles.js';
import { fileAction, fileHint } from '../web/src/otherFiles.js';

const git = promisify(execFile).bind(null, 'git');
const posix = process.platform !== 'win32';

test('programs and scripts are never opened, by name or by execute bit', () => {
  for (const n of ['a.sh', 'a.bash', 'x.desktop', 'x.bat', 'x.cmd', 'x.ps1', 'x.exe', 'x.msi', 'Tool.app', 'x.command', 'x.jar', 'x.py', 'RUN.SH', 'out/dir.v2/run.PY', 'Makefile', '.bashrc']) {
    assert.equal(neverOpened(n), true, n);
  }
  for (const n of ['a.csv', 'fig.png', 'report.pdf', 'notes.txt', 'out/v1.2/model.pt', 'a.docx']) assert.equal(neverOpened(n), false, n);
  assert.equal(neverOpened('report.pdf', true), true, 'the execute bit alone is enough');
  assert.equal(isProgram('x.py'), true);
});

test('which kinds a browser shows by itself', () => {
  for (const n of ['a.png', 'a.SVG', 'a.html', 'a.mp4', 'a.mp3', 'a.txt', 'a.log', 'a.pdf']) assert.ok(browserKind(n), n);
  for (const n of ['a.zip', 'a.docx', 'a.pt', 'a.parquet', 'Makefile']) assert.equal(browserKind(n), null, n);
});

test('fileAction and fileHint: what a click on a file name does', () => {
  // On this computer: previews and PDFs as before, a program shown in its folder, everything else with the computer's program.
  assert.equal(fileAction({ path: 'a.pdf', preview: 'pdf' }, true), 'open');
  assert.equal(fileAction({ path: 'a.csv', preview: 'table' }, true), 'preview');
  assert.equal(fileAction({ path: 'a.log', preview: 'text', tooBig: true }, true), 'app');
  assert.equal(fileAction({ path: 'a.docx', preview: null }, true), 'app');
  assert.equal(fileAction({ path: 'run.sh', preview: null }, true), 'reveal');
  assert.equal(fileAction({ path: 'tool', preview: null }, true), 'reveal');
  assert.equal(fileAction({ path: 'model.bin2', preview: null, exec: true }, true), 'reveal');
  assert.equal(fileAction({ path: 'run.py', preview: 'text' }, true), 'preview', 'looking at the text of a script is no running');
  // On another device: a new tab for what a browser shows, otherwise only the name.
  assert.equal(fileAction({ path: 'fig.svg', preview: null }), 'tab');
  assert.equal(fileAction({ path: 'a.mp4', preview: null }), 'tab');
  assert.equal(fileAction({ path: 'a.txt', preview: 'text', tooBig: true }), 'tab');
  assert.equal(fileAction({ path: 'a.zip', preview: null }), 'none');
  assert.equal(fileAction({ path: 'a.pdf', preview: 'pdf' }), 'open');
  assert.equal(fileAction({ path: 'a.csv', preview: 'table' }), 'preview');
  assert.match(fileHint({ path: 'a.docx' }, true), /own program/);
  assert.match(fileHint({ path: 'run.sh' }, true), /shows it in its folder/);
  assert.match(fileHint({ path: 'fig.svg' }), /new browser tab/);
  assert.match(fileHint({ path: 'a.zip' }), /Use Download/);
  assert.match(fileHint({ path: 'a.pdf', preview: 'pdf' }), /in the browser/);
  assert.match(fileHint({ path: 'a.csv', preview: 'table' }), /start of it/);
});

test('findMadeFiles marks files that can be run', { skip: !posix && 'no execute bit' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-exec-'));
  try {
    fs.writeFileSync(path.join(dir, 'plain.dat'), 'x');
    fs.writeFileSync(path.join(dir, 'runme.dat'), 'x', { mode: 0o755 });
    fs.chmodSync(path.join(dir, 'runme.dat'), 0o755);
    const { others } = findMadeFiles(dir, 0);
    assert.equal(others.find((f) => f.path === 'plain.dat').exec, undefined);
    assert.equal(others.find((f) => f.path === 'runme.dat').exec, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the open-file route: only a listed file inside the job\'s folder, never a program, only from this computer', { skip: !posix && 'needs symbolic links', timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-openfile-'));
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
    const folders = { open: async () => {}, show: async () => {}, openFile: async (f) => opened.push(f) };
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, folders });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const post = (body, headers = {}) => fetch(`http://127.0.0.1:${port}/api/chat-jobs/job-1/open-file`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    const folder = path.join(dir, 'work');
    const put = (rel, mode) => {
      fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
      fs.writeFileSync(path.join(folder, rel), 'x');
      if (mode) fs.chmodSync(path.join(folder, rel), mode);
    };
    put('deck.pptx');
    put('run.sh');
    put('model.dat', 0o755);
    put('late.dat'); // listed without the bit, given it afterwards
    put('private/keys.txt');
    put('fig.png');
    fs.mkdirSync(path.join(dir, 'outside'));
    fs.writeFileSync(path.join(dir, 'outside/x.docx'), 'x');
    fs.symlinkSync(path.join(dir, 'outside'), path.join(folder, 'linked'));
    fs.symlinkSync(path.join(folder, 'run.sh'), path.join(folder, 'innocent.txt'));
    const item = (p) => ({ path: p, preview: null, mtime: 1, size: 1 });
    project.chats.jobs.items.set('job-1', {
      id: 'job-1', status: 'done', folder, otherFiles: ['deck.pptx', 'run.sh', 'model.dat', 'late.dat', 'linked/x.docx', 'innocent.txt'].map(item),
      pictures: [{ path: 'fig.png', kind: 'image', mtime: 1, size: 1 }],
    });
    fs.chmodSync(path.join(folder, 'late.dat'), 0o700);

    let res = await post({ file: 'deck.pptx' });
    assert.equal(res.status, 200);
    assert.deepEqual(opened, [fs.realpathSync(path.join(folder, 'deck.pptx'))]);

    // Programs: refused (by name, by execute bit now, and by what a link really points at), nothing opened.
    opened.length = 0;
    for (const file of ['run.sh', 'model.dat', 'late.dat', 'innocent.txt']) {
      res = await post({ file });
      assert.equal(res.status, 400, file);
      assert.match((await res.json()).error, /runs as a program/);
    }
    // Not listed, outside the folder (also through a link), absolute, a picture (nothing to open: it is shown), not a path.
    for (const body of [{ file: 'private/keys.txt' }, { file: '../outside/x.docx' }, { file: 'linked/x.docx' }, { file: path.join(folder, 'deck.pptx') }, { file: 'fig.png' }, { file: ['deck.pptx'] }, {}]) {
      res = await post(body);
      assert.equal(res.status, 404, JSON.stringify(body));
    }
    res = await fetch(`http://127.0.0.1:${port}/api/chat-jobs/nobody/open-file`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: 'deck.pptx' }) });
    assert.equal(res.status, 404);
    // From another device: refused before anything is looked at.
    res = await post({ file: 'deck.pptx' }, { 'X-Forwarded-For': '100.64.0.2' });
    assert.equal(res.status, 403);
    assert.deepEqual(opened, []);

    // "Show in its folder" works on a picture too (it is on the job's record).
    const show = [];
    folders.show = async (f) => show.push(f);
    res = await fetch(`http://127.0.0.1:${port}/api/chat-jobs/job-1/open-folder`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: 'fig.png' }) });
    assert.equal(res.status, 200);
    assert.deepEqual(show, [fs.realpathSync(path.join(folder, 'fig.png'))]);

    // On another device a name a browser shows is served inline (sandboxed); the rest still downloads.
    const get = (p) => fetch(`http://127.0.0.1:${port}/api/chat-jobs/job-1/files/${p}`);
    res = await get('deck.pptx?as=view');
    assert.match(res.headers.get('content-disposition') ?? '', /attachment/);
    put('page.html');
    project.chats.jobs.items.get('job-1').otherFiles.push(item('page.html'));
    res = await get('page.html?as=view');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-disposition'), null);
    assert.equal(res.headers.get('content-security-policy'), 'sandbox');
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
