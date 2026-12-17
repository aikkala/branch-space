// Run with: npm test — the order of the parts of a branch's panel (web/src/branchPanelOrder.js, SidePanel.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { branchPanelOrder, claudeStepsPart, TASK_TEXT_LINES } from '../web/src/branchPanelOrder.js';

const source = fs.readFileSync(new URL('../web/src/SidePanel.jsx', import.meta.url), 'utf8');
const sidePanel = source.slice(source.indexOf('export function SidePanel('), source.indexOf('\nfunction TaskText('));

/** The source of each part of the branch panel (`const parts = { header: …, now: …, … }` in SidePanel). */
function panelParts() {
  const start = sidePanel.indexOf('  const parts = {');
  const end = sidePanel.indexOf('\n  };\n', start);
  assert.ok(start > 0 && end > start, 'SidePanel builds its parts in one place');
  const body = sidePanel.slice(start, end);
  const out = {};
  const keys = [...body.matchAll(/\n {4}(\w+): /g)];
  keys.forEach((m, i) => { out[m[1]] = body.slice(m.index, keys[i + 1]?.index ?? body.length); });
  return out;
}

test('a branch Claude worked on reads top to bottom: needs you, the task, checking, sending in, building more, details', () => {
  assert.deepEqual(branchPanelOrder({ task: true }),
    ['header', 'now', 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'details', 'remove', 'time']);
});

test('the main line and branches without a task keep "New branch from here" first, then the main line\'s pieces', () => {
  assert.deepEqual(branchPanelOrder({ task: false }),
    ['header', 'newBranch', 'mainLine', 'check', 'sendIn', 'buildMore', 'details', 'remove']);
  assert.deepEqual(branchPanelOrder(), branchPanelOrder({ task: false }));
});

test('every part the order names is built, and the panel renders them in that order', () => {
  const parts = panelParts();
  for (const task of [true, false]) {
    for (const name of branchPanelOrder({ task })) assert.ok(parts[name], name);
  }
  assert.match(sidePanel, /branchPanelOrder\(\{ task: !!job \}\)\.map\(\(part\) => <Fragment key=\{part\}>\{parts\[part\]\}<\/Fragment>\)/);
});

test('each part holds what the task asks for', () => {
  const p = panelParts();
  assert.match(p.header, /className="branch-name"/);
  assert.match(p.header, /<NewerOnRemote /);
  assert.match(p.now, /Answer in the chat/);
  assert.match(p.now, /<PlanProgress /);
  assert.match(p.now, /<StopTask /);
  assert.match(p.now, /unfinished-note/);
  for (const piece of ['<FixesIssues ', '<TaskText ', 'packages-note', 'className="summary md-box"', '<SinceThen ', '<ContinueTask ',
    '<RestartTask ', '<HeldByAutopilot ', '<EarlierQuestions ', '<EarlierAttempts ', '<EarlierTasks ', 'Continues an earlier attempt', 'at API prices']) {
    assert.ok(p.task.includes(piece), piece);
  }
  assert.match(p.check, /<TryButton /);
  assert.match(p.check, /<ReviewButton /);
  assert.match(p.check, /Continue the chat about this work' : 'Chat with Claude about this work'/);
  assert.match(p.mainLine, /<SharedCopy /);
  assert.match(p.mainLine, /<MainLineReleases /);
  assert.match(p.mainLine, /<FixBranchSection /);
  assert.match(p.sendIn, /\{onGitHub && proposal\}[\s\S]*<PrLineChoice [\s\S]*Into \{state\.defaultBranch\}[\s\S]*Resolve with Claude[\s\S]*\{!onGitHub && proposal\}/);
  assert.match(p.buildMore, /\{job && newBranchButton\(false\)\}/);
  assert.match(p.buildMore, /Add more work to this branch/);
  assert.match(p.buildMore, /<SuggestBranch /);
  assert.match(p.buildMore, /View in Code Space/);
  for (const piece of ["{stepsIn === 'details' && steps}", '<KeptOutputs ', '<MadeForSection ', '<h3>Uses</h3>', '<BranchRunDeps ', 'Recent changes']) {
    assert.ok(p.details.includes(piece), piece);
  }
  assert.match(p.remove, /Remove branch…/);
  assert.match(p.time, /<BranchTime key=\{job\.id\} job=\{job\} \/>/);
});

test('"New branch from here" is primary only at the top; on a task\'s branch it is an ordinary button lower down', () => {
  const p = panelParts();
  assert.match(p.newBranch, /^\s*newBranch: newBranchButton\(true\),/);
  assert.match(sidePanel, /className=\{primary \? 'primary wide' : 'wide'\}/);
});

test('the chat button and the review button show once in the branch panel', () => {
  assert.equal(sidePanel.split("'Chat with Claude about this work'").length - 1, 1);
  assert.equal(sidePanel.split('<ReviewButton ').length - 1, 1);
  assert.equal(sidePanel.split('<TryButton ').length - 1, 1);
  // Still only once Claude has finished, with the same explanation.
  assert.match(sidePanel, /\{job && !running && \(\s*<button\s+className="wide"\s+onClick=\{\(\) => onChat\(branch\)\}\s+title="Continue the conversation in which Claude built this branch: ask about the work, without changing anything"/);
});

test('long task text folds to about four lines with "Show all"; the summary stays in full', () => {
  assert.equal(TASK_TEXT_LINES, 4);
  const taskText = source.slice(source.indexOf('\nfunction TaskText('), source.indexOf('\nfunction EarlierAttempts('));
  assert.match(taskText, /\{all \? 'Show less' : 'Show all'\}/);
  assert.match(taskText, /el\.scrollHeight > el\.clientHeight/, 'only offered when the text is really longer');
  assert.match(taskText, /'--task-lines': TASK_TEXT_LINES/);
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.task-text\.folded \{ max-height: calc\(var\(--task-lines, 4\) \* 1\.45em \+ 16px\); overflow: hidden; \}/);
  assert.doesNotMatch(panelParts().task, /summary[^\n]*TaskText|TaskText[^\n]*job\.summary/);
});

test('the remote, commit and fork PR panels are not reordered with it', () => {
  for (const name of ['RemotePanel', 'CommitPanel', 'ForkPrPanel']) {
    const fn = source.slice(source.indexOf(`function ${name}(`));
    assert.doesNotMatch(fn.slice(0, fn.indexOf('\n}\n')), /branchPanelOrder|newBranchButton/, name);
  }
});

test("Claude's steps sit right under its progress while it works, and back in the details once it is done", () => {
  assert.equal(claudeStepsPart({ status: 'running' }), 'now');
  for (const status of ['done', 'failed', 'stopped', 'interrupted', 'question', 'skipped']) assert.equal(claudeStepsPart({ status }), 'details', status);
  assert.equal(claudeStepsPart(null), 'details');
  assert.equal(claudeStepsPart(undefined), 'details');
  const p = panelParts();
  // Under PlanProgress, the activity line and Stop, before the "unfinished" note.
  assert.match(p.now, /<PlanProgress [\s\S]*className="activity panel-activity"[\s\S]*<StopTask [\s\S]*\{stepsIn === 'now' && steps\}[\s\S]*unfinished-note/);
  assert.match(p.details, /\{stepsIn === 'details' && steps\}/);
  assert.match(sidePanel, /const stepsIn = claudeStepsPart\(job\);/);
  // Never twice: the section is built once, and each place shows it only for its own answer.
  assert.equal(sidePanel.split('<ConsoleSection ').length - 1, 1);
  assert.equal(sidePanel.split('&& steps}').length - 1, 2);
  // Its folding is kept as it was, remembered across both places.
  const section = source.slice(source.indexOf('function ConsoleSection('), source.indexOf('export function SidePanel('));
  assert.match(section, /localStorage\.getItem\(CONSOLE_OPEN_KEY\) !== '0'/);
  assert.match(section, /localStorage\.setItem\(CONSOLE_OPEN_KEY/);
});

test('while Claude works on the branch, Review and "New branch from here" are greyed out with a plain reason', () => {
  const p = panelParts();
  assert.match(p.check, /<ReviewButton branch=\{branch\} details=\{details\} running=\{running\} /);
  const review = source.slice(source.indexOf('function ReviewButton('), source.indexOf('function RemotePanel('));
  // The "already in the main line" reason still comes first when it applies.
  assert.match(review, /const why = \(details\?\.branch === branch \? details\.unreviewable : null\) \|\| \(running \? REVIEW_WAIT : null\);/);
  assert.match(review, /disabled=\{!!why\}/);
  assert.match(review, /review-unavailable">\{why\}/);
  assert.match(source, /const REVIEW_WAIT = 'Available once Claude finishes: the work is still changing\.';/);
  assert.match(source, /const NEW_BRANCH_WAIT = 'Wait for Claude to finish: a new branch now would start from half-done work\.';/);
  const button = sidePanel.slice(sidePanel.indexOf('const newBranchButton ='), sidePanel.indexOf('const parts = {'));
  assert.match(button, /disabled=\{running\}/);
  assert.match(button, /title=\{running \? NEW_BRANCH_WAIT : /);
  assert.match(button, /\{running && <p className="muted small new-branch-unavailable">\{NEW_BRANCH_WAIT\}<\/p>\}/);
  // The remote branch's panel has no run of its own: its Review button is not tied to one.
  assert.match(source, /<ReviewButton branch=\{remote\.name\} details=\{details\} onReviewBranch/);
});

test('kept results cannot be moved or deleted while Claude works on the branch', () => {
  assert.match(panelParts().details, /<KeptOutputs [^>]*running=\{running\}/);
  const kept = fs.readFileSync(new URL('../web/src/KeptOutputs.jsx', import.meta.url), 'utf8');
  assert.match(kept, /export function KeptOutputs\(\{ branch, marker, remote, running = false \}\)/);
  for (const label of ["Move them into the project's folder", '>Delete</button>', 'Delete them…']) {
    const at = kept.indexOf(label);
    const tag = kept.slice(kept.lastIndexOf('<button', at), at);
    assert.match(tag, /disabled=\{busy \|\| running\}/, label);
    assert.match(tag, /title=\{running \? waitTitle : /, label);
  }
  assert.match(kept, /\{running && <p className="muted small kept-wait">You can move or delete these once Claude finishes\.<\/p>\}/);
  // "Keep them" just closes the question, so it stays usable.
  assert.match(kept, /<button disabled=\{busy\} onClick=\{\(\) => setSure\(false\)\}>Keep them<\/button>/);
});

test('the branch panel activity line keeps two lines of room, clamped, without touching the shared .activity rule', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const jsx = readFileSync(new URL('../web/src/SidePanel.jsx', import.meta.url), 'utf8');
  assert.match(jsx, /panel-activity" title=\{job\.activity/);
  assert.match(css, /\.panel-activity-text \{[^}]*-webkit-line-clamp: 2[^}]*min-height: calc\(2 \* 1\.4em\)/);
  assert.match(css, /\.panel-activity \{[^}]*min-height: calc\(2 \* 1\.4em\)/);
  assert.match(css, /^\.activity \{ color: var\(--muted\); font-size: 13px !important; display: flex; gap: 8px; align-items: flex-start; word-break: break-word; \}$/m);
});
