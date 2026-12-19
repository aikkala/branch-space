// Run with: npm test — "Send this branch to GitHub" from a branch's side panel (POST /send-branch, POST /branch-copy in
// server/project.js, BranchCopy in web/src/SidePanel.jsx): the server action refuses the main line, the customised
// copy, a branch Claude is working on, a branch that isn't here and a second send while one is under way, so it is
// never a way around "Send main" or "Suggest"; the panel's check asks the shared copy what it has of the branch now,
// not as last downloaded; and the panel's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { STATE_DIR } from './projects.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const sha = async (cwd, ref) => (await git(['rev-parse', '--verify', '-q', ref], { cwd, allowFail: true })).stdout.trim();
const commit = async (cwd, file, text) => {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', `change ${file}`], { cwd });
};

/** A shared copy (`origin`, a bare folder), the project here (`work`) with main sent there, and a branch `idea` that isn't. */
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-send-branch-'));
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  await git(['init', '-q', '--bare', '-b', 'main', origin]);
  await git(['clone', '-q', origin, work]);
  await git(['checkout', '-q', '-b', 'main'], { cwd: work });
  await commit(work, 'a.txt', 'a');
  await git(['push', '-q', 'origin', 'main'], { cwd: work });
  await git(['checkout', '-q', '-b', 'idea'], { cwd: work });
  await commit(work, 'idea.txt', 'an idea');
  await git(['checkout', '-q', 'main'], { cwd: work });
  return { dir, origin, work };
}

async function serve(work, dir) {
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
  return { project, call, close: () => { server.close(); project.close(); } };
}

async function withProject(fn) {
  const s = await setup();
  const served = await serve(s.work, s.dir);
  try {
    await fn({ ...s, ...served });
  } finally {
    served.close();
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
}

test('sends a branch on its own, and leaves the main line alone', async () => {
  await withProject(async ({ call, work, origin }) => {
    const mainThere = await sha(origin, 'refs/heads/main');
    const res = await call('/send-branch', { branch: 'idea' });
    assert.equal(res.status, 200, res.error);
    assert.equal(await sha(origin, 'refs/heads/idea'), await sha(work, 'refs/heads/idea'));
    assert.equal(await sha(origin, 'refs/heads/main'), mainThere);
  });
});

test('refuses a branch that isn\'t here, and the main line (that is "Send main")', async () => {
  await withProject(async ({ call, origin }) => {
    const none = await call('/send-branch', { branch: 'nope' });
    assert.equal(none.status, 400);
    assert.match(none.error, /no branch called 'nope'/);
    assert.equal((await call('/send-branch', {})).status, 400, 'no branch given');
    const main = await call('/send-branch', { branch: 'main' });
    assert.equal(main.status, 400);
    assert.match(main.error, /main line.*Send main/);
    assert.equal((await call('/branch-copy', { branch: 'main' })).status, 400, 'nor is it offered in the panel');
    assert.equal(await sha(origin, 'refs/heads/nope'), '');
  });
});

test('refuses a branch Claude is working on', async () => {
  await withProject(async ({ call, project, origin }) => {
    project.jobs.jobs.set('idea', { branch: 'idea', status: 'running' });
    try {
      const res = await call('/send-branch', { branch: 'idea' });
      assert.equal(res.status, 400);
      assert.match(res.error, /Claude is still working on 'idea'/);
      assert.equal(await sha(origin, 'refs/heads/idea'), '', 'nothing was sent');
    } finally {
      project.jobs.jobs.delete('idea');
    }
  });
});

test('refuses the customised copy of Branch Space: "Suggest" is the way out there', async () => {
  await withProject(async ({ call, work, origin }) => {
    // The record of the customisation in progress, in the test's own Branch Space folder (never the real one).
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const record = path.join(STATE_DIR, 'customisation.json');
    const had = fs.existsSync(record) ? fs.readFileSync(record) : null;
    fs.writeFileSync(record, JSON.stringify({ path: work }));
    try {
      const res = await call('/send-branch', { branch: 'idea' });
      assert.equal(res.status, 400);
      assert.match(res.error, /customised copy.*Suggest this to Branch Space/);
      assert.equal((await call('/branch-copy', { branch: 'idea' })).status, 400);
      assert.equal(await sha(origin, 'refs/heads/idea'), '', 'nothing was sent');
    } finally {
      if (had) fs.writeFileSync(record, had);
      else fs.rmSync(record, { force: true });
    }
  });
});

test('refuses a second send of the same branch while the first is under way', async () => {
  await withProject(async ({ call, origin, dir, work }) => {
    // The shared copy takes its time: its hook waits until the test lets it go on.
    const started = path.join(dir, 'push-started');
    const go = path.join(dir, 'push-go');
    const hook = path.join(origin, 'hooks', 'pre-receive');
    fs.writeFileSync(hook, `#!/bin/sh\ncat >/dev/null\ntouch '${started}'\ni=0\nwhile [ ! -e '${go}' ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done\nexit 0\n`);
    fs.chmodSync(hook, 0o755);
    const first = call('/send-branch', { branch: 'idea' });
    for (let i = 0; i < 300 && !fs.existsSync(started); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(fs.existsSync(started), 'the first send reached the shared copy');
    const second = await call('/send-branch', { branch: 'idea' });
    assert.equal(second.status, 400);
    assert.match(second.error, /idea is being sent already/);
    fs.writeFileSync(go, '');
    const done = await first;
    assert.equal(done.status, 200, done.error);
    assert.equal(await sha(origin, 'refs/heads/idea'), await sha(work, 'refs/heads/idea'));
  });
}, { skip: process.platform === 'win32' && 'needs a shell hook' });

test('the panel\'s check asks the shared copy what it has now, not as last downloaded', async () => {
  await withProject(async ({ call, dir, origin, work }) => {
    // Not on the shared copy yet, and not on GitHub (so nobody to ask who can see it).
    const fresh = await call('/branch-copy', { branch: 'idea' });
    assert.equal(fresh.status, 200, fresh.error);
    assert.equal(fresh.shared.missing, true);
    assert.equal(fresh.shared.checked, true);
    assert.equal(fresh.visibility, null);

    // Sent from another computer since: this copy's last download doesn't know.
    const other = path.join(dir, 'other');
    await git(['clone', '-q', origin, other]);
    await git(['fetch', '-q', path.join(work), 'idea:idea'], { cwd: other });
    await git(['checkout', '-q', 'idea'], { cwd: other });
    await commit(other, 'elsewhere.txt', 'from the other computer');
    await git(['push', '-q', 'origin', 'idea'], { cwd: other });
    await git(['checkout', '-q', 'idea'], { cwd: work });
    await commit(work, 'here.txt', 'from here');
    await git(['checkout', '-q', 'main'], { cwd: work });
    assert.equal((await call('/details?branch=idea')).shared.missing, true, 'the details are as last downloaded');
    const checked = await call('/branch-copy', { branch: 'idea' });
    assert.deepEqual(
      { missing: checked.shared.missing, ahead: checked.shared.ahead, behind: checked.shared.behind },
      { missing: false, ahead: 1, behind: 1 },
      'both sides have changed: nothing is offered to send',
    );
    assert.equal((await call('/details?branch=idea')).shared.behind, 1, 'and the details now know it too');

    // Removed there since: the old copy is forgotten.
    await git(['push', '-q', 'origin', '--delete', 'idea'], { cwd: other });
    const gone = await call('/branch-copy', { branch: 'idea' });
    assert.equal(gone.shared.missing, true);
    assert.equal(await sha(work, 'refs/remotes/origin/idea'), '');
  });
});

test('the shared copy can\'t be reached: the panel falls back to the last download', async () => {
  await withProject(async ({ call, origin }) => {
    fs.renameSync(origin, `${origin}-away`);
    const res = await call('/branch-copy', { branch: 'idea' });
    assert.equal(res.status, 200, res.error);
    assert.equal(res.shared.checked, false);
    assert.equal(res.shared.missing, true);
  });
});

/** The panel's BranchCopy and WhoSeesBranch rendered to HTML (null when the development packages aren't installed). */
async function render(list) {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const mod = await server.ssrLoadModule('/web/src/SidePanel.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    return list.map(([name, props]) => renderToStaticMarkup(createElement(mod[name], props)));
  } finally {
    await server.close();
  }
}

test('the panel\'s words: spaces kept, who will see it said, and no send before GitHub has been asked', async (t) => {
  const state = { defaultBranch: 'main', prs: {}, vsDefault: {} };
  const cmp = (extra) => ({ remote: 'origin', label: 'GitHub', ahead: 0, behind: 0, missing: false, ...extra });
  const html = await render([
    ['BranchCopy', { branch: 'idea', cmp: cmp({ ahead: 1, behind: 2 }), state, onSend() {} }],
    ['BranchCopy', { branch: 'idea', cmp: cmp({ missing: true }), state, onSend() {} }],
    ['WhoSeesBranch', { visibility: 'public', where: 'GitHub' }],
    ['WhoSeesBranch', { visibility: 'private', where: 'GitHub' }],
    ['WhoSeesBranch', { visibility: null, where: 'GitHub' }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&#x27;/g, "'");
  const [diverged, missing, pub, priv, unknown] = html;
  assert.match(text(diverged), /press Bring in GitHub's changes at the top before sending it/);
  assert.doesNotMatch(diverged, /<button/, 'both sides changed: nothing to send');
  assert.match(text(missing), /Checking GitHub…/);
  assert.match(missing, /<button[^>]*disabled/, 'not sent before GitHub has been asked what it has');
  assert.match(text(pub), /public on GitHub: once sent, anyone on the internet can see this branch/);
  assert.match(pub, /branch-copy-public/);
  assert.match(text(priv), /only people who can see the project there/);
  assert.match(text(unknown), /everyone who can see the project on GitHub/);
});
