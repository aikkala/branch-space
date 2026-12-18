// Run with: npm test — the order of the parts of a branch's panel (web/src/branchPanelOrder.js, SidePanel.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { afterWorkLine, anchoredScroll, branchPanelOrder, claudeStepsPart, isWorking, TASK_TEXT_LINES } from '../web/src/branchPanelOrder.js';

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
    ['header', 'remoteCopy', 'now', 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'details', 'remove', 'time']);
});

test('the main line and branches without a task keep "New branch from here" first, then the main line\'s pieces', () => {
  assert.deepEqual(branchPanelOrder({ task: false }),
    ['header', 'remoteCopy', 'newBranch', 'mainLine', 'check', 'sendIn', 'buildMore', 'details', 'remove']);
  assert.deepEqual(branchPanelOrder(), branchPanelOrder({ task: false }));
});

test('a branch with an open PR has its PR high up: under what needs you now, or under "New branch from here"', () => {
  assert.deepEqual(branchPanelOrder({ task: true, openPr: true }),
    ['header', 'remoteCopy', 'now', 'pr', 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'details', 'remove', 'time']);
  assert.deepEqual(branchPanelOrder({ task: false, openPr: true }),
    ['header', 'remoteCopy', 'newBranch', 'pr', 'mainLine', 'check', 'sendIn', 'buildMore', 'details', 'remove']);
  const p = panelParts();
  assert.match(p.pr, /openPr && proposal/);
  // Shown once: in `sendIn` only when it hasn't moved up.
  assert.match(p.sendIn, /\{onGitHub && !openPr && proposal\}/);
  assert.match(p.sendIn, /\{!onGitHub && !openPr && proposal\}/);
  assert.match(sidePanel, /const openPr = !isDefault && pr\?\.state === 'open' && !!proposal;/);
});

test('every part the order names is built, and the panel renders them in that order', () => {
  const parts = panelParts();
  for (const task of [true, false]) {
    for (const openPr of [true, false]) {
      for (const working of [true, false]) for (const name of branchPanelOrder({ task, openPr, working })) assert.ok(parts[name], name);
    }
  }
  assert.match(sidePanel, /branchPanelOrder\(\{ task: !!job, openPr, working \}\)\.map\(\(part\) => <Fragment key=\{part\}>\{parts\[part\]\}<\/Fragment>\)/);
});

test('each part holds what the task asks for', () => {
  const p = panelParts();
  assert.match(p.header, /<PanelHead title=\{branch\}/);
  assert.match(p.remoteCopy, /<NewerOnRemote /);
  assert.match(p.remoteCopy, /<BringInRemote /);
  assert.doesNotMatch(p.header, /<NewerOnRemote |<BringInRemote /);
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
  assert.match(p.check, /\{job && !running && chatButton\}/);
  assert.match(sidePanel, /const chatButton = \([\s\S]*Continue the chat about this work' : 'Chat with Claude about this work'/);
  assert.match(p.mainLine, /<SharedCopy /);
  assert.match(p.mainLine, /<MainLineReleases /);
  assert.match(p.mainLine, /<FixBranchSection /);
  assert.match(p.sendIn, /\{onGitHub && !openPr && proposal\}[\s\S]*Into \{state\.defaultBranch\}[\s\S]*Resolve with Claude[\s\S]*\{!onGitHub && !openPr && proposal\}/);
  // The PR's dashed line is a matter of the picture: at the end of the details, away from what can be done with the branch.
  assert.doesNotMatch(p.sendIn, /<PrLineChoice /);
  assert.match(p.details, /Recent changes[\s\S]*<PrLineChoice link=\{prLink\} prLine=\{prLine\} \/>\s*<\/>/);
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
  // Built once: under checking the work once Claude has finished, in its own part while it works.
  assert.match(sidePanel, /const chatButton = \(\s*<button\s+className="wide"\s+onClick=\{\(\) => onChat\(branch\)\}/);
  assert.match(sidePanel, /: 'Continue the conversation in which Claude built this branch: ask about the work, without changing anything'/);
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
  assert.doesNotMatch(review, /review-unavailable">\{why\}/);
  assert.match(source, /const REVIEW_WAIT = 'Available once Claude finishes: the work is still changing\.';/);
  assert.match(source, /const NEW_BRANCH_WAIT = 'Wait for Claude to finish: a new branch now would start from half-done work\.';/);
  const button = sidePanel.slice(sidePanel.indexOf('const newBranchButton ='), sidePanel.indexOf('const parts = {'));
  assert.match(button, /disabled=\{running\}/);
  assert.match(button, /title=\{running \? NEW_BRANCH_WAIT : /);
  // The reason sits beside the greyed-out button, in the same box (WaitGroup.jsx), not in small print below it.
  assert.match(button, /<WaitGroup reason=\{running \? NEW_BRANCH_WAIT : null\}/);
  assert.match(review, /<WaitGroup reason=\{why\}/);
  // The remote branch's panel has no run of its own: its Review button is not tied to one.
  assert.match(source, /<ReviewButton branch=\{remote\.name\} details=\{details\} onReviewBranch/);
});

test('kept results cannot be moved or deleted while Claude works on the branch', () => {
  assert.match(panelParts().details, /<KeptOutputs [^>]*running=\{running\}/);
  const kept = fs.readFileSync(new URL('../web/src/KeptOutputs.jsx', import.meta.url), 'utf8');
  assert.match(kept, /export function KeptOutputs\(\{ branch, marker, remote, running = false \}\)/);
  const group = kept.slice(kept.indexOf('<WaitGroup reason={running ? WAIT_REASON : null}'), kept.indexOf('</WaitGroup>'));
  assert.ok(group.length > 0, 'the buttons sit in a WaitGroup with the reason');
  for (const label of ["Move them into the project's folder", '>Delete</button>', 'Delete them…']) {
    const at = kept.indexOf(label);
    const tag = kept.slice(kept.lastIndexOf('<button', at), at);
    assert.match(tag, /disabled=\{busy \|\| running\}/, label);
    assert.match(tag, /title=\{running \? waitTitle : /, label);
    assert.ok(group.includes(label), `${label} is beside its reason`);
  }
  assert.match(kept, /const WAIT_REASON = 'Moving and deleting open up once Claude finishes: [^']*';/);
  // No small print far below the buttons any more.
  assert.doesNotMatch(kept, /kept-wait">You can move or delete/);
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

test('the panel\'s top (name and status) stays in view while it scrolls, compact on phones', () => {
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel-head \{\s*position: sticky; top: 0;/);
  assert.match(css, /\.win\.phone \.panel-head \{ flex-wrap: nowrap;/);
  assert.match(css, /\.win\.phone \.panel-head \.branch-name \{[^}]*text-overflow: ellipsis/);
  // Every panel: the branch's, the GitHub copy's, a commit's and a PR from someone else's copy.
  assert.equal(source.split('<PanelHead ').length - 1, 4);
  assert.match(panelParts().header, /status === 'running' && <span className="spinner chip-spinner"/);
});

test('"Into main" says what its button does: merge here, or (in a project that takes PRs) merge here instead of a PR', () => {
  const p = panelParts().sendIn;
  assert.match(p, /vs\.status === 'clean' && !viaPr && onMerge[\s\S]*Merge into \{state\.defaultBranch\}…/);
  assert.match(p, /vs\.status === 'clean' && viaPr[\s\S]*Merge here instead, without a PR…/);
  // The drag hint is a quiet aside, only with a mouse.
  assert.match(p, /<span className="mouse-only"> You can also drag its end-dot onto/);
  assert.doesNotMatch(p, /To merge it here anyway, drag/);
  assert.doesNotMatch(p, /touch-only/);
});

test('the ways of building more each say in a few words what they do', () => {
  assert.match(source, /const NEW_BRANCH_NOTE = 'A separate branch that starts with everything on this one; this branch stays as it is\.';/);
  assert.match(source, /const MORE_WORK_NOTE = 'Claude carries on on this same branch, on top of the work already here\.';/);
  assert.match(source, /const CODE_SPACE_NOTE = "Opens a map of this branch's code: [^"]*";/);
  const p = panelParts().buildMore;
  assert.match(p, /Add more work to this branch[\s\S]*\{MORE_WORK_NOTE\}/);
  assert.match(p, /View in Code Space[\s\S]*\{CODE_SPACE_NOTE\}/);
});

test('"Remove branch…" stays usable while Claude works; its window says Claude stops and the work in progress is lost', () => {
  const p = panelParts().remove;
  assert.doesNotMatch(p, /disabled=\{running\}/);
  assert.match(p, /Stops Claude and removes this branch/);
  const dialog = fs.readFileSync(new URL('../web/src/RemoveBranch.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /claudeWorking && \([\s\S]*Claude is still building \{branch\}\.[\s\S]*Removing it stops Claude now, and the work it has in progress is lost\./);
  assert.match(dialog, /removeBranchLabel\(\{ tabs: tabsGoing, files: on\.n, stopClaude: claudeWorking \}\)/);
  const app = fs.readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /claudeWorking=\{state\.jobs\?\.\[removing\]\?\.status === 'running'\}/);
  assert.match(app, /\.\.\.\(stopClaude \? \{ stopClaude: true \} : \{\}\)/);
});

test('the chip under the name is about the branch compared with the main line, not its PR', () => {
  // (SidePanel.jsx is JSX, which the tests can't load: its words are checked in the source.)
  assert.match(source, /if \(status === 'clean'\) return `Merges cleanly into \$\{into\}`;/);
  assert.match(source, /if \(status === 'conflict'\) return `Clashes with \$\{into\}`;/);
});

test('while Claude works, the panel has its working layout: only what can be followed or done now', () => {
  for (const openPr of [true, false]) {
    const order = branchPanelOrder({ task: true, openPr, working: true });
    assert.deepEqual(order, ['header', 'now', ...(openPr ? ['pr'] : []), 'task', 'chat', 'afterWork', 'remove']);
    // Everything that only makes sense once Claude is done is gone, Code Space and "New branch from here" included.
    for (const gone of ['check', 'sendIn', 'buildMore', 'details', 'mainLine', 'newBranch', 'remoteCopy', 'time']) assert.ok(!order.includes(gone), gone);
  }
  // Without a task there is no run, so no working layout; and the full layout never has the working-only parts.
  assert.deepEqual(branchPanelOrder({ task: false, working: true }), branchPanelOrder({ task: false }));
  for (const task of [true, false]) {
    for (const openPr of [true, false]) {
      const order = branchPanelOrder({ task, openPr });
      assert.ok(!order.includes('chat') && !order.includes('afterWork'));
    }
  }
});

test('only a running job is "working": waiting for an answer, stopped, failed and finished keep the full panel', () => {
  assert.equal(isWorking({ status: 'running' }), true);
  for (const status of ['question', 'done', 'failed', 'stopped', 'interrupted', 'skipped', 'limit']) assert.equal(isWorking({ status }), false, status);
  assert.equal(isWorking(null), false);
  assert.equal(isWorking(undefined), false);
  assert.match(sidePanel, /const working = isWorking\(job\);/);
  assert.match(sidePanel, /const running = working;/);
});

test('the working layout names what comes once Claude finishes, in one quiet line', () => {
  assert.equal(afterWorkLine(), 'Once Claude finishes: Try it, Review, merge or PR, new branch from here, Code Space.');
  assert.equal(afterWorkLine({ codeSpace: false }), 'Once Claude finishes: Try it, Review, merge or PR, new branch from here.');
  assert.equal(afterWorkLine({ isDefault: true }), 'Once Claude finishes: Try it, new branch from here, Code Space.');
  const p = panelParts();
  assert.match(p.afterWork, /<p className="muted small after-work"/);
  assert.match(p.afterWork, /afterWorkLine\(\{ isDefault, codeSpace: !!onCodeSpace \}\)/);
});

test('the chat about the work stays usable while Claude works: a separate read-only Claude answers', () => {
  const p = panelParts();
  assert.match(p.chat, /^\s*chat: job && <div className="side-group side-check">\{chatButton\}<\/div>,/);
  assert.match(sidePanel, /title=\{running\s*\? 'Ask about the work in progress: a separate Claude answers without changing anything, and the build carries on undisturbed'/);
});

test("an open PR shown while Claude works offers no actions that would clash with the run", () => {
  const pr = source.slice(source.indexOf('\nfunction PullRequest('), source.indexOf('\nfunction MadeForSection('));
  assert.match(pr, /\{!busy && \(\s*<button className="wide" onClick=\{run\(onCatchUp\)\}/);
  assert.match(pr, /\{canCreate && !busy && <button className="wide" onClick=\{onCreate\}>⇪ Make a new PR/);
  assert.match(pr, /\{newer && !busy && !\(pr\.fromFork \|\| !pr\.remote\) && \(/);
  // Looking at it stays: checking with GitHub and opening its review don't touch the branch.
  assert.match(pr, /<button onClick=\{run\(onCheck\)\} disabled=\{working\}/);
  assert.match(pr, /<button onClick=\{onReview\}/);
});

test('when Claude finishes, the panel keeps the header and what is happening now where the person is', () => {
  // At the top: stays at the top.
  assert.equal(anchoredScroll({ scrollTop: 0, nowBefore: 60, nowAt: 90, headHeight: 50 }), 0);
  // "Now" in view: keeps its place in the view.
  assert.equal(anchoredScroll({ scrollTop: 40, nowBefore: 70, nowAt: 110, headHeight: 50 }), 40);
  // Scrolled far down Claude's steps (which move down to the details): "now" comes back right under the header.
  assert.equal(anchoredScroll({ scrollTop: 900, nowBefore: -800, nowAt: 100, headHeight: 50 }), 50);
  // Never above the top.
  assert.equal(anchoredScroll({ scrollTop: 10, nowBefore: 200, nowAt: 60, headHeight: 50 }), 0);
  const hook = source.slice(source.indexOf('function usePanelAnchor('), source.indexOf('export function SidePanel('));
  assert.match(hook, /a\.branch === branch && a\.working !== working/);
  assert.match(hook, /scroller\.scrollTop = anchoredScroll\(/);
  assert.match(sidePanel, /usePanelAnchor\(nowRef, branch, working\);/);
  assert.match(panelParts().now, /<div className="side-group side-now" ref=\{nowRef\}>/);
});
