// Run with: npm test
// Autopilot's gathering branch merged into the main line part-way through a run: "Clear merged branches" and "Remove
// branch" leave it alone while tasks' work is still on its way into it (found in the task list audit).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('a gathering branch with work still coming is not offered for clearing, nor removed', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-gather-kept-')));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: work });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'a.txt'), '1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  // The gathering branch holds one finished task's work, and was merged into main already.
  g('checkout', '-q', '-b', 'autopilot/2026-01-01');
  fs.writeFileSync(path.join(work, 'b.txt'), '1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'first task');
  g('checkout', '-q', 'main');
  g('merge', '-q', '--no-ff', '-m', 'take the round', 'autopilot/2026-01-01');
  g('branch', 'feature/slow');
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
    return { ok: res.ok, ...(await res.json()) };
  };
  try {
    // A second task of the round is still being built; its work goes into the gathering branch once done.
    const t = project.tasks.add({ prompt: 'Slow one', base: 'main' });
    Object.assign(t, { status: 'building', branch: 'feature/slow', gatherInto: 'autopilot/2026-01-01', gathered: null });

    const state = await call('/state');
    assert.ok(!state.merged.local.some((b) => b.name === 'autopilot/2026-01-01'), 'not offered for clearing');
    assert.match(state.merged.skipped.find((b) => b.name === 'autopilot/2026-01-01')?.why ?? '', /Autopilot still adds the work of a task/);
    const cleared = await call('/branches/clear-merged', { local: ['autopilot/2026-01-01'], remote: [] });
    assert.deepEqual(cleared.local, []);
    const removed = await call('/branches/remove', { branch: 'autopilot/2026-01-01' });
    assert.equal(removed.ok, false);
    assert.match(removed.error, /Autopilot still adds the work of a task/);
    assert.ok(g('branch', '--list', 'autopilot/2026-01-01').toString().trim(), 'the branch is still there');

    // Once that work is in, it can go.
    Object.assign(t, { status: 'done', gathered: 'merged' });
    const later = await call('/state');
    assert.ok(later.merged.local.some((b) => b.name === 'autopilot/2026-01-01'));
  } finally {
    server.close();
    await project.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
