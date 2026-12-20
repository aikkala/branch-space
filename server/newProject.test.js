// "Start a new project" and "Make this folder a project" on the start screen: run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { launcherRouter } from './launcher.js';
import { NO_IDENTITY_TEXT, checkFolderName, githubFailure, makeProjectQuestion } from './newProject.js';

// git reads its settings from a file of our own here, so the tests don't depend on (or change) this computer's.
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-newproject-')));
const GLOBAL = path.join(SANDBOX, 'gitconfig');
process.env.GIT_CONFIG_GLOBAL = GLOBAL;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[k];
const knowWho = (yes) => fs.writeFileSync(GLOBAL, yes ? '[user]\n\tname = Test\n\temail = test@example.com\n' : '');
knowWho(true);
process.on('exit', () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const out = async (cwd, args) => (await git(args, { cwd })).stdout.trim();

/** A pretend GitHub: `gh` answers from `state`; "repositories" are bare repos under `hub` (never the real GitHub). */
function fakeGithub(tmp) {
  const hub = path.join(tmp, 'hub');
  fs.mkdirSync(hub, { recursive: true });
  const state = { installed: true, signedIn: true, offline: false, calls: [] };
  const run = async (cmd, args) => {
    if (!state.installed) return { code: 'ENOENT', stdout: '', stderr: '' };
    state.calls.push([cmd, ...args]);
    if (!state.signedIn) return { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts. To log in, run: gh auth login' };
    if (args[0] === 'auth') return { code: 0, stdout: '', stderr: 'Logged in to github.com account someone' };
    if (args[0] === 'repo' && args[1] === 'create') {
      if (state.offline) return { code: 1, stdout: '', stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com' };
      const name = args[2];
      const source = args[args.indexOf('--source') + 1];
      const bare = path.join(hub, `${name}.git`);
      if (fs.existsSync(bare)) return { code: 1, stdout: '', stderr: 'GraphQL: Name already exists on this account (createRepository)' };
      await git(['init', '-q', '--bare', bare]);
      await git(['remote', 'add', args[args.indexOf('--remote') + 1], bare], { cwd: source });
      if (args.includes('--push')) await git(['push', '-q', '-u', 'origin', 'main'], { cwd: source });
      return { code: 0, stdout: `https://github.com/someone/${name}\n`, stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected gh ${args.join(' ')}` };
  };
  return { hub, state, run };
}

/** The launcher's routes on a test server; `opened` lists the folders it opened. */
async function serve(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(SANDBOX, 'case-')));
  const github = fakeGithub(tmp);
  const opened = [];
  const app = express();
  app.use(express.json());
  app.use('/api/launcher', launcherRouter({
    openFolder: async (p) => {
      opened.push(p);
      return { id: 'x', name: path.basename(p) };
    },
    github: { run: github.run, gh: 'gh-stand-in' },
  }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => {
    server.close();
    knowWho(true);
  });
  const base = `http://127.0.0.1:${server.address().port}/api/launcher`;
  const call = async (url, body) => {
    const res = await fetch(base + url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { tmp, call, opened, github };
}

test('folder names: the same rule as downloads', () => {
  assert.equal(checkFolderName('  my-game '), 'my-game');
  for (const bad of ['', '  ', 'a/b', 'a\\b', '.secret', undefined]) {
    assert.throws(() => checkFolderName(bad), /simple folder name/);
  }
});

test('a new project gets a folder, main, a README and a first version, and opens without the no-remote question', async (t) => {
  const { tmp, call, opened } = await serve(t);
  const res = await call('/new', { name: 'my-game', parent: tmp });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const dir = path.join(tmp, 'my-game');
  assert.equal(res.body.opened.name, 'my-game');
  assert.equal(res.body.github, null);
  assert.equal(res.body.confirm, undefined);
  assert.deepEqual(opened, [dir]);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), '# my-game\n');
  assert.equal(await out(dir, ['symbolic-ref', '--short', 'HEAD']), 'main');
  assert.equal(await out(dir, ['rev-list', '--count', 'main']), '1');
  assert.equal(await out(dir, ['ls-files']), 'README.md');
  assert.equal(await out(dir, ['status', '--porcelain']), '');
  assert.equal(await out(dir, ['remote']), '');
});

test('a new project may go in an empty folder that is already there, but never in one with things in it', async (t) => {
  const { tmp, call, opened } = await serve(t);
  fs.mkdirSync(path.join(tmp, 'empty'));
  assert.equal((await call('/new', { name: 'empty', parent: tmp })).status, 200);

  fs.mkdirSync(path.join(tmp, 'full'));
  fs.writeFileSync(path.join(tmp, 'full', 'notes.txt'), 'keep me');
  const res = await call('/new', { name: 'full', parent: tmp });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /already a folder called full/);
  assert.equal(fs.existsSync(path.join(tmp, 'full', '.git')), false);
  assert.deepEqual(fs.readdirSync(path.join(tmp, 'full')), ['notes.txt']);

  for (const name of ['', 'a/b', '.hidden']) {
    assert.match((await call('/new', { name, parent: tmp })).body.error, /simple folder name/);
  }
  assert.match((await call('/new', { name: 'x', parent: path.join(tmp, 'nowhere') })).body.error, /There is no folder/);
  assert.deepEqual(opened, [path.join(tmp, 'empty')]);
});

test('without a name and email in git, says so plainly and leaves nothing behind', async (t) => {
  const { tmp, call, opened } = await serve(t);
  knowWho(false);
  const res = await call('/new', { name: 'nobody', parent: tmp });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, NO_IDENTITY_TEXT);
  assert.match(res.body.error, /git config --global user\.name/);
  assert.equal(fs.existsSync(path.join(tmp, 'nobody')), false);

  const folder = path.join(tmp, 'stuff');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  assert.equal((await call('/make-project', { path: folder })).body.error, NO_IDENTITY_TEXT);
  assert.deepEqual(fs.readdirSync(folder), ['a.txt']);
  assert.deepEqual(opened, []);
});

test('choosing a folder that is not a project offers to make it one; once confirmed, its files are the first version', async (t) => {
  const { tmp, call, opened } = await serve(t);
  const folder = path.join(tmp, 'drawings');
  fs.mkdirSync(path.join(folder, 'sketches'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'plan.txt'), 'plan');
  fs.writeFileSync(path.join(folder, 'sketches', 'cat.svg'), '<svg/>');
  fs.writeFileSync(path.join(folder, '.env'), 'TOKEN=1');

  const asked = await call('/open', { path: folder });
  assert.equal(asked.status, 200);
  assert.equal(asked.body.confirm, 'make-project');
  assert.equal(asked.body.path, folder);
  assert.equal(asked.body.files, 3);
  assert.match(asked.body.message, /isn't a project yet/);
  assert.match(asked.body.message, /All 3 files/);
  assert.match(asked.body.message, /\.env/);
  assert.match(asked.body.message, /adds a \.gitignore/);
  assert.equal(fs.existsSync(path.join(folder, '.git')), false); // nothing changes before the person says yes
  assert.deepEqual(opened, []);

  const made = await call('/make-project', { path: folder });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual(opened, [folder]);
  assert.equal(await out(folder, ['symbolic-ref', '--short', 'HEAD']), 'main');
  assert.deepEqual((await out(folder, ['ls-files'])).split('\n').sort(), ['.gitignore', 'plan.txt', 'sketches/cat.svg']);
  assert.equal(fs.existsSync(path.join(folder, 'README.md')), false); // only empty folders get one
  assert.equal(await out(folder, ['status', '--porcelain']), '');

  // Now it is a project: it isn't made again.
  assert.match((await call('/make-project', { path: folder })).body.error, /is a project already/);
});

test('an empty folder made a project gets a README first', async (t) => {
  const { tmp, call } = await serve(t);
  const folder = path.join(tmp, 'blank');
  fs.mkdirSync(folder);
  assert.match((await call('/open', { path: folder })).body.message, /empty/);
  assert.equal((await call('/make-project', { path: folder })).status, 200);
  assert.equal(fs.readFileSync(path.join(folder, 'README.md'), 'utf8'), '# blank\n');
  assert.equal(await out(folder, ['ls-files']), 'README.md');
});

test('the home folder is never made a project', () => {
  assert.throws(() => makeProjectQuestion(os.homedir()), /whole home folder/);
});

test('GitHub: ticked by default only when gh is installed and signed in, with the usual hint otherwise', async (t) => {
  const { call, github } = await serve(t);
  assert.deepEqual((await call('/github')).body, { ready: true });
  assert.deepEqual(github.state.calls[0], ['gh-stand-in', 'auth', 'status', '--hostname', 'github.com']);

  github.state.signedIn = false;
  const out1 = (await call('/github')).body;
  assert.equal(out1.ready, false);
  assert.equal(out1.problem, 'signed-out');
  assert.match(out1.help, /gh auth login/);

  github.state.installed = false;
  const out2 = (await call('/github')).body;
  assert.equal(out2.problem, 'missing');
  assert.match(out2.help, /^To put a project on GitHub,/);
  assert.match(out2.help, /cli\.github\.com/);
});

test('GitHub: a new project is put there privately by default, with origin set and main sent', async (t) => {
  const { tmp, call, github } = await serve(t);
  const res = await call('/new', { name: 'secret-plan', parent: tmp, github: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.github, { ok: true, url: 'https://github.com/someone/secret-plan', visibility: 'private' });
  const dir = path.join(tmp, 'secret-plan');
  const create = github.state.calls.find((c) => c[1] === 'repo');
  assert.deepEqual(create, ['gh-stand-in', 'repo', 'create', 'secret-plan', '--private', '--source', dir, '--remote', 'origin', '--push']);
  assert.equal(await out(dir, ['remote', 'get-url', 'origin']), path.join(github.hub, 'secret-plan.git'));
  assert.equal(await out(path.join(github.hub, 'secret-plan.git'), ['rev-parse', 'main']), await out(dir, ['rev-parse', 'main']));

  const pub = await call('/new', { name: 'open-plan', parent: tmp, github: true, visibility: 'public' });
  assert.equal(pub.body.github.visibility, 'public');
  assert.ok(github.state.calls.some((c) => c[3] === 'open-plan' && c[4] === '--public'));
});

test('GitHub: a folder made a project can be put there too', async (t) => {
  const { tmp, call, github } = await serve(t);
  const folder = path.join(tmp, 'notes');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.md'), 'a');
  const res = await call('/make-project', { path: folder, github: true });
  assert.equal(res.body.github.ok, true);
  assert.equal(await out(path.join(github.hub, 'notes.git'), ['rev-parse', 'main']), await out(folder, ['rev-parse', 'main']));
});

test('GitHub: when it fails, the project is still kept and opened, and the reason is said plainly', async (t) => {
  const { tmp, call, opened, github } = await serve(t);
  // A name clash on the account.
  fs.mkdirSync(path.join(github.hub, 'taken.git'));
  const clash = await call('/new', { name: 'taken', parent: tmp, github: true });
  assert.equal(clash.status, 200);
  assert.equal(clash.body.github.ok, false);
  assert.match(clash.body.github.message, /^The project was made and its first version saved, but putting it on GitHub didn't work/);
  assert.match(clash.body.github.message, /You already have a project called taken on GitHub/);
  assert.equal(await out(path.join(tmp, 'taken'), ['rev-list', '--count', 'main']), '1');
  assert.deepEqual(opened, [path.join(tmp, 'taken')]);

  // Offline.
  github.state.offline = true;
  const offline = await call('/new', { name: 'away', parent: tmp, github: true });
  assert.equal(offline.body.github.ok, false);
  assert.match(offline.body.github.message, /Couldn't reach GitHub/);
  assert.ok(opened.includes(path.join(tmp, 'away')));

  // Signed out, and not installed.
  github.state.offline = false;
  github.state.signedIn = false;
  assert.match((await call('/new', { name: 'out', parent: tmp, github: true })).body.github.message, /gh auth login/);
  github.state.installed = false;
  const missing = (await call('/new', { name: 'none', parent: tmp, github: true })).body.github.message;
  assert.match(missing, /cli\.github\.com/);
  assert.equal(opened.length, 4);
});

test('GitHub failures in plain words', () => {
  assert.match(githubFailure({ code: 1, stderr: 'GraphQL: Name already exists on this account (createRepository)' }, 'x'), /already have a project called x/);
  assert.match(githubFailure({ code: 'ENOENT' }, 'x'), /cli\.github\.com/);
});

test('a folder made a project leaves node_modules and .env out, but keeps .env.example', async (t) => {
  const { tmp, call } = await serve(t);
  const folder = path.join(tmp, 'app');
  fs.mkdirSync(path.join(folder, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'node_modules', 'x', 'i.js'), '1');
  fs.writeFileSync(path.join(folder, 'index.js'), '1');
  fs.writeFileSync(path.join(folder, '.env'), 'TOKEN=1');
  fs.writeFileSync(path.join(folder, '.env.example'), 'TOKEN=');
  assert.equal((await call('/make-project', { path: folder })).status, 200);
  assert.deepEqual((await out(folder, ['ls-files'])).split('\n').sort(), ['.env.example', '.gitignore', 'index.js']);
});

test('a folder made a project leaves build output and tool environments of other languages out too (Cargo target/, .pixi/)', async (t) => {
  const { tmp, call } = await serve(t);
  const folder = path.join(tmp, 'crate');
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'target', 'debug'), { recursive: true });
  fs.mkdirSync(path.join(folder, '.pixi', 'envs'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'Cargo.toml'), '[package]\nname = "crate"\n');
  fs.writeFileSync(path.join(folder, 'src', 'main.rs'), 'fn main() {}\n');
  fs.writeFileSync(path.join(folder, 'target', 'debug', 'crate'), 'binary');
  fs.writeFileSync(path.join(folder, '.pixi', 'envs', 'x'), '1');
  assert.equal((await call('/make-project', { path: folder })).status, 200);
  assert.deepEqual((await out(folder, ['ls-files'])).split('\n').sort(), ['.gitignore', 'Cargo.toml', 'src/main.rs']);
});

test('a folder that already has its own .gitignore keeps it as it is', async (t) => {
  const { tmp, call } = await serve(t);
  const folder = path.join(tmp, 'mine');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '.gitignore'), 'secret.txt\n');
  fs.writeFileSync(path.join(folder, 'secret.txt'), 's');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  assert.equal((await call('/make-project', { path: folder })).status, 200);
  assert.equal(fs.readFileSync(path.join(folder, '.gitignore'), 'utf8'), 'secret.txt\n');
  assert.deepEqual((await out(folder, ['ls-files'])).split('\n').sort(), ['.gitignore', 'a.txt']);
});
