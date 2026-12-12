// Run with: npm test
// "New issue" in the PRs and issues view: an issue posted on the project's own GitHub repository with `gh`,
// optionally with a task linked to it (so the issue closes by itself once the work is merged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GithubOverview, newIssueTask, issueTargets, sendNewIssue } from './github.js';
import { Tasks } from './tasks.js';

const fakeRepo = (originUrl) => ({
  path: '/tmp/project',
  run: async () => (originUrl ? { code: 0, stdout: `${originUrl}\n` } : { code: 1, stdout: '' }),
});

/** A stand-in for `gh` that knows `issue create`, `issue list` and `api user`, and keeps the calls. */
function fakeGh({ issues = [], createOut = 'https://github.com/owner/project/issues/42\n', fail = null } = {}) {
  const calls = [];
  const run = async (_cmd, args) => {
    calls.push(args);
    if (fail) return fail;
    if (args[0] === 'issue' && args[1] === 'create') return { code: 0, stdout: `Creating issue in owner/project\n\n${createOut}`, stderr: '' };
    if (args[0] === 'api') return { code: 0, stdout: 'ann\n', stderr: '' };
    return { code: 0, stdout: JSON.stringify(args[0] === 'pr' ? [] : issues), stderr: '' };
  };
  return { calls, run };
}

test('makes an issue on the project\'s GitHub repository with gh, with its title and text', async () => {
  const gh = fakeGh();
  const overview = new GithubOverview(fakeRepo('git@github.com:owner/project.git'), { run: gh.run });
  const made = await overview.createIssue({ title: '  The sign-up page\n forgets my email ', body: 'Steps:\n1. Sign up\n' });
  assert.deepEqual(made, {
    number: 42, title: 'The sign-up page forgets my email', url: 'https://github.com/owner/project/issues/42',
    body: 'Steps:\n1. Sign up', github: 'owner/project',
  });
  assert.deepEqual(gh.calls[0], ['issue', 'create', '--repo', 'owner/project', '--title', 'The sign-up page forgets my email', '--body', 'Steps:\n1. Sign up']);
});

test('the new issue shows in the remembered list straight away', async () => {
  const gh = fakeGh({ issues: [{ number: 5, title: 'Old bug', createdAt: '2026-10-01T00:00:00Z' }] });
  const overview = new GithubOverview(fakeRepo('https://github.com/owner/project'), { run: gh.run, now: () => Date.parse('2026-11-28T10:00:00Z') });
  await overview.view();
  const lists = () => gh.calls.filter((a) => a[1] === 'list').length;
  const before = lists();
  await overview.createIssue({ title: 'New one', body: '' });
  const v = await overview.view(); // not asked again: the remembered list already has it
  assert.equal(lists(), before, 'GitHub is not asked for the list again');
  assert.deepEqual(v.issues.map((i) => [i.number, i.title, i.author, i.stage]), [[5, 'Old bug', null, 'unassigned'], [42, 'New one', 'ann', 'unassigned']]);
  assert.equal(v.issues[1].url, 'https://github.com/owner/project/issues/42');
});

test('refuses without a title, or when the project is not on GitHub, without calling gh', async () => {
  const gh = fakeGh();
  await assert.rejects(new GithubOverview(fakeRepo('https://github.com/o/p'), { run: gh.run }).createIssue({ title: '  ', body: 'x' }), /title/);
  await assert.rejects(new GithubOverview(fakeRepo('https://gitlab.com/o/p.git'), { run: gh.run }).createIssue({ title: 'A' }), /isn't on GitHub/);
  await assert.rejects(new GithubOverview(fakeRepo(null), { run: gh.run }).createIssue({ title: 'A' }), /isn't on GitHub/);
  assert.equal(gh.calls.length, 0);
});

test('says the same plain thing as the list when gh is missing or not signed in', async () => {
  const missing = new GithubOverview(fakeRepo('https://github.com/o/p'), { run: fakeGh({ fail: { code: 'ENOENT' } }).run });
  const listError = (await missing.view()).error;
  await assert.rejects(missing.createIssue({ title: 'A' }), (err) => err.message === listError && /cli\.github\.com/.test(err.message));

  const signedOut = new GithubOverview(fakeRepo('https://github.com/o/p'), { run: fakeGh({ fail: { code: 1, stderr: 'To get started with GitHub CLI, please run:  gh auth login' } }).run });
  await assert.rejects(signedOut.createIssue({ title: 'A' }), /GitHub doesn't know who you are yet/);
});

test('a task for the new issue is linked to it, like one made from an existing issue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-new-issue-'));
  try {
    const made = { number: 42, title: 'Forgets my email', url: 'https://github.com/owner/project/issues/42', body: 'It forgets.', github: 'owner/project' };
    const t = newIssueTask(made);
    assert.equal(t.title, 'Issue #42: Forgets my email');
    assert.match(t.prompt, /Resolve GitHub issue #42 in owner\/project: Forgets my email/);
    assert.match(t.prompt, /It forgets\./);
    assert.match(t.prompt, /mention "#42" in the commit message/);
    const list = new Tasks(null, dir);
    const task = list.add({ ...t, base: 'main' });
    assert.deepEqual(task.issue, { number: 42, url: 'https://github.com/owner/project/issues/42', title: 'Forgets my email' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- choosing which open project's GitHub page the issue goes on ---------------------------------------------

/** An open project as the route sees it, on GitHub as `originUrl` (or not, with null). */
const fakeProject = (id, name, originUrl, gh = fakeGh()) => ({ id, name, githubOverview: new GithubOverview(fakeRepo(originUrl), { run: gh.run }), gh });

test('the issue can go on this project or another open one on GitHub; ones not on GitHub are left out', async () => {
  const here = fakeProject('h1', 'branch-space', 'git@github.com:me/branch-space.git');
  const bike = fakeProject('b1', 'bike-fit', 'https://github.com/me/bike-fit');
  const local = fakeProject('l1', 'mujoco-cyclist', null);
  assert.deepEqual(await issueTargets(here, [bike, local]), [
    { id: 'h1', name: 'branch-space', github: 'me/branch-space', current: true },
    { id: 'b1', name: 'bike-fit', github: 'me/bike-fit', current: false },
  ]);
  // This project first even when it isn't on GitHub itself: then only the others are offered.
  assert.deepEqual((await issueTargets(local, [here, bike])).map((t) => t.name), ['branch-space', 'bike-fit']);
  // A project that can't say where it is (an error) is left out rather than failing the list.
  const broken = { id: 'x', name: 'broken', githubOverview: { githubRepo: async () => { throw new Error('gone'); } } };
  assert.deepEqual((await issueTargets(here, [broken])).map((t) => t.name), ['branch-space']);
});

test('the issue is posted on the chosen project\'s repository, and its task goes on that project\'s list', async () => {
  const gh = fakeGh({ createOut: 'https://github.com/me/bike-fit/issues/7\n' });
  const bike = fakeProject('b1', 'bike-fit', 'https://github.com/me/bike-fit', gh);
  const added = [];
  const sent = await sendNewIssue({ to: { ...bike, addTask: async (t) => (added.push(t), { id: 't1', ...t }) }, title: 'Saddle too high', body: 'It is.', task: true });
  assert.deepEqual(gh.calls[0], ['issue', 'create', '--repo', 'me/bike-fit', '--title', 'Saddle too high', '--body', 'It is.']);
  assert.deepEqual(sent.project, { id: 'b1', name: 'bike-fit', github: 'me/bike-fit', current: false });
  assert.equal(sent.issue.number, 7);
  assert.equal(added.length, 1);
  assert.deepEqual(added[0].issue, { number: 7, url: 'https://github.com/me/bike-fit/issues/7', title: 'Saddle too high' });
  assert.match(added[0].prompt, /Resolve GitHub issue #7 in me\/bike-fit/);
  assert.equal(sent.task.id, 't1');

  // Without the box ticked no task is made; a task that can't be added doesn't hide that the issue was posted.
  const none = await sendNewIssue({ to: { ...bike, addTask: () => assert.fail('no task') }, title: 'A' });
  assert.equal(none.task, null);
  const failed = await sendNewIssue({ to: { ...bike, addTask: async () => { throw new Error('bike-fit has no main line yet'); } }, title: 'B', task: true });
  assert.equal(failed.issue.number, 7);
  assert.equal(failed.taskError, 'bike-fit has no main line yet');
});
