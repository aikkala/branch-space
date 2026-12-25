// Run with: npm test — the order of the parts of a branch's panel (web/src/branchPanelOrder.js, SidePanel.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { alreadyInMain, anchoredScroll, branchPanelOrder, claudeLogPart, COMMITS_SHOWN, foldCommits, isWorking, TASK_TEXT_LINES } from '../web/src/branchPanelOrder.js';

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

test('a branch Claude worked on reads top to bottom: needs you, the task (with its time), checking the work, the actions, then what is only to look at', () => {
  assert.deepEqual(branchPanelOrder({ task: true }),
    ['header', 'remoteCopy', 'now', 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'remove', 'details', 'picture']);
});

test('branches without a task start with the main line\'s pieces and checking the work; no "New branch" part of their own', () => {
  assert.deepEqual(branchPanelOrder({ task: false }),
    ['header', 'remoteCopy', 'mainLine', 'check', 'sendIn', 'buildMore', 'remove', 'details', 'picture']);
  assert.deepEqual(branchPanelOrder(), branchPanelOrder({ task: false }));
  for (const task of [true, false]) for (const openPr of [true, false]) assert.ok(!branchPanelOrder({ task, openPr }).includes('newBranch'));
});

test('a branch with an open PR has its PR high up: under what needs you now, or right under the header', () => {
  assert.deepEqual(branchPanelOrder({ task: true, openPr: true }),
    ['header', 'remoteCopy', 'now', 'pr', 'task', 'check', 'mainLine', 'sendIn', 'buildMore', 'remove', 'details', 'picture']);
  assert.deepEqual(branchPanelOrder({ task: false, openPr: true }),
    ['header', 'remoteCopy', 'pr', 'mainLine', 'check', 'sendIn', 'buildMore', 'remove', 'details', 'picture']);
  const p = panelParts();
  assert.match(p.pr, /^\s*pr: prCard,/);
  assert.match(sidePanel, /const openPr = !isDefault && pr\?\.state === 'open';/);
  assert.match(sidePanel, /const prCard = openPr && \(\s*<PullRequest/);
  // The open PR's card holds merging here, so the "Into main" card lower down doesn't offer it again.
  assert.match(sidePanel, /<PullRequest[\s\S]*mergeHere=\{mergeHere\}[\s\S]*askAgain=\{askAgain\}/);
  assert.match(p.sendIn, /mergeHere=\{openPr \? null : mergeHere\} askAgain=\{openPr \? null : askAgain\}/);
});

test('every part the order names is built, and the panel renders them in that order', () => {
  const parts = panelParts();
  for (const task of [true, false]) {
    for (const openPr of [true, false]) {
      for (const working of [true, false]) {
        for (const inMain of [true, false]) {
          for (const main of [true, false]) for (const name of branchPanelOrder({ task, openPr, working, inMain, main })) assert.ok(parts[name], name);
        }
      }
    }
  }
  assert.match(sidePanel, /branchPanelOrder\(\{ task: !!job, openPr, working, inMain, main: isDefault \}\)\.map\(\(part\) => <Fragment key=\{part\}>\{parts\[part\]\}<\/Fragment>\)/);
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
  assert.match(p.now, /\{running && <h3>\{taskHeading\}<\/h3>\}\s*\{running && <TaskLine key=\{`task-line-\$\{job\.id\}`\} text=\{taskText\} \/>\}\s*\{running && <PlanProgress /);
  assert.match(p.now, /unfinished-note/);
  for (const piece of ['{taskIssues}', '<TaskText ', 'packages-note', 'className="summary md-box"', '<SinceThen ', '<ContinueStopped ',
    '<HeldByAutopilot ', '<EarlierQuestions ', '<EarlierAttempts ', '<EarlierTasks ', 'Continues an earlier attempt', '{taskRunDeps}', '{taskMeta}', '<BranchTime ']) {
    assert.ok(p.task.includes(piece), piece);
  }
  assert.match(sidePanel, /const taskMeta = job && \([\s\S]*from \{job\.base\} · \{duration\(job\)\}[\s\S]*at API prices/);
  assert.match(sidePanel, /const taskIssues = job && \(\s*<FixesIssues /);
  assert.match(sidePanel, /const taskRunDeps = job && \([\s\S]*<RunDepsLine deps=\{job\.runDeps\} what="task"/);
  assert.match(p.check, /<TryButton /);
  assert.match(p.check, /<ReviewButton /);
  assert.match(p.check, /\{chatDone\}/);
  assert.match(sidePanel, /const chatDone = job && !running && chatButton;/);
  assert.match(sidePanel, /const chatButton = \([\s\S]*'Continue the chat' : 'Chat about this work'/);
  assert.match(p.mainLine, /<SharedCopy /);
  assert.match(p.mainLine, /<MainLineReleases /);
  assert.match(p.mainLine, /<FixBranchSection /);
  assert.match(p.sendIn, /<IntoMain [\s\S]*copy=\{local && onSendBranch && \(\s*<BranchCopy /);
  const into = source.slice(source.indexOf('\nexport function IntoMain('), source.indexOf('\nfunction MadeForSection('));
  assert.match(into, /<h3>Into \{def\}<\/h3>/);
  assert.match(into, /Resolve with Claude/);
  assert.match(into, /⇪ Create a PR…/);
  // The PR's dashed line is a matter of the picture: its own small card near the end, away from what can be done with
  // the branch and from the list of changes.
  for (const part of ['sendIn', 'details', 'changes', 'check', 'pr']) assert.doesNotMatch(p[part], /<PrLineChoice /, part);
  assert.match(p.picture, /picture: prLink && prLine && \(\s*<section className="side-card side-picture">\s*<h3>In the picture<\/h3>\s*<PrLineChoice link=\{prLink\} prLine=\{prLine\} inCard \/>/);
  assert.match(p.buildMore, /\{newBranchButton\(isDefault\)\}/);
  assert.match(p.buildMore, /New task on this branch/);
  assert.doesNotMatch(source, /Add more work/);
  assert.match(p.buildMore, /<SuggestBranch /);
  // Code Space only views code: it is in "Check the work" (on the main line, with its recent commits), not "Build more".
  assert.doesNotMatch(p.buildMore, /View in Code Space|codeSpaceRow/);
  assert.match(sidePanel, /const codeSpaceButton = onCodeSpace && \(\s*<button className="codespace-button"[\s\S]*title=\{CODE_SPACE_TITLE\}>\s*✦ View in Code Space/);
  assert.match(sidePanel, /const codeSpaceRow = codeSpaceButton && <div className="card-row">\{codeSpaceButton\}<\/div>;/);
  assert.equal(sidePanel.split('View in Code Space').length - 1, 1, 'built once');
  for (const piece of ["{logIn === 'details' && log}", '<BranchPackages ', '<KeptOutputs ', '<MadeForSection ', '<h3>Uses</h3>', '<BranchRunDeps ']) {
    assert.ok(p.details.includes(piece), piece);
  }
  assert.match(p.remove, /Remove branch…/);
  assert.equal(p.time, undefined, 'no separate "Where the time went" part');
  assert.match(p.task, /<BranchTime key=\{job\.id\} job=\{job\} \/>/);
});

test('"New branch from here" is in "Build more" on every kind of branch, the main button only on the main line', () => {
  const p = panelParts();
  assert.equal(p.newBranch, undefined);
  assert.equal(sidePanel.split('newBranchButton(').length - 1, 1, 'used once: in "Build more"');
  assert.match(p.buildMore, /<div className="card-row two-up" data-tour-wrap-ok>[\s\S]*\{newBranchButton\(isDefault\)\}/);
  assert.match(sidePanel, /className=\{primary \? 'primary wide' : 'wide'\}/);
});

test('the chat button and the review button show once in the branch panel', () => {
  assert.equal(sidePanel.split("'Chat about this work'").length - 1, 1);
  assert.equal(sidePanel.split('<ReviewButton ').length - 1, 1);
  assert.equal(sidePanel.split('<TryButton ').length - 1, 1);
  // Built once: in "Check the work" once Claude has finished, beside Stop in the "Claude is working" card while it works.
  assert.match(sidePanel, /const chatButton = \(\s*<button\s+onClick=\{\(\) => onChat\(branch\)\}/);
  assert.equal(sidePanel.split('{chatButton}').length - 1, 1);
  assert.equal(sidePanel.split('&& chatButton;').length - 1, 1);
  assert.match(sidePanel, /: 'Continue the conversation about this branch: ask Claude about the work\. Nothing on the branch changes/);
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

test("Claude's log sits under the activity line that opens it while Claude works, and under its summary, folded, once it is done", () => {
  assert.equal(claudeLogPart({ status: 'running' }), 'now');
  for (const status of ['done', 'failed', 'stopped', 'interrupted', 'question', 'skipped', 'limit']) assert.equal(claudeLogPart({ status }), 'task', status);
  assert.equal(claudeLogPart(null), 'details');
  assert.equal(claudeLogPart(undefined), 'details');
  const p = panelParts();
  // While working: the task, its plan's progress, the activity line with the log, the task's details, then Chat and Stop
  // as the card's last row, before the "unfinished" note.
  assert.match(p.now, /<h3>\{taskHeading\}<\/h3>[\s\S]*<TaskLine [\s\S]*<PlanProgress [\s\S]*\{logIn === 'now' && \(log \|\| activityLine\(job\.activity\)\)\}[\s\S]*\{running && taskMeta\}[\s\S]*\{chatButton\}\s*<StopTask [^\n]*\n\s*<\/div>\s*\)\}\s*\{\/\*[^\n]*\*\/\}\s*\{unfinishedWork\(job\)[^\n]*unfinished-note/);
  // Once done: right under Claude's summary (and the packages it added), before the chat since then.
  assert.match(p.task, /className="summary md-box"[\s\S]*packages-note[\s\S]*\{logIn === 'task' && log\}[\s\S]*<SinceThen /);
  assert.match(p.details, /\{logIn === 'details' && log\}/);
  assert.match(sidePanel, /const logIn = claudeLogPart\(job\);/);
  // A fresh section for each place and job; while working it gets the activity line, which becomes its toggle.
  assert.match(sidePanel, /<ConsoleSection key=\{`log-\$\{logIn\}-[^`]*`\} [^>]*folded=\{logIn === 'task'\} activity=\{logIn === 'now' \? \(job\.activity \?\? ''\) : null\}/);
  // Folded by default, also while working; opening it while working is remembered for later visits.
  assert.match(source, /useState\(\(\) => !folded && localStorage\.getItem\(CONSOLE_OPEN_KEY\) === '1'\)/);
  // Never twice: the section is built once, and each place shows it only for its own answer.
  assert.equal(sidePanel.split('<ConsoleSection ').length - 1, 1);
  assert.equal(sidePanel.split('&& log}').length - 1, 2);
  assert.equal(sidePanel.split("logIn === 'now' && (log").length - 1, 1);
  const section = source.slice(source.indexOf('function ConsoleSection('), source.indexOf('export function SidePanel('));
  assert.match(section, /if \(!folded\) localStorage\.setItem\(CONSOLE_OPEN_KEY, o \? '0' : '1'\)/);
});

test("while Claude works, its activity line is a real button that opens Claude's log right under it, with no heading of its own", () => {
  const section = source.slice(source.indexOf('function ConsoleSection('), source.indexOf('export function SidePanel('));
  assert.match(section, /<button type="button" className="activity panel-activity panel-activity-toggle" aria-expanded=\{open\} onClick=\{toggle\}/);
  assert.match(section, /\{arrow\}<span className="spinner" \/><span className="panel-activity-text">\{activity\}<\/span>\s*<\/button>/);
  // The heading "Claude's log" only once Claude is done; while it works the activity line is the toggle.
  assert.match(section, /\{!working && job\?\.log && \(\s*<h3>/);
  // The log, then the "running now" line, below the log area.
  assert.match(section, /\{open && job\?\.log && <BuildSteps [^\n]*\n\s*\{running > 0 && \(/);
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /button\.panel-activity-toggle \{[^}]*width: 100%[^}]*background: none; border: 0;[^}]*text-align: left/);
  // The log right under its toggle, without the panel's usual 20px between sections.
  assert.match(css, /\.panel \.side-card \.side-consoles \.build-steps \{ margin-top: 4px; \}/);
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
  for (const label of ['Move all to project folder\n', '>Delete</button>', 'Delete…\n']) {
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
  assert.match(jsx, /panel-activity" title=\{text \|\| undefined\}/);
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

test('"Into main" is one card: "⇪ Create a PR…" and "Merge into main locally…" side by side, the PR first where the project takes PRs', () => {
  const into = source.slice(source.indexOf('\nexport function IntoMain('), source.indexOf('\nfunction MadeForSection('));
  const merge = source.slice(source.indexOf('\nfunction MergeHereButton('), source.indexOf('\nfunction AskAgain('));
  assert.doesNotMatch(source, /Merge here instead/);
  assert.match(merge, />\s*Merge into \{into\} locally…\s*</);
  // The drag hint is in the merge button's hover text now.
  assert.match(merge, /You can also drag its end-dot onto \$\{into\} in the picture\./);
  assert.match(sidePanel, /<MergeHereButton branch=\{branch\} into=\{state\.defaultBranch\} viaPr=\{viaPr\} primary=\{!viaPr\} onMerge=\{onMerge\} \/>/);
  // The PR is the main button where changes go in on GitHub, but not for a branch Claude didn't finish.
  assert.match(into, /<button className=\{viaPr && !unfinished \? 'primary' : ''\} onClick=\{onCreatePr\}/);
  // One row with both, then the clash fix, the "ask me again" link and the copy on GitHub in the same card.
  assert.match(into, /<div className="card-row" data-tour-stack>\s*\{create\}\s*\{mergeHere\}\s*\{resolve\}\s*<\/div>/);
  assert.match(into, /\{askAgain\}\s*\{copy\}\s*<\/section>/);
  // The real information stays, as one-line state notes.
  assert.match(into, /This project takes changes in through PRs on GitHub\./);
  assert.match(into, /<b>Unfinished\.<\/b> \{unfinishedText \?\? "Claude didn't finish this branch\."\} A PR or a merge takes it into <b>\{def\}<\/b> as it is\./);
  assert.match(into, /Everything here is already in/);
  assert.match(into, /as one squash commit/);
  // No separate "Propose this change" section any more.
  assert.doesNotMatch(source, /Propose this change/);
  const review = fs.readFileSync(new URL('../web/src/ReviewView.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(review, /Merge here instead/);
  assert.match(review, /Merge into \{into\} locally…/);
});

test('with an open PR, merging here is a second button inside the PR\'s card', () => {
  const pr = source.slice(source.indexOf('\nfunction PullRequest('), source.indexOf('\nfunction MergeHereButton('));
  assert.match(pr, /<section className="side-card pr">/);
  assert.match(pr, /Review the PR\s*<\/button>\s*\{!busy && mergeHere\}\s*<\/div>\s*\{!busy && askAgain\}/);
  assert.match(sidePanel, /const mergeHere = !running && vs\?\.status === 'clean' && onMerge/);
});

test('no explanatory notes under buttons: what a button does is in its hover text', () => {
  for (const file of ['SidePanel.jsx', 'KeptOutputs.jsx']) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8'), /button-note/, file);
  }
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /button-note|after-work/);
  assert.doesNotMatch(source, /MORE_WORK_NOTE|CODE_SPACE_NOTE|NEW_BRANCH_NOTE/);
  assert.match(source, /const NEW_BRANCH_TITLE = 'Give Claude something new to build on a separate branch that starts with everything on this one; this branch stays as it is\.';/);
  assert.match(source, /const MORE_WORK_TITLE = 'Give Claude a new task on this same branch: [^']*';/);
  const p = panelParts().buildMore;
  // "＋ New branch from here" and "New task on this branch" always side by side (labels may take two lines).
  assert.match(p, /<div className="card-row two-up" data-tour-wrap-ok>\s*\{\/\*[^*]*\*\/\}\s*\{newBranchButton\(isDefault\)\}\s*\{canKeepWorking/);
  assert.match(css, /\.panel \.card-row\.two-up \{ flex-wrap: nowrap; \}/);
  // On a branch Claude didn't finish, its hover text says it starts new work, not the stopped task.
  assert.match(p, /<button onClick=\{\(\) => onKeepWorking\(branch\)\} title=\{canContinue\(job\) \? MORE_WORK_UNFINISHED_TITLE : MORE_WORK_TITLE\}>\s*New task on this branch/);
  assert.match(source, /const MORE_WORK_UNFINISHED_TITLE = `\$\{MORE_WORK_TITLE\} This starts new work; to let Claude finish the task it stopped, use the Continue button/);
  assert.match(sidePanel, /title=\{CODE_SPACE_TITLE\}>\s*✦ View in Code Space/);
});

test('each section is a card on a faint background set for every theme, whose buttons share a row and wrap on a phone', () => {
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel \.side-card \{[^}]*background: var\(--c-card-bg\);/);
  for (const theme of ['space', 'jungle', 'circuit', 'sewer', 'circuit-light', 'space-light', 'jungle-light', 'sewer-light']) {
    const at = css.indexOf(theme === 'space' ? ':root, [data-theme="space"] {' : `[data-theme="${theme}"] {`);
    assert.ok(at >= 0, theme);
    assert.match(css.slice(at, css.indexOf('}', at)), /--c-card-bg: /, theme);
  }
  assert.match(css, /\.panel \.card-row \{ display: flex; flex-wrap: wrap;/);
  // Each button is as wide as its label (so the row wraps rather than cut a label short), and grows to fill its row.
  assert.match(css, /\.panel \.card-row > button \{ flex: 1 1 max-content;[^}]*max-width: 100%;[^}]*white-space: nowrap;/);
  const p = panelParts();
  for (const part of ['now', 'task', 'check', 'buildMore', 'picture', 'changes']) assert.match(p[part], /side-card/, part);
  assert.match(p.check, /<ChangesList /);
  assert.match(p.changes, /<ChangesList /);
  const kept = fs.readFileSync(new URL('../web/src/KeptOutputs.jsx', import.meta.url), 'utf8');
  assert.match(kept, /<section className="side-card kept-outputs">/);
});

test('"Remove branch…" stays usable while Claude works; its window says Claude stops and the work in progress is lost', () => {
  const p = panelParts().remove;
  assert.doesNotMatch(p, /disabled=\{running\}/);
  assert.match(p, /Stops Claude first, then removes this branch/);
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
    assert.deepEqual(order, ['header', 'now', ...(openPr ? ['pr'] : []), 'remove']);
    // Everything that only makes sense once Claude is done is gone, Code Space and "New branch from here" included, and
    // no separate "Task details" card: those are a line in the card Claude works on.
    for (const gone of ['task', 'check', 'changes', 'sendIn', 'buildMore', 'details', 'picture', 'mainLine', 'newBranch', 'remoteCopy', 'time']) assert.ok(!order.includes(gone), gone);
  }
  // Without a task there is no run, so no working layout; and the full layout never has the working-only parts.
  assert.deepEqual(branchPanelOrder({ task: false, working: true }), branchPanelOrder({ task: false }));
  for (const task of [true, false]) {
    for (const openPr of [true, false]) {
      const order = branchPanelOrder({ task, openPr });
      assert.ok(!order.includes('chat') && !order.includes('afterWork'));
      assert.equal(new Set(order).size, order.length);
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

test('the working layout has no "Once Claude finishes" line', () => {
  assert.doesNotMatch(source, /afterWork|Once Claude finishes/);
  const order = fs.readFileSync(new URL('../web/src/branchPanelOrder.js', import.meta.url), 'utf8');
  assert.doesNotMatch(order, /afterWork|Once Claude finishes/);
});

test('the chat about the work stays usable while Claude works: a separate read-only Claude answers', () => {
  const p = panelParts();
  assert.equal(p.chat, undefined);
  // In the "Claude is working" card, Chat and Stop share one row; Chat is the ordinary button, Stop the quieter one.
  assert.match(p.now, /<div className="card-row" data-tour-stack>\s*\{chatButton\}\s*<StopTask /);
  assert.match(source, /<button\s+className="stop-task"/);
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.panel \.working-card \.card-row button\.stop-task \{ background: transparent; color: var\(--muted\); \}/);
  assert.match(sidePanel, /title=\{running\s*\? 'Ask about the work in progress: a separate Claude answers without changing anything, and the build carries on undisturbed'/);
});

test("an open PR shown while Claude works offers no actions that would clash with the run", () => {
  const pr = source.slice(source.indexOf('\nfunction PullRequest('), source.indexOf('\nfunction MadeForSection('));
  assert.match(pr, /\{!busy && \(\s*<button className="wide" onClick=\{run\(onCatchUp\)\}/);
  assert.match(pr, /\{canCreate && !busy && \(\s*<button className="wide" onClick=\{onCreate\}/);
  assert.match(pr, /\{!busy && mergeHere\}/);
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
  // Scrolled far down Claude's log (which moves down under the summary): "now" comes back right under the header.
  assert.equal(anchoredScroll({ scrollTop: 900, nowBefore: -800, nowAt: 100, headHeight: 50 }), 50);
  // Never above the top.
  assert.equal(anchoredScroll({ scrollTop: 10, nowBefore: 200, nowAt: 60, headHeight: 50 }), 0);
  const hook = source.slice(source.indexOf('function usePanelAnchor('), source.indexOf('export function SidePanel('));
  assert.match(hook, /a\.branch === branch && a\.working !== working/);
  assert.match(hook, /scroller\.scrollTop = anchoredScroll\(/);
  assert.match(sidePanel, /usePanelAnchor\(nowRef, branch, working\);/);
  assert.match(panelParts().now, /<div className=\{`side-group side-now\$\{running \? ' side-card working-card' : ''\}`\} ref=\{nowRef\}>/);
});

test('"Claude is working" is said once, by the header\'s chip: not again as the card\'s heading, the log\'s heading or the task\'s status', () => {
  assert.equal(sidePanel.split('Claude is working').length - 1, 0, 'only in STATUS_TEXT, outside SidePanel itself');
  assert.match(source, /running: 'Claude is working',/);
  const section = source.slice(source.indexOf('function ConsoleSection('), source.indexOf('export function SidePanel('));
  assert.doesNotMatch(section, /Claude is working/);
  assert.match(section, /\{arrow\} Claude's log\n/);
  assert.match(section, /const arrow = <span className="console-arrow">\{open \? '▾' : '▸'\}<\/span>;/);
  // The task card shows only once Claude is not running, with its status; no "Task details" heading anywhere.
  const p = panelParts();
  assert.match(p.task, /<h3>\{taskHeading\} <span className=\{`job-status /);
  assert.doesNotMatch(source, /Task details/);
});

test("while Claude works, its task is in the card with its progress, as one line that unfolds, and not again below", () => {
  const p = panelParts();
  assert.match(p.now, /<h3>\{taskHeading\}<\/h3>[\s\S]*<TaskLine [\s\S]*<PlanProgress /);
  assert.match(p.task, /<TaskText key=\{`task-text-\$\{job\.id\}`\} text=\{taskText\} \/>/);
  const line = source.slice(source.indexOf('\nfunction TaskLine('), source.indexOf('\nfunction EarlierAttempts('));
  assert.match(line, /const first = firstLinePlain\(text\);/);
  assert.match(line, /className="task-line-text">\{first\}<\/span>/);
  assert.match(line, /\(cut \|\| more\) && \(/, '"Show all" only when there is more than the line shows');
  assert.match(line, /el\.scrollWidth > el\.clientWidth \+ 1/);
  assert.match(line, />Show all<\/button>/);
  assert.match(line, />Show less<\/button>/);
  const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.task-line-text \{[^}]*white-space: nowrap; text-overflow: ellipsis;/);
});

test("on a finished branch Claude's summary comes right under the task; its own packages are in the details", () => {
  const p = panelParts();
  const at = (piece) => { const i = p.task.indexOf(piece); assert.ok(i > 0, piece); return i; };
  assert.ok(at('<TaskText ') < at('className="summary md-box"'));
  assert.ok(at('className="summary md-box"') < at('packages-note'));
  assert.ok(at('className="summary md-box"') < at('<SinceThen '));
  assert.doesNotMatch(p.task, /<BranchPackages /);
  assert.match(p.details, /\{!isDefault && state\.branchEnvs\?\.\[branch\] && <BranchPackages branch=\{branch\} info=\{state\.branchEnvs\[branch\]\} running=\{running\} \/>\}/);
  assert.equal(sidePanel.split('<BranchPackages ').length - 1, 1);
});

test('what changed: the commits at the top of "Check the work", right after the task, then Try it, "Review this work ▾" (with "Go straight to the diff") and a Code Space / Chat row', () => {
  const order = branchPanelOrder({ task: true });
  assert.equal(order.indexOf('check'), order.indexOf('task') + 1);
  const p = panelParts();
  assert.match(p.check, /<h3>\{isDefault \? 'Try it' : 'Check the work'\}<\/h3>\s*\{!isDefault && details\?\.branch === branch && \(\s*<ChangesList key=\{`changes-\$\{branch\}`\} details=\{details\} fold heading \/>/);
  assert.match(p.check, /<ReviewButton branch=\{branch\}[^>]*\/>/);
  assert.ok(p.check.indexOf('<TryButton') < p.check.indexOf('<ReviewButton') && p.check.indexOf('<ReviewButton') < p.check.indexOf('{codeSpaceButton}') && p.check.indexOf('{codeSpaceButton}') < p.check.indexOf('{chatDone}'));
  const rb = source.slice(source.indexOf('function ReviewButton('), source.indexOf('/**\n * What changed:'));
  assert.match(rb, /<SplitButton wide /);
  assert.match(rb, /disabled=\{!!why\}/);
  assert.match(rb, /label: 'Go straight to the diff'[\s\S]*onReviewBranch\(branch, 'diffs'\)/);
  const card = source.slice(source.indexOf('\nexport function ChangesList('), source.indexOf('\nfunction RemotePanel('));
  assert.match(card, /Changes since \$\{details\.comparedTo\}/);
  assert.doesNotMatch(card, /See the diff|onDiff/);
  // The list of changed files stays out of the panel (it is in the review): only the commits.
  assert.doesNotMatch(card, /className="files"|diffstat/);
  for (const name of ['task', 'check', 'details', 'changes']) assert.doesNotMatch(p[name], /className="files"/, name);
  // Many commits: the first few show, "Show N more commits" unfolds the rest.
  assert.match(card, /const \{ first, rest \} = fold \? foldCommits\(details\.commits\)/);
  assert.match(card, /`Show \$\{rest\.length\} more commits`/);
  // The review opens at that step: its section's id is "rl-diffs".
  const review = fs.readFileSync(new URL('../web/src/ReviewView.jsx', import.meta.url), 'utf8');
  assert.match(review, /<section id="rl-diffs" className="rl-section">/);
  assert.match(review, /export function BranchReviewDialog\(\{ branch, at = null,/);
  assert.match(review, /<ReviewLayers view=\{view\} kind="branch" at=\{at\}/);
  assert.match(review, /document\.getElementById\(`rl-\$\{at\}`\)\?\.scrollIntoView\(\{ block: 'start' \}\)/);
  const app = fs.readFileSync(new URL('../web/src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /onReviewBranch=\{openBranchReview\}/);
  assert.match(app, /at=\{branchReviewAt\}/);
  assert.doesNotMatch(app, /setBranchReview\(codeSpace\.branch\)/, 'Code Space opens the review from the top');
});

test('"Remove branch…" is the last of the actions, away from what is only there to look at', () => {
  for (const task of [true, false]) {
    for (const openPr of [true, false]) {
      const order = branchPanelOrder({ task, openPr });
      assert.equal(order.indexOf('remove'), order.indexOf('buildMore') + 1);
      for (const info of ['details', 'picture']) {
        if (order.includes(info)) assert.ok(order.indexOf(info) > order.indexOf('remove'), info);
      }
    }
  }
});

test("an open PR's state is said once: GitHub's word for it, without \"waiting to be accepted\" or a second \"no clashes\"", () => {
  const pr = source.slice(source.indexOf('\nfunction PullRequest('), source.indexOf('\nfunction MergeHereButton('));
  assert.match(pr, /\{!onGithub && <><br \/><span className=\{`pr-state \$\{pr\.state\}`\}>\{PR_STATE_TEXT\[pr\.state\]\}<\/span><\/>\}/);
  assert.match(pr, /const onGithub = prStatus\(githubPr, pr\.base \?\? defaultBranch, \{ cleanHere \}\);/);
  assert.match(sidePanel, /cleanHere=\{status === 'clean' && !unfinishedTag\}/);
});

test('"Create a PR…" and "Send to GitHub without a PR" each say on hover how they differ', () => {
  const into = source.slice(source.indexOf('\nexport function IntoMain('), source.indexOf('\nfunction MadeForSection('));
  assert.match(into, /opens a PR there asking for it to be merged into \$\{def\}[^`]*To only keep a copy of the branch on GitHub, without asking for anything, use "Send to GitHub without a PR"\./);
  const copy = source.slice(source.indexOf('\nexport function BranchCopy('), source.indexOf('\nfunction whoSeesText('));
  assert.match(copy, /Unlike "Create a PR…", no PR is opened: nobody is asked to review it and it doesn't go into/);
});

test("the branch's \"running now\" line says it counts something else than the ▶ badge on a commit", () => {
  const section = source.slice(source.indexOf('function ConsoleSection('), source.indexOf('export function SidePanel('));
  assert.match(section, /`\$\{running\} commands or jobs are running`\} on this branch now/);
  assert.match(section, /title=\{RUNNING_NOW_TITLE\}/);
  assert.match(source, /The ▶ badge on a commit in the picture counts something else: every run kept in the Console on that commit, finished ones too\./);
});

test('"Check the work" holds what changed, then Try it, "Review this work ▾", then Code Space with Chat; on the main line it stays "Try it"', () => {
  const p = panelParts();
  const at = (piece) => { const i = p.check.indexOf(piece); assert.ok(i > 0, piece); return i; };
  assert.ok(at('<ChangesList ') < at('<TryButton '));
  assert.ok(at('<TryButton ') < at('<ReviewButton '));
  assert.ok(at('{codeSpaceButton}') < at('{chatDone}'));
  // The main line has no changes list in its "Try it" card: its recent commits keep a card of their own, with Code Space.
  assert.match(p.check, /\{!isDefault && details\?\.branch === branch && \(/);
  assert.match(p.changes, /changes: isDefault && \(/);
  assert.match(p.changes, /<ChangesList details=\{details\} \/>\}\s*\{codeSpaceRow\}/);
  for (const task of [true, false]) {
    assert.ok(!branchPanelOrder({ task }).includes('changes'), 'branches: changes are inside check');
    const main = branchPanelOrder({ task, main: true });
    assert.equal(main.indexOf('check'), main.indexOf('changes') + 1, 'main line: its recent changes, then "Try it"');
  }
});

test('the main line puts "Build more" right under the header, so it is in sight on a small phone', () => {
  for (const task of [true, false]) {
    const main = branchPanelOrder({ task, main: true });
    const before = main.slice(0, main.indexOf('buildMore'));
    assert.ok(before.every((part) => ['header', 'remoteCopy', 'now', 'pr'].includes(part)), before.join());
    assert.ok(!branchPanelOrder({ task }).slice(0, 3).includes('buildMore'), 'other branches keep it after the checks');
  }
});

test('long commit lists fold after the first few, never hiding just one', () => {
  const commits = (n) => Array.from({ length: n }, (_, i) => ({ sha: `c${i}` }));
  assert.equal(COMMITS_SHOWN, 5);
  assert.deepEqual(foldCommits(commits(3)), { first: commits(3), rest: [] });
  assert.deepEqual(foldCommits(commits(6)), { first: commits(6), rest: [] }, 'one more is simply shown');
  const many = foldCommits(commits(12));
  assert.equal(many.first.length, 5);
  assert.equal(many.rest.length, 7);
  assert.deepEqual([...many.first, ...many.rest], commits(12));
  assert.deepEqual(foldCommits(undefined), { first: [], rest: [] });
  assert.deepEqual(foldCommits(null), { first: [], rest: [] });
});

test('no "Into main" card once everything on the branch is in the main line, unless it has an open PR', () => {
  assert.equal(alreadyInMain({ vs: { status: 'merged', files: [] } }), true);
  assert.equal(alreadyInMain({ vs: { status: 'merged', files: [], combined: 'abc1234' } }), true, 'squashed into main');
  assert.equal(alreadyInMain({ vs: { status: 'merged' }, openPr: true }), false);
  // Newer commits after a merge: the comparison with main is "clean" (or a clash) again, and the card is back.
  for (const status of ['clean', 'conflict', 'unknown']) assert.equal(alreadyInMain({ vs: { status } }), false, status);
  assert.equal(alreadyInMain({ vs: null }), false);
  assert.equal(alreadyInMain(), false);
  for (const task of [true, false]) {
    assert.ok(!branchPanelOrder({ task, inMain: true }).includes('sendIn'));
    assert.ok(branchPanelOrder({ task, inMain: true, openPr: true }).includes('sendIn'));
    assert.ok(branchPanelOrder({ task, inMain: false }).includes('sendIn'));
  }
  // Compared with the main line itself (vsDefault), not the picture's "merged into some branch" status.
  assert.match(sidePanel, /const inMain = !isDefault && alreadyInMain\(\{ vs, openPr \}\);/);
  assert.match(sidePanel, /const vs = state\.vsDefault\[branch\];/);
  // "Remove branch…" then says on hover that nothing is lost.
  assert.match(panelParts().remove, /: vs\?\.status === 'merged' \? `Everything on this branch is already in \$\{state\.defaultBranch\}, so removing it loses nothing/);
});

test("while Claude works, the task's details are a small muted line under its progress, in the same card", () => {
  const p = panelParts();
  assert.match(p.now, /<PlanProgress [\s\S]*activityLine\(job\.activity\)[\s\S]*\{running && taskMeta\}\s*\{running && taskIssues\}\s*\{running && taskRunDeps\}[\s\S]*\{chatButton\}/);
  assert.match(sidePanel, /<p className="muted small task-facts">/);
  // Built once, shown in one place for each state: the `now` card while running, the task card otherwise.
  assert.equal(sidePanel.split('from {job.base}').length - 1, 1);
  assert.equal(sidePanel.split('<FixesIssues ').length - 1, 1);
  assert.equal(sidePanel.split('<RunDepsLine ').length - 1, 1);
  // The scroll anchor is the `now` part, in both layouts.
  for (const working of [true, false]) assert.ok(branchPanelOrder({ task: true, working }).includes('now'));
});

test('"Where the time went" is folded inside the task card, right under its details line', () => {
  const p = panelParts();
  assert.match(p.task, /\{taskMeta\}\s*\{\/\*[^*]*\*\/\}\s*<BranchTime key=\{job\.id\} job=\{job\} \/>\s*<\/section>/);
  for (const task of [true, false]) for (const working of [true, false]) assert.ok(!branchPanelOrder({ task, working }).includes('time'));
  const time = fs.readFileSync(new URL('../web/src/TimeBreakdown.jsx', import.meta.url), 'utf8');
  assert.match(time, /const \[open, setOpen\] = useState\(false\);/);
});
