// Run with: npm test
// Settings → Project → "Folders chat Claude may read": folders outside the project a project's chats may read
// (read-only). Strict checks when one is added, each one more --add-dir for the chat's Claude, and the guard then
// allows reads there and nowhere next to it (see chatReadFolders.js and chatGuard.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, duringBuildSystemPrompt } from './chat.js';
import { chatGuardArgs, guardDecision, readFetchRule } from './chatGuard.js';
import {
  MAX_READ_FOLDERS,
  READ_FOLDERS_FILE,
  changeReadFolders,
  checkReadFolder,
  readFolderRows,
  readReadFolders,
  saveReadFolders,
  usableReadFolders,
} from './chatReadFolders.js';
import { openProject } from './project.js';

const posix = process.platform !== 'win32';
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'chat-guard.js');

/**
 * A pretend computer in a temporary folder: a home with ~/.ssh, ~/.config and ~/.claude, Branch Space's folder
 * elsewhere, a project, and a data folder outside the project with a sibling next to it holding a secret.
 */
function computer() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-readfolders-')));
  const home = path.join(root, 'users', 'me');
  const stateDir = path.join(root, 'var', 'branch-space');
  for (const d of ['.ssh', '.config/gh', '.claude', 'notes/old']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'PRIVATE KEY');
  fs.mkdirSync(path.join(stateDir, 'proj-1'), { recursive: true });
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const data = path.join(root, 'shared', 'dataset');
  fs.mkdirSync(path.join(data, 'raw'), { recursive: true });
  fs.writeFileSync(path.join(data, 'raw', 'a.csv'), '1,2');
  fs.mkdirSync(path.join(root, 'shared', 'private'));
  fs.writeFileSync(path.join(root, 'shared', 'private', 'token.txt'), 'secret');
  fs.writeFileSync(path.join(root, 'shared', 'file.txt'), 'x');
  const opts = { home, stateDir, dataDir: path.join(stateDir, 'proj-1'), project };
  return { root, home, stateDir, project, data, opts, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('a folder is checked strictly when it is added: it must exist, and be nowhere near keys, passwords or the home folder as a whole', () => {
  const c = computer();
  try {
    const check = (p) => checkReadFolder(p, c.opts);
    assert.deepEqual(check(c.data), { folder: c.data });
    assert.deepEqual(check(`  ${c.data}/  `), { folder: c.data }, 'spaces and a trailing slash are fine');
    assert.deepEqual(check('~/notes'), { folder: path.join(c.home, 'notes') }, '~ is the home folder');
    assert.deepEqual(check('~/notes/old'), { folder: path.join(c.home, 'notes', 'old') });
    // A link is followed and the folder it points at is what is kept (and checked).
    fs.symlinkSync(c.data, path.join(c.root, 'data-link'));
    assert.deepEqual(check(path.join(c.root, 'data-link')), { folder: c.data });

    const refused = (p, why) => {
      const { folder, problem } = check(p);
      assert.equal(folder, undefined, `${p} must be refused`);
      assert.match(problem, why, p);
    };
    refused('', /full path/);
    refused('dataset', /full path of the folder, starting with \/ or ~\//);
    refused('~root/x', /~ works only for your own home folder/);
    refused(path.join(c.root, 'missing'), /There is no folder at/);
    refused(path.join(c.root, 'shared', 'file.txt'), /is a file, not a folder/);
    refused('/', /Not the whole computer/);
    refused('~', /Not your whole home folder/);
    refused(c.home, /Not your whole home folder/);
    refused(path.join(c.root, 'users'), /it holds your home folder/);
    refused(c.root, /holds your home folder/);
    refused('~/.ssh', /it is ~\/\.ssh/);
    refused(path.join(c.home, '.config', 'gh'), /it is inside ~\/\.config/);
    refused('~/.claude', /it is ~\/\.claude/);
    refused(c.stateDir, /Branch Space's own data/);
    refused(path.join(c.root, 'var'), /it holds .*branch-space/);
    refused(path.join(c.stateDir, 'proj-1'), /is inside/);
    refused(c.project, /Chats read the project folder already/);
    // A link to a refused folder is refused too, saying where it points.
    fs.symlinkSync(path.join(c.home, '.ssh'), path.join(c.root, 'innocent'));
    refused(path.join(c.root, 'innocent'), /a link to .*\.ssh\).*it is ~\/\.ssh/);
  } finally {
    c.done();
  }
});

test('the list changes one step at a time: no doubles, nothing inside a folder already on it, at most 20', () => {
  const c = computer();
  try {
    let list = changeReadFolders([], { add: c.data }, c.opts);
    assert.deepEqual(list, [c.data]);
    assert.throws(() => changeReadFolders(list, { add: `${c.data}/` }, c.opts), /on the list already/);
    assert.throws(() => changeReadFolders(list, { add: path.join(c.data, 'raw') }, c.opts), /can read it already: it is inside/);
    assert.throws(() => changeReadFolders(list, { add: '~/.ssh' }, c.opts), /\.ssh/);
    assert.throws(() => changeReadFolders(list, {}, c.opts), /Nothing to change/);
    const many = Array.from({ length: MAX_READ_FOLDERS }, (_, i) => path.join(c.root, `f${i}`));
    assert.throws(() => changeReadFolders(many, { add: c.data }, c.opts), /At most 20 folders/);
    list = changeReadFolders(list, { add: '~/notes' }, c.opts);
    assert.deepEqual(list, [c.data, path.join(c.home, 'notes')]);
    assert.deepEqual(changeReadFolders(list, { remove: c.data }, c.opts), [path.join(c.home, 'notes')]);
  } finally {
    c.done();
  }
});

test('saved folders are checked again before each use: one removed, or swapped for a link to a refused folder, is left out', () => {
  const c = computer();
  try {
    const dataDir = c.opts.dataDir;
    assert.deepEqual(readReadFolders(dataDir), [], 'none until some are added');
    const notes = path.join(c.home, 'notes');
    saveReadFolders(dataDir, [c.data, notes]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, READ_FOLDERS_FILE), 'utf8')), { folders: [c.data, notes] });
    assert.deepEqual(usableReadFolders(dataDir, c.opts), [c.data, notes]);
    // The notes folder is swapped for a link to ~/.ssh, and the dataset is removed.
    fs.rmSync(notes, { recursive: true });
    fs.symlinkSync(path.join(c.home, '.ssh'), notes);
    fs.rmSync(c.data, { recursive: true });
    assert.deepEqual(usableReadFolders(dataDir, c.opts), []);
    const rows = readFolderRows(dataDir, c.opts);
    assert.match(rows[0].problem, /There is no folder/);
    assert.match(rows[1].problem, /\.ssh/);
    // Nonsense in the file is dropped; an empty list removes the file.
    fs.writeFileSync(path.join(dataDir, READ_FOLDERS_FILE), JSON.stringify({ folders: ['relative', 3, c.root, c.root] }));
    assert.deepEqual(readReadFolders(dataDir), [c.root]);
    saveReadFolders(dataDir, []);
    assert.equal(fs.existsSync(path.join(dataDir, READ_FOLDERS_FILE)), false);
  } finally {
    c.done();
  }
});

test('the guard allows reads in an extra folder given with --add-dir and still refuses a sibling outside it', () => {
  const c = computer();
  try {
    const cwd = path.join(c.root, 'chat-copy');
    fs.mkdirSync(cwd);
    const args = ['-p', '--add-dir', c.data];
    const [, , , settings] = chatGuardArgs(args, { cwd, project: c.project, sites: [] });
    const allowArg = JSON.parse(settings).hooks.PreToolUse[0].hooks[0].command.split(' ').at(-1);
    const allow = JSON.parse(Buffer.from(allowArg, 'base64url').toString());
    assert.deepEqual(allow.folders, [c.data, c.project]);
    const read = (file_path) => guardDecision({ tool_name: 'Read', tool_input: { file_path } }, allow);
    assert.equal(read(path.join(c.data, 'raw', 'a.csv')), null, 'a file in the extra folder');
    assert.equal(guardDecision({ tool_name: 'Grep', tool_input: { pattern: 'x', path: c.data } }, allow), null);
    assert.equal(guardDecision({ tool_name: 'Glob', tool_input: { pattern: '**/*.csv', path: c.data } }, allow), null);
    assert.match(read(path.join(c.root, 'shared', 'private', 'token.txt')).block, /is outside them.*Settings → Project → Folders chat Claude may read/);
    assert.ok(read(path.join(c.data, '..', 'private', 'token.txt')), '.. out of it');
    assert.ok(read(`${c.data}-other/a.csv`), 'a folder with a longer name');
    assert.ok(guardDecision({ tool_name: 'Glob', tool_input: { pattern: '../**', path: c.data } }, allow), 'a pattern climbing out');
    assert.ok(read(path.join(c.home, '.ssh', 'id_ed25519')));
    // The real hook script answers the same.
    const run = (file) => spawnSync(process.execPath, [SCRIPT, allowArg], { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: file } }), encoding: 'utf8' });
    assert.equal(run(path.join(c.data, 'raw', 'a.csv')).status, 0);
    assert.equal(run(path.join(c.root, 'shared', 'private', 'token.txt')).status, 2);
  } finally {
    c.done();
  }
});

test('the chats are told the extra folders by full path, and their instructions stay the same while the list does', () => {
  const folders = ['/data/set', '/home/me/notes'];
  assert.match(readFetchRule([], folders), /and in these folders outside the project, which the person lets this project's chats read \(read-only; Settings → Project → Folders chat Claude may read\): \/data\/set, \/home\/me\/notes\. .*reads elsewhere on the computer are refused/);
  assert.doesNotMatch(readFetchRule([]), /outside the project/, 'nothing said when there are none');
  const base = { branch: 'main', defaultBranch: 'main' };
  assert.ok(chatSystemPrompt({ ...base, readFolders: folders }).includes('/data/set, /home/me/notes'));
  assert.equal(chatSystemPrompt({ ...base, readFolders: [...folders] }), chatSystemPrompt({ ...base, readFolders: folders }));
  assert.notEqual(chatSystemPrompt({ ...base, readFolders: folders }), chatSystemPrompt(base));
  assert.ok(duringBuildSystemPrompt({ branch: 'b', folder: '/w', readFolders: folders }).includes('/data/set, /home/me/notes'));
});

/** A stand-in for `claude` that logs each run's arguments, and replies. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
{ echo "=== run"; echo "args: $*"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":"reply","session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

function idle(chats, branch, ms = 15000) {
  return new Promise((resolve, reject) => {
    const listen = (b) => {
      if (b !== branch || chats.viewOf(branch).status !== 'idle') return;
      clearTimeout(timer);
      chats.off('chat', listen);
      resolve(chats.viewOf(branch));
    };
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    chats.on('chat', listen);
  });
}

test("each saved folder is one more --add-dir for the chat's Claude and named in its instructions, from the next message on", { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const c = computer();
  try {
    const repoDir = path.join(c.root, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const dataDir = path.join(c.root, 'data');
    const chats = new Chats(new Repo(repoDir), dataDir, { bin: fakeClaude(c.root) });
    const say = async (text) => {
      const done = idle(chats, 'main');
      await chats.send(text, 'main');
      assert.equal((await done).error, null);
    };
    await say('hello');
    saveReadFolders(dataDir, [c.data]);
    await say('look at the dataset');
    const [before, after] = fs.readFileSync(path.join(c.root, 'runs.log'), 'utf8').split('=== run').filter(Boolean);
    assert.ok(!before.includes(`--add-dir ${c.data} `), 'not before it was added');
    assert.doesNotMatch(before, /folders outside the project/);
    assert.ok(after.includes(`--add-dir ${c.data} `), after);
    assert.ok(after.includes(`Folders chat Claude may read): ${c.data}.`), 'named in what Claude is told');
    // The guard's own list has it too (the --settings JSON, folders in base64).
    const allow = after.match(/chat-guard\.js ([A-Za-z0-9_-]+)/)[1];
    assert.ok(JSON.parse(Buffer.from(allow, 'base64url').toString()).folders.includes(c.data));
  } finally {
    c.done();
  }
});

test('Settings reads and changes the list per project, refusing a folder with the reason', { timeout: 20000 }, async () => {
  const c = computer();
  let project;
  let server;
  try {
    const repoDir = path.join(c.root, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hi\n');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    const dataDir = path.join(c.root, 'data');
    project = await openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/api/chat-read-folders`;
    const post = (body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const first = await (await fetch(url)).json();
    assert.deepEqual(first.folders, []);
    assert.equal(first.max, MAX_READ_FOLDERS);
    const added = await (await post({ add: c.data })).json();
    assert.deepEqual(added.folders, [{ folder: c.data, shown: c.data }]);
    assert.deepEqual(readReadFolders(dataDir), [c.data]);
    for (const [body, why] of [[{ add: '/' }, /whole computer/], [{ add: os.homedir() }, /home folder/], [{ add: path.join(os.homedir(), '.ssh') }, /\.ssh|no folder/], [{ add: repoDir }, /project folder already/], [{}, /Nothing to change/]]) {
      const res = await post(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match((await res.json()).error, why);
    }
    assert.deepEqual((await (await post({ remove: c.data })).json()).folders, []);
    assert.equal(fs.existsSync(path.join(dataDir, READ_FOLDERS_FILE)), false);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await project?.close?.();
    c.done();
  }
});
