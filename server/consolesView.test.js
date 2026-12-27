// Run with: npm test
// The page's plain-words helpers about running jobs and Claude's build steps (web/src/consoles.js), and about the
// shared Console's tabs (web/src/consoleTabs.js): the commit each run was on, tab titles, runs as a history, and the
// line a chat card becomes once its job is in the Console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  RUNNING_QUESTION, chatRunning, consoleEntries, isQuietStep, quietSummary, runningManyQuestion, runningMark, runningMergeWords, runningOn,
} from '../web/src/consoles.js';
import {
  closedTabs, consoleRunning, consoleWork, filesTabWords, halfTitle, isTerminalTab, movedWords, openTabs, rerunChoices, runChat, runChatTitle, runWho, shortCommand, shownTab, tabBusy, tabRuns, tabState, tabTitle, terminalChoices, versionTitle,
  branchRemoved, versionWords, withTab, withoutTab,
} from '../web/src/consoleTabs.js';

const now = 1_000_000_000_000;

test("Claude's log while building is folded so they aren't a firehose", () => {
  const read = (id, at, file) => ({ id, kind: 'ran', tool: 'Read', title: `Read: ${file}`, at });
  const build = {
    jobId: 'j1',
    dropped: 0,
    steps: [
      { id: 's1', kind: 'said', text: 'Let me look around.', at: now + 10 },
      read('a', now + 11, 'a.js'),
      read('b', now + 12, 'b.js'),
      { id: 'g', kind: 'ran', tool: 'Grep', title: 'Search: items', at: now + 13 },
      { id: 'c1', kind: 'ran', tool: 'Bash', command: 'npm test', output: 'ok', at: now + 20 },
      { id: 'e', kind: 'ran', tool: 'Edit', title: 'Edit: a.js', at: now + 60 },
    ],
  };
  const entries = consoleEntries({ build, jobStart: now, task: 'Add search' });
  assert.deepEqual(entries.map((e) => e.kind), ['claude-start', 'said', 'quiet', 'step', 'quiet']);
  assert.equal(entries[0].task, 'Add search');
  assert.deepEqual(entries[2].steps.map((s) => s.id), ['a', 'b', 'g'], 'reading and searching fold into one line');
  assert.equal(quietSummary(entries[2].steps), 'looked at 2 files, searched once');
  assert.equal(entries[3].step.command, 'npm test', 'real commands each have their own line');
  assert.equal(quietSummary(entries[4].steps), 'changed 1 file');
  assert.equal(isQuietStep(build.steps[4]), false);
  // Steps rebuilt from a log (no time of their own) follow the start of the work, in order.
  const rebuilt = consoleEntries({ build: { jobId: 'j', steps: [{ id: 'x', kind: 'ran', tool: 'Bash', command: 'ls' }, { id: 'y', kind: 'said', text: 'done' }] }, jobStart: now });
  assert.deepEqual(rebuilt.map((e) => [e.kind, e.at]), [['claude-start', now], ['step', now], ['said', now]]);
  assert.deepEqual(consoleEntries({}), []);
});

test('a chat with a running job is marked, and removing it asks first; jobs moved to the Console don\'t count', () => {
  const jobs = [
    { id: 'a', chat: { id: 'c1' }, branch: 'main', status: 'running' },
    { id: 'b', chat: { id: 'c1' }, branch: 'main', status: 'done' },
    { id: 'c', chat: { id: 'c2' }, branch: 'main', status: 'running', tab: 't1' },
  ];
  assert.equal(chatRunning('c1', jobs), 1);
  assert.equal(chatRunning('c2', jobs), 0, 'moved to the Console: it no longer belongs to the chat');
  assert.equal(chatRunning(null, jobs), 0);
  assert.equal(runningMark(1), '1 running');
  assert.equal(runningMark(0), '');
  assert.equal(RUNNING_QUESTION, 'A program is still running in this chat. Stop it and remove the chat?');
  assert.equal(runningManyQuestion(0), null);
  assert.match(runningManyQuestion(1), /one of these chats/);
  assert.match(runningManyQuestion(3), /in 3 of these chats/);
});

test('merging into a branch where a job runs, in a chat or the Console, asks first', () => {
  const jobs = [
    { id: 'a', branch: 'main', chat: { id: 'c1' }, status: 'running' },
    { id: 'b', branch: 'main', tab: 't1', status: 'running' },
    { id: 'c', branch: 'feature/x', status: 'done' },
  ];
  assert.deepEqual(runningOn('main', jobs).map((r) => r.id), ['a', 'b']);
  assert.deepEqual(runningOn('feature/x', jobs), []);
  assert.equal(runningMergeWords('main', 'main', [{}]).text, 'A command is still running on the main line. Merge anyway, or wait until it finishes?');
  assert.match(runningMergeWords('feature/y', 'main', [{}, {}]).text, /^2 commands are still running on feature\/y\. Merge anyway, or wait until they finish\?$/);
});

// ---- the shared Console (web/src/consoleTabs.js) -------------------------------------------------------------------

const branches = [{ name: 'main', sha: 'aaaaaaa1111' }, { name: 'fix-parser', sha: 'bbbbbbb2222' }];

test('each run says in plain words the commit it ran on: latest or which commit, and unsaved changes', () => {
  assert.equal(versionWords({ branch: 'main', sha: 'aaaaaaa1111' }, branches), 'main, latest');
  assert.equal(versionWords({ branch: 'main', sha: 'abc1234ffff' }, branches), 'main, commit abc1234');
  assert.equal(versionWords({ branch: 'fix-parser', sha: 'bbbbbbb2222', dirty: true }, branches), 'fix-parser, latest, plus uncommitted changes');
  assert.equal(versionWords({ branch: 'gone', sha: 'ccccccc3333' }, branches), 'gone (removed since), commit ccccccc');
  assert.equal(versionWords({ branch: 'main' }, branches), 'main', 'an old job without a commit');
  assert.equal(versionWords({}, branches), '');
  for (const words of [versionWords({ branch: 'main', sha: 'abc1234ffff', dirty: true }, branches), versionTitle({ branch: 'main', sha: 'abc1234ffff', dirty: true }, branches)]) {
    assert.doesNotMatch(words, /unsaved|not saved/i, 'developer words: uncommitted changes');
  }
  assert.match(versionTitle({ branch: 'main', sha: 'aaaaaaa1111' }, branches), /still the latest commit/);
  assert.match(versionTitle({ branch: 'main', sha: 'abc1234ffff', dirty: true }, branches), /newer commits since.*also had uncommitted changes/);
});

test('tabs: their runs as a history, titles, which is on show, and live updates', () => {
  const jobs = [
    { id: 'j1', command: 'npm test -- --grep parser', branch: 'main', status: 'failed' },
    { id: 'j2', command: 'npm test -- --grep parser', branch: 'fix-parser', status: 'running' },
    { id: 'j3', command: 'python train.py', branch: 'main', status: 'done' },
  ];
  const tabs = [
    { id: 't1', n: 1, name: null, runs: ['j1', 'j2', 'gone'], closed: false },
    { id: 't2', n: 2, name: 'training', runs: ['j3'], closed: true, closedAt: 5 },
    { id: 't3', n: 3, name: null, runs: ['j3'], closed: true, closedAt: 9 },
  ];
  assert.deepEqual(tabRuns(tabs[0], jobs).map((j) => j.id), ['j1', 'j2'], 'oldest first; runs not kept are left out');
  assert.equal(tabTitle(tabs[0], jobs), 'Job 1 · npm test -- --grep parser');
  assert.equal(tabTitle(tabs[1], jobs), 'Job 2 · training');
  // In a split Console each half says which tab and which of its runs it shows.
  assert.equal(halfTitle(tabs[0], jobs, { run: jobs[1] }), 'Job 1 · npm test -- --grep parser · Run 2 of 2');
  assert.equal(halfTitle(tabs[0], jobs, { run: jobs[0] }), 'Job 1 · npm test -- --grep parser · Run 1 of 2');
  assert.equal(halfTitle(tabs[1], jobs, { run: jobs[2] }), 'Job 2 · training · Run 1', 'a job with one run');
  assert.equal(halfTitle(tabs[0], jobs, { run: jobs[1], draft: 'Run 3 (new)' }), 'Job 1 · npm test -- --grep parser · Run 3 (new)', 'the draft tab on show');
  assert.equal(halfTitle(tabs[1], jobs), 'Job 2 · training', 'no run named');
  assert.equal(halfTitle({ id: 't9', n: 9, name: null, runs: ['term'] }, [{ id: 'term', terminal: true, branch: 'main' }], { run: { id: 'term' } }), 'Terminal · main');
  assert.equal(shortCommand('a'.repeat(50), 10), `${'a'.repeat(9)}…`);
  assert.equal(shortCommand('first line\nsecond'), 'first line');
  assert.deepEqual(openTabs(tabs).map((t) => t.id), ['t1']);
  assert.deepEqual(closedTabs(tabs).map((t) => t.id), ['t3', 't2'], 'the latest closed first');
  assert.equal(shownTab(tabs, 't1').id, 't1');
  assert.equal(shownTab(tabs, 't2').id, 't1', 'a closed tab isn\'t on show: the newest open one is');
  assert.equal(shownTab([], null), null);
  assert.equal(tabBusy(tabs[0], jobs), true);
  assert.equal(tabBusy(tabs[1], jobs), false);
  assert.equal(consoleRunning(tabs, jobs), 1);
  assert.deepEqual(withTab(tabs, { ...tabs[0], runs: ['j1', 'j2', 'j4'] })[0].runs, ['j1', 'j2', 'j4']);
  assert.deepEqual(withTab([], tabs[0]).map((t) => t.id), ['t1']);
  assert.deepEqual(withoutTab(tabs, 't2').map((t) => t.id), ['t1', 't3']);
  assert.equal(runWho({ source: 'person' }), 'you ran it here');
  assert.equal(runWho({ runId: 'r' }), 'approved in a chat');
  assert.equal(runWho({ laterId: 'l' }), 'set up in a chat to run by itself');
});

test("a Console run says which chat it came from, and finds the message holding its command", () => {
  // Open chats by branch (as the page has them) and the closed ones (as Earlier chats lists them).
  const chats = {
    'feature/x': { id: 'c-x', messages: [{ role: 'user', id: 'u1' }, { role: 'run', id: 'r1' }, { role: 'later', id: 'l2' }] },
    main: { id: 'c-main', messages: [{ role: 'run', id: 'r9' }, { role: 'later', id: 'l1' }] },
  };
  const archive = [{ id: 'c-old', branch: 'feature/x' }];
  const approved = { runId: 'r1', chat: { id: 'c-x', branch: 'feature/x' }, branch: 'feature/x' };

  // A command approved in a chat still open: that chat, at its message.
  assert.deepEqual(runChat(approved, chats, archive), { where: 'open', branch: 'feature/x', chatId: 'c-x', messageId: 'r1' });
  assert.equal(runWho(approved, chats, archive), 'approved in the chat about feature/x');
  assert.match(runChatTitle(runChat(approved, chats, archive)), /Open the chat about feature\/x and show the message with this command/);

  // One set up to run later in the main line's chat.
  const later = { laterId: 'l1', chat: { id: 'c-main', branch: 'main' }, branch: 'main' };
  assert.deepEqual(runChat(later, chats, archive), { where: 'open', branch: 'main', chatId: 'c-main', messageId: 'l1' });
  assert.equal(runWho(later, chats, archive), 'set up in the chat about main to run by itself');

  // Its chat was closed with "New chat" while the command still waited: the command moved along into the new chat.
  const carried = { laterId: 'l2', chat: { id: 'c-old', branch: 'feature/x' }, branch: 'feature/x' };
  assert.deepEqual(runChat(carried, chats, archive), { where: 'open', branch: 'feature/x', chatId: 'c-x', messageId: 'l2' });

  // Its chat is open but the message isn't in it any more: the chat opens at the bottom.
  const lost = { runId: 'r-gone', chat: { id: 'c-x', branch: 'feature/x' } };
  assert.deepEqual(runChat(lost, chats, archive), { where: 'open', branch: 'feature/x', chatId: 'c-x', messageId: null });
  assert.equal(runWho(lost, chats, archive), 'approved in the chat about feature/x');
  assert.match(runChatTitle(runChat(lost, chats, archive)), /isn't there any more/);

  // Its chat was closed with "New chat": it can be opened again from Earlier chats, then the message looked for.
  const closed = { runId: 'r5', chat: { id: 'c-old', branch: 'feature/x' } };
  assert.deepEqual(runChat(closed, chats, archive), { where: 'closed', branch: 'feature/x', chatId: 'c-old', messageId: 'r5' });
  assert.equal(runWho(closed, chats, archive), 'approved in an earlier chat about feature/x');
  assert.equal(runWho({ ...closed, runId: null, laterId: 'l5' }, chats, archive), 'set up in an earlier chat about feature/x to run by itself');
  assert.match(runChatTitle(runChat(closed, chats, archive)), /Open this earlier chat about feature\/x again/);

  // Its chat was removed (the job stayed in the Console): said plainly, with nothing to open.
  const removed = { runId: 'r7', chat: { id: 'c-removed', branch: 'feature/y' }, branch: 'feature/y' };
  assert.deepEqual(runChat(removed, chats, archive), { where: 'gone', branch: 'feature/y', chatId: 'c-removed', messageId: null });
  assert.equal(runWho(removed, chats, archive), 'approved in a chat that was removed');
  assert.equal(runWho({ laterId: 'l7', chat: { id: 'c-removed' } }, chats, archive), 'set up to run by itself in a chat that was removed');
  assert.equal(runChatTitle(runChat(removed, chats, archive)), '');

  // Runs the person started in the Console (typed there, or run again) came from no chat and keep their words.
  assert.equal(runChat({ source: 'person', branch: 'main' }, chats, archive), null);
  assert.equal(runWho({ source: 'person', branch: 'main' }, chats, archive), 'you ran it here');
  assert.equal(runChat({ chat: { id: 'c-x' } }, chats, archive), null, 'nothing to find without its command');
  // Before the page knows the chats, the plain words as before.
  assert.equal(runWho(approved), 'approved in a chat');
});

test('a job that ran in a project folder with another branch open says what it really ran on, not the branch it was meant for', () => {
  // The folder as it was when the job started (the server re-checks then, see Chats.startQueued).
  const onBranch = { branch: 'main', sha: 'bbbbbbb2222', mismatch: { folderBranch: 'fix-parser', sha: 'bbbbbbb2222' } };
  assert.equal(versionWords(onBranch, branches), 'fix-parser, latest, not main');
  assert.equal(versionWords({ ...onBranch, sha: 'abc1234ffff', mismatch: { folderBranch: 'fix-parser', sha: 'abc1234ffff' } }, branches), 'fix-parser, commit abc1234, not main');
  assert.equal(versionWords({ ...onBranch, dirty: true }, branches), 'fix-parser, latest, not main, plus uncommitted changes');
  const detached = { branch: 'main', sha: 'c0ffee1234', mismatch: { folderBranch: null, sha: 'c0ffee1234' } };
  assert.equal(versionWords(detached, branches), 'commit c0ffee1, on no branch, not main');
  assert.match(versionTitle(onBranch, branches), /^It was meant for main, but your project folder had branch fix-parser open when it started, so it ran on commit bbbbbbb2222 of fix-parser\. That is still the latest commit of the branch\.$/);
  assert.match(versionTitle(detached, branches), /had a commit on no branch open when it started, so it ran on commit c0ffee1234\./);
  // Without a mismatch nothing changes: the job ran on its own branch.
  assert.equal(versionWords({ branch: 'main', sha: 'aaaaaaa1111', mismatch: null }, branches), 'main, latest');
  // Whether the branch it ran on is gone is about the folder's branch.
  assert.equal(branchRemoved({ branch: 'main', mismatch: { folderBranch: 'old-gone', sha: 'x' } }, branches), true);
  assert.equal(branchRemoved({ branch: 'gone', mismatch: { folderBranch: 'main', sha: 'x' } }, branches), false);
  assert.equal(branchRemoved(detached, branches), false);
});

test('"Re-run on…" offers the job\'s own branch first, then the main line, then the rest', () => {
  const all = [{ name: 'zeta' }, { name: 'main' }, { name: 'fix-parser' }, { name: 'alpha' }];
  assert.deepEqual(rerunChoices('fix-parser', all, 'main').map((c) => c.name), ['fix-parser', 'main', 'alpha', 'zeta']);
  assert.equal(rerunChoices('fix-parser', all, 'main')[0].label, 'fix-parser (its own)');
  assert.equal(rerunChoices('fix-parser', all, 'main')[1].label, 'main (main line)');
  // In the "New job" form the chat's branch comes first, said as such.
  assert.equal(rerunChoices('main', all, 'main', { ownWord: 'this chat\'s' })[0].label, 'main (this chat\'s)');
  // The chat's picker: the chat's own branch reads "main (this chat)", shorter on a phone.
  assert.equal(rerunChoices('main', all, 'main', { ownWord: 'this chat' })[0].label, 'main (this chat)');
  assert.equal(rerunChoices('main', all, 'main', { ownWord: 'this chat' })[1].label, 'alpha');
  assert.deepEqual(rerunChoices('gone', all, 'main').map((c) => c.name), ['main', 'alpha', 'fix-parser', 'zeta'], 'a branch no longer there isn\'t offered');
});

test('"+ Terminal" asks which branch, starting on the one it used to open on (the chat\'s, else the main line)', () => {
  const all = [{ name: 'zeta' }, { name: 'main' }, { name: 'fix-parser' }, { name: 'alpha' }];
  // The same branches as the New job form, the chat's first.
  const inChat = terminalChoices('fix-parser', all, 'main');
  assert.deepEqual(inChat.choices, rerunChoices('fix-parser', all, 'main', { ownWord: "this chat's" }));
  assert.equal(inChat.choices[0].label, "fix-parser (this chat's)");
  assert.equal(inChat.start, 'fix-parser', 'the chat\'s branch is picked to start with, so Enter opens it as before');
  // No chat open: the main line, first in the list.
  const none = terminalChoices(null, all, 'main');
  assert.equal(none.start, 'main');
  assert.equal(none.choices[0].label, 'main (main line)');
  // A chat whose branch is gone: the main line rather than a branch no longer there.
  assert.equal(terminalChoices('gone', all, 'main').start, 'main');
  // No main line known: the first branch; no branches at all: nothing to pick.
  assert.equal(terminalChoices(null, all, null).start, 'alpha');
  assert.deepEqual(terminalChoices('main', [], 'main'), { choices: [], start: '' });
});

test('a chat card whose job is in the Console becomes one line naming its tab', () => {
  assert.equal(movedWords({ movedTo: 't1', tabN: 3, status: 'running' }), 'Moved to the Console as Job 3');
  assert.equal(movedWords({ movedTo: 't1', tabN: 4, toConsole: true, status: 'running' }), 'Job 4, running in the Console');
  assert.equal(movedWords({ movedTo: 't1', tabN: 4, toConsole: true, status: 'done' }), 'Job 4, ran in the Console');
  // One sent to the Console when it was added to the queue says it waits there, not that it ran.
  assert.equal(movedWords({ movedTo: 't1', tabN: 5, toConsole: true, status: 'queued' }), 'Job 5, waiting in the queue in the Console');
  // One moved while it waited in the queue reads as any moved job.
  assert.equal(movedWords({ movedTo: 't1', tabN: 6, status: 'queued' }), 'Moved to the Console as Job 6');
  // Taken out of the queue before its turn: it never ran, whether it was sent to the Console or moved there.
  const removed = { movedTo: 't1', tabN: 7, status: 'stopped', queuedAt: 1, note: 'taken out of the queue' };
  assert.equal(movedWords({ ...removed, toConsole: true }), 'Job 7, taken out of the queue');
  assert.equal(movedWords(removed), 'Job 7, taken out of the queue');
  // One that started and was then stopped did run.
  assert.equal(movedWords({ ...removed, toConsole: true, startedAt: 2 }), 'Job 7, ran in the Console');
  // One that couldn't be started (it has no exit code) says so, whether it was sent to the Console or moved there.
  const unstarted = { movedTo: 't1', tabN: 8, status: 'failed', queuedAt: 1, error: 'Claude was working on main' };
  assert.equal(movedWords({ ...unstarted, toConsole: true }), 'Job 8 couldn\'t run');
  assert.equal(movedWords({ ...unstarted, exitCode: null }), 'Job 8 couldn\'t run');
  // One that ran and ended with a problem did run.
  assert.equal(movedWords({ ...unstarted, toConsole: true, startedAt: 2, exitCode: 1, error: null }), 'Job 8, ran in the Console');
  assert.equal(movedWords({ status: 'done' }), '');
  // A finished command kept with "Keep as a job" says so.
  assert.equal(movedWords({ movedTo: 't1', tabN: 9, status: 'done', kept: true }), 'Kept as Job 9 in the Console');
  assert.equal(movedWords({ movedTo: 't1', tabN: 9, status: 'done', kept: true }, 'closed'), 'Kept as Job 9 in the Console (closed)');
});

test('the line says when its tab was closed or removed, after the words it had', () => {
  const ran = { movedTo: 't1', tabN: 3, toConsole: true, status: 'done', exitCode: 0 };
  assert.equal(movedWords(ran, 'open'), 'Job 3, ran in the Console');
  assert.equal(movedWords(ran, 'closed'), 'Job 3, ran in the Console (closed)');
  assert.equal(movedWords(ran, 'removed'), 'Job 3, ran in the Console (removed)');
  const moved = { movedTo: 't1', tabN: 3, status: 'done', exitCode: 0 };
  assert.equal(movedWords(moved, 'closed'), 'Moved to the Console as Job 3 (closed)');
  assert.equal(movedWords(moved, 'removed'), 'Moved to the Console as Job 3 (removed)');
  assert.equal(movedWords({ ...moved, status: 'stopped', queuedAt: 1 }, 'closed'), 'Job 3, taken out of the queue (closed)');
  assert.equal(movedWords({ ...moved, status: 'failed', exitCode: null }, 'removed'), 'Job 3 couldn\'t run (removed)');
  assert.equal(movedWords({ status: 'done' }, 'removed'), '');
  // Files Claude made: the line about their tab.
  assert.equal(filesTabWords('Deck', 2, { n: 4, closed: false }), '“Deck”, run 2, is in the Console as Job 4');
  assert.equal(filesTabWords('Deck', 2, { n: 4, closed: true }), '“Deck”, run 2, is in the Console as Job 4 (closed)');
  assert.equal(filesTabWords('Deck', 2), '“Deck”, run 2, is in the Console');
});

test('a tab that is not in the list was removed, unless it was only just made and is still on its way', () => {
  const tabs = [{ id: 't1', n: 1, closed: false }, { id: 't2', n: 2, closed: true }];
  const known = { last: 4, gone: [] };
  assert.equal(tabState({ id: 't1', n: 1 }, tabs, known), 'open');
  assert.equal(tabState({ id: 't2', n: 2 }, tabs, known), 'closed');
  assert.equal(tabState({ id: 't4', n: 4 }, tabs, known), 'removed', 'also the newest one there has been');
  assert.equal(tabState({ id: 't5', n: 5 }, tabs, known), 'open', 'newer than any the page was told about: on its way');
  assert.equal(tabState({ id: 't5', n: 5 }, tabs, { last: 4, gone: ['t5'] }), 'removed', 'made and removed since the page loaded');
  assert.equal(tabState({ id: 't5', n: 5 }, tabs), 'open', 'nothing known yet');
  // Opened again, or run again: back to normal by itself.
  assert.equal(tabState({ id: 't2', n: 2 }, [tabs[0], { ...tabs[1], closed: false }], known), 'open');
});

test('the line on the page: a link while open, "Open again" once closed, only words once removed, always the whole command', async (t) => {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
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
    const { LaterMessage, RunMessage } = await server.ssrLoadModule('/web/src/ChatRun.jsx');
    const { FilesMessage } = await server.ssrLoadModule('/web/src/MadeCard.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const command = `node report.js ${'--part one '.repeat(30)}--last`;
    for (const [Card, role] of [[RunMessage, 'run'], [LaterMessage, 'later']]) {
      const m = { id: 'm1', role, command, movedTo: 't1', tabN: 3, status: 'done', exitCode: 0, toConsole: true };
      const html = (tabState) => renderToStaticMarkup(createElement(Card, { m, tabState }));
      assert.match(html('open'), /<button[^>]*>Job 3, ran in the Console<\/button>/);
      assert.doesNotMatch(html('open'), /Open again/);
      assert.match(html('closed'), /<span[^>]*>Job 3, ran in the Console \(closed\)<\/span><button[^>]*>Open again<\/button>/);
      assert.match(html('removed'), /<span[^>]*>Job 3, ran in the Console \(removed\)<\/span>/);
      assert.doesNotMatch(html('removed'), /<button/);
      for (const state of ['open', 'closed', 'removed']) {
        assert.ok(html(state).includes(`title="${command}"`), 'all of it on pointing at it');
        assert.match(html(state), /<code[^>]*role="button" tabindex="0" aria-expanded="false"/);
      }
    }
    const made = { id: 'd1', name: 'Deck', tab: 't4', runs: [{ n: 1, status: 'done' }] };
    const files = (props) => renderToStaticMarkup(createElement(FilesMessage, { m: { id: 'm2', role: 'files', status: 'started', made: 'd1', run: 1 }, made, ...props }));
    assert.match(files({ tab: { n: 4, closed: false } }), /<button[^>]*>“Deck”, run 1, is in the Console as Job 4<\/button>/);
    assert.match(files({ tab: { n: 4, closed: true } }), /Job 4 \(closed\)<\/span><button[^>]*>Open again<\/button>/);
    assert.match(files({ made: null }), /was removed from Branch Space/);
  } finally {
    await server.close();
  }
});

test('a terminal\'s tab is called "Terminal · <branch>", and an open one doesn\'t count as a job running', () => {
  const jobs = [
    { id: 'sh', command: 'bash', terminal: 'bash', branch: 'feature/x', status: 'running' },
    { id: 'j', command: 'npm test', branch: 'main', status: 'running' },
  ];
  const tabs = [{ id: 't1', n: 4, name: null, runs: ['sh'], closed: false }, { id: 't2', n: 5, name: null, runs: ['j'], closed: false }];
  assert.equal(tabTitle(tabs[0], jobs), 'Terminal · feature/x');
  assert.equal(tabTitle({ ...tabs[0], name: 'scratch' }, jobs), 'Terminal · scratch', 'or the name the person gave it');
  assert.equal(tabTitle(tabs[1], jobs), 'Job 5 · npm test');
  assert.equal(isTerminalTab(tabs[0], jobs), true);
  assert.equal(isTerminalTab(tabs[1], jobs), false);
  assert.equal(consoleRunning(tabs, jobs), 1, 'only the job');
  assert.deepEqual(consoleWork(tabs, jobs), { running: 1, queued: 0, outside: 1 });
});

test('newTabName: what is typed as a tab name, as the server keeps it, or null when nothing changes', async () => {
  const { newTabName, TAB_NAME_MAX } = await import('../web/src/consoleTabs.js');
  const tab = { id: 'a', n: 1, name: 'server' };
  assert.equal(newTabName(tab, '  training   run '), 'training run');
  assert.equal(newTabName(tab, 'server'), null);
  assert.equal(newTabName(tab, ' server '), null);
  assert.equal(newTabName(tab, ''), '', 'an empty name clears it');
  assert.equal(newTabName({ id: 'b', n: 2, name: null }, '   '), null, 'no name stays no name');
  assert.equal(newTabName({ id: 'b', n: 2, name: null }, 'x'.repeat(100)).length, TAB_NAME_MAX);
  assert.equal(newTabName(tab, 'a\nb\tc'), 'a b c');
});
