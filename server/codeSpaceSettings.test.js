// Run with: npm test — Settings → Project → Code Space: pausing the upkeep of the descriptions in jobs
// (readCodeSpaceUpkeep, codeSpacePrompt, Jobs.codeSpaceCheck) and "Remove Code Space from this project…" (the
// /codespace/remove routes in project.js, Repo.removeFolderOnNewBranch, Repo.branchesChanging).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codeSpacePrompt, readCodeSpaceUpkeep, saveCodeSpaceUpkeep, CODE_SPACE_SETTINGS_FILE } from './codespace.js';
import { systemPrompt } from './jobs.js';

test('the upkeep setting is on by default, kept in the project\'s storage, and its file goes when back on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cs-upkeep-'));
  try {
    assert.equal(readCodeSpaceUpkeep(dir), true);
    assert.equal(readCodeSpaceUpkeep(null), true);
    assert.equal(saveCodeSpaceUpkeep(dir, false), false);
    assert.equal(readCodeSpaceUpkeep(dir), false);
    assert.ok(fs.existsSync(path.join(dir, CODE_SPACE_SETTINGS_FILE)));
    assert.equal(saveCodeSpaceUpkeep(dir, true), true);
    assert.equal(readCodeSpaceUpkeep(dir), true);
    assert.ok(!fs.existsSync(path.join(dir, CODE_SPACE_SETTINGS_FILE)));
    fs.writeFileSync(path.join(dir, CODE_SPACE_SETTINGS_FILE), 'not json');
    assert.equal(readCodeSpaceUpkeep(dir), true, 'a broken file reads as the default');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('upkeep off: jobs get no Code Space section even with the folder there; on: exactly as before', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cs-prompt-'));
  try {
    fs.mkdirSync(path.join(dir, '.branch-space', 'code'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.branch-space', 'system.yaml'), 'summary: x\n');
    const on = codeSpacePrompt(dir);
    assert.ok(on.join('\n').includes('This project describes its code in the `.branch-space/` folder'));
    assert.deepEqual(codeSpacePrompt(dir, { upkeep: true }), on, 'on is the default');
    assert.deepEqual(codeSpacePrompt(dir, { upkeep: false }), []);

    const job = { kind: 'task', branch: 'feature/x', base: 'main', worktree: dir, prompt: 'Do it' };
    assert.match(systemPrompt(job), /describes its code in the `\.branch-space\/` folder/);
    assert.equal(systemPrompt(job, { codeSpaceUpkeep: true }), systemPrompt(job));
    assert.doesNotMatch(systemPrompt(job, { codeSpaceUpkeep: false }), /describes its code in the `\.branch-space\/` folder/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the job-end check is gated on the setting in one place (Jobs.codeSpaceCheck)', () => {
  const src = fs.readFileSync(new URL('./jobs.js', import.meta.url), 'utf8');
  const check = src.slice(src.indexOf('  async codeSpaceCheck(job, code) {'), src.indexOf('  async afterCodeSpaceCheck('));
  assert.match(check, /if \(!readCodeSpaceUpkeep\(this\.dataDir\)\) return false;/);
});

/** A project with a map on main, an extra branch changing a description, one only adding evidence, and a test server. */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cs-remove-')));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: work, encoding: 'utf8' });
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(work, f)), { recursive: true });
    fs.writeFileSync(path.join(work, f), text);
  };
  g('init', '-q', '-b', 'main');
  write('src/a.js', 'export const a = 1;\n');
  write('.branch-space/system.yaml', 'summary: A test project.\n');
  write('.branch-space/code/src/a.js.yaml', 'description: A.\n');
  write('.branch-space/evidence/old.yaml', 'done: []\n');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  g('checkout', '-q', '-b', 'feature/describes');
  write('.branch-space/code/src/a.js.yaml', 'description: A, better.\n');
  g('commit', '-q', '-am', 'better');
  g('checkout', '-q', '-b', 'feature/evidence', 'main');
  write('.branch-space/evidence/feature_evidence.yaml', 'done: []\n');
  write('src/a.js', 'export const a = 2;\n');
  g('add', '.');
  g('commit', '-q', '-m', 'evidence only');
  g('checkout', '-q', 'main');
  const { openProject } = await import('./project.js');
  const express = (await import('express')).default;
  const project = await openProject(work, { dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, log: { log() {}, error() {} } });
  const app = express();
  app.use(express.json());
  app.use('/', project.router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, body) => {
    const res = await fetch(`${base}${url}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  const cleanup = () => {
    server.close();
    project.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, work, g, call, cleanup };
}

test('the settings route reads and saves the upkeep switch, never touching the repo', async () => {
  const { dir, g, call, cleanup } = await setup();
  try {
    const head = g('rev-parse', 'main');
    assert.deepEqual(await call('/codespace/settings'), { status: 200, base: 'main', upkeep: true, hasMap: true });
    assert.equal((await call('/codespace/settings', { upkeep: false })).upkeep, false);
    assert.equal(readCodeSpaceUpkeep(path.join(dir, 'data')), false);
    assert.equal((await call('/codespace/settings')).upkeep, false);
    assert.equal((await call('/codespace/settings', { upkeep: 'nope' })).status, 400);
    assert.equal((await call('/codespace/settings', { upkeep: true })).upkeep, true);
    assert.equal(g('rev-parse', 'main'), head);
    assert.equal(g('status', '--porcelain'), '');
  } finally {
    cleanup();
  }
});

test('removing Code Space makes code-space/remove (then -2) from the main line with only .branch-space/ deleted', async () => {
  const { work, g, call, cleanup } = await setup();
  try {
    const head = g('rev-parse', 'main');
    const preview = await call('/codespace/remove');
    assert.equal(preview.branch, 'code-space/remove');
    assert.equal(preview.hasMap, true);
    assert.deepEqual(preview.touching, ['feature/describes'], 'a branch only adding evidence files would not clash');

    const made = await call('/codespace/remove', {});
    assert.deepEqual(made, { status: 200, branch: 'code-space/remove', base: 'main' });
    assert.equal(g('rev-parse', 'code-space/remove^'), head, 'one commit on top of the main line');
    assert.equal(g('log', '-1', '--format=%s', 'code-space/remove').trim(), 'Remove Code Space descriptions');
    const changes = g('diff', '--name-status', 'main', 'code-space/remove').trim().split('\n').sort();
    assert.deepEqual(changes, [
      'D\t.branch-space/code/src/a.js.yaml',
      'D\t.branch-space/evidence/old.yaml',
      'D\t.branch-space/system.yaml',
    ]);
    assert.equal(g('ls-tree', '-r', '--name-only', 'code-space/remove').trim(), 'src/a.js');
    // The main line, the checked-out folder and git's list of files there are untouched.
    assert.equal(g('rev-parse', 'main'), head);
    assert.equal(g('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.equal(g('status', '--porcelain'), '');
    assert.ok(fs.existsSync(path.join(work, '.branch-space', 'system.yaml')));

    assert.equal((await call('/codespace/remove')).branch, 'code-space/remove-2');
    assert.equal((await call('/codespace/remove', {})).branch, 'code-space/remove-2');
    assert.equal(g('rev-parse', 'code-space/remove-2^'), head);
    assert.equal(g('rev-parse', 'main'), head);
  } finally {
    cleanup();
  }
});

test('removing refuses when the main line has no .branch-space/ folder, and makes no branch', async () => {
  const { g, call, cleanup } = await setup();
  try {
    g('rm', '-r', '-q', '.branch-space');
    g('commit', '-q', '-m', 'gone');
    assert.equal((await call('/codespace/remove')).hasMap, false);
    const res = await call('/codespace/remove', {});
    assert.notEqual(res.status, 200);
    assert.match(res.error, /no \.branch-space\/ folder/);
    assert.equal(g('branch', '--list', 'code-space/*').trim(), '');
  } finally {
    cleanup();
  }
});

test('the confirmation counts the other branches whose merge would conflict', async () => {
  const { clashWords, NO_MAP_TITLE } = await import('../web/src/codeSpaceSettings.js');
  assert.equal(clashWords([]), null);
  assert.match(clashWords(['a']), /^1 other open branch has changes under \.branch-space\/.*merging it after the removal will conflict\.$/);
  assert.match(clashWords(['a', 'b']), /^2 other open branches have .*merging them after the removal will conflict\.$/);
  assert.match(NO_MAP_TITLE, /described from the Code Space view/);
});
