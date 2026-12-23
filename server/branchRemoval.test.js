// Run with: npm test
// Removing a branch (server/branchRemoval.js, Chats.forget, ChatJobs.setAside): the commands on its chats' cards go with
// its chats without asking and come back with undo (and go for good once undo can't happen any more); its jobs in the
// Console go only when the person ticks each one (none to start with; a job still running always stays, one waiting in
// the queue is taken off it), and the files its commands made only when ticked; and the words of its window
// (web/src/removeBranch.js) and the Console's note on a job whose branch was removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chats } from './chat.js';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs } from './consoleTabs.js';
import { Repo } from './repo.js';
import { branchTabs, cardJobs, removalFiles, removalInfo, removeBranchWith, stopClaudeFirst } from './branchRemoval.js';
import { busyTabsWords, goesWithWords, jobLineNote, jobsHeading, nextPicked, removeBranchLabel, removedNote, undoNote, undoWarning, unmergedWords, branchTabTitle } from '../web/src/removeBranch.js';
import { BRANCH_REMOVED, branchRemoved, versionWords } from '../web/src/consoleTabs.js';

const posix = process.platform !== 'win32';
const linux = process.platform === 'linux';
const now = Date.now(); // (recent: older finished jobs would be tidied away when one starts)
const said = (text, at) => [{ role: 'user', text, at }, { role: 'claude', text: 'ok', at: at + 1 }];

/**
 * A project folder (in git), a data folder, chats with their jobs and the Console, and a bin of its own. Chats: 'cx' (open)
 * and 'cy' (closed) about feature/x, 'cm' about main.
 */
function setUp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-branch-removal-')));
  const repo = path.join(dir, 'repo');
  const data = path.join(dir, 'data');
  const bin = path.join(dir, 'share');
  fs.mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const jobOpts = { pty: false, files: { bin: { env: { XDG_DATA_HOME: bin } } } };
  const jobs = new ChatJobs(data, jobOpts);
  const tabs = new ConsoleTabs(data, jobs);
  const chats = new Chats(new Repo(repo), data, { bin: 'claude', jobs, console: tabs });
  chats.chats.set('feature/x', { ...chats.get('feature/x'), id: 'cx', messages: said('about x', now) });
  chats.chats.set('main', { ...chats.get('main'), id: 'cm', messages: said('about main', now) });
  chats.archive = [{ id: 'cy', branch: 'feature/x', closedAt: now - 10, messages: said('earlier about x', now - 1000) }];
  const parts = { chats, consoleTabs: tabs };
  const binned = () => (fs.existsSync(path.join(bin, 'Trash', 'files')) ? fs.readdirSync(path.join(bin, 'Trash', 'files')).sort() : []);
  // A finished job, as if it had run (with a saved output file).
  const job = (id, extra) => {
    jobs.items.set(id, { id, command: `echo ${id}`, status: 'done', exitCode: 0, startedAt: now, endedAt: now + 1, ...extra });
    fs.mkdirSync(path.dirname(jobs.logFile(id)), { recursive: true });
    fs.writeFileSync(jobs.logFile(id), `${id} said this\n`);
  };
  // What removing it in the app does with the chats (see removeLocal in project.js), kept for undo.
  const saved = new Map();
  const removeLocal = async (branch) => {
    saved.set(branch, chats.forget(branch));
    return 'abc1234';
  };
  return { dir, repo, data, jobs, tabs, chats, parts, binned, job, saved, removeLocal, reload: () => new ChatJobs(data, jobOpts), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** feature/x's chats hold k1 (open chat) and k2 (closed chat) as cards; k3 came from its chat but was moved to Console tab t1;
 * k4 ran on feature/x from main's chat; k5 was typed in the Console on feature/x (tab t2); k6 ran on main (tab t3). */
function someJobs(s) {
  s.job('k1', { chat: { id: 'cx', branch: 'feature/x' }, branch: 'feature/x' });
  s.job('k2', { chat: { id: 'cy', branch: 'feature/x' }, branch: 'feature/x', startedAt: now - 500 });
  s.job('k3', { chat: { id: 'cx', branch: 'feature/x' }, branch: 'feature/x' });
  s.job('k4', { chat: { id: 'cm', branch: 'main' }, branch: 'feature/x' });
  s.job('k5', { source: 'person', branch: 'feature/x' });
  s.job('k6', { source: 'person', branch: 'main' });
  s.tabs.open({ id: 't1', jobId: 'k3', from: { chat: 'cx', branch: 'feature/x' } });
  s.tabs.open({ id: 't2', jobId: 'k5' });
  s.tabs.open({ id: 't3', jobId: 'k6' });
}

test('removing a branch takes the commands on its chats\' cards along; undo brings them back; its Console tabs stay unless asked', async () => {
  const s = setUp();
  try {
    someJobs(s);
    assert.deepEqual(cardJobs(s.chats, 'feature/x'), ['k2', 'k1'], 'the cards of its open and closed chats, not the one moved to the Console');
    const info = removalInfo(s.parts, 'feature/x');
    assert.deepEqual(info.tabs.map((t) => [t.id, t.command, t.busy, t.queued]), [['t1', 'echo k3', false, false], ['t2', 'echo k5', false, false]], 'jobs with a run of it; main\'s isn\'t one');
    assert.equal(info.commands, 2);

    const gone = [];
    s.jobs.on('gone', (id) => gone.push(id));
    const res = await removeBranchWith(s.parts, 'feature/x', {}, s.removeLocal);
    assert.deepEqual(res, { sha: 'abc1234', tabs: { removed: [], kept: 0 }, files: null });
    assert.equal(s.jobs.get('k1'), null, 'its chat\'s command went with the chat');
    assert.equal(s.jobs.get('k2'), null, 'its closed chat\'s too');
    assert.deepEqual(gone.sort(), ['k1', 'k2'], 'and the page hears they went');
    for (const id of ['k3', 'k4', 'k5', 'k6']) assert.ok(s.jobs.get(id), `${id} stays (Console, or another branch\'s chat)`);
    assert.deepEqual(s.tabs.list().map((t) => t.id), ['t1', 't2', 't3'], 'nothing ticked: every Console tab stays');
    assert.ok(fs.existsSync(s.jobs.logFile('k1')), 'its output is kept, in case the removal is undone');
    assert.deepEqual(s.reload().list().map((j) => j.id).sort(), ['k3', 'k4', 'k5', 'k6'], 'saved without them');

    // Undo: the chats come back with their cards.
    s.chats.restore(s.saved.get('feature/x'));
    assert.deepEqual(s.jobs.forChat('cx').map((j) => j.id), ['k1']);
    assert.deepEqual(s.jobs.forChat('cy').map((j) => j.id), ['k2']);
    assert.equal(s.jobs.get('k1').command, 'echo k1');
    assert.ok(s.reload().get('k2'), 'and that is saved too');

    // Removed again, and the app starts again: the removal can't be undone any more, so they go for good.
    await removeBranchWith(s.parts, 'feature/x', {}, s.removeLocal);
    const later = s.reload();
    assert.equal(later.get('k1'), null);
    assert.equal(later.aside.size, 0);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.existsSync(s.jobs.logFile('k1')), false, 'their saved output is deleted');
    assert.ok(fs.existsSync(s.jobs.logFile('k3')), 'the Console\'s are not');
  } finally {
    s.done();
  }
});

test('a removal that can no longer be undone (the same name removed again) drops the commands it set aside', async () => {
  const s = setUp();
  try {
    someJobs(s);
    await removeBranchWith(s.parts, 'feature/x', {}, s.removeLocal);
    assert.deepEqual([...s.jobs.aside.keys()].sort(), ['k1', 'k2']);
    s.chats.forgetForGood(s.saved.get('feature/x'));
    assert.equal(s.jobs.aside.size, 0);
    s.chats.restore(s.saved.get('feature/x'));
    assert.equal(s.jobs.get('k1'), null, 'nothing left to bring back');
  } finally {
    s.done();
  }
});

test('a command still running on a removed branch\'s card is stopped, set aside once it has ended, and comes back with undo', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const s = setUp();
  try {
    const j = s.jobs.start({ command: 'sleep 30', folder: s.repo, branch: 'feature/x', chat: { id: 'cx', branch: 'feature/x' } });
    const went = new Promise((resolve) => s.jobs.on('gone', (id) => id === j.id && resolve()));
    await removeBranchWith(s.parts, 'feature/x', {}, s.removeLocal);
    await went;
    assert.equal(s.jobs.get(j.id), null);
    assert.equal(s.jobs.aside.get(j.id).status, 'stopped');
    assert.equal(s.jobs.aside.get(j.id).note, 'its branch was removed');
    s.chats.restore(s.saved.get('feature/x'));
    assert.equal(s.jobs.get(j.id).status, 'stopped', 'back on its card, saying how it ended');
  } finally {
    s.done();
  }
});

test('only the jobs ticked go too (for good); one still running stays; one waiting in the queue is taken off it and goes', { skip: !posix && 'needs a POSIX shell', timeout: 20000 }, async () => {
  const s = setUp();
  try {
    someJobs(s);
    const live = s.jobs.start({ command: 'sleep 30', folder: s.repo, branch: 'feature/x', tab: 't4', source: 'person' });
    s.tabs.open({ id: 't4', jobId: live.id });
    const waiting = s.jobs.enqueue({ command: 'python train.py', branch: 'feature/x', tab: 't5', source: 'person' });
    s.tabs.open({ id: 't5', jobId: waiting.id });
    assert.deepEqual(branchTabs(s.tabs, 'feature/x').map((t) => [t.id, t.busy, t.queued]), [['t1', false, false], ['t2', false, false], ['t4', true, false], ['t5', true, true]]);
    assert.deepEqual(removalInfo(s.parts, 'feature/x').tabs.map((t) => [t.id, t.busy, t.queued]), [['t1', false, false], ['t2', false, false], ['t4', true, false], ['t5', false, true]], 'the window may offer the waiting one, not the running one');
    // t1, the running t4 and the waiting t5 ticked; t2 not.
    const res = await removeBranchWith(s.parts, 'feature/x', { tabs: ['t1', 't4', 't5'] }, s.removeLocal);
    assert.deepEqual(res.tabs, { removed: ['t1', 't5'], kept: 1 });
    assert.deepEqual(s.tabs.list().map((t) => t.id), ['t2', 't3', 't4'], 'the unticked job, main\'s and the running one stay');
    assert.equal(s.jobs.get('k3'), null, 'with their runs');
    assert.equal(s.jobs.get(waiting.id), null, 'the waiting one left the queue and went');
    assert.ok(s.jobs.get('k5'), 'the unticked job\'s run stays');
    for (let i = 0; i < 500 && s.jobs.get(live.id).status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.jobs.get(live.id).status, 'stopped', 'removing the branch stops the running command');
    assert.ok(s.tabs.get('t4'), 'its tab stays all the same');
    s.chats.restore(s.saved.get('feature/x'));
    assert.equal(s.tabs.get('t1'), null, 'undo doesn\'t bring removed tabs back');
    assert.ok(s.jobs.get('k1'), 'only the chats\' cards');
  } finally {
    s.done();
  }
});

/** Writes `name` in the project folder and a record saying job `id` made it there (as JobFiles keeps one). */
function made(s, id, names) {
  const files = names.map((name) => {
    const full = path.join(s.repo, name);
    fs.writeFileSync(full, `${name}\n`);
    const st = fs.statSync(full);
    return { path: name, seen: true, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, birth: st.birthtimeMs, ino: st.ino };
  });
  Object.assign(s.jobs.items.get(id), { folder: s.repo, recorded: true });
  fs.writeFileSync(s.jobs.files.file(id), JSON.stringify({ v: 1, root: s.repo, startedAt: now, endedAt: now + 1, watched: true, others: { jobs: [], claude: false }, why: null, late: 0, files, rewrote: [] }));
}
const pathsOf = (offer) => [...offer.made, ...offer.appeared].map((f) => f.path).sort();
const keysOf = (offer, ...names) => [...offer.made, ...offer.appeared].filter((f) => names.includes(f.path)).map((f) => f.key);

test('"Also delete files": the files its commands made, and its tabs\' runs\' only with the tabs; only those ticked go to the bin', { skip: !linux && 'the bin of a Linux desktop' }, async () => {
  const s = setUp();
  try {
    someJobs(s);
    made(s, 'k1', ['card.csv', 'card-2.csv']);
    made(s, 'k5', ['tab.csv']);
    made(s, 'k6', ['main.csv']);
    const cards = await removalFiles(s.parts, 'feature/x');
    assert.deepEqual(pathsOf(cards), ['card-2.csv', 'card.csv'], 'its chats\' commands\' files');
    const withTabs = await removalFiles(s.parts, 'feature/x', { tabs: ['t2'] });
    assert.deepEqual(pathsOf(withTabs), ['card-2.csv', 'card.csv', 'tab.csv'], 'and the ticked job\'s runs\', never another branch\'s');
    assert.deepEqual(pathsOf(await removalFiles(s.parts, 'feature/x', { tabs: ['t1'] })), ['card-2.csv', 'card.csv'], 'only the ticked jobs count');

    // A file of a tab's run, without the tabs ticked, is refused, and nothing at all is done.
    let removed = false;
    await assert.rejects(removeBranchWith(s.parts, 'feature/x', { files: keysOf(withTabs, 'tab.csv') }, async () => { removed = true; }), /isn't on this/);
    assert.equal(removed, false, 'the branch stays');
    assert.deepEqual(s.binned(), []);

    const res = await removeBranchWith(s.parts, 'feature/x', { tabs: ['t1', 't2'], files: keysOf(withTabs, 'card.csv', 'tab.csv') }, s.removeLocal);
    assert.deepEqual(res.files.moved.map((f) => f.path).sort(), ['card.csv', 'tab.csv']);
    assert.deepEqual(s.binned(), ['card.csv', 'tab.csv'], 'to the bin, where they can be taken back from');
    for (const p of ['card-2.csv', 'main.csv']) assert.ok(fs.existsSync(path.join(s.repo, p)), `${p} wasn't ticked: it stays`);
    assert.deepEqual(res.tabs.removed, ['t1', 't2']);
  } finally {
    s.done();
  }
});

test('nothing ticked: no file is touched', { skip: !linux && 'the bin of a Linux desktop' }, async () => {
  const s = setUp();
  try {
    someJobs(s);
    made(s, 'k1', ['card.csv']);
    const res = await removeBranchWith(s.parts, 'feature/x', { tabs: [], files: [] }, s.removeLocal);
    assert.equal(res.files, null);
    assert.ok(fs.existsSync(path.join(s.repo, 'card.csv')));
    assert.deepEqual(s.binned(), []);
  } finally {
    s.done();
  }
});

test('the remove-branch window says what goes, what stays, and what undo can\'t bring back', () => {
  assert.equal(jobsHeading(1), 'Its job in the Console');
  assert.equal(jobsHeading(3), 'Its 3 jobs in the Console');
  assert.equal(branchTabTitle({ n: 3, name: null, command: 'npm test -- --watch everything please now' }), 'Job 3 · npm test -- --watch everything …');
  assert.equal(branchTabTitle({ n: 4, name: 'server', command: 'npm start' }), 'Job 4 · server');
  assert.equal(jobLineNote({ busy: true }), 'still running: it stays');
  assert.equal(jobLineNote({ queued: true }), 'waiting in the queue');
  assert.equal(jobLineNote({}), '');
  assert.equal(busyTabsWords([]), null);
  assert.match(busyTabsWords([4]), /^Job 4 is still running, so it stays: removing the branch stops it, but keeps it in the Console\. To remove it too, stop it in the Console first\.$/);
  assert.match(busyTabsWords([4, 7]), /^Jobs 4 and 7 are still running, so they stay/);
  assert.equal(undoWarning({}), null, 'nothing ticked: the usual undo note');
  assert.equal(undoWarning({ tabs: 2 }), 'Undo, on the message afterwards for about 12 seconds, restores the branch with all its commits and its chats. It doesn\'t bring back the removed jobs.');
  assert.equal(undoWarning({ files: 1 }), 'Undo, on the message afterwards for about 12 seconds, restores the branch with all its commits and its chats. It doesn\'t bring back the deleted file.');
  assert.equal(undoWarning({ tabs: 1, files: 3 }), 'Undo, on the message afterwards for about 12 seconds, restores the branch with all its commits and its chats. It doesn\'t bring back the removed job or the deleted files.');
  assert.equal(removeBranchLabel({}), 'Remove branch');
  assert.equal(removeBranchLabel({ tabs: 2 }), 'Remove branch and 2 jobs');
  assert.equal(removeBranchLabel({ files: 1 }), 'Remove branch and delete 1 file');
  assert.equal(removeBranchLabel({ tabs: 1, files: 3 }), 'Remove branch, 1 job and delete 3 files');
  // While Claude still builds it, the button says Claude stops too.
  assert.equal(removeBranchLabel({ stopClaude: true }), 'Stop Claude and remove branch');
  assert.equal(removeBranchLabel({ tabs: 1, stopClaude: true }), 'Stop Claude and remove branch and 1 job');
  const after = removedNote('feature/x', { tabs: { removed: ['t1', 't2'], kept: 1 }, files: { moved: [{ path: 'a', size: 1500 }], kept: [{ path: 'b.csv', why: 'busy' }], gone: 0 } });
  assert.equal(after.text, 'Removed feature/x and 2 jobs from the Console; 1 file, 1.5 KB moved to your computer\'s bin. A job still running stays in the Console.');
  assert.equal(after.warn, '1 file couldn\'t be deleted and was kept: b.csv (a command or Claude started working in its folder).');
  assert.deepEqual(removedNote('feature/x', { tabs: { removed: [], kept: 0 }, files: null }), { text: 'Removed feature/x.', warn: null });
  for (const text of [after.text, after.warn, busyTabsWords([1, 2])]) assert.doesNotMatch(text, /\btabs?\b/i, 'jobs, not tabs');
  // Undo: how long it is offered, and that it restores the commits the window warns about.
  assert.equal(undoNote(), 'Undo, on the message afterwards for about 12 seconds, restores the branch with all its commits and its chats.');
  assert.equal(unmergedWords(1, 'main'), 'It has 1 commit not in main yet. It is deleted with the branch unless you undo.');
  assert.equal(unmergedWords(3, 'main'), 'It has 3 commits not in main yet. They are deleted with the branch unless you undo.');
  assert.doesNotMatch(`${undoNote()} ${unmergedWords(2, 'main')}`, /short while|thrown away/);
  assert.equal(goesWithWords(0), "along with Claude's notes and ideas for it.");
  assert.equal(goesWithWords(2), "along with Claude's notes and ideas for it, its chats, and the 2 commands run from them with their output.");

  // Ticking a job looks the files up again: what was ticked stays ticked, the new ones start as usual.
  const before = { made: [{ key: 'a' }, { key: 'b' }], appeared: [{ key: 'c' }] };
  const offer = { made: [{ key: 'a' }, { key: 'b' }, { key: 'd' }], appeared: [{ key: 'c' }, { key: 'e' }] };
  assert.deepEqual([...nextPicked(before, new Set(['a', 'c']), offer)].sort(), ['a', 'c', 'd'], 'b was unticked and stays so; d is new and made by a command');
});

test('a Console tab whose branch was removed says so, and stops saying it once the branch is back', () => {
  const run = { branch: 'feature/x', sha: 'abcdef1234' };
  const without = [{ name: 'main', sha: '1' }];
  assert.equal(branchRemoved(run, without), true);
  assert.equal(BRANCH_REMOVED, 'its branch was removed');
  assert.equal(versionWords(run, without, { quiet: true }), 'feature/x, version abcdef1', 'the note is beside it, not repeated');
  assert.equal(branchRemoved(run, [...without, { name: 'feature/x', sha: 'abcdef1234' }]), false, 'brought back');
  assert.equal(branchRemoved(run, []), false, 'branches not known yet: no note');
  assert.equal(branchRemoved({ branch: null }, without), false);
});

test('through the project\'s routes: remove asks first what else may go, undo brings back the commands only, and "Clear merged" keeps tabs', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-branch-removal-routes-')));
  const work = path.join(dir, 'work');
  fs.mkdirSync(work);
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: work });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'a.txt'), '1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  g('branch', 'feature/x');
  g('checkout', '-q', '-b', 'done');
  fs.writeFileSync(path.join(work, 'd.txt'), '1\n');
  g('add', '.');
  g('commit', '-q', '-m', 'done');
  g('checkout', '-q', 'main');
  g('merge', '-q', '--no-ff', '-m', 'take done', 'done');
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
    return res.json();
  };
  const { chats } = project;
  const jobs = chats.jobs;
  const tabs = chats.console;
  const job = (id, extra) => jobs.items.set(id, { id, command: `echo ${id}`, status: 'done', exitCode: 0, startedAt: now, endedAt: now + 1, ...extra });
  try {
    for (const b of ['feature/x', 'done']) chats.chats.set(b, { ...chats.get(b), id: `chat-${b}`, messages: said(`about ${b}`, now) });
    job('card', { chat: { id: 'chat-feature/x', branch: 'feature/x' }, branch: 'feature/x' });
    job('in-tab', { source: 'person', branch: 'feature/x' });
    tabs.open({ id: 'tx', jobId: 'in-tab' });
    job('done-card', { chat: { id: 'chat-done', branch: 'done' }, branch: 'done' });
    job('done-tab', { source: 'person', branch: 'done' });
    tabs.open({ id: 'td', jobId: 'done-tab' });

    const info = await call('/branches/remove-info?branch=feature%2Fx');
    assert.deepEqual(info, { tabs: [{ id: 'tx', n: 1, name: null, command: 'echo in-tab', busy: false, queued: false }], commands: 1 });
    const files = await call('/branches/remove-files?branch=feature%2Fx&tabs=tx');
    assert.deepEqual([files.made, files.appeared], [[], []], 'these made no files: the window leaves the box out');

    // Removed with its ticked job; undo brings back the branch and its chat's command, not the job.
    const res = await call('/branches/remove', { branch: 'feature/x', tabs: ['tx'] });
    assert.deepEqual(res.tabs, { removed: ['tx'], kept: 0 });
    assert.equal(jobs.get('card'), null);
    assert.equal(tabs.get('tx'), null);
    await call('/branches/restore', { branch: 'feature/x' });
    assert.ok(await project.repo.branchExists('feature/x'));
    assert.ok(jobs.get('card'), 'the command on its chat\'s card is back');
    assert.equal(tabs.get('tx'), null, 'the removed tab is not');

    // "Clear merged branches": never tabs or files, only the cards go with the chats, and come back with its undo.
    const cleared = await call('/branches/clear-merged', { local: ['done'], remote: [] });
    assert.deepEqual(cleared.local, ['done']);
    assert.equal(jobs.get('done-card'), null);
    assert.ok(tabs.get('td'), 'its Console tab stays');
    await call('/branches/clear-merged/undo', { local: ['done'], remote: [] });
    assert.ok(jobs.get('done-card'));
  } finally {
    server.close();
    project.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removing a branch Claude still builds stops Claude first and waits for its run to wind up', async () => {
  // A stand-in for Jobs: stopping ends the run a little later, as Jobs.finish does once Claude's work is saved.
  const fakeJobs = (endsAfter) => {
    const jobs = { running: true, stopped: 0, isRunning: () => jobs.running, stop: () => { jobs.stopped++; setTimeout(() => { jobs.running = false; }, endsAfter); } };
    return jobs;
  };
  const jobs = fakeJobs(30);
  assert.equal(await stopClaudeFirst(jobs, 'feature/x', { every: 5 }), true);
  assert.equal(jobs.stopped, 1);
  assert.equal(jobs.isRunning(), false);
  // Nothing to do when Claude isn't working on it.
  const idle = { isRunning: () => false, stop: () => { throw new Error('not running'); } };
  assert.equal(await stopClaudeFirst(idle, 'feature/x'), false);
  // A run that won't end in time: gives up, so the removal refuses as before.
  const stuck = fakeJobs(10_000);
  assert.equal(await stopClaudeFirst(stuck, 'feature/x', { timeoutMs: 40, every: 5 }), false);
  assert.equal(stuck.isRunning(), true);
});

test('the server stops Claude before removing only when the person was told so (stopClaude)', () => {
  const src = fs.readFileSync(new URL('./project.js', import.meta.url), 'utf8');
  const route = src.slice(src.indexOf("router.post('/branches/remove'"), src.indexOf("router.post('/branches/get-newest'"));
  assert.match(route, /if \(req\.body\.stopClaude === true\) await stopClaudeFirst\(jobs, branch\);\s*const busy = busyToRemove\(branch\);/);
});
