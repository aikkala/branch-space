// Run with: npm test — the chat's earlier chats, and what a task added from the chat can do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatHistory, historyGroups, filterGroups, branchChatName, titleList, FILTER_FROM, chatTitle, firstAsked, lastSaid, oldChats, oldClosedChats, oldChatMs, olderThanText, DAY_MS, chatTaskLabel, chatTaskState, duringBuildStart, whenAgo } from '../web/src/chatHistory.js';

const branches = [{ name: 'main' }, { name: 'feature/a' }, { name: 'feature/b' }];
const msgs = (text, at) => [{ role: 'user', text, at }, { role: 'claude', text: 'ok', at: at + 1 }];

test('earlier chats: other branches still going, newest first, and closed ones', () => {
  const chats = {
    main: { branch: 'main', status: 'idle', messages: msgs('on main', 10) },
    'feature/a': { branch: 'feature/a', status: 'thinking', messages: msgs('about a', 50) },
    'feature/b': { branch: 'feature/b', status: 'idle', messages: msgs('about b', 30) },
    'feature/gone': { branch: 'feature/gone', status: 'idle', messages: msgs('old', 60) },
    empty: { branch: 'main', status: 'idle', messages: [] },
  };
  const archive = [{ id: 'x', branch: 'main', preview: 'closed one' }, { id: 'y', branch: 'feature/gone', preview: 'gone' }];
  const { open, closed } = chatHistory({ chats, archive, branches, current: 'main' });
  assert.deepEqual(open.map((c) => [c.branch, c.preview, c.replying]), [['feature/a', 'ok', true], ['feature/b', 'ok', false]], 'the preview is the last thing said');
  assert.equal(open[0].count, 2);
  assert.deepEqual(closed.map((c) => c.id), ['x', 'y']);
  assert.ok(closed.every((c) => !('gone' in c)), 'closed chats are no longer marked as gone (the server deletes those)');
  assert.deepEqual(chatHistory(), { open: [], closed: [], here: null, mainLine: { chat: null, earlier: [] }, branchGroups: [] });
});

test('earlier chats: grouped as the list shows them, the main line and then one entry per branch', () => {
  const chats = {
    main: { id: 'm', branch: 'main', status: 'idle', messages: msgs('on main', 10) },
    'feature/a': { id: 'a', branch: 'feature/a', status: 'thinking', messages: msgs('about a', 50) },
    'feature/b': { id: 'b', branch: 'feature/b', status: 'idle', messages: msgs('about b', 30) },
  };
  const archive = [
    { id: 'main-old', branch: 'main', lastAt: 5, preview: 'older main talk' },
    { id: 'main-new', branch: 'main', lastAt: 8, preview: 'newer main talk' },
    { id: 'b-aside', branch: 'feature/b', lastAt: 70, preview: 'set aside on b' },
    { id: 'c-aside', branch: 'feature/c', lastAt: 20, preview: 'only set aside on c' },
  ];
  const all = [...branches, { name: 'feature/c' }];
  // On the main line: its chat is the current one, its set-aside chats are the "Main line" group.
  const onMain = chatHistory({ chats, archive, branches: all, current: 'main', defaultBranch: 'main' });
  assert.equal(onMain.here.id, 'm');
  assert.equal(onMain.here.title, 'on main');
  assert.equal(onMain.here.empty, false);
  assert.equal(onMain.mainLine.chat, null, 'the chat on show is not listed again');
  assert.deepEqual(onMain.mainLine.earlier.map((c) => c.id), ['main-new', 'main-old'], 'newest first');
  assert.deepEqual(onMain.branchGroups.map((g) => [g.branch, g.chat?.id ?? null, g.earlier.map((c) => c.id)]), [
    ['feature/b', 'b', ['b-aside']], // its set-aside chat is newer than feature/a's current one
    ['feature/a', 'a', []],
    ['feature/c', null, ['c-aside']], // a branch with only set-aside chats still has its entry
  ]);
  assert.equal(onMain.branchGroups[1].chat.replying, true);
  assert.equal(onMain.branchGroups[0].at, 70);
  // On a branch: that branch's chat is the current one, the main line's current chat is in its group.
  const onB = chatHistory({ chats, archive, branches: all, current: 'feature/b', defaultBranch: 'main' });
  assert.equal(onB.here.id, 'b');
  assert.equal(onB.mainLine.chat.id, 'm');
  assert.deepEqual(onB.branchGroups.map((g) => [g.branch, g.chat?.id ?? null]), [['feature/b', null], ['feature/a', 'a'], ['feature/c', null]],
    "the branch on show keeps its set-aside chats in its entry, without its current chat");
  // A branch with no chat yet is still the chat on show, empty.
  const fresh = chatHistory({ chats, archive, branches: [...all, { name: 'feature/new' }], current: 'feature/new', defaultBranch: 'main' });
  assert.deepEqual([fresh.here.branch, fresh.here.empty, fresh.here.count], ['feature/new', true, 0]);
});

test('earlier chats: the preview is the last thing said, and closed chats go by their last message', () => {
  const messages = [
    { role: 'user', text: 'first question', at: 1 },
    { role: 'claude', text: 'the  latest\nanswer', at: 2 },
    { role: 'task', title: 'A task', at: 3 },
  ];
  assert.equal(lastSaid(messages), 'the latest answer', 'not a task card, and on one line');
  assert.equal(lastSaid([]), '');
  const { open } = chatHistory({ chats: { 'feature/a': { branch: 'feature/a', messages } }, branches, current: 'main' });
  assert.equal(open[0].preview, 'the latest answer');
  assert.equal(open[0].at, 3, 'when the last message came');
  const archive = [
    { id: 'closed-last', closedAt: 900, lastAt: 100 },
    { id: 'talked-last', closedAt: 500, lastAt: 400 },
    { id: 'older-kind', closedAt: 300 }, // kept from before the time of the last message was sent
  ];
  const { closed } = chatHistory({ archive, branches });
  assert.deepEqual(closed.map((c) => [c.id, c.lastAt]), [['talked-last', 400], ['older-kind', 300], ['closed-last', 100]]);
});

test('a task added from the chat can be started while it waits, and says where it is later', () => {
  const tasks = [
    { id: 't1', status: 'waiting' },
    { id: 't2', status: 'building', branch: 'feature/t2' },
    { id: 't3', status: 'done', branch: 'feature/t3' },
  ];
  assert.deepEqual(chatTaskState('t1', tasks), { canStart: true, note: null, branch: null });
  assert.equal(chatTaskState('t2', tasks).canStart, false);
  assert.equal(chatTaskState('t2', tasks).branch, 'feature/t2');
  assert.match(chatTaskState('t3', tasks).note, /finished/);
  assert.match(chatTaskState('t9', tasks).note, /No longer on the task list/);
  assert.equal(chatTaskState(undefined, tasks).canStart, false, 'older messages without a task id offer no start');
});

test('when a chat was last used, in a few words', () => {
  const now = 1_000_000_000_000;
  assert.equal(whenAgo(now - 10_000, now), 'just now');
  assert.equal(whenAgo(now - 5 * 60000, now), '5 min ago');
  assert.equal(whenAgo(now - 3 * 3600000, now), '3 h ago');
  assert.equal(whenAgo(now - 30 * 3600000, now), 'yesterday');
  assert.equal(whenAgo(null, now), '');
});

test('a task added from the chat says which project\'s task list it went on', () => {
  assert.equal(chatTaskLabel({ role: 'task', title: 'A' }), 'Added to the task list');
  assert.equal(chatTaskLabel({ role: 'task', title: 'A', project: { id: 'bf1', name: 'bike-fit' } }), "Added to bike-fit's task list");
  assert.equal(chatTaskLabel({ role: 'task', title: 'A', edited: true }), 'Changed on the task list');
});

test('the chats "Close chats older than a day" offers to close', () => {
  const now = 1_000_000_000_000;
  const open = [
    { branch: 'a', at: now - 2 * DAY_MS, replying: false },
    { branch: 'b', at: now - DAY_MS / 2, replying: false },
    { branch: 'c', at: now - 2 * DAY_MS, replying: true },
    { branch: 'd', at: now - 2 * DAY_MS, replying: false },
  ];
  const jobs = { d: { status: 'question' }, a: { status: 'done' } };
  assert.deepEqual(oldChats(open, { jobs, now }).map((c) => c.branch), ['a']);
  assert.deepEqual(oldChats([], { now }), []);
});

test('the age that makes a chat old follows Settings → Chats and Console, for both buttons', () => {
  const now = 1_000_000_000_000;
  assert.equal(oldChatMs(null), DAY_MS, 'a day unless Settings says otherwise');
  assert.equal(oldChatMs({ oldDays: 3 }), 3 * DAY_MS);
  assert.equal(oldChatMs({ oldDays: 0 }), DAY_MS, 'nonsense falls back to a day');
  assert.equal(olderThanText({ oldDays: 1 }), 'a day');
  assert.equal(olderThanText({ oldDays: 3 }), '3 days');
  const olderThan = oldChatMs({ oldDays: 3 });
  const open = [
    { branch: 'a', at: now - 4 * DAY_MS, replying: false },
    { branch: 'b', at: now - 2 * DAY_MS, replying: false },
  ];
  assert.deepEqual(oldChats(open, { now }).map((c) => c.branch), ['a', 'b'], 'with a day, both are old');
  assert.deepEqual(oldChats(open, { now, olderThan }).map((c) => c.branch), ['a'], 'with 3 days, only the older one');
  const closed = [
    { id: 'x', closedAt: now - 4 * DAY_MS },
    { id: 'y', closedAt: now - 2 * DAY_MS },
    { id: 'z', closedAt: now - 60_000 },
  ];
  assert.deepEqual(oldClosedChats(closed, { now }).map((c) => c.id), ['x', 'y']);
  assert.deepEqual(oldClosedChats(closed, { now, olderThan }).map((c) => c.id), ['x']);
});

test('which closed chats "Delete closed chats older than a day" deletes: by their last message', () => {
  const now = 1_000_000_000_000;
  const closed = [
    { id: 'new', closedAt: now - DAY_MS / 2, lastAt: now - DAY_MS / 2 },
    { id: 'old', closedAt: now - 2 * DAY_MS, lastAt: now - 2 * DAY_MS },
    { id: 'old-talk', closedAt: now - 60_000, lastAt: now - 30 * DAY_MS }, // closed just now, last message long ago
  ];
  assert.deepEqual(oldClosedChats(closed, { now }).map((c) => c.id), ['old', 'old-talk']);
  assert.deepEqual(oldClosedChats([], { now }), []);
});

test('the chat marks where talk held while Claude was still working begins, once per stretch', () => {
  const messages = [
    { role: 'user', text: 'before' },
    { role: 'claude', text: 'ok' },
    { role: 'user', text: 'how is it going?', duringBuild: true },
    { role: 'task', text: 'Added a task', duringBuild: true },
    { role: 'claude', text: 'fine', duringBuild: true },
    { role: 'user', text: 'and now?', duringBuild: true },
    { role: 'claude', text: 'done', duringBuild: true },
    { role: 'user', text: 'after' },
    { role: 'user', text: 'next build', duringBuild: true },
  ];
  assert.deepEqual(messages.map((_, i) => duringBuildStart(messages, i)), [false, false, true, false, false, false, false, false, true]);
  assert.equal(duringBuildStart([{ role: 'user', duringBuild: true }], 0), true);
});

test("earlier chats: each entry's main line is its topic title, else the first thing asked, with the last thing said under it", () => {
  assert.equal(chatTitle({ topic: 'Logo, swipe notices', asked: 'Why is the logo small?', preview: 'Yes' }), 'Logo, swipe notices');
  assert.equal(chatTitle({ topic: null, asked: 'Why is the\nlogo small?', preview: 'Yes' }), 'Why is the logo small?', 'until there is a title: the first thing asked, on one line');
  assert.equal(chatTitle({ preview: 'Only Claude spoke' }), 'Only Claude spoke');
  assert.equal(chatTitle(), '');
  assert.equal(firstAsked([{ role: 'claude', text: 'Hi' }, { role: 'user', text: ' ' }, { role: 'user', text: 'Make  it\nbigger' }, { role: 'user', text: 'Yes' }]), 'Make it bigger');

  const chats = {
    'feature/a': { branch: 'feature/a', topic: 'Dark mode', messages: msgs('Can we add dark mode?', 50) },
    'feature/b': { branch: 'feature/b', messages: msgs('Why is the build slow?', 30) },
    'feature/c': { branch: 'feature/c', messages: [{ role: 'user', text: 'Only a question', at: 20 }] },
  };
  const archive = [
    { id: 'x', branch: 'main', topic: 'Logo, chat list', asked: 'Bigger logo?', preview: 'Yes', lastAt: 5 },
    { id: 'y', branch: 'main', topic: null, asked: 'Bigger logo?', preview: 'Done', lastAt: 4 },
    { id: 'z', branch: 'main', preview: 'kept from before titles', lastAt: 3 },
  ];
  const { open, closed } = chatHistory({ chats, archive, branches: [...branches, { name: 'feature/c' }], current: 'main' });
  assert.deepEqual(open.map((c) => [c.title, c.preview]), [['Dark mode', 'ok'], ['Why is the build slow?', 'ok'], ['Only a question', '']], 'no second line when it would repeat the title');
  assert.deepEqual(closed.map((c) => [c.title, c.preview]), [['Logo, chat list', 'Yes'], ['Bigger logo?', 'Done'], ['kept from before titles', '']]);
});

test('earlier chats: entries for other branches carry the chat id (so running jobs show)', () => {
  const chats = { 'feature/a': { id: 'c1', branch: 'feature/a', status: 'idle', messages: [{ role: 'user', text: 'hi', at: 1 }] } };
  const { open } = chatHistory({ chats, branches: [{ name: 'feature/a' }], current: 'main' });
  assert.equal(open[0].id, 'c1');
});

test('earlier chats: the branch on show is listed first, then the main line, then the other branches', () => {
  const chats = {
    main: { id: 'm', branch: 'main', status: 'idle', messages: msgs('on main', 10) },
    'feature/a': { id: 'a', branch: 'feature/a', status: 'idle', messages: msgs('about a', 50) },
  };
  const archive = [
    { id: 'main-old', branch: 'main', lastAt: 5, preview: 'older main talk' },
    { id: 'b-aside', branch: 'feature/b', lastAt: 70, preview: 'set aside on b' },
    { id: 'a-aside', branch: 'feature/a', lastAt: 20, preview: 'set aside on a' },
  ];
  const opts = { chats, archive, branches, defaultBranch: 'main' };
  const order = (current) => historyGroups(chatHistory({ ...opts, current }), { current, defaultBranch: 'main' }).map((g) => [g.branch, g.isCurrent]);
  assert.deepEqual(order('feature/a'), [['feature/a', true], ['main', false], ['feature/b', false]], "the branch's own set-aside chats come before the whole main-line group");
  assert.deepEqual(order('main'), [['main', true], ['feature/b', false], ['feature/a', false]], 'on the main line its group is first');
  assert.deepEqual(order('feature/b'), [['feature/b', true], ['main', false], ['feature/a', false]]);
  assert.deepEqual(historyGroups(chatHistory(), {}), [], 'nothing to list');
  assert.equal(branchChatName('main', 'main'), 'main (main line)');
  assert.equal(branchChatName('feature/a', 'main'), 'feature/a');
});

test('earlier chats: the filter box keeps the chats that match every word, or a whole branch when its name does', () => {
  const chats = {
    main: { id: 'm', branch: 'main', messages: msgs('on main', 10) },
    'feature/a': { id: 'a', branch: 'feature/a', messages: msgs('about the greeting', 50) },
  };
  const archive = [
    { id: 'm1', branch: 'main', lastAt: 8, topic: 'Faster tests', preview: 'Added.' },
    { id: 'm2', branch: 'main', lastAt: 7, topic: 'Dark mode', preview: 'Done.' },
    { id: 'a1', branch: 'feature/a', lastAt: 6, topic: 'Greeting words', preview: 'Added.' },
  ];
  const groups = historyGroups(chatHistory({ chats, archive, branches, current: 'feature/b', defaultBranch: 'main' }), { current: 'feature/b', defaultBranch: 'main' });
  assert.equal(filterGroups(groups, '  '), groups, 'an empty filter keeps everything');
  const ids = (list) => list.map((g) => [g.branch, g.chat?.id ?? null, g.earlier.map((c) => c.id)]);
  assert.deepEqual(ids(filterGroups(groups, 'DARK')), [['main', null, ['m2']]], 'not case sensitive; the other chats are dropped');
  assert.deepEqual(ids(filterGroups(groups, 'added greeting')), [['feature/a', null, ['a1']]], 'every word, in any chat text');
  assert.deepEqual(ids(filterGroups(groups, 'feature/a')), [['feature/a', 'a', ['a1']]], "a branch's name keeps all its chats");
  assert.deepEqual(ids(filterGroups(groups, 'main line')), [['main', 'm', ['m1', 'm2']]], 'the main line can be found by those words');
  assert.deepEqual(filterGroups(groups, 'nothing like this'), []);
  assert.ok(FILTER_FROM > 1);
});

test('earlier chats: the titles a button names in its hover text', () => {
  const chats = ['A', 'B', 'C', 'D'].map((title) => ({ title }));
  assert.equal(titleList(chats.slice(0, 2)), '“A”, “B”');
  assert.equal(titleList(chats, 3), '“A”, “B”, “C” and 1 more');
  assert.equal(titleList([{ title: '' }]), '“Untitled chat”');
  assert.equal(titleList([]), '');
});
