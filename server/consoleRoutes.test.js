// The shared Console through the app's own routes (see server/consoleTabs.js and the /console routes in project.js):
// a job approved in a chat is moved there and leaves a one-line note in the chat; it is run again on another branch
// (where a fix was built) and on the main line with unsaved changes, and with its command changed, each run kept in the
// same tab with the version it ran on; the person's own "New job"; closing and reopening tabs; Claude running a command
// straight in the Console; and what Claude in any chat is told about it all. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { openProject } from './project.js';
import { ChatJobs } from './chatJobs.js';
import { ConsoleTabs, consoleNote } from './consoleTabs.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
const posix = process.platform !== 'win32';

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

/** A stand-in for the claude CLI: run N replies with the contents of reply-N.txt (or "reply N"), and logs its input. */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
if [ -e "${dir}/reply-$n.txt" ]; then r=$(node -e 'process.stdout.write(JSON.stringify(require("fs").readFileSync(process.argv[1],"utf8")))' "${dir}/reply-$n.txt"); else r='"reply '$n'"'; fi
printf '%s\\n' '{"type":"result","result":'"$r"',"session_id":"s1"}'
`,
    { mode: 0o755 },
  );
  return fake;
}

test('jobs move to the shared Console, run again there on other branches and versions, and Claude sees every run', { skip: !posix && 'needs a POSIX shell', timeout: 90000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-console-routes-')));
  const saved = { ...process.env };
  let project;
  let server;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'parser.txt'), 'parser: broken\n');
    fs.writeFileSync(path.join(repoDir, 'check.sh'), 'cat parser.txt\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    // A branch where the fix was built (made with plain git, no Claude needed).
    await git(['branch', 'fix-parser'], { cwd: repoDir });
    const side = path.join(dir, 'side');
    await git(['worktree', 'add', '-q', side, 'fix-parser'], { cwd: repoDir });
    fs.writeFileSync(path.join(side, 'parser.txt'), 'parser: fixed\n');
    await git(['add', '.'], { cwd: side });
    await git([...ID, 'commit', '-q', '-m', 'Fix the parser'], { cwd: side });
    await git(['worktree', 'remove', '--force', side], { cwd: repoDir });
    Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' });
    const head = async (ref) => (await git(['rev-parse', ref], { cwd: repoDir })).stdout.trim();
    const mainSha = await head('main');
    const fixSha = await head('fix-parser');

    const dataDir = path.join(dir, 'data');
    project = await openProject(repoDir, { dataDir, log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0 });
    project.chats.bin = fakeClaude(dir);
    const app = express();
    app.use(express.json());
    app.use('/api', project.router);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = (u) => `http://127.0.0.1:${server.address().port}/api${u}`;
    const post = async (u, body = {}) => {
      const res = await fetch(url(u), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    };
    const call = async (u, body) => {
      const { status, data } = await post(u, body);
      assert.equal(status, 200, data.error);
      return data;
    };
    const state = async () => (await fetch(url('/state'))).json();
    const jobs = project.chats.jobs;
    const output = (id) => jobs.tailText(id);
    const ended = (id) => until(() => jobs.get(id)?.status !== 'running' && jobs.get(id));
    const chat = (branch) => project.chats.viewOf(branch);
    const idle = (branch) => until(() => chat(branch).status === 'idle' && chat(branch));
    const runsLog = () => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

    // Claude asks to run the check in the main line's chat; the person approves it, and it runs as a card there.
    fs.writeFileSync(path.join(dir, 'reply-1.txt'), 'Let me check.\n\n```run\nsh check.sh\n```');
    await call('/chat', { text: 'does the parser work?', branch: 'main' });
    let view = await until(() => {
      const v = chat('main');
      const m = v.messages.find((x) => x.role === 'run');
      return v.status === 'idle' && m && !m.checking && v;
    });
    const card = view.messages.find((m) => m.role === 'run');
    await call('/chat/run/approve', { branch: 'main', id: card.id });
    const firstId = await until(() => chat('main').messages.find((m) => m.id === card.id)?.jobId);
    const first = await ended(firstId);
    assert.match(output(firstId), /parser: broken/);
    assert.equal(first.sha, mainSha, 'the version it ran on is kept with it');
    assert.equal(first.dirty, false);
    assert.equal(first.branch, 'main');

    // "Keep as a job" once it has finished: it becomes Job 1 in the Console, and the card in the chat becomes one line naming it.
    const moved = await call('/console/keep', { branch: 'main', id: card.id });
    assert.equal(moved.tab.n, 1);
    assert.deepEqual(moved.tab.runs, [firstId]);
    const line = moved.chat.messages.find((m) => m.id === card.id);
    assert.equal(line.movedTo, moved.tab.id);
    assert.equal(line.tabN, 1);
    assert.equal(line.kept, true);
    assert.equal(jobs.get(firstId).tab, moved.tab.id);
    assert.deepEqual((await state()).consoleTabs.map((t) => t.n), [1]);
    assert.equal(project.chats.jobs.forChat(chat('main').id).length, 0, 'it is no longer one of the chat\'s jobs');
    // (Keeping it again is refused, and changes nothing.)
    const keptAgain = await post('/console/keep', { branch: 'main', id: card.id });
    assert.equal(keptAgain.status, 400);
    assert.match(keptAgain.data.error, /a job in the Console already/);
    assert.deepEqual((await state()).consoleTabs.map((t) => t.n), [1]);

    // "Re-run on…" the branch with the fix: the same command, as run 2 in the same tab, on that branch's latest version.
    const tab = moved.tab.id;
    let res = await call(`/console/tabs/${tab}/rerun`, { branch: 'fix-parser' });
    assert.equal(res.tab.id, tab);
    assert.equal(res.tab.runs.length, 2);
    const second = await ended(res.job.id);
    assert.equal(second.status, 'done');
    assert.match(output(second.id), /parser: fixed/);
    assert.equal(second.branch, 'fix-parser');
    assert.equal(second.sha, fixSha);
    assert.equal(second.source, 'person', 'the person ran it: no approval step');

    // Re-run on the main line while its folder has unsaved changes: the run says so.
    fs.writeFileSync(path.join(repoDir, 'parser.txt'), 'parser: half fixed\n');
    res = await call(`/console/tabs/${tab}/rerun`, { branch: 'main' });
    const third = await ended(res.job.id);
    assert.match(output(third.id), /half fixed/);
    assert.equal(third.sha, mainSha);
    assert.equal(third.dirty, true);
    // A plain "Re-run" runs on the branch of the latest run (here the main line).
    res = await call(`/console/tabs/${tab}/rerun`, {});
    assert.equal((await ended(res.job.id)).branch, 'main');
    // "Edit and re-run": another command, on the branch picked.
    res = await call(`/console/tabs/${tab}/rerun`, { branch: 'fix-parser', command: 'echo edited && sh check.sh' });
    const fifth = await ended(res.job.id);
    assert.equal(fifth.command, 'echo edited && sh check.sh');
    assert.match(output(fifth.id), /edited\s+parser: fixed/);
    assert.equal(res.tab.runs.length, 5, 'every run stays in the tab as its history');

    // "+ New job": the person's own command, in a tab of its own, on the branch they picked.
    const mine = await call('/console/jobs', { command: 'sleep 30', branch: 'fix-parser' });
    assert.equal(mine.tab.n, 2);
    assert.equal(mine.job.source, 'person');
    assert.equal(mine.job.sha, fixSha);
    // A tab can't be closed (or re-run) while it still runs.
    assert.equal((await post(`/console/tabs/${mine.tab.id}/close`)).status, 400);
    assert.match((await post(`/console/tabs/${mine.tab.id}/rerun`)).data.error, /still running/);
    jobs.force(mine.job.id);
    await ended(mine.job.id);
    const closed = await call(`/console/tabs/${mine.tab.id}/close`);
    assert.equal(closed.tab.closed, true);
    assert.equal((await state()).consoleTabs.find((t) => t.id === mine.tab.id).closed, true, 'closed tabs are kept, to reopen');
    assert.equal((await call(`/console/tabs/${mine.tab.id}/reopen`)).tab.closed, false);
    await call(`/console/tabs/${mine.tab.id}/close`);
    // Unknown branches and empty commands are refused in plain words.
    assert.match((await post('/console/jobs', { command: 'ls', branch: 'nope' })).data.error, /no branch called 'nope'/);
    assert.match((await post('/console/jobs', { command: '  ', branch: 'main' })).data.error, /Write the command/);

    // Claude in another chat is told the Console's tabs: each run with the version it ran on and where its whole
    // output is, so it can compare the run before the fix with the one after.
    await call('/chat', { text: 'compare the runs before and after the fix', branch: 'fix-parser' });
    await idle('fix-parser');
    const told = runsLog().at(-1);
    assert.match(told, /The shared Console/);
    assert.match(told, /Job 1: `sh check\.sh`/);
    assert.match(told, new RegExp(`Run 1, on branch \`main\` at commit ${mainSha.slice(0, 7)}`));
    assert.match(told, new RegExp(`Run 2, on branch \`fix-parser\` at commit ${fixSha.slice(0, 7)}, still the branch's latest`));
    assert.match(told, /Run 3, on branch `main` at commit \w{7} plus changes not committed yet/);
    assert.match(told, /Run 5 \(the latest\), changed to `echo edited && sh check\.sh`/);
    assert.match(told, /the person ran it themselves/);
    assert.match(told, /whole output is in \S+chat-jobs\/text\/\S+\.txt/);
    assert.match(told, /Closed jobs[^\n]*Job 2: `sleep 30`/);
    assert.match(told, new RegExp(`--add-dir ${path.join(dataDir, 'chat-jobs', 'text').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const file = /whole output is in (\S+\.txt)/.exec(told)[1];
    assert.match(fs.readFileSync(file, 'utf8'), /parser: broken/, 'the saved output Claude may read');

    // Claude asks for a job (```job name="checks"```): once approved ("Start now"), it gets a job of its own in the
    // Console, named, and its card says so in one line.
    fs.writeFileSync(path.join(dir, `reply-${Number(fs.readFileSync(path.join(dir, 'count'), 'utf8')) + 1}.txt`), 'Running it as a job.\n\n```job name="checks"\nsh check.sh\n```');
    await call('/chat', { text: 'run the check in the console', branch: 'fix-parser' });
    view = await until(() => {
      const v = chat('fix-parser');
      const m = v.messages.find((x) => x.role === 'run');
      return v.status === 'idle' && m && !m.checking && v;
    });
    const asked = view.messages.find((m) => m.role === 'run');
    assert.equal(asked.job, true);
    assert.equal(asked.toConsole, true);
    assert.equal(asked.queue, true, 'a job goes in the queue unless the person starts it at once');
    await call('/chat/run/approve', { branch: 'fix-parser', id: asked.id });
    const inConsole = await until(() => chat('fix-parser').messages.find((m) => m.id === asked.id && m.movedTo));
    const claudeTab = project.chats.console.get(inConsole.movedTo);
    assert.equal(claudeTab.n, 3);
    assert.equal(claudeTab.name, 'checks');
    assert.equal(inConsole.tabN, 3);
    assert.match(output((await ended(inConsole.jobId)).id), /parser: fixed/);

    // The tabs and their runs are kept across a restart of the app.
    const again = new ConsoleTabs(dataDir, new ChatJobs(dataDir));
    assert.deepEqual(again.list().map((t) => [t.n, t.runs.length, t.closed]), [[1, 5, false], [2, 1, true], [3, 1, false]]);
    assert.equal(consoleNote([]), '');

    // Closed tabs can be removed for good, with their output; open ones can't. Claude is no longer told about them.
    assert.equal((await post(`/console/tabs/${tab}/remove`)).status, 400, 'an open tab has to be closed first');
    assert.ok((await state()).consoleTabs.some((t) => t.id === tab));
    const scratch = await call('/console/jobs', { command: 'echo scratch-tab', branch: 'main' });
    await ended(scratch.job.id);
    assert.equal((await post(`/console/tabs/${scratch.tab.id}/remove`)).status, 400, 'a tab not closed yet is refused');
    await call(`/console/tabs/${scratch.tab.id}/close`);
    const removed = await call(`/console/tabs/${scratch.tab.id}/remove`);
    assert.deepEqual(removed.removed, [scratch.tab.id]);
    assert.ok(!(await state()).consoleTabs.some((t) => t.id === scratch.tab.id), 'the tab is gone from the list');
    assert.equal(jobs.get(scratch.job.id), null, 'and its run');
    assert.equal((await state()).consoleLast, scratch.tab.n, 'the page still knows there was one, so a line about it says it was removed');
    assert.equal((await post(`/console/tabs/${scratch.tab.id}/remove`)).status, 400, 'it is not there any more');
    await call('/chat', { text: 'what is in the console now', branch: 'fix-parser' });
    await idle('fix-parser');
    assert.doesNotMatch(runsLog().at(-1), /scratch-tab/);
    assert.match(runsLog().at(-1), /Job 2: `sleep 30`/, 'the tabs still there are told');
    // "Remove all" takes every closed tab and leaves the open ones.
    assert.deepEqual((await call('/console/closed/remove', {})).removed, [mine.tab.id]);
    assert.ok((await state()).consoleTabs.every((t) => !t.closed), 'no closed tab is left');
    assert.equal((await state()).consoleTabs.length, 2, 'open tabs stay');
    assert.deepEqual((await call('/console/closed/remove', {})).removed, []);
    // One run of an open job removed on its own (from a version's list in the picture): the job keeps its other runs.
    const one = await call(`/console/tabs/${tab}/runs/${second.id}/remove`, {});
    assert.deepEqual(one, { removed: second.id, tab, tabGone: false });
    const left = (await state()).consoleTabs.find((t) => t.id === tab);
    assert.equal(left.runs.length, 4);
    assert.ok(!left.runs.includes(second.id));
    assert.equal(jobs.get(second.id), null, 'its record and output go');
    assert.equal((await post(`/console/tabs/${tab}/runs/${second.id}/remove`)).status, 400, 'it is not there any more');
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    await new Promise((r) => (server ? server.close(r) : r()));
    process.env = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
