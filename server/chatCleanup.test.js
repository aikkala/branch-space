// Run with: npm test — clearing away old chats: deleting old closed chats, Settings → Chats (how many closed chats
// are kept, how old is old) and deleting the chats of branches that are gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Repo } from './repo.js';
import { Chats, closedOlderThan } from './chat.js';
import { CHAT_SETTINGS_DEFAULTS, DAY_MS, cleanChatSettings, daysText, readChatSettings, saveChatSettings } from './chatSettings.js';

const now = 1_000_000_000_000;
const said = (text, at) => [{ role: 'user', text, at }, { role: 'claude', text: 'ok', at: at + 1 }];
const closedChat = (id, branch, closedAt) => ({ id, branch, closedAt, messages: said(`about ${branch}`, closedAt - 1000) });

function withChats(fn, settings = { ...CHAT_SETTINGS_DEFAULTS }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-cleanup-'));
  const dataDir = path.join(dir, 'data');
  const make = () => new Chats(new Repo(dir), dataDir, { bin: 'claude', settings: () => settings });
  return Promise.resolve(fn({ chats: make(), make, settings, dataDir })).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

test('Settings → Chats: defaults, limits, and saving for the whole app', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-settings-'));
  try {
    assert.deepEqual(readChatSettings(dir), { keepClosed: 50, oldDays: 1 }, 'nothing chosen: 50 closed chats, a day');
    assert.deepEqual(saveChatSettings(dir, { oldDays: 3 }), { keepClosed: 50, oldDays: 3 });
    assert.deepEqual(saveChatSettings(dir, { keepClosed: '12' }), { keepClosed: 12, oldDays: 3 }, 'kept with the other choice');
    assert.deepEqual(readChatSettings(dir), { keepClosed: 12, oldDays: 3 });
    assert.throws(() => saveChatSettings(dir, { keepClosed: 4 }), /at least|from 5/, 'fewer than 5 is refused');
    assert.throws(() => saveChatSettings(dir, { oldDays: 0 }), /from 1/);
    assert.throws(() => saveChatSettings(dir, { oldDays: 1.5 }), /whole number/);
    assert.deepEqual(readChatSettings(dir), { keepClosed: 12, oldDays: 3 }, 'a refused value changes nothing');
    assert.deepEqual(cleanChatSettings({ keepClosed: 2, oldDays: 'x' }), CHAT_SETTINGS_DEFAULTS, 'nonsense in the file gives the defaults');
    assert.equal(daysText(1), 'a day');
    assert.equal(daysText(3), '3 days');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('which closed chats count as old: by when they were closed, against the age chosen', () => {
  const archive = [
    { id: 'a', closedAt: now - DAY_MS / 2 },
    { id: 'b', closedAt: now - 2 * DAY_MS },
    { id: 'c', closedAt: now - 5 * DAY_MS },
  ];
  assert.deepEqual(closedOlderThan(archive, { now }).map((c) => c.id), ['b', 'c']);
  assert.deepEqual(closedOlderThan(archive, { now, olderThan: 3 * DAY_MS }).map((c) => c.id), ['c']);
  assert.deepEqual(closedOlderThan([], { now }), []);
});

test('"Delete closed chats older than …" deletes every old closed chat in one go, using the age in Settings', () =>
  withChats(({ chats, make, settings }) => {
    chats.archive = [
      closedChat('recent', 'feature/a', now - DAY_MS / 2),
      closedChat('two-days', 'feature/b', now - 2 * DAY_MS),
      // Started long ago but closed only an hour ago: its age is how long ago it was closed.
      { ...closedChat('long-talk', 'feature/c', now - 3600_000), messages: said('long ago', now - 30 * DAY_MS) },
      closedChat('week', 'feature/d', now - 7 * DAY_MS),
    ];
    let heard = 0;
    chats.on('archive', () => heard++);

    settings.oldDays = 3;
    assert.equal(chats.removeClosedOlderThan({ now }), 1, 'with 3 days, only the week-old one');
    assert.deepEqual(chats.archive.map((c) => c.id), ['recent', 'two-days', 'long-talk']);

    settings.oldDays = 1;
    assert.equal(chats.removeClosedOlderThan({ now }), 1, 'with a day, the two-day-old one too');
    assert.deepEqual(chats.archive.map((c) => c.id), ['recent', 'long-talk']);
    assert.equal(heard, 2, 'the page is told once each time');

    assert.equal(chats.removeClosedOlderThan({ now }), 0, 'nothing left to delete');
    assert.equal(heard, 2, 'and the page is not told');
    assert.deepEqual(make().archive.map((c) => c.id), ['recent', 'long-talk'], 'the deleting is saved');
  }));

test('"Close chats older than …" uses the age in Settings too', () =>
  withChats(async ({ chats, settings }) => {
    const put = (branch, messages) => chats.chats.set(branch, { ...chats.get(branch), messages });
    put('two-days', said('a bit old', now - 2 * DAY_MS));
    put('week', said('old', now - 7 * DAY_MS));
    settings.oldDays = 3;
    assert.equal(chats.oldMs, 3 * DAY_MS);
    assert.deepEqual(await chats.closeOlderThan({ now }), ['week'], 'with 3 days, the two-day-old chat stays open');
    settings.oldDays = 1;
    assert.deepEqual(await chats.closeOlderThan({ now }), ['two-days']);
  }));

test('closed chats are kept up to the number in Settings, and lowering it trims the list at once, keeping the newest', () =>
  withChats(({ chats, make, settings }) => {
    settings.keepClosed = 6;
    for (let i = 0; i < 8; i++) {
      chats.chats.set(`b${i}`, { ...chats.get(`b${i}`), messages: said(`chat ${i}`, now + i) });
      chats.close(`b${i}`);
    }
    assert.equal(chats.archive.length, 6, 'beyond the number, the oldest go');
    assert.deepEqual(chats.archive.map((c) => c.branch), ['b7', 'b6', 'b5', 'b4', 'b3', 'b2']);
    chats.saveArchive();

    let heard = null;
    chats.on('archive', (list) => (heard = list));
    settings.keepClosed = 5;
    assert.equal(chats.trimClosed(), 1);
    assert.deepEqual(chats.archive.map((c) => c.branch), ['b7', 'b6', 'b5', 'b4', 'b3'], 'the newest are kept');
    assert.equal(heard.length, 5, 'the page hears about it');
    assert.deepEqual(make().archive.map((c) => c.branch), ['b7', 'b6', 'b5', 'b4', 'b3'], 'and it is saved');
    assert.equal(chats.trimClosed(), 0, 'already within the number: nothing changes');

    settings.keepClosed = 50;
    assert.equal(chats.trimClosed(), 0, 'raising it deletes nothing');
  }));

test('chats about branches that are gone are deleted, current and closed, but never the main line\'s or busy ones', () =>
  withChats(({ chats, make }) => {
    const put = (branch, extra = {}) => chats.chats.set(branch, { ...chats.get(branch), messages: said(`about ${branch}`, now), ...extra });
    put('main');
    put('feature/here');
    put('feature/gone');
    put('feature/replying', { status: 'thinking' });
    put('feature/command');
    chats.commands.set('feature/command', { id: 'r1', stop() {}, end() {} });
    put('feature/later', { messages: [...said('later', now), { role: 'later', id: 'l1', status: 'running' }] });
    chats.archive = [
      closedChat('c1', 'feature/gone', now - 10),
      closedChat('c2', 'feature/here', now - 20),
      closedChat('c3', 'feature/old-gone', now - 30),
      closedChat('c4', 'main', now - 40),
    ];
    const heard = { archive: 0, chats: [] };
    chats.on('archive', () => heard.archive++);
    chats.on('chats', (views) => heard.chats.push(views));

    // Only feature/here is still there, and the main line (left out here on purpose: it is never touched).
    const result = chats.dropGone(['feature/here'], { defaultBranch: 'main' });
    assert.deepEqual(result, { chats: ['feature/gone'], closed: 2 });
    assert.deepEqual([...chats.chats.keys()].sort(), ['feature/command', 'feature/here', 'feature/later', 'feature/replying', 'main'],
      'Claude replying, a command running or a command set up to run later running: left alone');
    assert.deepEqual(chats.archive.map((c) => c.id), ['c2', 'c4'], 'closed chats of gone branches go; the main line\'s stay');
    assert.equal(heard.archive, 1, 'the closed list is sent once');
    assert.deepEqual(heard.chats.map((v) => Object.keys(v)), [['feature/gone']]);
    assert.deepEqual(chats.viewOf('feature/gone').messages, []);

    const reloaded = make();
    assert.ok(!reloaded.chats.has('feature/gone'), 'the deleting is saved');
    assert.deepEqual(reloaded.archive.map((c) => c.id), ['c2', 'c4']);

    // Nothing gone: nothing changes, nobody is told.
    assert.deepEqual(chats.dropGone(['feature/here', 'feature/replying', 'feature/command', 'feature/later'], { defaultBranch: 'main' }), { chats: [], closed: 0 });
    assert.equal(heard.archive, 1);
  }));

test('removing a branch in Branch Space takes its closed chats too, and undoing it brings them back', () =>
  withChats(({ chats }) => {
    chats.chats.set('feature/x', { ...chats.get('feature/x'), messages: said('now', now) });
    chats.archive = [closedChat('c1', 'feature/x', now - 10), closedChat('c2', 'feature/y', now - 20), closedChat('c3', 'feature/x', now - 30)];
    const saved = chats.forget('feature/x');
    assert.ok(!chats.chats.has('feature/x'));
    assert.deepEqual(chats.archive.map((c) => c.id), ['c2']);
    chats.restore(saved);
    assert.equal(chats.viewOf('feature/x').messages[0].text, 'now');
    assert.deepEqual(chats.archive.map((c) => c.id), ['c1', 'c2', 'c3'], 'back in their places, newest first');

    // A branch with only closed chats.
    const only = chats.forget('feature/y');
    assert.deepEqual(chats.archive.map((c) => c.id), ['c1', 'c3']);
    chats.restore(only);
    assert.ok(!chats.chats.has('feature/y'), 'no empty current chat is made up');
    assert.deepEqual(chats.archive.map((c) => c.id), ['c1', 'c2', 'c3']);
    assert.equal(chats.forget('feature/none'), null);
  }));
