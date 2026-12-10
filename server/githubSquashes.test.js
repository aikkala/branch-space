// Run with: npm test — PRs accepted with "Squash and merge" on GitHub's website are remembered as combined steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { GithubOverview } from './github.js';
import { GithubSquashes, followedHere, squashVerdict } from './githubSquashes.js';
import { Squashes } from './squash.js';
import { openProject } from './project.js';

const sha = async (cwd, ref) => (await git(['rev-parse', ref], { cwd })).stdout.trim();
async function commit(cwd, file, text, message) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git(['commit', '-q', '-m', message], { cwd });
}

/**
 * "GitHub" (a bare repository) with three PRs' worth of branches, the place where its website's buttons are pressed
 * (`web`), and the person's folder (`work`), cloned before anything was accepted.
 */
async function setup() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-ghsquash-')));
  const [bare, web, work] = ['hub.git', 'web', 'work'].map((n) => path.join(dir, n));
  await git(['init', '-q', '--bare', '-b', 'main', bare]);
  await git(['init', '-q', '-b', 'main', web]);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) await git(['config', k, v], { cwd: web });
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  await commit(web, 'a.txt', lines.join('\n'), 'start');
  const branch = async (name, steps) => {
    await git(['checkout', '-q', '-b', name, 'main'], { cwd: web });
    for (const [file, text, message] of steps) await commit(web, file, text, message);
    await git(['push', '-q', bare, name], { cwd: web });
    await git(['checkout', '-q', 'main'], { cwd: web });
  };
  // `dark` changes the same line twice, so its last step touches as many lines as the whole branch does.
  await branch('dark', [['a.txt', ['first try', ...lines.slice(1)].join('\n'), 'Try it'], ['a.txt', ['dark', ...lines.slice(1)].join('\n'), 'Do it']]);
  await branch('single', [['one.txt', '1', 'Add one']]);
  await branch('other', [['o1.txt', '1', 'Add o1'], ['o2.txt', '1', 'Add o2']]);
  await git(['push', '-q', bare, 'main'], { cwd: web });
  await git(['clone', '-q', bare, work]);
  // Meanwhile the main line got something of its own, elsewhere in the same file.
  await commit(web, 'a.txt', [...lines, 'the end'].join('\n'), 'Other work');
  const press = {
    squash: async (name, message) => {
      await git(['merge', '-q', '--squash', name], { cwd: web });
      await git(['commit', '-q', '-m', message], { cwd: web });
    },
    merge: async (name, message) => git(['merge', '-q', '--no-ff', '-m', message, name], { cwd: web }),
    rebase: async (name) => {
      await git(['checkout', '-q', '--detach', name], { cwd: web });
      await git(['rebase', '-q', '--force-rebase', 'main'], { cwd: web });
      const at = await sha(web, 'HEAD');
      await git(['checkout', '-q', 'main'], { cwd: web });
      await git(['merge', '-q', '--ff-only', at], { cwd: web });
    },
  };
  const accept = async (how, name, message) => {
    await press[how](name, message);
    await git(['push', '-q', bare, 'main'], { cwd: web });
    return { commit: await sha(web, 'main'), head: await sha(web, name) };
  };
  return { dir, bare, web, work, accept };
}

test('tells a squash from a normal merge and a rebase', async () => {
  const { dir, web, work, accept } = await setup();
  try {
    const repo = new Repo(work);
    const pull = () => git(['fetch', '-q', 'origin'], { cwd: work });

    const squashed = await accept('squash', 'dark', 'Dark look (#1)');
    assert.equal(await squashVerdict(repo, squashed), 'commit-missing'); // not downloaded yet
    await pull();
    assert.equal(await squashVerdict(repo, squashed), 'squash');
    assert.equal(await squashVerdict(repo, { ...squashed, head: 'f'.repeat(40) }), 'head-missing');
    assert.equal(await squashVerdict(repo, { ...squashed, head: await sha(web, 'other') }), 'no'); // another branch's change

    const merged = await accept('merge', 'other', 'Merge pull request #2');
    // One step, squashed: GitHub's message for it has the PR's number.
    const single = await accept('squash', 'single', 'Add one (#3)');
    await pull();
    assert.equal(await squashVerdict(repo, merged), 'no');
    assert.equal(await squashVerdict(repo, single), 'squash');
    // The branch went in as it was (its own newest step is on the main line).
    assert.equal(await squashVerdict(repo, { commit: merged.head, head: merged.head }), 'no');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a rebase is never taken for a squash, although its last step has one parent too', async () => {
  const { dir, web, work, accept } = await setup();
  try {
    const repo = new Repo(work);
    for (const name of ['dark', 'single', 'other']) {
      const rebased = await accept('rebase', name);
      assert.notEqual(rebased.commit, rebased.head);
      await git(['fetch', '-q', 'origin'], { cwd: work });
      assert.equal((await git(['rev-list', '--parents', '-n1', rebased.commit], { cwd: work })).stdout.trim().split(' ').length, 2);
      assert.equal(await squashVerdict(repo, rebased), 'no', name);
      if (name === 'single') continue; // one step: only its words, kept by a rebase, tell the two apart
      // Even with other words: the last step holds only the last part of the branch's change.
      const { stdout } = await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit-tree', '-p', `${rebased.commit}^`, '-m', 'Reworded', `${rebased.commit}^{tree}`], { cwd: work });
      assert.equal(await squashVerdict(repo, { ...rebased, commit: stdout.trim() }), 'no', name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('records squashed PRs once, waits for the download, and copes with GitHub not answering', async () => {
  const { dir, bare, web, work, accept } = await setup();
  try {
    const repo = new Repo(work);
    const squashes = new Squashes(path.join(dir, 'data'));
    const dark = await accept('squash', 'dark', 'Dark look (#1)');
    const parent = await sha(web, 'main^');
    let answering = false;
    const asked = [];
    const found = new GithubSquashes(repo, squashes, {
      details: async (n) => {
        asked.push(n);
        if (!answering) throw new Error('could not connect to api.github.com');
        return n === 1 ? { branch: 'dark', ...dark, into: 'main', pr: 1, steps: 2 } : null;
      },
      now: () => Date.parse('2026-12-10T10:00:00Z'),
    });
    found.notice([{ number: 1, mergedAt: '2026-12-10T09:59:00Z' }, { number: 8, mergedAt: '2026-06-01T10:00:00Z' }]);
    assert.equal(await found.check(), 0); // GitHub doesn't answer
    assert.deepEqual(asked, [1], 'a PR from long ago is left alone');
    assert.equal(await found.check({ online: false }), 0);
    assert.deepEqual(asked, [1], 'GitHub is not asked while it is out of reach');
    answering = true;
    assert.equal(await found.check(), 0); // GitHub said it, but the step isn't downloaded yet
    assert.deepEqual(squashes.list(), []);
    await git(['fetch', '-q', 'origin'], { cwd: work });
    assert.equal(await found.check({ online: false }), 1);
    const { time, ...record } = squashes.list()[0];
    assert.ok(time);
    assert.deepEqual(record, { branch: 'dark', ...dark, into: 'main', base: parent, steps: 2, pr: 1, also: [] });
    assert.equal(squashes.matching('dark', dark.head).length, 1, 'the branch counts as finished');

    // Noticed again (for example after a restart): nothing is asked or added.
    found.notice([{ number: 1, mergedAt: '2026-12-10T09:59:00Z' }]);
    assert.equal(await found.check(), 0);
    assert.deepEqual([squashes.list().length, asked.length], [1, 2]);

    // Accepted in Branch Space while it was being looked into: its record stays as it is.
    const single = await accept('squash', 'single', 'Add one (#3)');
    await git(['fetch', '-q', 'origin'], { cwd: work });
    found.details = async () => {
      squashes.add({ branch: 'single', ...single, into: 'main', pr: 3, steps: 1 });
      return { branch: 'single', ...single, into: 'main', pr: 3, steps: 1 };
    };
    found.notice([{ number: 3 }]);
    assert.equal(await found.check(), 0);
    assert.deepEqual(squashes.list().map((r) => [r.pr, r.base]), [[1, parent], [3, null]]);

    // A PR whose branch was never here: its steps are downloaded, without making a branch or other name for them.
    await git(['checkout', '-q', '-b', 'away', 'main'], { cwd: web });
    await commit(web, 'away1.txt', '1', 'Away 1');
    await commit(web, 'away2.txt', '1', 'Away 2');
    await git(['push', '-q', bare, 'away:refs/pull/4/head'], { cwd: web });
    await git(['checkout', '-q', 'main'], { cwd: web });
    const away = await accept('squash', 'away', 'Away (#4)');
    await git(['fetch', '-q', 'origin'], { cwd: work });
    const refs = (await git(['for-each-ref'], { cwd: work })).stdout;
    found.details = async () => ({ branch: 'away', ...away, into: 'main', pr: 4, steps: 2 });
    found.notice([{ number: 4 }]);
    assert.equal(await found.check(), 1);
    assert.equal((await git(['for-each-ref'], { cwd: work })).stdout, refs);

    // GitHub never says enough about a PR: it is left alone after a while.
    found.details = async () => null;
    found.notice([{ number: 5 }]);
    for (let i = 0; i < 10; i++) assert.equal(await found.check(), 0);
    assert.equal(found.waiting.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a PR from someone else's copy is never taken for a branch here with the same name", async () => {
  let pr = { headRefName: 'dark', headRefOid: 'h1', baseRefName: 'main', isCrossRepository: true, headRepositoryOwner: { login: 'alice' } };
  const overview = new GithubOverview(
    { path: '/tmp/p', run: async () => ({ code: 0, stdout: 'git@github.com:o/r.git\n' }) },
    { run: async (_cmd, args) => ({ code: 0, stdout: JSON.stringify(args.includes('mergeCommit,commits') ? { mergeCommit: { oid: 'c9' }, commits: [{}, {}] } : pr) }) },
  );
  const record = await overview.mergedRecord(7);
  assert.deepEqual(record, { branch: 'alice:dark', head: 'h1', commit: 'c9', into: 'main', pr: 7, steps: 2 });
  const squashes = new Squashes(null);
  squashes.add(record);
  assert.deepEqual(squashes.matching('dark', 'h1'), []);
  // Their copy is gone, so GitHub doesn't say whose it was: nothing to remember.
  pr = { ...pr, headRepositoryOwner: null };
  assert.equal(await overview.mergedRecord(7), null);

  // Unless the PR is followed on a branch here (brought in, or sent from the person's own copy on GitHub).
  assert.equal(followedHere(record, { dark: { number: 3 } }), record);
  assert.deepEqual(followedHere(record, { dark: { number: 7 } }), { ...record, branch: 'dark', also: [] });
  // Followed under another name than on GitHub: both names count.
  const own = { ...record, branch: 'dark' };
  assert.deepEqual(followedHere(own, { 'their-dark': { number: 7 } }), { ...own, branch: 'their-dark', also: [{ branch: 'dark', head: 'h1' }] });
});

test('a PR squashed on GitHub shows up in the open project, with its line, by itself', async () => {
  const { dir, bare, work, accept } = await setup();
  const saved = process.env.GH_BIN;
  let project;
  let server;
  try {
    // Stand-in for GitHub's command-line tool, answering from files; the project's address is GitHub's, but git goes
    // to the folder that plays GitHub.
    const gh = path.join(dir, 'gh');
    fs.writeFileSync(gh, `#!/bin/sh
case "$*" in
  *"--state merged"*) cat "${dir}/merged.json" ;;
  *"pr view 1 "*mergeCommit,commits*) cat "${dir}/commit.json" ;;
  *"pr view 1 "*) cat "${dir}/pr.json" ;;
  *) echo '[]' ;;
esac
`, { mode: 0o755 });
    process.env.GH_BIN = gh;
    await git(['branch', '-q', 'dark', 'origin/dark'], { cwd: work });
    await git(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: work });
    await git(['config', `url.file://${bare}.insteadOf`, 'https://github.com/o/r.git'], { cwd: work });
    const write = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
    write('merged.json', []);

    const errors = [];
    project = await openProject(work, { dataDir: path.join(dir, 'data'), syncSeconds: 0, prCheckSeconds: 0, downloadSeconds: 0, log: { log() {}, error: (e) => errors.push(e) } });
    const messages = [];
    project.addClient({ readyState: 1, send: (d) => messages.push(JSON.parse(d)), on() {}, close() {} });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const api = async (url, method) => (await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, { method })).json();
    await api('/prs/check', 'POST');
    assert.deepEqual((await api('/state')).combined, []);

    const { commit: step, head } = await accept('squash', 'dark', 'Dark look (#1)');
    write('merged.json', [{ number: 1, baseRefName: 'main', headRefName: 'dark', mergedAt: new Date().toISOString() }]);
    write('pr.json', { title: 'Dark look', body: '', headRefName: 'dark', headRefOid: head, baseRefName: 'main', isCrossRepository: false });
    write('commit.json', { mergeCommit: { oid: step }, commits: [{}, {}] });
    messages.length = 0;
    await api('/prs/check', 'POST');
    assert.ok(messages.some((m) => m.type === 'graph'), 'the picture is told to redraw');
    const state = await api('/state');
    assert.deepEqual(state.combined.map((r) => [r.branch, r.head, r.commit, r.steps, r.pr, r.into]), [['dark', head, step, 2, 1, 'main']]);
    assert.equal(state.vsDefault.dark.status, 'merged');
    const { steps, branchHere } = await api(`/combined?sha=${step}`);
    assert.equal(branchHere, 'same');
    assert.deepEqual(steps.map((s) => s.subject).sort(), ['Do it', 'Try it']);
    assert.deepEqual(errors, []);
  } finally {
    server?.close();
    project?.close();
    if (saved === undefined) delete process.env.GH_BIN;
    else process.env.GH_BIN = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
