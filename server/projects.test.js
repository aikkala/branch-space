import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-projects-'));
process.env.BRANCH_SPACE_HOME = path.join(tmp, 'state');
const { browse, inspectFolder, rememberProject, readRecent, forgetRecentProject, defaultCloneParent, cloneRepo, normaliseRemote } = await import('./projects.js');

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

// ---- the Claude sign-in check ----

// A stand-in for the `claude` command: "Default" (no CLAUDE_CONFIG_DIR) is signed in when FAKE_DEFAULT_IN=1, a saved
// account when its folder has a file called signed-in.
const fakeClaude = path.join(tmp, 'fake-claude.sh');
fs.writeFileSync(
  fakeClaude,
  `#!/bin/sh
if [ -z "$CLAUDE_CONFIG_DIR" ]; then
  if [ "$FAKE_DEFAULT_IN" = 1 ]; then echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}'; else echo '{"loggedIn":false}'; fi
elif [ -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then echo '{"loggedIn":true}'
else echo '{"loggedIn":false}'; fi
`,
  { mode: 0o755 },
);

async function claudeCheck({ defaultIn = false, accounts = [], projects = {}, folders = [], defaultName } = {}) {
  const { checkPrerequisites } = await import('./projects.js');
  const stateDir = fs.mkdtempSync(path.join(tmp, 'acc-'));
  const saved = accounts.map(({ name, signedIn }) => {
    const id = name.toLowerCase();
    const dir = path.join(stateDir, `claude-${id}`);
    fs.mkdirSync(dir);
    if (signedIn) fs.writeFileSync(path.join(dir, 'signed-in'), '');
    return { id, name, dir };
  });
  fs.writeFileSync(path.join(stateDir, 'accounts.json'), JSON.stringify({ defaultName, accounts: saved, projects }));
  const before = { bin: process.env.CLAUDE_BIN, def: process.env.FAKE_DEFAULT_IN, dir: process.env.CLAUDE_CONFIG_DIR };
  delete process.env.CLAUDE_CONFIG_DIR; // "Default" is whatever Claude Code uses without it
  process.env.CLAUDE_BIN = fakeClaude;
  process.env.FAKE_DEFAULT_IN = defaultIn ? '1' : '0';
  try {
    return (await checkPrerequisites({ stateDir, folders }))[1];
  } finally {
    if (before.bin === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before.bin;
    if (before.def === undefined) delete process.env.FAKE_DEFAULT_IN;
    else process.env.FAKE_DEFAULT_IN = before.def;
    if (before.dir !== undefined) process.env.CLAUDE_CONFIG_DIR = before.dir;
  }
}

test('the Claude check says the Default account is signed in when it is', async () => {
  const c = await claudeCheck({ defaultIn: true });
  assert.deepStrictEqual(c, { ok: true, label: 'Claude Code', message: 'Signed in (Pro plan)' });
});

test('with no account signed in at all, the Claude check is a real problem naming "Default"', async () => {
  const alone = await claudeCheck();
  assert.strictEqual(alone.ok, false);
  assert.strictEqual(alone.accounts, true);
  assert.match(alone.message, /^The "Default" Claude account isn't signed in, so Claude can't work yet/);
  assert.doesNotMatch(alone.message, /claude auth login/);

  const others = await claudeCheck({ accounts: [{ name: 'Work', signedIn: false }] });
  assert.strictEqual(others.ok, false);
  assert.match(others.message, /neither is any of your other Claude accounts/);
});

test('the Claude check uses the name the person gave the default account', async () => {
  const c = await claudeCheck({ defaultName: 'Kielo', accounts: [{ name: 'Personal', signedIn: true }], folders: [path.join(tmp, 'proj-k')] });
  assert.match(c.message, /^The "Kielo" Claude account isn't signed in\./);
  assert.match(c.message, /This project still uses "Kielo"/);
  assert.doesNotMatch(c.message, /Default/);
});

test('Default signed out but another account signed in is only a note, naming projects still on Default', async () => {
  const onWork = path.join(tmp, 'proj-work');
  const onDefault = path.join(tmp, 'proj-default');
  const c = await claudeCheck({
    accounts: [{ name: 'Work', signedIn: true }, { name: 'Home', signedIn: false }],
    projects: { [onWork]: 'work' },
    folders: [onWork, onDefault],
  });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.warn, true);
  assert.strictEqual(c.accounts, true);
  assert.deepStrictEqual(c.projects, ['proj-default']);
  assert.match(c.message, /^The "Default" Claude account isn't signed in\./);
  assert.match(c.message, /"Work", which is signed in/);
  assert.doesNotMatch(c.message, /"Home"/);
  assert.match(c.message, /This project still uses "Default", so Claude can't work in it .*: "proj-default"\./);
});

test('Default signed out with every project on another account says none use it', async () => {
  const onWork = path.join(tmp, 'proj-work-only');
  const c = await claudeCheck({ accounts: [{ name: 'Work', signedIn: true }], projects: { [onWork]: 'work' }, folders: [onWork] });
  assert.strictEqual(c.ok, true);
  assert.strictEqual(c.warn, true);
  assert.deepStrictEqual(c.projects, []);
  assert.match(c.message, /None of your projects use "Default" right now\./);
});

test('the Claude check keeps the "not installed" message', async () => {
  const { checkPrerequisites } = await import('./projects.js');
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = path.join(tmp, 'no-such-claude');
  try {
    const c = (await checkPrerequisites({ stateDir: tmp, folders: [] }))[1];
    assert.strictEqual(c.ok, false);
    assert.match(c.message, /^Claude Code is not installed/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
  }
});

test('forgetRecentProject takes one project off the recent list and leaves the others', () => {
  rememberProject('/tmp/forget-a');
  rememberProject('/tmp/forget-b');
  assert.strictEqual(forgetRecentProject('/tmp/forget-a'), true);
  const paths = readRecent().map((e) => e.path);
  assert.ok(!paths.includes('/tmp/forget-a') && paths.includes('/tmp/forget-b'));
  assert.strictEqual(forgetRecentProject('/tmp/forget-a'), false);
});

test('defaultCloneParent starts next to the newest project whose folder still exists, else the home folder', () => {
  const here = path.join(tmp, 'clone-parent');
  const older = path.join(here, 'older', 'app');
  const gone = path.join(here, 'gone', 'app');
  fs.mkdirSync(older, { recursive: true });
  fs.mkdirSync(gone, { recursive: true });
  rememberProject(older);
  rememberProject(gone);
  assert.equal(defaultCloneParent(), path.dirname(gone));
  fs.rmSync(gone, { recursive: true });
  assert.equal(defaultCloneParent(), path.dirname(older), 'a missing folder is skipped');
  fs.rmSync(older, { recursive: true });
  assert.equal(defaultCloneParent(), os.homedir(), 'nothing left: the home folder');
  assert.equal(readRecent().filter((e) => e.path === gone || e.path === older).length, 2, 'the list itself is left alone');
});

test('downloading a project never reads its address as an option of git clone', async () => {
  const source = path.join(tmp, 'clone-source');
  gitInit(source);
  fs.writeFileSync(path.join(source, 'a.txt'), 'hi');
  execFileSync('git', ['-C', source, 'add', 'a.txt']);
  execFileSync('git', ['-C', source, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first']);
  const dest = path.join(tmp, 'downloads', 'clone-source');
  assert.equal(await cloneRepo(`file://${source}`, dest), dest);
  assert.equal(fs.readFileSync(path.join(dest, 'a.txt'), 'utf8'), 'hi');
  // `-u@host:x` would be --upload-pack: it isn't taken as an address at all.
  assert.equal(await normaliseRemote('-u@host:x'), null);
});

test('the git name check: nothing when git knows the email, a note when git makes one up, a problem when it can\'t', async () => {
  const { gitIdentityCheck } = await import('./projects.js');
  const config = path.join(tmp, 'gitconfig-identity');
  const env = { PATH: process.env.PATH, HOME: tmp, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  fs.writeFileSync(config, '[user]\n\tname = Ada\n\temail = ada@example.com\n');
  assert.equal(await gitIdentityCheck({ env, cwd: tmp }), null);

  fs.writeFileSync(config, '');
  const note = await gitIdentityCheck({ env: { ...env, GIT_COMMITTER_NAME: 'Ada' }, cwd: tmp });
  if (note) { // (null where this computer's name gives git a usable email of its own, and EMAIL is set)
    assert.equal(note.ok, true);
    assert.equal(note.warn, true);
    assert.match(note.message, /made up from this computer's name/);
    assert.match(note.message, /git config --global user\.email/);
  }

  fs.writeFileSync(config, '[user]\n\tuseConfigOnly = true\n');
  const problem = await gitIdentityCheck({ env, cwd: tmp });
  assert.equal(problem.ok, false);
  assert.equal(problem.label, 'git name');
  assert.match(problem.message, /^git doesn't know your name and email yet/);
  assert.match(problem.message, /git config --global user\.name "Your Name"/);
});
