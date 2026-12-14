// Run with: npm test
// Files Claude makes for the person on the page (web/src/made.js, web/src/jobFiles.js): which run a change starts from, how
// a run is described, which message carries the card, and the words of the removal window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cardMessage, changeFrom, fromWords, isMaking, limitWords, madeFileUrl, madeRuns, makingIn, onThisComputer, previewsOf, runWords, shownRun, startable } from '../web/src/made.js';
import { madeRemoveLabel, madeRemovedWords, madeStayWords } from '../web/src/jobFiles.js';
import { consoleRunning, tabBusy, tabRuns, tabTitle } from '../web/src/consoleTabs.js';
import { withMade } from '../web/src/api.js';

const run = (n, status = 'done', more = {}) => ({ n, status, request: `r${n}`, startedAt: 1000, endedAt: 61_000, files: [], previews: [], ...more });
const deck = (runs, more = {}) => ({ id: 'm1', n: 1, name: 'Q4 deck', branch: 'main', chat: { id: 'c1', branch: 'main' }, tab: null, runs, ...more });

test('a change starts from the run on show when it finished, else from the latest finished one', () => {
  const d = deck([run(1), run(2), run(3, 'failed')]);
  assert.equal(shownRun(d, null).n, 3);
  assert.equal(shownRun(d, 1).n, 1);
  assert.equal(changeFrom(d, shownRun(d, null)), 2);
  assert.equal(changeFrom(d, shownRun(d, 1)), 1);
  assert.deepEqual(startable(d).map((r) => r.n), [2, 1]);
  assert.equal(changeFrom(deck([run(1, 'stopped')]), run(1, 'stopped')), null);
});

test('a run says plainly how it stands', () => {
  assert.equal(runWords(run(1)).state, 'Finished in 1 min');
  assert.match(runWords(run(1, 'running', { endedAt: null }), 31_000).state, /working on it \(30 s\)/);
  assert.equal(runWords(run(1, 'running', { stopping: true })).state, 'Stopping…');
  assert.match(runWords(run(1, 'stopped')).state, /^Stopped after/);
  assert.match(runWords(run(1, 'interrupted')).state, /app closed or restarted/);
  assert.match(runWords(run(1, 'failed', { limit: { resetsAt: null } })).state, /usage limit/);
  assert.equal(limitWords({ resetsAt: null }), '');
  assert.equal(limitWords({ resetsAt: 5 }, 10), '');
  assert.match(limitWords({ resetsAt: Date.now() + 60_000 }), /^The limit starts over .*at /);
  assert.equal(fromWords(run(3, 'done', { from: 1 })), 'Run 3 started from the files of run 1.');
  assert.equal(fromWords(run(3, 'done', { from: 1, retryOf: 2 })), 'Run 3 tried run 2 again.');
  assert.equal(fromWords(run(1, 'done', { from: null })), '');
});

test('its Console tab is named, marked and counted like any other, and the newest message in the chat has the card', () => {
  const d = deck([run(1), run(2, 'running', { endedAt: null })], { tab: 't1' });
  const tab = { id: 't1', n: 3, name: null, made: 'm1', runs: ['m1:1', 'm1:2'], closed: false };
  const jobs = madeRuns([d]);
  assert.equal(tabRuns(tab, jobs).length, 2);
  assert.equal(tabTitle(tab, jobs), 'Job 3 · Q4 deck');
  assert.equal(tabBusy(tab, jobs), true);
  assert.equal(consoleRunning([tab], jobs), 1);
  assert.equal(isMaking(d), true);
  assert.equal(makingIn('c1', [d]), 0, 'in the Console, it no longer belongs to the chat');
  assert.equal(makingIn('c1', [{ ...d, tab: null }]), 1);
  const messages = [{ role: 'files', id: 'a', made: 'm1', status: 'started' }, { role: 'files', id: 'b', made: 'm1', status: 'started' }, { role: 'files', id: 'c', status: 'asking', change: { id: 'm1' } }];
  assert.equal(cardMessage(messages, 'm1'), 'b');
  assert.deepEqual(withMade([deck([run(1)], { id: 'm2', n: 2 }), deck([run(1)])], d).map((x) => [x.id, x.runs.length]), [['m1', 2], ['m2', 1]]);
});

test('the pictures shown are Claude\'s previews, or the finished pictures themselves', () => {
  const r = run(2, 'done', { previews: ['slide-01.png', 'slide-02.png'], files: [{ path: 'a b/#1.png', kind: 'image' }] });
  assert.deepEqual(previewsOf(deck([r]), r).map((p) => [p.url, p.label]), [['/api/made/m1/runs/2/previews/slide-01.png', 'Picture 1 of 2'], ['/api/made/m1/runs/2/previews/slide-02.png', 'Picture 2 of 2']]);
  assert.deepEqual(previewsOf(deck([r]), { ...r, previews: [] }).map((p) => p.url), ['/api/made/m1/runs/2/files/a%20b/%231.png?show=1']);
  assert.equal(madeFileUrl('m1', 2, 'deck.pptx'), '/api/made/m1/runs/2/files/deck.pptx');
  assert.equal(onThisComputer('localhost'), true);
  assert.equal(onThisComputer('192.168.1.5'), false);
});

test('the removal window says where files that aren\'t ticked stay, and how it went', () => {
  const offer = { made: [{ key: '1:a', size: 1 }], appeared: [{ key: '2:b', size: 1 }], folders: ['/d/made/files/Q4-abc/Run 1', '/d/made/files/Q4-abc/Run 2'] };
  assert.equal(madeStayWords(offer), 'Its 2 files stay on this computer, in /d/made/files/Q4-abc, but Branch Space won\'t list them any more.');
  assert.equal(madeStayWords({ made: [{ key: '1:a' }], folders: ['C:\\d\\Q4\\Run 1'] }), 'Its file stays on this computer, in C:\\d\\Q4, but Branch Space won\'t list it any more.');
  assert.equal(madeRemoveLabel(0), 'Remove');
  assert.equal(madeRemoveLabel(2), 'Remove and move 2 files to the bin');
  const went = madeRemovedWords({ removed: ['m1'], moved: [{ path: 'a', size: 1 }], kept: [], gone: 0, left: 1, folder: '/d/Q4' });
  assert.equal(went.title, 'Removed');
  assert.match(went.moved, /moved to your computer's bin/);
  assert.equal(went.gone, '1 file stays in /d/Q4.');
  assert.equal(went.tab, null);
  assert.match(madeRemovedWords({ removed: [], moved: [], kept: [{ path: 'a', why: 'locked' }] }).tab, /kept in Branch Space/);
});

test('the card says honestly that Claude works by itself on this computer, and offers no "Always allow"', () => {
  const card = fs.readFileSync(new URL('../web/src/MadeCard.jsx', import.meta.url), 'utf8');
  assert.match(card, /it writes files and runs commands on this computer without asking you about each\s+one, as it does when building a branch/);
  assert.doesNotMatch(card, /always allow/i);
  assert.doesNotMatch(card, /sandbox/i);
  assert.doesNotMatch(card, /#[0-9a-f]{3,6}\b|rgba?\(/i, 'colours are in styles.css');
});
