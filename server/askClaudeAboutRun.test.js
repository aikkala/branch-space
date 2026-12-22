// Run with: npm test
// "Ask Claude" on a Console job's tab (web/src/Console.jsx, AskClaude.jsx, askClaude.js; server/runAsk.js): which chat it
// opens, the chip it puts in the message box, the note Claude gets with the message (branch, commit, status, output
// tail, log path, and a warning when Claude's folder holds other code than the run used), a message without a chip
// left as it was, and the button and chips as they are drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatSystemPrompt, turnPrompt } from './chat.js';
import { RUN_ASK_RULE, cleanRunAsks, codeMatch, runAskLabel, runAskNote, runAskStatus } from './runAsk.js';
import { askChatBranch, askChip, askLabel, askStatus, askWentWrong, withAsk, MAX_ASKS } from '../web/src/askClaude.js';

const posix = process.platform !== 'win32';
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const OTHER = '9999999aaaaaaabbbbbbbcccccccdddddddeeeee';
const branches = [{ name: 'main' }, { name: 'feature/x' }, { name: 'fix/y' }];

// ---- which chat opens --------------------------------------------------------------------------------------------

test('a run of a job that came from a chat opens the current chat on that chat\'s branch', () => {
  const run = { id: 'j1', branch: 'feature/x', chat: { id: 'c1', branch: 'main' } };
  assert.equal(askChatBranch(run, { runs: [run], branches, defaultBranch: 'main' }), 'main');
  // (Kept from a chat's card: the tab remembers where it came from.)
  const kept = { id: 'j2', branch: 'feature/x', chat: { id: 'c9', branch: 'feature/x' } };
  assert.equal(askChatBranch(kept, { tab: { from: { chat: 'c9', branch: 'feature/x' } }, runs: [kept], branches }), 'feature/x');
});

test('a job started in the Console opens the chat on the branch its run ran on', () => {
  const run = { id: 'j1', branch: 'fix/y', source: 'person', chat: null };
  assert.equal(askChatBranch(run, { tab: { from: null }, runs: [run], branches, defaultBranch: 'main' }), 'fix/y');
});

test('a run again on another branch opens the chat on that branch; one on the same branch stays with the job\'s chat', () => {
  const first = { id: 'j1', branch: 'main', chat: { id: 'c1', branch: 'main' } };
  const elsewhere = { id: 'j2', branch: 'fix/y', source: 'person', chat: null };
  const tab = { from: { chat: 'c1', branch: 'main' } };
  assert.equal(askChatBranch(elsewhere, { tab, runs: [first, elsewhere], branches, defaultBranch: 'main' }), 'fix/y');
  const same = { id: 'j3', branch: 'main', source: 'person', chat: null };
  assert.equal(askChatBranch(same, { tab, runs: [first, elsewhere, same], branches, defaultBranch: 'main' }), 'main');
  // (A job from a chat about main whose command ran on feature/x: run again there, the chat about main still opens.)
  const fromMain = { id: 'k1', branch: 'feature/x', chat: { id: 'c1', branch: 'main' } };
  const again = { id: 'k2', branch: 'feature/x', source: 'person', chat: null };
  assert.equal(askChatBranch(again, { tab: { from: { chat: 'c1', branch: 'main' } }, runs: [fromMain, again], branches }), 'main');
});

test('a branch that is gone falls back to the run\'s branch, then to the main line', () => {
  const run = { id: 'j1', branch: 'fix/y', chat: { id: 'c1', branch: 'removed' } };
  assert.equal(askChatBranch(run, { runs: [run], branches, defaultBranch: 'main' }), 'fix/y');
  const lost = { id: 'j2', branch: 'gone-too', chat: null };
  assert.equal(askChatBranch(lost, { runs: [lost], branches, defaultBranch: 'main' }), 'main');
});

// ---- the chip ----------------------------------------------------------------------------------------------------

test('the chip names the job (its name when it has one), the run and how it stands, the same on the page and the server', () => {
  const cases = [
    [{ status: 'failed', exitCode: 1 }, 'failed (exit 1)'],
    [{ status: 'failed', exitCode: null }, "couldn't start"],
    [{ status: 'done', exitCode: 0 }, 'finished OK'],
    [{ status: 'stopped', exitCode: 130 }, 'stopped (exit 130)'],
    [{ status: 'stopped', exitCode: null }, 'stopped'],
    [{ status: 'running' }, 'running'],
  ];
  for (const [j, words] of cases) {
    assert.equal(askStatus(j), words);
    assert.equal(runAskStatus(j), words);
  }
  const run = { id: 'j1', status: 'failed', exitCode: 1 };
  assert.equal(askLabel({ run, tab: { n: 3 }, runN: 2 }), 'Job 3 · run 2 · failed (exit 1)');
  assert.equal(runAskLabel({ j: run, tab: { n: 3 }, runN: 2 }), 'Job 3 · run 2 · failed (exit 1)');
  assert.equal(askLabel({ run, tab: { n: 3, name: 'train' }, runN: 1 }), 'train · run 1 · failed (exit 1)');
  assert.deepEqual(askChip({ run, tab: { id: 'T3', n: 3 }, runN: 2 }), { job: 'j1', tab: 'T3', label: 'Job 3 · run 2 · failed (exit 1)' });
});

test('the button stands out for a run that failed or was stopped with an error', () => {
  assert.equal(askWentWrong({ status: 'failed', exitCode: 1 }), true);
  assert.equal(askWentWrong({ status: 'failed', exitCode: null, error: 'no such file' }), true);
  assert.equal(askWentWrong({ status: 'stopped', error: 'killed' }), true);
  assert.equal(askWentWrong({ status: 'stopped' }), false);
  assert.equal(askWentWrong({ status: 'done', exitCode: 0 }), false);
  assert.equal(askWentWrong({ status: 'running' }), false);
});

test('chips go beside each other as attached files do; the same run again replaces its chip', () => {
  const a = { job: 'a', label: 'Job 1 · run 1 · running' };
  const b = { job: 'b', label: 'Job 2 · run 1 · finished OK' };
  let list = withAsk([], a);
  list = withAsk(list, b);
  assert.deepEqual(list.map((c) => c.job), ['a', 'b']);
  list = withAsk(list, { job: 'a', label: 'Job 1 · run 1 · failed (exit 1)' });
  assert.deepEqual(list.map((c) => c.label), ['Job 1 · run 1 · failed (exit 1)', 'Job 2 · run 1 · finished OK']);
  for (let i = 0; i < 10; i++) list = withAsk(list, { job: `x${i}`, label: String(i) });
  assert.equal(list.length, MAX_ASKS);
  assert.deepEqual(cleanRunAsks(['a', 'a', { job: 'b' }, 3, '', null, 'c', 'd', 'e', 'f', 'g']), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(cleanRunAsks(undefined), []);
});

// ---- the note ----------------------------------------------------------------------------------------------------

const failed = {
  id: 'j1', command: 'python train.py --epochs 3', branch: 'feature/x', sha: SHA, dirty: false, status: 'failed', exitCode: 1,
  startedAt: new Date(2026, 11, 22, 14, 5, 3).getTime(), endedAt: new Date(2026, 11, 22, 14, 7, 9).getTime(), source: 'person',
  ranWith: { env: 'conda environment “fit”', vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job' }, { name: 'API_TOKEN', secret: true, from: 'job' }, { name: 'DATA', value: '/data', from: 'project' }] },
};

test('the note holds the job, run, command, variables, branch and commit, status, times, output tail and log path', () => {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n') + '\nTraceback: ValueError: bad shape';
  const note = runAskNote({ label: 'Job 3 · run 2 · failed (exit 1)', j: failed, tab: { n: 3, name: 'train' }, runN: 2, runs: 2, text, file: '/data/text/j1.txt', reads: { branch: 'feature/x', sha: SHA } });
  assert.match(note, /^\(The person asked this message about a run in the Console, shown as "Job 3 · run 2 · failed \(exit 1\)"/);
  assert.match(note, /Job 3 \(named "train"\), run 2 of 2 \(its latest\)/);
  assert.match(note, /Command: `python train\.py --epochs 3`/);
  assert.match(note, /set for this job only: CUDA_VISIBLE_DEVICES=, API_TOKEN \(secret, value not shown\)/);
  assert.match(note, /project's variables: DATA=\/data/);
  assert.match(note, /on branch `feature\/x` at commit abcdef1/);
  assert.ok(note.includes(`full commit ${SHA}`));
  assert.match(note, /Status: FAILED with exit code 1 after/);
  assert.match(note, /Started: 2026-12-22 14:05:03; ended: 2026-12-22 14:07:09/);
  assert.match(note, /Who started it: the person ran it themselves/);
  assert.match(note, /whole saved output \(201 lines\) is in \/data\/text\/j1\.txt/);
  assert.match(note, /The last 80 lines of its output/);
  assert.match(note, /Traceback: ValueError: bad shape/);
  assert.doesNotMatch(note, /\bline 100\n/);
  assert.match(note, /That is the same commit the run used \(abcdef1\)/);
});

test('the note flags a folder on another commit or branch than the run used, and says how to read the run\'s version', () => {
  const other = codeMatch(failed, { branch: 'main', sha: OTHER, project: true });
  assert.equal(other.same, false);
  assert.match(other.words, /project's own folder, which has branch `main` at commit 9999999 checked out/);
  assert.match(other.words, /CAREFUL: that is NOT the code this run used: it ran on branch `feature\/x` at commit abcdef1/);
  assert.match(other.words, /git show abcdef1:<path>/);
  const sameCommit = codeMatch(failed, { branch: 'main', sha: SHA });
  assert.equal(sameCommit.same, false);
  assert.match(sameCommit.words, /ran on branch `feature\/x`, not `main`, but both were at the same commit/);
  const dirty = codeMatch({ ...failed, dirty: true }, { branch: 'feature/x', sha: SHA });
  assert.match(dirty.words, /changes not committed yet, which git doesn't have/);
  assert.equal(codeMatch(failed, { branch: 'feature/x', sha: SHA }).same, true);
  const building = codeMatch(failed, { branch: 'feature/x', building: true });
  assert.match(building.words, /builder's folder/);
  assert.match(building.words, /git show abcdef1:<path>/);
  assert.match(codeMatch({ ...failed, sha: null }, { branch: 'feature/x', sha: SHA }).words, /doesn't say which commit/);
});

test('chat Claude\'s standing instructions say what the note means', () => {
  const prompt = chatSystemPrompt({ branch: 'main', defaultBranch: 'main' });
  assert.ok(prompt.includes(RUN_ASK_RULE));
  assert.match(RUN_ASK_RULE, /Ask Claude/);
  assert.match(RUN_ASK_RULE, /git show <commit>:<path>/);
});

test('a message without a chip is told as before', () => {
  const plain = turnPrompt({ text: 'hello', branch: 'main' });
  assert.equal(turnPrompt({ text: 'hello', branch: 'main', asked: '' }), plain);
  assert.doesNotMatch(plain, /asked this message about a run/);
  const said = turnPrompt({ text: 'and now?', branch: 'main', history: [{ role: 'user', text: 'hi' }, { role: 'claude', text: 'hello' }] });
  assert.doesNotMatch(said, /asked about/);
  const withChip = turnPrompt({ text: 'and now?', branch: 'main', history: [{ role: 'user', text: 'why?', runs: [{ job: 'j1', label: 'Job 1 · run 1 · failed (exit 1)' }] }] });
  assert.match(withChip, /Person: why\? \(asked about a Console run: Job 1 · run 1 · failed \(exit 1\)\)/);
});

// ---- with a real chat --------------------------------------------------------------------------------------------

async function makeRepo(dir) {
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'fail.sh'), 'echo starting\necho "Error: the answer is not 42"\nexit 1\n');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  return repoDir;
}

/** A stand-in for the claude CLI that logs what it is sent and replies "reply N". */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
n=$(( $(cat "${dir}/count" 2>/dev/null || echo 0) + 1 ))
echo $n > "${dir}/count"
{ echo "=== run $n"; echo "args: $*"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
printf '%s\\n' '{"type":"result","result":"reply '$n'","session_id":"s1"}'
`, { mode: 0o755 });
  return fake;
}
const runsLog = (dir) => fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('=== run ').filter(Boolean);

async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('a message with a chip gives Claude the run\'s note, and shows the chip on the message; one without a chip is unchanged', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-ask-'));
  const repoDir = await makeRepo(dir);
  const repo = new Repo(repoDir);
  const chats = new Chats(repo, path.join(dir, 'data'), { bin: fakeClaude(dir) });
  try {
    const { tab, job } = await chats.consoleRun({ command: 'sh fail.sh', branch: 'main', defaultBranch: 'main' });
    const ran = await until(() => {
      const j = chats.jobs.get(job.id);
      return j && j.status !== 'running' ? j : null;
    });
    assert.equal(ran.status, 'failed');
    const runSha = ran.sha;
    assert.ok(runSha, 'the run knows its commit');
    // (The main line moves on after the run: the chat's folder then holds other code than the run used.)
    fs.writeFileSync(path.join(repoDir, 'fail.sh'), 'echo fixed\n');
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-am', 'second'], { cwd: repoDir });

    await chats.send('why did it fail?', 'main', { defaultBranch: 'main', runs: [job.id] });
    await until(() => chats.viewOf('main').status === 'idle');
    const sent = runsLog(dir)[0];
    assert.match(sent, /\(The person asked this message about a run in the Console, shown as "Job 1 · run 1 · failed \(exit 1\)"/);
    assert.match(sent, /Command: `sh fail\.sh`/);
    assert.ok(sent.includes(`on branch \`main\` at commit ${runSha.slice(0, 7)}`));
    assert.ok(sent.includes(`full commit ${runSha}`));
    assert.match(sent, /Status: FAILED with exit code 1/);
    assert.match(sent, /Error: the answer is not 42/);
    assert.ok(sent.includes(`is in ${chats.jobs.textFile(job.id)}`));
    assert.ok(fs.existsSync(chats.jobs.textFile(job.id)), 'the whole output is saved for Claude to read');
    assert.match(sent, /CAREFUL: that is NOT the code this run used/);
    assert.ok(sent.includes(`git show ${runSha.slice(0, 7)}:<path>`));
    assert.ok(sent.indexOf('asked this message about a run') < sent.lastIndexOf('why did it fail?'), 'the note comes before the question');
    assert.match(sent, new RegExp(`--add-dir ${chats.jobs.textDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const mine = chats.viewOf('main').messages.find((m) => m.role === 'user');
    assert.deepEqual(mine.runs, [{ job: job.id, tab: tab.id, label: 'Job 1 · run 1 · failed (exit 1)' }]);

    // A message without a chip: no note, and nothing about runs on the message.
    await chats.send('thanks', 'main', { defaultBranch: 'main' });
    await until(() => chats.viewOf('main').status === 'idle' && runsLog(dir).length === 2);
    const second = runsLog(dir)[1];
    assert.doesNotMatch(second.slice(second.lastIndexOf('---')), /asked this message about a run/);
    assert.equal(chats.viewOf('main').messages.filter((m) => m.role === 'user')[1].runs, undefined);

    // Only a chip, no words: it is sent all the same.
    await chats.send('', 'main', { defaultBranch: 'main', runs: [job.id] });
    await until(() => chats.viewOf('main').status === 'idle' && runsLog(dir).length === 3);
    assert.match(runsLog(dir)[2], /\(See the run I asked about\.\)/);

    // A run that is gone is refused in words, so the person can take its chip off.
    await assert.rejects(chats.send('and this?', 'main', { defaultBranch: 'main', runs: ['no-such-job'] }), /removed meanwhile/);
  } finally {
    await chats.stopAll?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- as drawn ----------------------------------------------------------------------------------------------------

/** Elements from the page's modules rendered to HTML: `list` is [[module, name, props]]; null without the dev packages. */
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
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const out = [];
    for (const [file, name, props] of list) {
      const mod = await server.ssrLoadModule(file);
      out.push(renderToStaticMarkup(createElement(mod[name], props)));
    }
    return out;
  } finally {
    await server.close();
  }
}

test('the button, the chip in the message box and the chip on the sent message, as drawn', { timeout: 60000 }, async (t) => {
  const f = '/web/src/AskClaude.jsx';
  const onAsk = () => {};
  const bad = { id: 'j1', tab: 'T3', status: 'failed', exitCode: 1, branch: 'fix/y', chat: null };
  const good = { ...bad, status: 'done', exitCode: 0 };
  const chip = { job: 'j1', tab: 'T3', label: 'Job 3 · run 2 · failed (exit 1)' };
  const html = await render([
    [f, 'AskButton', { run: bad, runN: 2, tab: { id: 'T3', n: 3 }, runs: [bad], branches, onAsk }],
    [f, 'AskButton', { run: good, runN: 2, tab: { id: 'T3', n: 3 }, runs: [good], branches, onAsk }],
    [f, 'AskButton', { run: good, runs: [good], branches }],
    [f, 'AskChips', { chips: [chip], onRemove: () => {} }],
    [f, 'AskChips', { chips: [] }],
    [f, 'AskedRuns', { runs: [chip], onShow: () => {} }],
    [f, 'AskedRuns', { runs: undefined }],
  ]);
  if (!html) return t.skip('needs the dev packages (vite)');
  const [wrong, fine, none, box, emptyBox, sent, plain] = html;
  assert.match(wrong, /<button[^>]*class="msg-build console-ask primary"[^>]*>Ask Claude<\/button>/);
  assert.match(wrong, /opens the chat about fix\/y/);
  assert.match(fine, /class="msg-build console-ask"/);
  assert.doesNotMatch(fine, /primary/);
  assert.equal(none, '');
  assert.match(box, /class="attachments ask-chips"/);
  assert.match(box, /Job 3 · run 2 · failed \(exit 1\)/);
  assert.match(box, /aria-label="Take off Job 3 · run 2 · failed \(exit 1\)"/);
  assert.equal(emptyBox, '');
  assert.match(sent, /<button[^>]*class="attached-file ask-chip"[^>]*title="Show this run in the Console"/);
  assert.match(sent, /Job 3 · run 2 · failed \(exit 1\)/);
  assert.equal(plain, '');
});

test('the Console puts Ask Claude in the tab\'s top row, and the chat sends the chips along', () => {
  const read = (f) => fs.readFileSync(fileURLToPath(new URL(`../web/src/${f}`, import.meta.url)), 'utf8');
  const consoleSrc = read('Console.jsx');
  const top = consoleSrc.slice(consoleSrc.indexOf('<div className="console-run-top">'), consoleSrc.indexOf('{error && <span className="error small">{error}</span>}'));
  assert.ok(top.indexOf('<AskButton') > top.indexOf('Remove run…'), 'after Run again, Close tab and Remove run');
  assert.ok(top.indexOf('<AskButton') < top.indexOf('console-view-buttons'));
  const chat = read('ChatPanel.jsx');
  assert.match(chat, /<AskChips chips=\{asks\}/);
  assert.match(chat, /<AskedRuns runs=\{m\.runs\}/);
  assert.match(chat, /onSend\(text\.trim\(\), current, files, asks\.map\(\(c\) => c\.job\)\)/);
});
