// Merging through the app's own routes while something runs in the main line's console: each of the main line's
// consoles notes the merge (the busy one says a restart may be needed), and the merged branch's console, once the
// branch is cleared away, stays with a note among the earlier ones. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const posix = process.platform !== 'win32';

async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

test('merging into the main line through the app notes it in each of its consoles; a merged and closed branch\'s console stays among the earlier ones', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-merge-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    // A branch with work of its own, made with plain git (no Claude needed).
    await git(['branch', 'feature/login'], { cwd: repoDir });
    const side = path.join(dir, 'side');
    await git(['worktree', 'add', '-q', side, 'feature/login'], { cwd: repoDir });
    fs.writeFileSync(path.join(side, 'login.txt'), 'login\n');
    await git(['add', '.'], { cwd: side });
    await git([...ID, 'commit', '-q', '-m', 'Add login'], { cwd: side });
    await git(['worktree', 'remove', '--force', side], { cwd: repoDir });
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });

    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const call = async (u, body) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    };
    const state = async () => (await fetch(url('/state'))).json();
    const consoles = project.chats.consoles;

    // The main line gets a second console, "server", where a long-running program runs (like a dev server).
    const { terminal: serverConsole } = await call('/terminals', { branch: 'main', name: 'server' });
    assert.equal(serverConsole.name, 'server');
    const run = await consoles.start({ command: 'sleep 30', folder: repoDir, branch: 'main', terminal: serverConsole.id });
    await until(() => consoles.get(run.id)?.status === 'running');
    // And the feature branch's console has been used too.
    const { terminal: featureConsole } = await call('/terminals/rename', { branch: 'feature/login', name: 'tests' });

    await call('/merge', { source: 'feature/login', target: 'main' });
    let s = await state();
    const mainConsoles = s.terminals.filter((t) => t.branch === 'main' && !t.gone);
    assert.equal(mainConsoles.length, 2, 'the main line keeps its first console and "server"');
    for (const t of mainConsoles) {
      const note = t.notes.at(-1);
      assert.equal(note.kind, 'merge');
      assert.match(note.text, /^Work from feature\/login was added here\./);
      if (t.id === serverConsole.id) assert.match(note.text, /Running programs may need a restart/);
      else assert.doesNotMatch(note.text, /restart/, 'an idle console needs no warning');
    }

    // The merged branch is cleared away: its console says so and moves among the earlier ones, rather than vanishing.
    await call('/branches/remove', { branch: 'feature/login' });
    s = await state();
    const closed = s.terminals.find((t) => t.id === featureConsole.id);
    assert.ok(closed, 'the closed branch\'s console is still listed');
    assert.equal(closed.gone.merged, true);
    assert.match(closed.notes.at(-1).text, /feature\/login was merged and closed/);
    // The program in the main line's console was not interrupted by any of it.
    assert.equal(consoles.get(run.id).status, 'running');
  } finally {
    project?.chats?.consoles?.endAll();
    server?.close();
    project?.close();
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
