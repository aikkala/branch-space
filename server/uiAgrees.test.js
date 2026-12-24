// Run with: npm test
// Places where the page contradicted itself, found by the phone tour's --sense check: counts that didn't add up, a
// state word that didn't match what was under it, help text naming a button that isn't there. Each test holds the page
// to saying the same thing in both places.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { consoleWork, consoleWorkTitle, outsideQueue, outsideQueueWords, runWho } from '../web/src/consoleTabs.js';
import { pausedSlotWords, queueHint, queueSummary, slotLines, addWords } from '../web/src/runQueue.js';
import { busyWords, recentLine, recentRows } from '../web/src/recentProjects.js';
import { jobCard } from '../web/src/chatRun.js';
import { fitHeight, FIT_MIN } from '../web/src/outputHeight.js';
import { codeRunsSummary } from '../web/src/environment.js';
import { draftFailedWords, draftFromTask, prBody, prTitle } from '../web/src/prDraft.js';
import { reviewVerdict } from '../web/src/reviewSteps.js';
import { nothingToDelete } from '../web/src/jobFiles.js';

const read = (name) => fs.readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');

// The tour's demo: three jobs running from the queue (slots 1, 2 and a temporary 4th), one waiting, and "Live screen"
// started with Run, outside the queue.
const tourJobs = [
  { id: 'slow', status: 'running', queue: true, slot: 1, startedAt: 1 },
  { id: 'next', status: 'queued', queue: true, slot: 1, queuedAt: 2 },
  { id: 'plots', status: 'running', queue: true, slot: 2, startedAt: 1 },
  { id: 'extra', status: 'running', queue: true, slot: 4, startedAt: 1 },
  { id: 'live', status: 'running', command: 'less README.md', startedAt: 1 },
  { id: 'sh', status: 'running', terminal: 'bash', startedAt: 1 },
];
const tourTabs = [
  { id: 't4', n: 4, name: 'Live screen', runs: ['live'] },
  { id: 't6', n: 6, name: 'Slow job', runs: ['slow'] },
  { id: 't7', n: 7, name: 'Next in line', runs: ['next'] },
  { id: 't8', n: 8, name: 'Plots', runs: ['plots'] },
  { id: 't9', n: 9, name: 'Extra run', runs: ['extra'] },
  { id: 't10', n: 10, name: null, runs: ['sh'] },
];

test('the Console\'s "4 running" adds up with the queue\'s 3: the job running outside the queue is named under it', () => {
  const work = consoleWork(tourTabs, tourJobs);
  assert.deepEqual(work, { running: 4, queued: 1, outside: 1 });
  const inQueue = slotLines(tourJobs, 3).reduce((n, l) => n + l.running.length, 0);
  assert.equal(inQueue, 3);
  assert.equal(queueSummary(tourJobs, 3), '3 running, 1 waiting for its slot');
  // The one the queue leaves out, and the line the queue's list shows it under (the terminal is no job).
  assert.deepEqual(outsideQueue(tourTabs, tourJobs).map((j) => j.id), ['live']);
  assert.equal(inQueue + outsideQueue(tourTabs, tourJobs).length, work.running);
  assert.equal(outsideQueueWords(outsideQueue(tourTabs, tourJobs)), 'Also running in the Console, outside the queue:');
  assert.equal(outsideQueueWords([]), '');
  assert.equal(consoleWorkTitle(work), '4 jobs run in the Console now (1 of them outside the queue), and one job waits in the queue.');
  // The list shows them, and the desktop Console button's hover text says it too.
  assert.match(read('QueueList.jsx'), /outsideQueue\(tabs, jobs\)/);
  assert.match(read('App.jsx'), /of them outside the queue/);
});

test('the start screen and the project menu count Claude\'s work apart from jobs, from the same summary', () => {
  // demo in the tour: Claude builds one branch, four jobs run in the Console (the server's busy was 5).
  const demo = { id: 'demo', path: '/p/demo', name: 'demo', busy: 5, commands: 4 };
  assert.equal(busyWords(demo), 'Claude is working (1) · 4 jobs running');
  // notes: only a job runs there, so Claude isn't said to be working.
  assert.equal(busyWords({ busy: 1, commands: 1 }), '1 job running');
  assert.equal(busyWords({ busy: 2, commands: 0 }), 'Claude is working (2)');
  assert.equal(busyWords({ busy: 0, commands: 0 }), '');
  const [row] = recentRows({ open: [demo], recent: [] }).rows;
  assert.equal(recentLine(row), 'Claude is working (1) · 4 jobs running');
  // The server sends how many of its busy count are jobs, and the menu uses the same words for this project too.
  assert.match(fs.readFileSync(new URL('./project.js', import.meta.url), 'utf8'), /busy: busyCount\(\), commands: chats\.commandCount/);
  const menu = read('Projects.jsx');
  assert.match(menu, /busyWords\(p\)/);
  assert.match(menu, /projects\.find\(\(p\) => p\.id === current\.id\)/);
  assert.doesNotMatch(menu, /Claude is working \(\$\{/);
});

test('a paused slot\'s heading counts what runs there too, so a running job under it doesn\'t read as waiting', () => {
  const jobs = [
    { id: 'train', status: 'running', queue: true, slot: 1 },
    { id: 'eval', status: 'queued', queue: true, slot: 1, queuedAt: 1 },
    { id: 'plot', status: 'queued', queue: true, slot: 2, queuedAt: 2 },
  ];
  const [one, two] = slotLines(jobs, 2);
  assert.equal(pausedSlotWords(one), '1 running, 1 waiting (queue paused)');
  assert.equal(pausedSlotWords(two), '1 waiting (queue paused)');
  assert.equal(pausedSlotWords({ running: [jobs[0]], waiting: [] }), '', 'nothing waits: pausing changes nothing there');
  assert.match(read('Slots.jsx'), /pausedSlotWords\(line\)/);
  assert.doesNotMatch(read('Slots.jsx'), /> · waiting \(queue paused\)</);
});

test('a job still waiting in the queue was queued, not run; a job asked to stop says "Stopping" once', () => {
  assert.equal(runWho({ source: 'person', status: 'queued', startedAt: null }), 'you queued it here');
  assert.equal(runWho({ source: 'person', status: 'running', startedAt: 5 }), 'you ran it here');
  const card = jobCard({ status: 'running', startedAt: 0 }, { stopping: true }, 12000);
  assert.equal(card.label, 'Stopping:');
  assert.equal(card.state, 'Asked to stop; it is finishing up (12 s).');
  assert.doesNotMatch(`${card.label} ${card.state}`, /Stopping.*Stopping/);
});

test('a job\'s output in a Console tab is made to fit the room left there, so its last lines are in sight', () => {
  // The tour's "Long output" on a phone: the output starts 560px down, the tab's room ends at 775px.
  assert.deepEqual(fitHeight({ top: 560, bottom: 775, below: 19 }), { height: 196, scrollBy: 0 });
  // Too little room even for the least height: that, and the tab scrolls once so its end comes into sight.
  assert.deepEqual(fitHeight({ top: 700, bottom: 775, below: 15 }), { height: FIT_MIN, scrollBy: 60 });
  assert.deepEqual(fitHeight({ top: NaN, bottom: 775 }), { height: null, scrollBy: 0 });
  const card = read('JobCard.jsx');
  assert.match(card, /el\.closest\('\.console-tab'\)/);
  assert.match(card, /maxHeight: `min\(70vh, 640px, \$\{fit\}px\)`/);
  // …and when it holds more than it shows, a line over it (not on top of the output) says which way the rest is.
  assert.match(card, /↑ Earlier lines above/);
  assert.match(card, /↓ Later lines below/);
  assert.match(read('styles.css'), /\.job-output-more \{/);
});

test('the new job form\'s help names the queue button as it reads', () => {
  assert.equal(queueHint('Add to queue'), '“Add to queue” lets it wait until the queued jobs before it have ended, so heavy runs go one at a time.');
  assert.equal(queueHint(addWords(3)), '“Add to slot 3” lets it wait until the jobs before it in that slot have ended, so heavy runs go one at a time.');
  assert.equal(queueHint('Add to new slot 4'), '“Add to new slot 4” lets it wait until the jobs before it in that slot have ended, so heavy runs go one at a time.');
  assert.match(queueHint('Add to slot 2', { rows: true }), /^“Run here” on a slot/);
  const src = read('Console.jsx');
  // The button and the hint use the same words; no hint names "Add to queue" by itself any more.
  assert.match(src, /\{sending === 'queue' \? 'Adding…' : queueLabel\}/);
  assert.match(src, /queueHint\(queueLabel, \{ rows \}\)/);
  assert.doesNotMatch(src, /hint="[^"]*“Add to queue”/);
});

test('"How the code runs" in Settings says what Branch Space found, as its Change… window does', () => {
  const node = { effective: null, python: false, saved: null, guess: { kind: 'none' }, tools: [{ label: 'Node (npm)' }] };
  const s = codeRunsSummary(node);
  assert.equal(`${s.label}: ${s.text}`, 'Runs with: Node (npm)');
  assert.match(s.note, /^Branch Space found this in the project’s files and tells Claude how to build, test and add packages with it/);
  assert.doesNotMatch(s.note, /have no setting here|nothing to pick/);
  const none = codeRunsSummary({ effective: null, python: false, saved: null, guess: { kind: 'none' }, tools: [] });
  assert.equal(none.text, 'nothing Branch Space recognises');
  const py = codeRunsSummary({ effective: { kind: 'uv' }, tools: [{ label: 'Node (npm) in web/' }] });
  assert.equal(`${py.label}: ${py.text}`, 'Runs in: uv · also Node (npm) in web/');
  assert.match(read('Settings.jsx'), /\{summary\.label\}:</);
  assert.match(read('Environment.jsx'), /codeRunsSummary\(res\)/);
});

test('app settings: a switch that can\'t be used looks so, and the test copy\'s note names no buttons that aren\'t there', () => {
  assert.match(read('styles.css'), /\.modal input\.switch:disabled \{[^}]*opacity/);
  const settings = read('Settings.jsx');
  assert.doesNotMatch(settings, /Update app, Use my version, Try this branch/);
  assert.match(settings, /Updating the app, running your own version of it, trying a branch in it/);
  // Notifications are for every project, though the browser's switch is kept per browser: not "Saved for all projects".
  assert.match(read('Notifications.jsx'), /title="Notifications" scope="For all projects"/);
});

test('"Create a PR" says a first draft came from Claude\'s task only when there was one', () => {
  const job = { prompt: 'Add farewell(name).', summary: 'Added it with a test.' };
  assert.equal(draftFromTask(job), true);
  assert.match(prBody(job), /## What was asked/);
  assert.match(draftFailedWords('no claude', true), /first draft made from Claude's task/);
  // feature/formal in the tour: made by hand, no task, so the draft is the signature alone.
  assert.equal(draftFromTask(undefined), false);
  assert.equal(prBody(undefined), '_Made with Branch Space._');
  assert.equal(prTitle('feature/formal', undefined), 'Formal');
  const words = draftFailedWords('no claude', false);
  assert.doesNotMatch(words, /first draft made from Claude's task/);
  assert.match(words, /no task of Claude's to draft from/);
  assert.match(read('Dialogs.jsx'), /draftFailedWords\(written\.error, fromTask\)/);
  assert.match(read('App.jsx'), /fromTask=\{draftFromTask\(state\.jobs\[prFor\]\)\}/);
});

test('"Worth a closer look" lists only the reasons for it; what is fine goes apart', () => {
  const v = reviewVerdict({ evidence: { hasManifest: false, counts: {} }, closer: { mismatches: [], moreMismatches: 0, affectedCount: { files: 0, symbols: 0 } } });
  assert.equal(v.headline, 'Worth a closer look before you merge it');
  assert.deepEqual(v.lines.map((l) => l.text), ['No evidence: Claude wrote none down for this work, so check the changes yourself (step 5).']);
  assert.deepEqual(v.also.map((l) => l.text), ['Nothing in the code stands out (step 4).']);
  const good = reviewVerdict({ evidence: { hasManifest: true, counts: { claims: 1, checked: 1 } }, closer: { mismatches: [], moreMismatches: 0, affectedCount: { files: 0, symbols: 0 } } });
  assert.equal(good.tone, 'good');
  assert.equal(good.lines.length, 2);
  assert.deepEqual(good.also, []);
  assert.match(read('ReviewView.jsx'), /v\.also\.map/);
});

test('removing a job with no files found says the project\'s files stay, as "Remove run…" does', () => {
  const offer = { made: [], appeared: [], folders: [], runs: [{ n: 1, why: null }] };
  const words = nothingToDelete(offer);
  assert.match(words, /^Files in the project stay as they are/);
  assert.doesNotMatch(words, /nothing else to delete/);
});

test('the list of earlier chats marks the chats its "Delete … older than" buttons delete, with one word for both', () => {
  const src = read('ChatPanel.jsx');
  assert.match(src, /oldIds\.has\(c\.id\) && oldMark\(/);
  assert.doesNotMatch(src, /set-aside chat\{oldBranchEarlier\.length/);
  assert.match(src, /Delete \{oldBranchEarlier\.length\} earlier chat/);
  assert.match(src, /Delete \{oldMain\.length\} earlier chat/);
});

test('the list of earlier chats has no per-chat set-aside mark, says what × does, and keeps the tidy-up buttons and the end marker last', () => {
  const src = read('ChatPanel.jsx');
  assert.doesNotMatch(src, /chat-history-aside-mark/, 'set-aside chats carry no mark of their own'); assert.match(src, /chat-history-aside-head muted small" title={SET_ASIDE}/, 'the sub-heading keeps the term on hover');
  assert.match(src, /Delete this chat for good: it is not set aside/, 'the × on a set-aside chat says it deletes');
  assert.match(src, /aria-label="Delete this chat"/);
  assert.doesNotMatch(src, /aria-label="Close this chat"/);
  const at = (needle) => src.indexOf(needle);
  assert.ok(at('shownGroups.map(') < at('chat-history-tidy"'), 'the tidy-up buttons come after the groups');
  assert.ok(at('chat-history-tidy"') < at('chat-history-end'), 'and the end marker after them');
});
