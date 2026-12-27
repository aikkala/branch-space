// Run with: npm test — the UI uses developer terms (commit, squash, uncommitted changes) and one name per action.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JOIN_WORDS } from '../web/src/joinMethod.js';
import { jobActions } from '../web/src/commitRuns.js';

const read = (f) => fs.readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('the merge settings say keep all commits or squash into one commit', () => {
  assert.equal(JOIN_WORDS.merge.name, 'Keep all commits');
  assert.equal(JOIN_WORDS.squash.name, 'Squash into one commit');
  const settings = read('Settings.jsx');
  assert.match(settings, /\{JOIN_WORDS\[m\]\.name\}/, 'Settings → Project shows the same names');
  assert.doesNotMatch(settings, /keeps its steps|one step/);
});

test("the Console's job view switch says Plain log / Live screen, so Terminal only means a shell of your own", () => {
  const view = read('JobTerminal.jsx');
  assert.match(view, />Plain log<\/button>/);
  assert.match(view, /\{running \? 'Live screen' : 'Screen'\}<\/button>/);
  assert.doesNotMatch(view, />Terminal<\/button>|>Log<\/button>/);
});

test('closing and removing each have one name, and the hints say how they differ', () => {
  const acts = jobActions({ id: 't', closed: false }, { jobs: [] });
  const close = acts.find((a) => a.id === 'close');
  assert.equal(close.label, 'Close tab', 'the same name as the Console tab\'s own button');
  assert.match(close.hint, /stay under Closed.*Remove job… deletes them for good/);
  const consoleSrc = read('Console.jsx');
  assert.match(consoleSrc, /It is kept under Closed, from where you can open it again; removing it there deletes it for good\.">Close tab<\/button>/);
  // Taking a job out of the queue is "Remove from queue" on its card and in the slot's popup alike.
  assert.match(read('Slots.jsx'), />Remove from queue<\/button>/);
  assert.match(read('ChatRun.jsx'), /'Remove from queue'/);
});

test('Settings → Chats and Console: the heading covers the Console setting, and the age setting says what it controls', () => {
  const settings = read('Settings.jsx');
  assert.match(settings, /<SettingsSection title="Chats and Console"/);
  assert.match(settings, /field\('keepClosedTabs', 'Closed Console tabs to keep'/);
  assert.match(settings, /field\('oldDays', 'Offer to close chats unused for'/);
  assert.doesNotMatch(settings, /Old chats are older than/);
  // The sites list is its own section, right after it.
  assert.match(settings, /<SettingsSection title="What chat Claude may open"/);
});
