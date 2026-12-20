// Run with: npm test — files and folders git doesn't keep, brought along into a branch's copies (see bringAlong.js):
// copying vs sharing, never overwriting, cleaning up without touching the real shared data, and the results kept
// from a branch's folder (issue #15) leaving brought-along items out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { Chats } from './chat.js';
import { keepOutputs, leftoverFiles } from './outputs.js';
import {
  bringAlong, bringAlongOptions, bringAlongState, broughtPrompt, cleanItems, linkedBringAlong, readBringAlong, readLinkedBringAlong,
  readManifest, releaseBroughtAlong, saveBringAlong, saveLinkedBringAlong,
} from './bringAlong.js';
import { addItem, defaultMode, itemNote, linkedSource, removeItem, setMode, typedPath, unpicked } from '../web/src/bringAlong.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

const write = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) => fs.readFileSync(file, 'utf8');
const isLink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * A project whose .gitignore keeps out .env, data/ and config/local/; also a file never added (notes.txt) and one
 * saved in git (settings.json). A branch `work` is checked out in a copy of its own (a worktree).
 */
async function project() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-bring-'));
  const dir = path.join(tmp, 'project');
  const wt = path.join(tmp, 'worktrees', 'work');
  await git(['init', '-q', '-b', 'main', dir]);
  write(path.join(dir, '.gitignore'), '.env\ndata/\nconfig/local/\nruns/\n');
  write(path.join(dir, 'settings.json'), '{"saved": true}');
  write(path.join(dir, 'script.py'), 'print(1)\n');
  await git(['add', '-A'], { cwd: dir });
  await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: dir });
  await git(['branch', 'work'], { cwd: dir });
  write(path.join(dir, '.env'), 'SECRET=1\n');
  write(path.join(dir, 'data', 'big.bin'), 'BIG DATA');
  write(path.join(dir, 'data', 'sub', 'more.csv'), 'a,b\n');
  write(path.join(dir, 'config', 'local', 'dev.yaml'), 'port: 1\n');
  write(path.join(dir, 'notes.txt'), 'never added');
  await git(['worktree', 'add', '-q', wt, 'work'], { cwd: dir });
  return { tmp, dir, wt, data: path.join(tmp, 'data') };
}

/** Everything under `dir` (git's own folder left out), as { relative path: contents }. */
function snapshot(dir) {
  const out = {};
  const visit = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === '.git') continue;
      if (e.isDirectory()) visit(path.join(abs, e.name), r);
      else out[r] = read(path.join(abs, e.name));
    }
  };
  visit(dir, '');
  return out;
}

test('items are cleaned: paths stay inside the project, folders are shared and files copied by default', async () => {
  const { tmp, dir } = await project();
  try {
    assert.deepEqual(cleanItems(['.env', { path: 'data/' }, { path: '../outside' }, { path: '/etc/passwd' }, { path: '.git/config' }, '.env', { path: './config/local', mode: 'copy' }], dir), [
      { path: '.env', mode: 'copy' },
      { path: 'data', mode: 'share' },
      { path: 'config/local', mode: 'copy' },
    ]);
    const data = path.join(tmp, 'store');
    assert.deepEqual(readBringAlong(data), [], 'nothing until the person picks some');
    saveBringAlong(data, [{ path: '.env' }, { path: 'data', mode: 'copy' }], dir);
    assert.deepEqual(readBringAlong(data), [{ path: '.env', mode: 'copy' }, { path: 'data', mode: 'copy' }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the choices are what the project folder holds that git does not keep; chosen items say how they stand', async () => {
  const { tmp, dir } = await project();
  try {
    const options = await bringAlongOptions(dir);
    assert.deepEqual(options.map((o) => o.path), ['.env', 'config', 'config/local', 'data', 'notes.txt']);
    assert.equal(options.find((o) => o.path === 'data').kind, 'folder');
    assert.equal(options.find((o) => o.path === '.env').kind, 'file');
    const state = await bringAlongState(dir, cleanItems(['.env', 'settings.json', 'gone.txt'], dir));
    assert.deepEqual(state.map((s) => [s.path, s.exists, s.saved]), [['.env', true, false], ['settings.json', true, true], ['gone.txt', false, false]]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copied items are the copy\'s own; shared ones link to the real ones in the project folder', async () => {
  const { tmp, dir, wt } = await project();
  try {
    const items = cleanItems(['.env', 'data', { path: 'config/local', mode: 'copy' }, { path: 'notes.txt', mode: 'share' }], dir);
    const result = await bringAlong({ projectPath: dir, folder: wt, items });
    assert.deepEqual(result.brought, items);
    assert.deepEqual(result.skipped, []);
    // Copied: the same contents, but changing it in the copy leaves the project's one alone.
    assert.equal(isLink(path.join(wt, '.env')), false);
    assert.equal(read(path.join(wt, '.env')), 'SECRET=1\n');
    write(path.join(wt, '.env'), 'SECRET=changed\n');
    assert.equal(read(path.join(dir, '.env')), 'SECRET=1\n');
    assert.equal(read(path.join(wt, 'config', 'local', 'dev.yaml')), 'port: 1\n');
    assert.equal(isLink(path.join(wt, 'config', 'local')), false);
    // Shared: a link to the real folder (no copy is made), so writing there changes the real one.
    assert.equal(isLink(path.join(wt, 'data')), true);
    assert.equal(fs.realpathSync(path.join(wt, 'data')), fs.realpathSync(path.join(dir, 'data')));
    assert.equal(read(path.join(wt, 'data', 'sub', 'more.csv')), 'a,b\n');
    write(path.join(wt, 'notes.txt'), 'written through the link');
    assert.equal(read(path.join(dir, 'notes.txt')), 'written through the link');
    assert.equal(readManifest(wt).length, 4);
    // Claude is told what was brought, and which items are the person's real ones.
    const told = broughtPrompt(wt).join('\n');
    assert.match(told, /Copied .*`\.env`.*`config\/local`/);
    assert.match(told, /Shared .*changes the person's own files.*`data`.*`notes\.txt`/);
    assert.match(told, /Never commit them/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('nothing in the copy is overwritten; items missing or saved in git are skipped; never into the project itself', async () => {
  const { tmp, dir, wt } = await project();
  try {
    write(path.join(wt, '.env'), 'ALREADY=here\n');
    write(path.join(wt, 'data', 'own.txt'), 'the copy\'s own data folder');
    const items = cleanItems(['.env', 'data', 'settings.json', 'missing.txt', 'notes.txt'], dir);
    const result = await bringAlong({ projectPath: dir, folder: wt, items });
    assert.deepEqual(result.brought, [{ path: 'notes.txt', mode: 'copy' }]);
    assert.deepEqual(result.skipped, [
      { path: '.env', why: 'there' },
      { path: 'data', why: 'there' },
      { path: 'settings.json', why: 'saved' },
      { path: 'missing.txt', why: 'missing' },
    ]);
    assert.equal(read(path.join(wt, '.env')), 'ALREADY=here\n');
    assert.equal(isLink(path.join(wt, 'data')), false);
    assert.deepEqual(fs.readdirSync(path.join(wt, 'data')), ['own.txt']);
    // A second time brings nothing new and still overwrites nothing.
    write(path.join(wt, 'notes.txt'), 'changed in the copy');
    const again = await bringAlong({ projectPath: dir, folder: wt, items });
    assert.deepEqual(again.brought, []);
    assert.equal(read(path.join(wt, 'notes.txt')), 'changed in the copy');
    // The project folder itself is never "brought into".
    const before = snapshot(dir);
    assert.deepEqual((await bringAlong({ projectPath: dir, folder: dir, items })).brought, []);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a shared folder does not show as a new file in the copy, and the project folder sees no change', async () => {
  const { tmp, dir, wt } = await project();
  try {
    const status = async (cwd) => (await git(['status', '--porcelain'], { cwd })).stdout;
    const mainBefore = await status(dir);
    await bringAlong({ projectPath: dir, folder: wt, items: cleanItems(['.env', 'data'], dir) });
    assert.equal(await status(wt), '', 'git sees nothing new in the copy (a link is not matched by "data/")');
    assert.equal(await status(dir), mainBefore);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cleaning up a copy never touches the real shared data, however the copy goes', async () => {
  const { tmp, dir, wt } = await project();
  try {
    const before = snapshot(path.join(dir, 'data'));
    const items = cleanItems(['data', '.env'], dir);
    // 1. Released: the link goes, the real folder stays as it was.
    await bringAlong({ projectPath: dir, folder: wt, items });
    const released = releaseBroughtAlong(wt);
    assert.deepEqual(released.unlinked, ['data']);
    assert.deepEqual(released.removed, ['.env']);
    assert.equal(fs.existsSync(path.join(wt, 'data')), false);
    assert.equal(fs.existsSync(path.join(wt, '.env')), false);
    assert.deepEqual(snapshot(path.join(dir, 'data')), before);
    assert.equal(read(path.join(dir, '.env')), 'SECRET=1\n');
    // 2. Removed by git with the link still there (git doesn't follow it either).
    await bringAlong({ projectPath: dir, folder: wt, items });
    await git(['worktree', 'remove', '--force', wt], { cwd: dir });
    assert.equal(fs.existsSync(wt), false);
    assert.deepEqual(snapshot(path.join(dir, 'data')), before);
    // 3. Removing the branch (Branch Space's "Remove", with its results kept first).
    await git(['worktree', 'add', '-q', wt, 'work'], { cwd: dir });
    await bringAlong({ projectPath: dir, folder: wt, items });
    const repo = new Repo(dir);
    await repo.removeBranch('work', { ownWorktrees: path.dirname(wt), beforeRemove: (folder) => keepOutputs(folder, path.join(tmp, 'kept')) });
    assert.equal(fs.existsSync(wt), false);
    assert.deepEqual(snapshot(path.join(dir, 'data')), before);
    assert.equal(fs.existsSync(path.join(tmp, 'kept')), false, 'nothing brought along was kept as a result');
    // 4. Deleted as a plain folder (Node does not follow links either).
    await git(['worktree', 'add', '-q', '-b', 'again', wt], { cwd: dir });
    await bringAlong({ projectPath: dir, folder: wt, items });
    fs.rmSync(wt, { recursive: true, force: true });
    assert.deepEqual(snapshot(path.join(dir, 'data')), before);
    assert.equal(read(path.join(dir, '.env')), 'SECRET=1\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('results kept from a copy (issue #15) leave brought-along items out: only what the run created or changed counts', async () => {
  const { tmp, dir, wt, data } = await project();
  try {
    const realData = snapshot(path.join(dir, 'data'));
    await bringAlong({ projectPath: dir, folder: wt, items: cleanItems(['.env', 'data', { path: 'config/local', mode: 'copy' }, 'notes.txt'], dir) });
    // What the run did: wrote results, added a file to a copied folder, changed a copied file.
    write(path.join(wt, 'runs', 'report.html'), '<h1>report</h1>');
    write(path.join(wt, 'config', 'local', 'made-by-run.yaml'), 'new: 1\n');
    await new Promise((r) => setTimeout(r, 20));
    write(path.join(wt, 'notes.txt'), 'changed by the run');
    const kept = await keepOutputs(wt, data);
    assert.deepEqual(snapshot(data), {
      'config/local/made-by-run.yaml': 'new: 1\n',
      'notes.txt': 'changed by the run',
      'runs/report.html': '<h1>report</h1>',
    });
    assert.deepEqual(kept.paths.sort(), ['config', 'notes.txt', 'runs']);
    // The unchanged copies (.env, config/local/dev.yaml) are gone, not kept; the shared folder only lost its link.
    assert.deepEqual(await leftoverFiles(wt), []);
    assert.equal(fs.existsSync(path.join(wt, 'data')), false);
    assert.deepEqual(snapshot(path.join(dir, 'data')), realData);
    assert.equal(read(path.join(dir, '.env')), 'SECRET=1\n');
    assert.equal(read(path.join(dir, 'config', 'local', 'dev.yaml')), 'port: 1\n');
    assert.equal(read(path.join(dir, 'notes.txt')), 'never added');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** A stand-in for claude: notes what it found in its folder, writes work, and adds a file into the copied config. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
cat > /dev/null
echo "$*" > "${dir}/args"
{ [ -L data ] && echo "data: link"; [ -f .env ] && echo "env: $(cat .env)"; [ -f notes.txt ] && echo "notes: here"; } > "${dir}/seen"
echo work > work.txt
mkdir -p config/local && echo new > config/local/made-by-run.yaml
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"All done"}'
`, { mode: 0o755 });
  return fake;
}

test('Claude\'s work gets the items; afterwards none is saved into the branch or kept as a result, and the real data stays', async () => {
  const { tmp, dir } = await project();
  const before = process.env.CLAUDE_BIN;
  process.env.CLAUDE_BIN = fakeClaude(tmp);
  try {
    const store = path.join(tmp, 'store');
    // notes.txt is not ignored by git: as a copy, it must still never be saved into the branch.
    saveBringAlong(store, ['.env', 'data', { path: 'config/local', mode: 'copy' }, 'notes.txt'], dir);
    const jobs = new Jobs(new Repo(dir), store);
    const done = new Promise((resolve) => jobs.on('job', (j) => j.status !== 'running' && resolve(j)));
    await jobs.start({ branch: 'feature/x', base: 'main', prompt: 'do it' });
    const job = await done;
    assert.equal(job.status, 'done', job.summary);
    assert.equal(read(path.join(tmp, 'seen')), 'data: link\nenv: SECRET=1\nnotes: here\n');
    const files = (await git(['ls-tree', '-r', '--name-only', 'feature/x'], { cwd: dir })).stdout.split('\n').filter(Boolean);
    assert.ok(files.includes('work.txt'), 'the work is saved');
    for (const f of files) assert.ok(!/^(\.env|data|notes\.txt|config\/local\/dev\.yaml)/.test(f), `${f} must not be saved into the branch`);
    // Only what the run created is kept as a result.
    assert.deepEqual(snapshot(path.join(store, 'outputs', 'feature_x')), { 'config/local/made-by-run.yaml': 'new\n' });
    assert.equal(read(path.join(dir, 'data', 'big.bin')), 'BIG DATA');
    assert.equal(read(path.join(dir, '.env')), 'SECRET=1\n');
    // Claude was told what was brought along.
    assert.match(read(path.join(tmp, 'args')), /brought into this folder from the project's own folder/);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_BIN;
    else process.env.CLAUDE_BIN = before;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a branch chat\'s commands run in a copy with the items; the main chat\'s stay in the project folder', async () => {
  const { tmp, dir } = await project();
  try {
    const store = path.join(tmp, 'store');
    saveBringAlong(store, ['.env', 'data'], dir);
    await git(['branch', 'other'], { cwd: dir });
    const chats = new Chats(new Repo(dir), store, { bin: fakeClaude(tmp) });
    chats.get('main').defaultBranch = 'main';
    chats.get('other').defaultBranch = 'main';
    const before = snapshot(dir);
    assert.equal(await chats.runFolder('main'), dir);
    const copy = await chats.runFolder('other');
    assert.notEqual(copy, dir);
    assert.equal(read(path.join(copy, '.env')), 'SECRET=1\n');
    assert.equal(isLink(path.join(copy, 'data')), true);
    // Clearing the copy away keeps nothing brought along and leaves the project folder as it was.
    await chats.keepRunOutputs('other');
    await chats.removeFolder(copy);
    assert.equal(fs.existsSync(copy), false);
    assert.deepEqual(snapshot(dir), before);
    assert.equal(fs.existsSync(path.join(store, 'outputs', 'other')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the settings page helpers: typed places, adding, switching and notes', () => {
  assert.equal(typedPath(' ./data/models/ '), 'data/models');
  for (const bad of ['', '/etc/passwd', '../x', 'C:\\x', '~/x', '.git/config']) assert.equal(typedPath(bad), null, bad);
  assert.equal(defaultMode('folder'), 'share');
  assert.equal(defaultMode('file'), 'copy');
  let items = addItem([], '.env', 'file');
  items = addItem(items, 'data', 'folder');
  items = addItem(items, 'data', 'folder');
  items = addItem(items, 'typed/place');
  assert.deepEqual(items, [{ path: '.env', mode: 'copy' }, { path: 'data', mode: 'share' }, { path: 'typed/place' }]);
  items = setMode(items, 'data', 'copy');
  assert.equal(items[1].mode, 'copy');
  assert.deepEqual(removeItem(items, '.env').map((i) => i.path), ['data', 'typed/place']);
  assert.deepEqual(unpicked([{ path: '.env' }, { path: 'other' }], items).map((o) => o.path), ['other']);
  assert.match(itemNote({ exists: true, saved: false, mode: 'share' }).text, /changes the real one in your project folder/);
  assert.equal(itemNote({ exists: true, saved: false, mode: 'share' }).warn, true);
  assert.equal(itemNote({ exists: true, saved: false, mode: 'copy' }).warn, false);
  assert.match(itemNote({ exists: false }).text, /isn’t in your project folder/);
  assert.match(itemNote({ exists: true, saved: true }).text, /saved with the project already/);
});

test('a shared node_modules says that installing in a copy changes your own packages; other shared folders do not', () => {
  const nm = itemNote({ path: 'node_modules', exists: true, saved: false, mode: 'share' });
  assert.equal(nm.warn, true);
  assert.match(nm.text, /changes the real one in your project folder\. Installing packages in a copy \(npm, pnpm, yarn\) changes your own installed packages/);
  assert.match(itemNote({ path: 'web/node_modules', exists: true, saved: false, mode: 'share' }).text, /Installing packages in a copy/);
  assert.doesNotMatch(itemNote({ path: 'data', exists: true, saved: false, mode: 'share' }).text, /Installing packages/);
  // Copied, each copy has its own: nothing to add.
  assert.doesNotMatch(itemNote({ path: 'node_modules', exists: true, saved: false, mode: 'copy' }).text, /Installing packages/);
});

test("a linked project's list: its own Branch Space one when it has one, else the one set for it in this project", async () => {
  const { tmp, dir, wt } = await project();
  try {
    const here = path.join(tmp, 'here-data');
    const own = path.join(tmp, 'own-data');
    assert.deepEqual(linkedBringAlong({ ownDataDir: own, dataDir: here, depPath: dir }), { items: [], from: 'here' });
    // Set here: per linked project, with the usual way for each (a folder shared, a file copied).
    assert.deepEqual(saveLinkedBringAlong(here, dir, ['.env', 'data', '../outside']), [{ path: '.env', mode: 'copy' }, { path: 'data', mode: 'share' }]);
    saveLinkedBringAlong(here, path.join(tmp, 'other'), ['.env']);
    assert.deepEqual(Object.keys(readLinkedBringAlong(here)).sort(), [dir, path.join(tmp, 'other')].sort());
    assert.deepEqual(linkedBringAlong({ ownDataDir: own, dataDir: here, depPath: dir }).items.map((i) => i.path), ['.env', 'data']);
    // The linked project's own list wins.
    saveBringAlong(own, ['config/local'], dir);
    assert.deepEqual(linkedBringAlong({ ownDataDir: own, dataDir: here, depPath: dir }), { items: [{ path: 'config/local', mode: 'share' }], from: 'own' });
    // An empty list forgets it.
    saveLinkedBringAlong(here, dir, []);
    assert.equal(readLinkedBringAlong(here)[dir], undefined);

    // What Claude is told about another project's copy names that project's own folder.
    await bringAlong({ projectPath: dir, folder: wt, items: ['.env', 'data'] });
    const told = broughtPrompt(wt, { name: 'lib' }).join('\n');
    assert.match(told, /brought into this copy of lib from lib's own folder/);
    assert.match(told, /Shared \(links to the real ones in lib's own folder/);
    releaseBroughtAlong(wt);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the settings page for linked projects: notes name that project's folder and say where its list comes from", () => {
  assert.match(itemNote({ exists: true, mode: 'share' }, 'the lib folder').text, /changes the real one in the lib folder/);
  assert.match(itemNote({ exists: false }, 'the lib folder').text, /isn’t in the lib folder/);
  assert.match(itemNote({ exists: true, mode: 'copy' }).text, /your project folder/);
  assert.match(linkedSource({ name: 'lib', from: 'own' }), /own list in its own Settings.*Open lib in Branch Space to change it/);
  assert.match(linkedSource({ name: 'lib', from: 'here' }), /pick here what to bring into its copies/);
  assert.match(linkedSource({ name: 'lib', path: '/x/lib', missing: true }), /can’t be found/);
});
