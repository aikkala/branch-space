// Run with: npm test
// A project opened from its address: the first time it waits for the clone, later it opens from the copy it has and
// gets the latest in the background (an unreachable host can take minutes to give up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const quiet = { log() {}, error() {} };

async function commit(cwd, file, text) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `edit ${file}`], { cwd });
}
const hasBranch = async (cwd, name) => (await git(['rev-parse', '--verify', '-q', `refs/heads/${name}`], { cwd, allowFail: true })).code === 0;

async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

test('a project opened from an address opens from its earlier copy without waiting for the download', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-url-open-'));
  const bare = path.join(dir, 'origin.git');
  const other = path.join(dir, 'other');
  const clone = path.join(dir, 'clone');
  const opts = { cloneDir: clone, dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0 };
  let project;
  let letGo;
  try {
    await git(['init', '-q', '--bare', '-b', 'main', bare]);
    await git(['init', '-q', '-b', 'main', other]);
    await commit(other, 'a.txt', '1');
    await git(['checkout', '-q', '-b', 'first'], { cwd: other });
    await commit(other, 'f.txt', '1');
    await git(['push', '-q', bare, 'main', 'first'], { cwd: other });

    // The first time: the clone and its branches are there once it has opened.
    const errors = [];
    project = await openProject(`file://${bare}`, { ...opts, log: { log() {}, error: (e) => errors.push(e) } });
    assert.ok(await hasBranch(clone, 'first'), 'the first open brings in the remote branches');
    assert.deepEqual(errors, []);
    project.close();
    project = null;

    // Meanwhile a new branch on the shared copy, and the host stops answering: the download hangs until let go.
    await git(['checkout', '-q', '-b', 'later'], { cwd: other });
    await commit(other, 'l.txt', '1');
    await git(['push', '-q', bare, 'later'], { cwd: other });
    const go = path.join(dir, 'go');
    await git(['config', 'remote.origin.uploadpack', `while [ ! -f '${go}' ]; do sleep 0.05; done; git-upload-pack`], { cwd: clone });

    // (Without a background download, opening would wait for the host: let it answer after 8 s so that fails, not hangs.)
    letGo = setTimeout(() => fs.writeFileSync(go, ''), 8000);
    const started = Date.now();
    project = await openProject(`file://${bare}`, { ...opts, log: quiet });
    assert.ok(Date.now() - started < 5000, 'opening did not wait for the download');
    assert.equal(await hasBranch(clone, 'later'), false, 'the download is still waiting for the host');

    // The host answers: the new branch comes in by itself.
    fs.writeFileSync(go, '');
    assert.ok(await until(() => hasBranch(clone, 'later')), 'the background download brought in the new branch');
  } finally {
    clearTimeout(letGo);
    fs.writeFileSync(path.join(dir, 'go'), ''); // never leave a git process waiting
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
