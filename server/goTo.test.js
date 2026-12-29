// Run with: npm test — "Go to…": every release drawn however old, a searched hash resolved and drawn, the layout of
// such old commits, and the page's matching and centring helpers (web/src/goTo.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import express from 'express';
import { git } from './git.js';
import { Repo } from './repo.js';
import { openProject } from './project.js';
import { layout, DX } from '../web/src/layout.js';
import { goToMatches, looksLikeHash, centerView, jumpArea, recentFor } from '../web/src/goTo.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-goto-'));

/** A repo whose main line has `count` commits ("Step 1" … "Step <count>"), made in one go with git fast-import. */
async function longRepo(dir, count) {
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'T'], { cwd: dir });
  await git(['config', 'user.email', 't@example.com'], { cwd: dir });
  const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  let stream = '';
  for (let i = 1; i <= count; i++) {
    stream += `commit refs/heads/main\nmark :${i}\ncommitter T <t@example.com> ${1_700_000_000 + i * 60} +0000\n${data(`Step ${i}`)}`;
    if (i > 1) stream += `from :${i - 1}\n`;
    stream += `M 644 inline a.txt\n${data(String(i))}\n`;
  }
  await new Promise((resolve, reject) => {
    const p = spawn('git', ['fast-import', '--quiet'], { cwd: dir, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err))));
    p.stdin.end(stream);
  });
  await git(['reset', '-q', '--hard', 'main'], { cwd: dir });
  const { stdout } = await git(['rev-list', '--reverse', 'main'], { cwd: dir });
  return stdout.trim().split('\n'); // oldest first: [0] is "Step 1"
}

test('commits: an old commit asked for always is added at the start, marked detached, with its line', async () => {
  const dir = tmp();
  try {
    const shas = await longRepo(dir, 30);
    const repo = new Repo(dir);
    const old = shas[4]; // "Step 5", far outside the newest 10
    const list = await repo.commits(10, [old], [old]);
    assert.equal(list.length, 11);
    assert.equal(list[0].sha, old, 'the old commit comes first (oldest first)');
    assert.equal(list[0].subject, 'Step 5');
    assert.equal(list[0].detached, true);
    assert.equal(list[0].line, 'main');
    assert.equal(list[0].steps, 25, 'main~25');
    assert.ok(list.slice(1).every((c) => !c.detached), 'the loaded window is as before');
    assert.equal(list.at(-1).sha, shas.at(-1));

    // One already loaded is not repeated or marked; several old ones go oldest first.
    const again = await repo.commits(10, [], [shas[29], shas[2], shas[7]]);
    assert.equal(again.length, 12);
    assert.deepEqual(again.slice(0, 2).map((c) => c.sha), [shas[2], shas[7]]);
    assert.equal(again.filter((c) => c.sha === shas[29]).length, 1);
    assert.ok(!again.find((c) => c.sha === shas[29]).detached);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveCommit: a short or full hash names its commit; anything else is no commit', async () => {
  const dir = tmp();
  try {
    const shas = await longRepo(dir, 5);
    const repo = new Repo(dir);
    const full = await repo.resolveCommit(shas[1]);
    assert.equal(full.sha, shas[1]);
    assert.equal(full.subject, 'Step 2');
    assert.deepEqual(full.parents, [shas[0]]);
    assert.equal((await repo.resolveCommit(shas[1].slice(0, 7).toUpperCase())).sha, shas[1]);
    assert.deepEqual(await repo.resolveCommit('deadbeef0000'), { error: 'none' });
    // Only hashes: no branch names, revisions or options.
    assert.deepEqual(await repo.resolveCommit('main'), { error: 'none' });
    assert.deepEqual(await repo.resolveCommit('HEAD~1'), { error: 'none' });
    assert.deepEqual(await repo.resolveCommit('--all'), { error: 'none' });
    assert.deepEqual(await repo.resolveCommit('abc'), { error: 'none' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('searchCommits: finds commits by message anywhere in history, ignoring case, as plain text', async () => {
  const dir = tmp();
  try {
    const shas = await longRepo(dir, 12);
    await git(['commit', '--allow-empty', '-m', 'Fix (weird) [bug]', '-m', 'body mentions Zebra'], { cwd: dir });
    const repo = new Repo(dir);
    assert.deepEqual((await repo.searchCommits('STEP 3')).map((c) => c.sha), [shas[2]]);
    const many = await repo.searchCommits('step 1', 3);
    assert.equal(many.length, 3);
    assert.equal(many[0].subject, 'Step 12', 'newest first');
    assert.equal((await repo.searchCommits('zebra')).length, 1, 'the body counts');
    assert.equal((await repo.searchCommits('(weird) [bug]'))[0].subject, 'Fix (weird) [bug]', 'not a pattern');
    assert.deepEqual(await repo.searchCommits('x'), []);
    assert.deepEqual(await repo.searchCommits('--all'), []);
    assert.deepEqual(await repo.searchCommits('nothing like this'), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the picture gets every release however old, and a searched hash outside the newest 400 once asked for', async () => {
  const dir = tmp();
  let server;
  let project;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    const shas = await longRepo(repoDir, 420);
    await git(['tag', '-a', 'v1.0', '-m', 'First release', shas[2]], { cwd: repoDir }); // "Step 3", outside the 400
    await git(['tag', 'v2.0', shas[410]], { cwd: repoDir }); // inside them
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, linkCheckSeconds: 0, downloadSeconds: 0 });
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const state = async () => (await fetch(`${base}/state`)).json();

    let s = await state();
    assert.deepEqual(s.releases.map((r) => r.name).sort(), ['v1.0', 'v2.0']);
    const v1 = s.commits.find((c) => c.sha === shas[2]);
    assert.ok(v1, 'the old release commit is in the picture');
    assert.equal(v1.detached, true);
    assert.equal(v1.line, 'main');
    assert.equal(s.commits[0].sha, shas[2], 'added at the start, as the oldest');
    assert.ok(!s.commits.find((c) => c.sha === shas[410]).detached, 'a release in the window is an ordinary commit');
    assert.equal(s.commits.length, 401);
    assert.ok(!s.commits.some((c) => c.sha === shas[9]), '"Step 10" is not loaded');

    // A hash of a commit the picture doesn't have: found on the server…
    const short = shas[9].slice(0, 8);
    const found = await (await fetch(`${base}/commits/resolve?hash=${short}`)).json();
    assert.equal(found.sha, shas[9]);
    assert.equal(found.subject, 'Step 10');
    // …and drawn from now on, once picked.
    const shown = await fetch(`${base}/commits/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha: short }) });
    assert.equal(shown.status, 200);
    assert.equal((await shown.json()).commit.sha, shas[9]);
    s = await state();
    const step10 = s.commits.find((c) => c.sha === shas[9]);
    assert.ok(step10?.detached);
    assert.deepEqual(s.commits.slice(0, 2).map((c) => c.sha), [shas[2], shas[9]], 'old commits oldest first');

    // Words from an old commit's message: found on the server, though it is not loaded.
    const byMessage = await (await fetch(`${base}/commits/search?q=${encodeURIComponent('step 5')}&limit=50`)).json();
    assert.ok(byMessage.commits.some((c) => c.sha === shas[4]));

    // An unknown hash: "No such commit".
    assert.deepEqual(await (await fetch(`${base}/commits/resolve?hash=0123456789abcdef`)).json(), { error: 'none' });
    const none = await fetch(`${base}/commits/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sha: '0123456789abcdef' }) });
    assert.equal(none.status, 404);
    assert.equal((await none.json()).error, 'No such commit');

    // The page's layout of that state: both old commits on the main line's row, with dashed gaps to where it goes on.
    const g = layout({ ...s, recent: Infinity });
    assert.equal(g.nodes.get(shas[2]).y, 0);
    assert.equal(g.nodes.get(shas[9]).y, 0);
    assert.deepEqual(g.gaps.map((x) => [x.sha, x.to.commit.sha]), [[shas[2], shas[9]], [shas[9], s.commits[2].sha]]);
  } finally {
    server?.close();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- layout ------------------------------------------------------------------------------------------------------

const c = (sha, ...parents) => ({ sha, parents, time: 0, author: 'x', subject: sha });

test('layout: an old commit on a branch line sits on its row with a dashed gap; one on no line is a lone dot', () => {
  // Loaded: m1 (whose parent isn't loaded) - m2 - m3 on main, f1 on feature from m2. Old: r (main~10), x (no line).
  const commits = [
    { ...c('x', 'zz'), detached: true },
    { ...c('r', 'yy'), detached: true, line: 'main', steps: 10 },
    c('m1', 'old'), c('m2', 'm1'), c('f1', 'm2'), c('m3', 'm2'),
  ];
  const branches = [{ name: 'main', sha: 'm3' }, { name: 'feature', sha: 'f1' }];
  const g = layout({ commits, branches, defaultBranch: 'main' });
  const r = g.nodes.get('r');
  assert.equal(r.y, 0, 'on the main line\'s row');
  assert.equal(r.branch, 'main');
  assert.equal(g.gaps.length, 1);
  assert.equal(g.gaps[0].from, r);
  assert.equal(g.gaps[0].to, g.nodes.get('m1'));
  assert.ok(g.gaps[0].from.x < g.gaps[0].to.x);
  // The main line itself still starts at its oldest loaded commit (the gap is drawn apart, dashed).
  const main = g.lines.find((l) => l.name === 'main');
  assert.equal(main.points[0], g.nodes.get('m1'));
  // The other old commit: a strand of its own, not on any named line, nothing joined to it.
  const x = g.nodes.get('x');
  assert.ok(x);
  assert.equal(x.branch, null);
  assert.notEqual(x.y, 0);
  assert.ok(!g.gaps.some((gap) => gap.from === x || gap.to === x));
  // Every node is a real position.
  for (const n of g.nodes.values()) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
});

test('layout: old commits are folded away with older history until it is shown', () => {
  const loaded = Array.from({ length: 60 }, (_, i) => c(`m${i}`, ...(i ? [`m${i - 1}`] : ['old'])));
  const commits = [{ ...c('r', 'yy'), detached: true, line: 'main', steps: 99 }, ...loaded];
  const branches = [{ name: 'main', sha: 'm59' }];
  const folded = layout({ commits, branches, defaultBranch: 'main', recent: 40 });
  assert.ok(!folded.nodes.has('r'));
  assert.deepEqual(folded.gaps, []);
  const index = commits.findIndex((x) => x.sha === 'r');
  const shown = layout({ commits, branches, defaultBranch: 'main', recent: recentFor(index, commits.length, 40) });
  assert.ok(shown.nodes.has('r'));
  assert.equal(shown.gaps.length, 1);
  assert.equal(shown.nodes.get('m0').x - shown.nodes.get('r').x, DX);
});

test('layout: an old commit that a loaded commit has as its parent is simply part of the line', () => {
  const commits = [{ ...c('r', 'yy'), detached: true, line: 'main', steps: 2 }, c('m1', 'r'), c('m2', 'm1')];
  const g = layout({ commits, branches: [{ name: 'main', sha: 'm2' }], defaultBranch: 'main' });
  assert.deepEqual(g.gaps, []);
  assert.equal(g.lines.find((l) => l.name === 'main').points[0], g.nodes.get('r'));
});

// ---- matching (web/src/goTo.js) ----------------------------------------------------------------------------------

const sha = (n) => n.repeat(40).slice(0, 40);
const state = {
  defaultBranch: 'main',
  releases: [{ name: 'v1.10', sha: sha('a1') }, { name: 'v1.2', sha: sha('b2') }, { name: 'old-v1', sha: sha('c3') }],
  branches: [{ name: 'feature/v1-fix', sha: sha('d4') }, { name: 'main', sha: sha('e5') }],
  remoteBranches: [
    { name: 'origin/main', branch: 'main', sha: sha('e5') },
    { name: 'origin/v1-only-there', branch: 'v1-only-there', sha: sha('f6') },
  ],
  commits: [
    { sha: sha('c3'), subject: 'Prepare v1 notes', parents: [] },
    { sha: sha('b2'), subject: 'Release v1.2', parents: [] },
    { sha: sha('a1'), subject: 'Fix the v1 login', parents: [] },
    { sha: sha('d4'), subject: 'Start the fix', parents: [] },
    { sha: sha('e5'), subject: 'Tidy up', parents: [] },
  ],
};

test('matching: releases first, then branches, hashes, then subjects; prefix matches lead each kind', () => {
  const { results, hashLookup } = goToMatches('v1', state);
  assert.equal(hashLookup, false);
  assert.deepEqual(results.map((r) => `${r.kind}:${r.label}`), [
    'release:v1.10', 'release:v1.2', 'release:old-v1',
    'branch:feature/v1-fix', 'branch:origin/v1-only-there',
    // subjects, newest first: "Fix the v1 login", "Release v1.2", "Prepare v1 notes"
    `commit:${sha('a1').slice(0, 7)}`, `commit:${sha('b2').slice(0, 7)}`, `commit:${sha('c3').slice(0, 7)}`,
  ]);
  assert.equal(results[0].sha, sha('a1'));
  assert.equal(results[0].detail, 'Fix the v1 login', 'a release shows its commit\'s subject');
  assert.equal(results[3].branch, 'feature/v1-fix');
  assert.ok(results.slice(5).every((r) => r.why === 'subject'));
  // GitHub's copy of a branch that is here too is left out.
  assert.ok(!goToMatches('main', state).results.some((r) => r.label === 'origin/main'));
  // Case doesn't matter; the main line leads the branches.
  assert.deepEqual(goToMatches('MAIN', state).results.filter((r) => r.kind === 'branch').map((r) => r.label), ['main']);
});

test('matching: a hash finds loaded commits by their start; one no loaded commit has asks the server', () => {
  let m = goToMatches(sha('d4').slice(0, 6), state);
  assert.deepEqual(m.results.map((r) => [r.kind, r.why, r.sha]), [['commit', 'hash', sha('d4')]]);
  assert.equal(m.hashLookup, false);
  m = goToMatches('beef1234', state);
  assert.deepEqual(m.results, []);
  assert.equal(m.hashLookup, true);
  // Too short for a hash, or not hex: never looked up.
  assert.equal(goToMatches('abc', state).hashLookup, false);
  assert.equal(goToMatches('login', state).hashLookup, false);
  assert.ok(looksLikeHash(' ABCDEF1 '));
  assert.ok(!looksLikeHash('abcdefg'));
  // Words find subjects; a word that is also hex finds them as well as hashes.
  assert.deepEqual(goToMatches('tidy', state).results.map((r) => r.sha), [sha('e5')]);
  const hexy = { ...state, commits: [...state.commits, { sha: sha('9f'), subject: 'Clean the facade', parents: [] }] };
  const facade = goToMatches('facade', hexy);
  assert.deepEqual(facade.results.map((r) => [r.why, r.sha]), [['subject', sha('9f')]]);
  assert.equal(facade.hashLookup, true, 'no commit starts with it, so the server is asked too');
});

test('matching: nothing typed lists the newest releases; nothing found lists nothing', () => {
  assert.deepEqual(goToMatches('', state).results.map((r) => r.label), ['v1.10', 'v1.2', 'old-v1']);
  assert.deepEqual(goToMatches('  ', { ...state, releases: [] }).results, []);
  assert.deepEqual(goToMatches('nothing-like-this', state), { results: [], hashLookup: false });
  // A one-letter text matches names but not subjects (too many).
  assert.ok(goToMatches('x', state).results.every((r) => r.kind !== 'commit'));
  // Each kind is capped.
  const many = { ...state, branches: Array.from({ length: 20 }, (_, i) => ({ name: `b${i}`, sha: sha('e5') })) };
  assert.equal(goToMatches('b', many, { release: 6, branch: 6, commit: 5, subject: 8 }).results.filter((r) => r.kind === 'branch').length, 6);
});

// ---- centring ----------------------------------------------------------------------------------------------------

test('centerView puts the point in the middle of the area, keeping the zoom unless names would be unreadable', () => {
  const area = { left: 0, top: 60, right: 1000, bottom: 860 };
  const v = centerView({ x: 300, y: -78 }, { x: 5, y: 5, k: 1.2 }, area);
  assert.equal(v.k, 1.2);
  assert.equal(300 * v.k + v.x, 500);
  assert.equal(-78 * v.k + v.y, 460);
  assert.equal(centerView({ x: 0, y: 0 }, { k: 0.4 }, area).k, 0.8, 'zoomed in to readable');
  assert.equal(centerView({ x: 0, y: 0 }, { k: 3 }, area).k, 1.6);
});

test('jumpArea: beside the side panel on a wide page, above the sheet on a phone', () => {
  const wide = jumpArea({ width: 1400, height: 900 }, { chatWidth: 400 });
  assert.deepEqual(wide, { left: 400, right: 1400 - 380 - 16, top: 60, bottom: 900 });
  const narrow = jumpArea({ width: 600, height: 900 });
  assert.equal(narrow.right, 600);
  const phone = jumpArea({ width: 390, height: 844 }, { phone: true });
  assert.equal(phone.left, 0);
  assert.equal(phone.right, 390);
  assert.ok(phone.top >= 60 && phone.bottom > phone.top + 50);
  assert.ok(phone.bottom <= 844 * 0.25, 'clear of the sheet over the lower ~78%');
  // The commit lands in that strip.
  const v = centerView({ x: 1000, y: 156 }, { k: 1 }, phone, { minK: 0.8 });
  const y = 156 * v.k + v.y;
  assert.ok(y > phone.top && y < phone.bottom);
});

test('recentFor: enough of the newest commits to include the one wanted, never fewer than now', () => {
  assert.equal(recentFor(0, 401, 40), 403);
  assert.equal(recentFor(390, 401, 40), 40);
  assert.equal(recentFor(-1, 401, 40), 40);
});
