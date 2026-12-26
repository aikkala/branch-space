// Run with: npm test
// The chat and the Console side by side on a computer, made clearer: the send keys' hint always in sight under every box
// where a message to Claude is typed, the chat's intro in one line (only "About this chat" once a message is sent), one
// "Run again" whose menu says how each way differs, no slot suggestion above another job's output, and the details a
// job's run got from the project folded under the output ("Run details"; its own variables and what it ran in are with
// its command, the computer's load in the Console's status line, see consoleStatusLine.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatIntroLine } from '../web/src/chatIntro.js';
import { rememberTechOpen, runDetailsTitle, runDetailsWords, techOpenAtFirst } from '../web/src/techDetails.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const chat = read('ChatPanel.jsx');
const console_ = read('Console.jsx');
const window_ = read('ConsoleWindow.jsx');
const slots = read('Slots.jsx');
const menu = read('RerunMenu.jsx');
const hint = read('SendKeyHint.jsx');
const css = read('styles.css');

test('the send keys\' hint is always shown under the chat box, not only as its placeholder', () => {
  assert.match(hint, /<kbd>⇧Enter<\/kbd> \{does\} · <kbd>Enter<\/kbd> newline/);
  // (In one quiet spot with the chat's context size, just before Send.)
  assert.match(chat, /<SendKeyHint \/>\s+<\/span>\s+<button type=\"submit\" className=\"primary chat-send\"/, 'inline, next to Send');
  assert.match(chat, /onKeyDown=\{keys\.onKeyDown\}/);
  assert.doesNotMatch(chat, /Shift\+Enter to send, Enter for a new line/, 'the placeholder no longer carries it alone');
  // Quiet, in a colour from the CSS variables, with no nudge colour change.
  assert.doesNotMatch(css, /nudge/);
  assert.doesNotMatch(hint, /nudge/);
  assert.match(css, /--c-send-key: #[0-9a-f]+;/);
  // Hidden on touch screens without a keyboard, where the Send button sends.
  assert.match(css, /@media \(hover: none\) and \(pointer: coarse\) \{\n\s+\.send-key-hint \{ display: none; \}/);
});

test('every box where a message to Claude is typed sends with the same keys and shows the same hint', () => {
  for (const name of ['ChatPanel.jsx', 'ReportIssue.jsx', 'Question.jsx', 'MadeCard.jsx']) {
    const src = read(name);
    assert.match(src, /useSendKeys\(/, name);
    assert.match(src, /<SendKeyHint /, name);
    assert.doesNotMatch(src, /e\.key === 'Enter' && \(e\.(metaKey|shiftKey)/, `${name}: no key rule of its own`);
  }
  // The task boxes too (a new branch, a new task, editing a task).
  const dialogs = read('Dialogs.jsx');
  assert.equal((dialogs.match(/isSendKey\(e\)/g) ?? []).length, 3);
  assert.equal((dialogs.match(/<SendKeyHint does=/g) ?? []).length, 3);
  assert.doesNotMatch(dialogs, /\(e\.metaKey \|\| e\.ctrlKey\) && e\.key === 'Enter'/);
});

test('the chat\'s intro is one short line that opens to the rest, and only "About this chat" once a message is sent', () => {
  assert.equal(chatIntroLine({ sent: true }), 'About this chat');
  assert.equal(chatIntroLine({ sent: true, building: true }), 'About this chat');
  for (const state of [{}, { building: true }, { asking: true }, { built: true }]) {
    const line = chatIntroLine(state);
    assert.ok(line.length <= 60, `${line} is one short line`);
  }
  assert.notEqual(chatIntroLine({ building: true }), chatIntroLine({}));
  assert.match(chat, /<details className="muted small chat-intro-fold">\n\s+<summary>\{chatIntroLine\(\{ building, asking, built: [^}]+, sent: phone \|\| messages\.length > 0 \}\)\}<\/summary>/);
  assert.doesNotMatch(chat, /<p className="muted small chat-intro">/, 'never the whole paragraph open above the conversation');
});

test('one "Run again" whose menu lists each way with a hint saying how it differs', () => {
  assert.match(menu, /label: 'Run again', hint: `The same command, on the latest commit of \$\{branch\}\.\$\{sameHint \? ` \$\{sameHint\}` : ''\}`/);
  assert.match(menu, /label: 'Run again on another branch…', hint: 'Pick a branch/);
  assert.match(menu, /label: 'Edit and run again…', hint: 'Change the command/);
  assert.match(menu, /<span className="menu-hint">\{c\.hint\}<\/span>/);
  assert.match(menu, /aria-haspopup="menu"/);
  // In the tab's top bar it replaces the three buttons side by side.
  const top = console_.slice(console_.indexOf('className="console-run-top"'), console_.indexOf('</div>\n      {error && <span className="error small">', console_.indexOf('className="console-run-top"')));
  assert.match(top, /<RerunMenu /);
  assert.doesNotMatch(top, /<RerunOn |>Edit and run again…</);
  // "Run again on another branch…" shows the branch picker in the draft tab's card (see RunDraft), not in the bar.
  assert.match(console_, /Will run on <RerunOn /);
});

test('the suggestion to move a waiting job to a free slot is never a line above another job\'s output', () => {
  assert.doesNotMatch(slots, /SlotOfferHint|could move there/);
  assert.match(css, /\.slot-chip\.offer \{ border-color: var\(--c-slot-offer\); \}/);
  // (It stays in full in the slots' list (and a slot's popover, for that slot) and in the waiting job's own tab.)
  assert.match(slots, /<SlotOffers jobs=\{jobs\} slots=\{slots\} tabs=\{tabs\} toast=\{toast\} slot=\{only\} \/>/);
  assert.match(console_, /\{queued && <SlotOffers jobs=\{jobs\} slots=\{slots\} tabs=\{tabs\} only=\{run\.id\} onError=\{setError\} \/>\}/);
});

test('a run\'s own variables and what it ran in are with its command; the rest is folded under its output', () => {
  const view = console_.slice(console_.indexOf('function TabView'), console_.indexOf('function RanIn'));
  const head = view.slice(view.indexOf('className="console-run-head"'), view.indexOf('<JobOutput'));
  assert.match(head, /\{queued \? <WillEnvLine own=\{rowsFrom\(run\.jobVars\)\} \/> : <EnvLine ran=\{run\.ranWith\} \/>\}/);
  assert.match(head, /<RanIn run=\{run\} queued=\{queued\} \/>/);
  for (const gone of ['<RanWithLine', '<WillRunWith', '<RunDepsLine']) assert.ok(!head.includes(gone), `${gone} not above the output`);
  assert.ok(view.indexOf('<RunDetails run={run} queued={queued} />') > view.indexOf('<JobOutput'), 'under the output');
  const fold = console_.slice(console_.indexOf('function RunDetails'), console_.indexOf('const TabContents'));
  assert.match(fold, /<span className="console-tech-name">\{queued \? 'What it will run with' : 'What it ran with'\}<\/span>/);
  assert.match(fold, /<summary title=\{runDetailsTitle\(\{ overridden, will: queued \}\)\}>/);
  assert.match(fold, /runDetailsWords\(\{ vars, own, overridden, deps, will: queued \}\)/);
  for (const part of ['<ProjectVarList', '<RunDepsLine']) assert.ok(fold.includes(part), part);
  for (const gone of ['<EnvLine', '<RunsIn', '<Resources']) assert.ok(!fold.includes(gone), `${gone} not in the fold`);
  assert.match(fold, /if \(!vars && !deps\) return null;/, 'no fold when there is nothing in it');
  // The memory line and "Python environment" never sit above the jobs in the window, nor in any job's tab.
  const above = window_.slice(window_.indexOf('{!small && (\n        <>'), window_.indexOf('{slotsOpen && ('));
  assert.doesNotMatch(above, /<Resources /);
  assert.doesNotMatch(console_, /<Resources |<RunsIn|TechDetails/);
});

test('the fold\'s heading says what is inside', () => {
  assert.equal(runDetailsWords(), '');
  assert.equal(runDetailsWords({ vars: 1 }), '1 variable');
  assert.equal(runDetailsWords({ vars: 3, deps: 1 }), '3 variables · 1 other project it used');
  assert.equal(runDetailsWords({ vars: 3, own: 2, overridden: 1, deps: 1 }), '3 variables, 2 set by this job (1 replacing the project’s) · 1 other project it used');
  assert.equal(runDetailsWords({ vars: 1, own: 1 }), '1 variable, 1 set by this job', 'only its own');
  assert.equal(runDetailsWords({ deps: 2, will: true }), '2 other projects it will use');
  // Its hover text: what it holds, and what a struck-through value means once there is one.
  assert.equal(runDetailsTitle(), 'Every environment variable this job ran with, its own and the project\'s, and the other projects it used.');
  assert.match(runDetailsTitle({ overridden: 1, will: true }), /will run with, .* will use\. Where the job sets a variable the project has too, the project's value is struck through and the job's follows it\.$/);
});

test('the fold stays open or folded as the person left it', () => {
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  assert.equal(techOpenAtFirst(storage), false);
  rememberTechOpen(true, storage);
  assert.equal(techOpenAtFirst(storage), true);
  rememberTechOpen(false, storage);
  assert.equal(techOpenAtFirst(storage), false);
  assert.equal(techOpenAtFirst(null), false);
});
