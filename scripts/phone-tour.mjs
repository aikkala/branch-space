#!/usr/bin/env node
// The phone tour: start a sealed-off test copy of Branch Space with a demo project, take phone-sized screenshots of
// every screen and panel it can reach, and shut everything down again.
//
//   node scripts/phone-tour.mjs [--out <folder>] [--sizes 390x844,360x740] [--only <name,…>] [--desktop]
//                               [--mouse] [--serve] [--list] [--app <folder>]
//
// --out      where the screenshots and report.md go (default: phone-tour-<date> in the system's temporary folder)
// --sizes    the phone sizes, width x height (default 390x844 and 360x740)
// --only     just the screens whose names start with one of these (see --list)
// --desktop  also take every screen at 1400x1000 with a mouse, to check the desktop layout didn't change
// --mouse    take the --sizes with a mouse instead of a phone's touch screen
// --serve    start the test copy, fill it with the sample data and wait (Ctrl-C ends it), to look around by hand
// --list     print the screens' names and stop
// --app      run the server and page of another copy of Branch Space (for example an export of main, with its page
//            built), to compare before and after a change; by default this copy
//
// The page is served from dist/: run `npx vite build` first (the tour builds it when dist/ is missing).
//
// Safety (see CLAUDE.md): the test copy gets a fresh temporary folder for everything it saves (BRANCH_SPACE_HOME, as
// with `branch-space --home`), a temporary home folder of its own (so ~/.branch-space, ~/.claude and the person's
// GitHub sign-in are out of its reach), stand-ins for `claude` and `gh` that never do anything, a port the system
// picks (never 3001), and only the demo project made by scripts/make-demo-repo.sh. Before any screenshot, the tour
// asks the test copy which folder it uses and which projects it has open, and stops if that isn't exactly its own
// temporary folder and the demo project. Only after that check does it open a second small project ("notes", another
// demo made in the same temporary folder), so the demo has a neighbour for the peek at the next project. Screenshots
// are taken with scripts/screenshot.mjs (a headless browser of its own). At the end the server and everything it
// started are stopped and the temporary folders removed.

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { screenshot } from './screenshot.mjs';

const ownAppDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL_HOME = os.homedir();

/** The command line as { out, sizes: [{ width, height }], only, desktop, serve, list }; throws on mistakes. */
export function parseTourArgs(argv) {
  const opts = { out: null, sizes: [{ width: 390, height: 844 }, { width: 360, height: 740 }], only: [], desktop: false, mouse: false, serve: false, list: false, app: ownAppDir };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--out') opts.out = value();
    else if (a === '--sizes') {
      opts.sizes = value().split(',').map((s) => {
        const m = /^(\d+)x(\d+)$/.exec(s.trim());
        if (!m) throw new Error(`A size looks like 390x844, got "${s}"`);
        return { width: Number(m[1]), height: Number(m[2]) };
      });
    } else if (a === '--only') opts.only = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--desktop') opts.desktop = true;
    else if (a === '--mouse') opts.mouse = true;
    else if (a === '--serve') opts.serve = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--app') opts.app = path.resolve(value());
    else throw new Error(`Unknown option ${a}`);
  }
  return opts;
}

/** Branch Space's id for the project in `repoPath` (the same as projectId in server/project.js). */
export function tourProjectId(repoPath) {
  return `${path.basename(repoPath)}-${createHash('sha1').update(repoPath).digest('hex').slice(0, 8)}`;
}

/**
 * Whether the running test copy's /api/hello answer shows it is sealed off: it keeps everything in `home` (the tour's
 * own temporary folder), calls itself a test copy, and has only the demo project (`demoPath`) open. Returns the
 * problems found (empty when all is well).
 */
export function isolationProblems(hello, { home, demoPath, realHome = REAL_HOME }) {
  const problems = [];
  if (hello?.app !== 'branch-space') problems.push('Something other than Branch Space answered on the port.');
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (!hello?.home || real(hello.home) !== real(home)) problems.push(`It keeps its things in ${hello?.home ?? '(unknown)'}, not in the tour's own folder ${home}.`);
  if (hello?.home && real(hello.home) === real(path.join(realHome, '.branch-space'))) problems.push('It uses the real ~/.branch-space folder.');
  if (!hello?.testCopy) problems.push('It does not call itself a test copy.');
  const open = (hello?.projects ?? []).map((p) => p.path);
  if (open.length !== 1 || real(open[0]) !== real(demoPath)) problems.push(`It has these projects open, not just the demo: ${open.join(', ') || '(none)'}.`);
  return problems;
}

// ---- the screens --------------------------------------------------------------------------------------------------

const click = (text) => ({ click: text });
const js = (code) => ({ eval: code });
// Press the first visible element matching a CSS selector (for buttons that only have an icon).
const press = (selector) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length); if (!el) throw new Error('Nothing matches ${selector.replace(/'/g, '')}'); if (el.click) { el.scrollIntoView({ block: 'center' }); el.click(); } else el.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
// Press the first visible button whose text contains `text` (for labels with icons or counts around them).
const tap = (text) => js(`(() => { const want = ${JSON.stringify(text.toLowerCase())}; const all = [...document.querySelectorAll('button, a, summary, [role=button], [role=tab], [role=menuitem], label')].filter((e) => e.getClientRects().length); const text = (e) => (e.innerText || e.getAttribute('aria-label') || '').replace(/^[^a-z0-9]+/i, '').toLowerCase(); const el = all.find((e) => text(e).startsWith(want)) || all.find((e) => text(e).includes(want)); if (!el) throw new Error('Nothing to press with ' + want); el.scrollIntoView({ block: 'center' }); el.click(); })()`);
// Open the "More" menu of the phone top bar.
const more = click('More');
// Scroll every scrolling part of the page to its end (to see the bottom of a long sheet).
const scrollEnd = js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; })`);
// Scroll every scrolling part of the page to its start.
const scrollTop = js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0; })`);
// Click a branch's name in the picture.
const branch = (name) => js(`(() => { const el = [...document.querySelectorAll('svg g.label text')].find((t) => (t.firstChild?.textContent ?? '').trim() === ${JSON.stringify(name)}); if (!el) throw new Error('No branch ${name} in the picture'); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
const settings = (tab) => [more, tap('Settings'), ...(tab ? [click(tab)] : [])];
// Push the picture up past its bottom edge with a finger (or the mouse, at a desktop size) and hold it there, so the
// strip of the project below ("notes", the second project the tour opens) shows part-filled (see ProjectPeek.jsx).
// `share`: how far to fill it, 0–1; with `release` the finger is then lifted (at 1 that opens "notes").
const pushToNext = (share = 0.6, { release = false } = {}) => js(`(async () => {
  const svg = document.querySelector('svg.graph');
  if (!svg) throw new Error('No picture');
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const pointerType = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
  const r = svg.getBoundingClientRect();
  const x = r.left + 12, y0 = r.top + r.height * 0.75;
  const send = (target, type, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 7, pointerType, isPrimary: true, buttons: 1 }));
  send(svg, 'pointerdown', y0);
  const filled = () => Number(document.querySelector('.project-peek.below')?.style.getPropertyValue('--peek') || 0);
  let y = y0;
  for (; y > r.top - r.height && filled() < ${share}; y -= 6) { send(window, 'pointermove', y); await frame(); }
  if (!document.querySelector('.project-peek.below')) throw new Error('No strip for the project below');
  if (${release}) send(window, 'pointerup', y);
})()`);
// After pushing all the way: the page must be the next project's ("notes").
const onNotes = js(`(() => { if (!location.pathname.startsWith('/p/notes-')) throw new Error('Still on ' + location.pathname + ', not on notes'); })()`);
// Drag the "Your project folder" pin onto the commit farthest from it (the demo folder has unsaved edits, so this opens
// the "unsaved changes" window).
const dragPin = js(`(() => {
  const ring = document.querySelector('g.here-pin circle.ring');
  if (!ring) throw new Error('No project folder pin in the picture');
  const mid = (el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const from = mid(ring);
  const to = [...document.querySelectorAll('svg circle.commit')].filter((c) => c.getClientRects().length).map(mid)
    .sort((a, b) => Math.hypot(b.x - from.x, b.y - from.y) - Math.hypot(a.x - from.x, a.y - from.y))[0];
  if (!to) throw new Error('No commit to drag the pin onto');
  const send = (target, type, p) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  send(ring, 'pointerdown', from);
  send(window, 'pointermove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  send(window, 'pointermove', to);
  send(window, 'pointerup', to);
})()`);

/** Opens the sample PR's (#7) review window: the PRs list, then "Review" on that PR (the list has two). */
function prReview() {
  return [more, tap('2 PRs'), js(`(() => { const li = [...document.querySelectorAll('li.gh-item')].find((e) => e.innerText.includes('#7')); const b = li && [...li.querySelectorAll('button')].find((x) => x.innerText.trim().toLowerCase().startsWith('review')); if (!b) throw new Error('No Review button on PR #7'); b.click(); })()`)];
}

/** Every screen the tour takes: { name, page: 'launcher' | 'project' | 'notes', steps, wait }. */
export const SCREENS = [
  { name: 'launcher', page: 'launcher', steps: [] },
  { name: 'launcher-end', page: 'launcher', steps: [scrollEnd] },
  { name: 'main', page: 'project', steps: [] },
  { name: 'more', page: 'project', steps: [more] },
  { name: 'project-menu', page: 'project', steps: [click('demo')] },
  { name: 'project-open-another', page: 'project', steps: [click('demo'), tap('Open another project')] },
  { name: 'project-uses', page: 'project', steps: [click('demo'), tap('Projects this one uses')] },
  { name: 'project-code-runs', page: 'project', steps: [click('demo'), tap('How the code runs')] },
  // On "notes": the demo itself has a (stand-in) GitHub address now, so it no longer offers this.
  { name: 'project-put-on-github', page: 'notes', steps: [click('notes'), tap('Put it on GitHub')] },
  { name: 'branch-done', page: 'project', steps: [branch('feature/farewell')] },
  { name: 'branch-done-end', page: 'project', steps: [branch('feature/farewell'), scrollEnd] },
  { name: 'branch-failed', page: 'project', steps: [branch('feature/excited')] },
  { name: 'branch-failed-end', page: 'project', steps: [branch('feature/excited'), scrollEnd] },
  { name: 'branch-plain', page: 'project', steps: [branch('feature/formal')] },
  { name: 'branch-main', page: 'project', steps: [branch('main')] },
  { name: 'review', page: 'project', steps: [branch('feature/farewell'), tap('Review')], wait: 2500 },
  { name: 'review-end', page: 'project', steps: [branch('feature/farewell'), tap('Review'), scrollEnd], wait: 2500 },
  // The sample PR (#7, from someone else's copy; its clash and Claude's review are made up for the tour, see githubStandIn).
  { name: 'github-prs', page: 'project', steps: [more, tap('2 PRs')] },
  // The second sample PR (#6) from the demo's own branch: its dashed line, badge and Claude mark in the picture.
  { name: 'pr-line-picture', page: 'project', steps: [], wait: 1500 },
  { name: 'pr-line-badge', page: 'project', steps: [branch('feature/farewell')], wait: 1500 },
  { name: 'pr-review', page: 'project', steps: prReview(), wait: 3000 },
  // Claude's review tab: its findings with tick boxes and the "Fix these with Claude" box; and what people said.
  { name: 'pr-review-claude', page: 'project', steps: [...prReview(), tap("Claude's review")], wait: 3000 },
  { name: 'pr-review-claude-end', page: 'project', steps: [...prReview(), tap("Claude's review"), scrollEnd], wait: 3000 },
  { name: 'pr-review-said', page: 'project', steps: [...prReview(), tap('What people said')], wait: 3000 },
  { name: 'chat', page: 'project', steps: [tap('Chat')] },
  { name: 'chat-top', page: 'project', steps: [tap('Chat'), scrollTop] },
  { name: 'chat-middle', page: 'project', steps: [tap('Chat'), js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight / 2 - el.clientHeight / 2; })`)] },
  { name: 'chat-earlier', page: 'project', steps: [tap('Chat'), tap('Earlier')] },
  { name: 'chat-earlier-end', page: 'project', steps: [tap('Chat'), tap('Earlier'), scrollEnd] },
  { name: 'chat-about', page: 'project', steps: [tap('Chat'), tap('About this chat')] },
  // A job Claude asks for (a ```job block): its card offers the queue and "Start now", nothing about running on the card.
  { name: 'chat-job-card', page: 'project', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-job-1"]')?.scrollIntoView({ block: 'center' })`)] },
  // A finished command's card, with "Keep as a job".
  { name: 'chat-command-done', page: 'project', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-run-1"]')?.scrollIntoView({ block: 'center' })`)] },
  { name: 'console', page: 'project', steps: [tap('Console')] },
  { name: 'console-output', page: 'project', steps: [tap('Console'), tap('Long output')] },
  { name: 'console-running', page: 'project', steps: [tap('Console'), tap('Slow job')] },
  { name: 'console-new-job', page: 'project', steps: [tap('Console'), tap('New job')] },
  // The queue's slots in the Console: what runs and waits in each, and the offer to move a waiting job to a free slot.
  { name: 'console-slots', page: 'project', steps: [tap('Console'), tap('Show the slots')] },
  { name: 'console-waiting', page: 'project', steps: [tap('Console'), tap('Next in line')] },
  { name: 'tasks', page: 'project', steps: [tap('Tasks')] },
  { name: 'tasks-end', page: 'project', steps: [tap('Tasks'), scrollEnd] },
  { name: 'task-open', page: 'project', steps: [tap('Tasks'), tap('Add a farewell function')] },
  { name: 'new-task', page: 'project', steps: [tap('New task')] },
  { name: 'new-task-end', page: 'project', steps: [tap('New task'), scrollEnd] },
  { name: 'queue', page: 'project', steps: [more, tap('Queue:')] },
  { name: 'codespace', page: 'project', steps: [more, tap('Code Space')], wait: 3000 },
  { name: 'settings', page: 'project', steps: settings() },
  { name: 'settings-look', page: 'project', steps: settings('Look') },
  { name: 'settings-project', page: 'project', steps: settings('Project') },
  { name: 'settings-project-end', page: 'project', steps: [...settings('Project'), scrollEnd] },
  { name: 'settings-claude', page: 'project', steps: settings('Claude') },
  { name: 'settings-claude-end', page: 'project', steps: [...settings('Claude'), scrollEnd] },
  { name: 'settings-app', page: 'project', steps: settings('App') },
  { name: 'settings-app-end', page: 'project', steps: [...settings('App'), scrollEnd] },
  { name: 'app-log', page: 'project', steps: [...settings('App'), tap('Show the app log')] },
  { name: 'report-issue', page: 'project', steps: [...settings('App'), tap('Report an issue')] },
  { name: 'report-issue-write', page: 'project', steps: [...settings('App'), tap('Report an issue'), tap('Write it myself')] },
  // Windows that only open (nothing is changed until a button in them is pressed).
  { name: 'commit', page: 'project', steps: [press('svg circle.commit')] },
  // The commands that ran on a version: its "▶ 3" badge tapped (the sample data runs several on main's newest one).
  { name: 'commit-runs', page: 'project', steps: [press('svg g.runs-badge')] },
  { name: 'new-branch', page: 'project', steps: [branch('feature/formal'), tap('New branch from here')] },
  { name: 'add-more-work', page: 'project', steps: [branch('feature/formal'), tap('Add more work to this branch')] },
  { name: 'merge-unfinished', page: 'project', steps: [branch('feature/excited'), tap('Merge into main')] },
  { name: 'remove-branch', page: 'project', steps: [branch('feature/formal'), tap('Remove branch')] },
  { name: 'console-branch-removed', page: 'project', steps: [tap('Console'), tap('python plot_greetings')] },
  // Its jobs in the Console, each with a tick box of its own (none ticked to start with): one ticked.
  { name: 'remove-branch-with-jobs', page: 'project', steps: [branch('feature/formal'), tap('Remove branch'), tap('Job 1 · node greet.js')] },
  { name: 'create-pr', page: 'project', steps: [branch('feature/formal'), tap('Create a PR')] },
  { name: 'continue-other-model', page: 'project', steps: [branch('feature/excited'), tap('Continue with another model')] },
  { name: 'release', page: 'project', steps: [branch('main'), tap('Mark the newest main as release')] },
  { name: 'unsaved-changes', page: 'project', steps: [dragPin], wait: 2000 },
  { name: 'unsaved-changes-discard', page: 'project', steps: [dragPin, tap('Discard changes')], wait: 1000 },
  { name: 'unsaved-changes-diff', page: 'project', steps: [dragPin, tap('README.md')], wait: 2000 },
  { name: 'diff', page: 'project', steps: [branch('feature/farewell'), tap('Review'), tap('See changes')], wait: 2500 },
  { name: 'chat-issue-check', page: 'project', steps: [tap('Chat'), tap('Check and send')] },
  { name: 'chat-output-window', page: 'project', steps: [tap('Chat'), scrollTop, tap('Bigger view')] },
  { name: 'tasks-autopilot', page: 'project', steps: [tap('Tasks'), tap('Autopilot')] },
  { name: 'new-task-model', page: 'project', steps: [tap('New task'), click('change')] },
  { name: 'codespace-info', page: 'project', steps: [more, tap('Code Space'), press('button[aria-label="Key and summary"]')], wait: 3000 },
  { name: 'launcher-accounts', page: 'launcher', steps: [tap('Claude accounts')] },
  { name: 'launcher-open', page: 'launcher', steps: [tap('Open a project on this computer')] },
  { name: 'launcher-download', page: 'launcher', steps: [tap('Download a project')] },
  { name: 'launcher-new', page: 'launcher', steps: [tap('Start a new project')] },
  // Pushing past the bottom of the picture towards the next open project (the tour opens a second one, "notes").
  { name: 'peek-next-project', page: 'project', steps: [pushToNext(0.6)], wait: 400 },
  // …and all the way: "notes" opens, its picture sliding in from below.
  { name: 'peek-opened', page: 'project', steps: [pushToNext(1, { release: true }), onNotes], wait: 2500 },
];

// Run in the page just before each screenshot: what looks broken on a phone (see report.md).
const MEASURE = `(() => {
  const W = innerWidth, H = innerHeight;
  const doc = document.scrollingElement || document.documentElement;
  const visible = (el) => { const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05; };
  const name = (el) => (el.getAttribute('aria-label') || el.title || el.innerText || el.className || el.tagName).toString().replace(/\\s+/g, ' ').trim().slice(0, 50);
  // Inside something that scrolls or clips sideways, sticking out is fine.
  const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') { const r = p.getBoundingClientRect(); return r.left >= -1 && r.right <= W + 1; } } return false; };
  const off = [], small = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg') || !el.getClientRects().length || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > H) continue;
    // Partly on the screen and partly off it (wholly off it is out of sight on purpose, like the top bar behind Code Space).
    if ((r.right > W + 1 || r.left < -1) && r.right > 0 && r.left < W && !clipped(el) && el.children.length === 0) off.push(name(el) + ' [' + Math.round(r.left) + '…' + Math.round(r.right) + ']');
    // Links inside running text, and boxes inside a bigger label that takes the tap, are fine as they are.
    const inText = el.matches('a') && getComputedStyle(el).display === 'inline';
    const label = el.closest('label');
    const bigLabel = label && label !== el && label.getBoundingClientRect().height >= 28;
    // A button whose ::after reaches around it (button.link on a touch screen) takes taps there too.
    const after = getComputedStyle(el, '::after');
    const grow = (a, b) => (after.position === 'absolute' && after.content !== 'none' ? -(parseFloat(a) || 0) - (parseFloat(b) || 0) : 0);
    const hw = r.width + grow(after.left, after.right), hh = r.height + grow(after.top, after.bottom);
    if (el.matches('button, a[href], [role=button], [role=tab], input[type=checkbox], input[type=radio], select') && !el.disabled && !inText && !bigLabel && (hw < 28 || hh < 28) && r.right > 0 && r.left < W)
      small.push(name(el) + ' ' + Math.round(hw) + '×' + Math.round(hh));
  }
  return { sideways: doc.scrollWidth > W + 1, pageWidth: doc.scrollWidth, off: [...new Set(off)].slice(0, 12), small: [...new Set(small)].slice(0, 12) };
})()`;

// ---- the sealed-off test copy -------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => (port === 3001 ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

/**
 * Stand-ins for `claude` and `gh`: the test copy can never start Claude or reach GitHub with them. `claude` does
 * nothing. `gh` only answers reads about one made-up open PR (#7, from someone else's copy of the project), from the
 * files in `gh-data/` next to it (see githubStandIn); everything else (making a PR, posting, accepting) fails.
 */
function writeStandIns(binDir) {
  fs.mkdirSync(path.join(binDir, 'gh-data'), { recursive: true });
  const say = (name) => `#!/bin/sh\necho "This is the phone tour's stand-in for ${name}; it does nothing." >&2\nexit 1\n`;
  fs.writeFileSync(path.join(binDir, 'claude'), say('claude'), { mode: 0o755 });
  const gh = `#!/bin/sh
d="$(dirname "$0")/gh-data"
case "$1 $2" in
  "pr list") cat "$d/pr-list.json" ;;
  "pr view") if [ -f "$d/pr-view-$3.json" ]; then cat "$d/pr-view-$3.json"; else cat "$d/pr-view.json"; fi ;;
  "issue list") echo '[]' ;;
  "api user") echo demo ;;
  "api repos/"*) echo '[]' ;;
  *) echo "This is the phone tour's stand-in for gh; it only answers reads about the sample PRs." >&2; exit 1 ;;
esac
`;
  fs.writeFileSync(path.join(binDir, 'gh'), gh, { mode: 0o755 });
}

/** The made-up GitHub PR's number, branch and the project's name on GitHub. */
export const TOUR_PR = { number: 7, branch: 'ada/more-languages', owner: 'ada', github: 'demo/demo' };
/** The second made-up PR: from the demo's own branch feature/farewell, so the picture draws its dashed PR line and badge. */
export const TOUR_OWN_PR = { number: 6, branch: 'feature/farewell' };

/**
 * Gives the demo a stand-in GitHub: a local folder holding the main line and PR #7's code (a change to README.md
 * that clashes with the newest change on main, as if from someone else's copy), set up so the demo's "origin" is
 * https://github.com/demo/demo.git but really reads that folder. Writes the answers the `gh` stand-in gives.
 * Resolves to the PR's newest commit.
 */
function githubStandIn({ demoPath, root, binDir, env }) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const bare = path.join(root, 'github-demo.git');
  const work = path.join(root, 'github-work');
  git(root, 'init', '--bare', '-q', '-b', 'main', bare);
  git(demoPath, 'push', '-q', bare, 'main');
  // The PR starts from the commit before main's newest one, and changes the end of README.md as main did.
  git(root, 'clone', '-q', demoPath, work);
  git(work, 'checkout', '-q', '-b', TOUR_PR.branch, 'main~1');
  fs.appendFileSync(path.join(work, 'README.md'), '\nGreets people in Finnish, Swedish and English.\n');
  fs.writeFileSync(path.join(work, 'languages.js'), "export const languages = { fi: 'Hei', sv: 'Hej', en: 'Hello' };\n");
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'Greet in more languages');
  const sha = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', bare, `HEAD:refs/pull/${TOUR_PR.number}/head`);
  fs.rmSync(work, { recursive: true, force: true });
  git(demoPath, 'remote', 'add', 'origin', `https://github.com/${TOUR_PR.github}.git`);
  git(demoPath, 'config', `url.${bare}.insteadOf`, `https://github.com/${TOUR_PR.github}.git`);
  const url = `https://github.com/${TOUR_PR.github}/pull/${TOUR_PR.number}`;
  const when = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
  const pr = {
    number: TOUR_PR.number, title: 'Greet people in more languages, with a long title to see how it wraps', url,
    body: 'This adds a small list of greetings (Finnish, Swedish, English) so `greet()` can answer in the visitor\'s language.\n\n- New file `languages.js`\n- A line in the README',
    author: { login: TOUR_PR.owner }, state: 'OPEN', isDraft: false, isCrossRepository: true, headRepositoryOwner: { login: TOUR_PR.owner },
    headRefName: TOUR_PR.branch, baseRefName: 'main', headRefOid: sha, reviewDecision: '', mergeable: 'CONFLICTING',
    createdAt: when(30), updatedAt: when(5), additions: 2, deletions: 0, changedFiles: 2, labels: [],
    statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }],
    comments: [{ author: { login: 'grace' }, body: 'Nice! Could the list live in a separate file so other languages are easy to add?', createdAt: when(20), url }],
    reviews: [{ author: { login: 'grace' }, state: 'CHANGES_REQUESTED', body: 'The README line clashes with a newer one on main; please bring main in.', submittedAt: when(6) }],
  };
  // PR #8 comes from the demo's own branch (not someone else's copy), so it is drawn as a line from that branch.
  const ownUrl = `https://github.com/${TOUR_PR.github}/pull/${TOUR_OWN_PR.number}`;
  const own = {
    number: TOUR_OWN_PR.number, title: 'Say goodbye as well as hello', url: ownUrl,
    body: 'Adds `farewell()` next to `greet()`.',
    author: { login: 'demo' }, state: 'OPEN', isDraft: false, isCrossRepository: false, headRepositoryOwner: { login: 'demo' },
    headRefName: TOUR_OWN_PR.branch, baseRefName: 'main', headRefOid: git(demoPath, 'rev-parse', TOUR_OWN_PR.branch), reviewDecision: '', mergeable: 'MERGEABLE',
    createdAt: when(3), updatedAt: when(1), additions: 3, deletions: 0, changedFiles: 1, labels: [],
    statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }], comments: [], reviews: [],
  };
  fs.writeFileSync(path.join(binDir, 'gh-data', 'pr-list.json'), JSON.stringify([pr, own]));
  fs.writeFileSync(path.join(binDir, 'gh-data', 'pr-view.json'), JSON.stringify(pr));
  fs.writeFileSync(path.join(binDir, 'gh-data', `pr-view-${TOUR_OWN_PR.number}.json`), JSON.stringify(own));
  return sha;
}

/** Claude's (made-up) finished review of the sample PR, kept the way the app keeps its own, so the review window shows it. */
function seedPrReview(dataDir, sha) {
  const review = {
    summary: 'The PR adds a small table of greetings in a new file and mentions it in the README. Nothing uses the table yet.',
    fit: 'It sits next to greet.js and follows the same plain-module style, but greet() does not read the table, so the new file is unused.',
    parts: [
      { name: 'languages.js', files: ['languages.js'], change: 'A new list of greetings by language code.' },
      { name: 'README', files: ['README.md'], change: 'One line saying the greeter speaks three languages.' },
    ],
    concerns: [
      { level: 'high', title: 'The README promises something greet() does not do yet', detail: 'The README says people are greeted in three languages, but greet() still always says "Hello". Either use the table or leave the README line out.', files: ['README.md', 'greet.js'] },
      { level: 'medium', title: 'No test for the new file', detail: 'Nothing checks that every language has a greeting. A short test next to greet.test.js would catch a missing one.', files: ['languages.js'] },
      { level: 'low', title: 'Language codes are not explained', detail: 'The keys fi, sv and en are easy to guess but a short comment would help.', files: ['languages.js'] },
    ],
    questions: ['Should greet() pick the language from the name, or from a second argument?'],
    verdict: 'changes', verdictWhy: 'The README describes behaviour the code does not have yet.',
    comment: 'Thanks for this! Before it goes in: greet() does not use the new table yet, so the README line is ahead of the code. Could you hook it up (and add a small test)?',
  };
  const entry = { number: TOUR_PR.number, headSha: sha, status: 'done', startedAt: Date.now() - 600000, endedAt: Date.now() - 540000, activity: null, review, error: null };
  fs.writeFileSync(path.join(dataDir, 'reviews.json'), JSON.stringify([entry], null, 2));
}

/** The sample history the test copy starts with: a chat, a finished and a failed piece of Claude's work. */
function seedProject(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const now = Date.now();
  const at = (minutesAgo) => now - minutesAgo * 60000;
  const messages = [
    { role: 'user', text: 'Can you add a farewell function next to greet, and check the tests still pass?', branch: 'main', at: at(50) },
    {
      role: 'claude', branch: 'main', at: at(49),
      text: 'Sure. Here is what I would do:\n\n1. Add `farewell(name)` in a new file, **farewell.js**.\n2. Add a test for it next to the greeting test.\n3. Run the tests.\n\n```js\nexport function farewell(name) {\n  return `Goodbye, ${name}`;\n}\n```\n\nFirst, let me run the tests as they are now, to see they pass before the change.',
    },
    { role: 'run', id: 'tour-run-1', command: 'npm test', status: 'asking', checking: false, output: '', branch: 'main', at: at(48), turn: 'tour-turn-1', canAlways: true, why: null, mismatch: null, codeWarning: null, where: 'project' },
    { role: 'claude', text: 'Training the greeting model takes a while, so I suggest it as a job: it waits its turn in the queue. Slot 1, as it needs the slow job\'s results.', branch: 'main', at: at(47) },
    { role: 'run', id: 'tour-job-1', command: 'node greet.js --train --epochs 50', status: 'asking', checking: false, output: '', branch: 'main', at: at(47), turn: 'tour-turn-2', console: 'train', job: true, toConsole: true, queue: true, slotAsked: 1, canAlways: false, why: 'It is asked about every time in the tour.', mismatch: null, codeWarning: null, where: 'project' },
    { role: 'claude', text: 'The tests pass. I have put the farewell function on the task list so it can be built on a branch of its own.', branch: 'main', at: at(40) },
    { role: 'task', taskId: '1', title: 'Add a farewell function', prompt: 'Add farewell(name) next to greet(name), with a test.', text: 'Added the task "Add a farewell function" to the task list', branch: 'main', at: at(40) },
    { role: 'user', text: 'Also write up an issue about the greeting being too plain, with a really long title so we can see how it wraps on a small screen.', branch: 'main', at: at(30) },
    {
      role: 'issue', branch: 'main', at: at(29),
      title: 'The greeting is too plain for a friendly app and should say something warmer to people who come back often',
      body: '**What happens**\n\nThe greeting always says "Hello, name".\n\n**What I would like**\n\nA warmer greeting for people who come back.',
      text: 'Wrote an issue for Branch Space: "The greeting is too plain"',
    },
    { role: 'claude', text: 'Here is a longer answer with a table, to see how wide content fits:\n\n| File | What changed | Lines |\n| --- | --- | --- |\n| greet.js | The greeting itself, made warmer for people coming back | 12 |\n| farewell.js | New | 3 |\n\nAnd a long word: `averyveryveryverylongfunctionnamethatdoesnotbreakanywhere_on_a_phone_screen()`.', branch: 'main', at: at(28) },
  ];
  const chat = {
    // No folder: a chat's folder is its own scratch copy, which the app clears before Claude replies there.
    id: 'tour-chat-main', branch: 'main', status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages, activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
  };
  // Enough closed chats that the list of earlier chats has to scroll: some with the short topic title Claude writes
  // for a chat (see server/chatTopic.js), some without one yet, which show the first thing asked instead.
  const archive = [];
  const topics = ['Logo, swipe notices, chat list', 'Faster tests', null, 'Greeting for people who come back', null, 'Dark mode and the settings window, with a very long title'];
  for (let i = 1; i <= 20; i += 1) {
    const branch = 'main';
    const topic = topics[(i - 1) % topics.length];
    archive.push({
      id: `tour-chat-closed-${i}`, branch, status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
      messages: [
        { role: 'user', text: i % 3 ? `Question ${i} about an older idea: could the greeting say something different on a second visit?` : `Question ${i}`, branch, at: at(61 + i * 30) },
        { role: 'claude', text: `Answer ${i}. I would keep it short. Shall I put it on the task list?`, branch, at: at(60 + i * 30) },
        { role: 'user', text: 'Yes', branch, at: at(60 + i * 30) },
        { role: 'claude', text: i % 2 ? 'Done: it is on the task list, ready to be built on a branch of its own.' : 'Added.', branch, at: at(59 + i * 30) },
      ],
      ...(topic ? { topic, topicFrom: 4 } : {}),
      activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null, closedAt: at(58 + i * 30),
    });
  }
  // Chats about other branches still going: one with a title, one without.
  const otherChat = (branch, minutesAgo, topic, asked, last) => ({
    id: `tour-chat-${branch.replace(/\W+/g, '-')}`, branch, status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages: [{ role: 'user', text: asked, branch, at: at(minutesAgo + 1) }, { role: 'claude', text: last, branch, at: at(minutesAgo) }],
    ...(topic ? { topic, topicFrom: 2 } : {}),
    activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
  });
  const others = {
    'feature/farewell': otherChat('feature/farewell', 20, 'Farewell function and its test', 'Does the farewell test cover an empty name?', 'Not yet. I can add a case for it.'),
    'feature/formal': otherChat('feature/formal', 35, null, 'Why does the formal greeting use the full name instead of the first name only?', 'Yes'),
  };
  fs.writeFileSync(path.join(dataDir, 'chat-archive.json'), JSON.stringify(archive, null, 2));
  fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify({ main: chat, ...others }, null, 2));
  const jobs = [
    {
      id: 'tour-job-1', branch: 'feature/farewell', base: 'main', kind: 'task', prompt: 'Add farewell(name) next to greet(name), with a test.',
      status: 'done', startedAt: at(120), endedAt: at(100), activity: 'Finished',
      summary: 'Added `farewell(name)` in farewell.js. The tests pass. Nothing is left open.',
      plan: { steps: [{ text: 'Add the farewell function', done: true }, { text: 'Add a test for it', done: true }, { text: 'Run the tests and commit', done: true }], done: 3, total: 3, updatedAt: at(101) },
      model: { model: 'sonnet', effort: 'medium' }, ranWith: { model: 'sonnet', effort: 'medium' }, modelUsed: 'claude-sonnet-5-5',
      costUsd: 0.42, usage: { input: 10, cacheWrite: 10000, cacheRead: 200000, output: 4000, turns: 12 },
    },
    {
      id: 'tour-job-2', branch: 'feature/excited', base: 'main', kind: 'task', prompt: 'Make the greeting excited, with three exclamation marks.',
      status: 'failed', startedAt: at(90), endedAt: at(80), activity: 'Failed', error: 'Claude stopped: the usage limit was reached before the work was done.',
      plan: { steps: [{ text: 'Change the greeting', done: true }, { text: 'Update the test', done: false }, { text: 'Run the tests and commit', done: false }], done: 1, total: 3, updatedAt: at(81) },
      model: { model: 'opus', effort: 'high' }, ranWith: { model: 'opus', effort: 'high' }, modelUsed: 'claude-opus-5-5',
    },
  ];
  fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify(jobs, null, 2));
  // A command on feature/formal's chat card and one in a Console tab, so removing that branch has something to ask about;
  // and a tab kept from a branch that was removed since, which says so.
  const commands = [
    { id: 'tour-cmd-3', branch: 'feature/old-greeting', sha: 'a1b2c3d4e5f6', command: 'python plot_greetings.py', type: 'terminal', source: 'person', tab: 'tour-tab-2', status: 'done', exitCode: 0, startedAt: at(300), endedAt: at(299) },
    { id: 'tour-cmd-1', chat: { id: 'tour-chat-feature-formal', branch: 'feature/formal' }, branch: 'feature/formal', command: 'npm test', type: 'terminal', source: 'chat', status: 'done', exitCode: 0, startedAt: at(34), endedAt: at(33) },
    { id: 'tour-cmd-2', branch: 'feature/formal', command: 'node greet.js --formal', type: 'terminal', source: 'person', tab: 'tour-tab-1', status: 'done', exitCode: 0, startedAt: at(32), endedAt: at(31) },
  ];
  fs.writeFileSync(path.join(dataDir, 'chat-jobs.json'), JSON.stringify({ jobs: commands }, null, 2));
  const tabs = [
    { id: 'tour-tab-1', n: 1, name: null, runs: ['tour-cmd-2'], closed: false, openedAt: at(32), closedAt: null, from: null },
    { id: 'tour-tab-2', n: 2, name: null, runs: ['tour-cmd-3'], closed: false, openedAt: at(300), closedAt: null, from: null },
  ];
  fs.writeFileSync(path.join(dataDir, 'console-tabs.json'), JSON.stringify({ lastN: 2, order: tabs.map((t) => t.id), tabs }, null, 2));
}

/** Records of the person's real Branch Space (to tell afterwards whether any changed while the tour ran). */
function realRecords(realHome = REAL_HOME) {
  const dir = path.join(realHome, '.branch-space');
  const out = new Map();
  const note = (file) => {
    try {
      const s = fs.statSync(file);
      out.set(file, `${s.size}:${s.mtimeMs}`);
    } catch { /* not there */ }
  };
  note(path.join(dir, 'recent.json'));
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* no real Branch Space */ }
  for (const e of entries) if (e.isDirectory()) for (const f of ['tasks.json', 'jobs.json']) note(path.join(dir, e.name, f));
  return out;
}

async function api(base, route, body) {
  const res = await fetch(`${base}${route}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${route}: ${data.error ?? res.status}`);
  return data;
}

/** Start the sealed-off test copy. Resolves to { url, projectUrl, base, stop }. */
async function startTestCopy({ log, appDir = ownAppDir }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-tour-')));
  const home = path.join(root, 'branch-space-home');
  const fakeHome = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const demoPath = path.join(root, 'demo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  writeStandIns(binDir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRANCH_SPACE_|CLAUDE_|GH_|GITHUB_|ANTHROPIC_)/.test(k) && !['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR'].includes(k)));
  Object.assign(env, {
    HOME: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), XDG_DATA_HOME: path.join(fakeHome, '.local', 'share'),
    BRANCH_SPACE_HOME: home, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, CLAUDE_BIN: path.join(binDir, 'claude'),
    GH_BIN: path.join(binDir, 'gh'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com',
    GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
  });
  execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), demoPath], { env, stdio: 'ignore' });
  const prSha = githubStandIn({ demoPath, root, binDir, env });
  seedProject(path.join(home, tourProjectId(demoPath)));
  seedPrReview(path.join(home, tourProjectId(demoPath)), prSha);
  const port = await freePort();
  env.PORT = String(port);
  const before = realRecords();
  const logFile = path.join(root, 'server.log');
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), demoPath], { cwd: root, env, detached: true, stdio: ['ignore', out, out] });
  let ended = null;
  child.on('exit', (code, signal) => { ended = signal ?? `exit code ${code}`; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async ({ keep = false } = {}) => {
    if (ended === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      for (let i = 0; i < 50 && ended === null; i++) await sleep(100);
      if (ended === null) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    const after = realRecords();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
    if (!keep) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return { changed };
  };
  try {
    let hello = null;
    for (let i = 0; i < 150 && !hello; i++) {
      if (ended !== null) throw new Error(`The test copy stopped (${ended}). Its log:\n${fs.readFileSync(logFile, 'utf8').slice(-2000)}`);
      hello = await api(base, '/api/hello').catch(() => null);
      if (!hello) await sleep(200);
    }
    if (!hello) throw new Error('The test copy did not start within 30 s.');
    const problems = isolationProblems(hello, { home, demoPath });
    if (problems.length) throw new Error(`The test copy is not sealed off, so the tour stops before taking any screenshot:\n- ${problems.join('\n- ')}`);
    const start = await api(base, '/api/launcher');
    const listed = (start.recent ?? []).map((r) => r.path);
    if (listed.some((p) => !String(p).startsWith(root))) throw new Error(`The test copy's start screen lists projects outside its own folder: ${listed.join(', ')}`);
    log(`Test copy sealed off: home ${home}, only the demo project open, port ${port}.`);
    const id = hello.projects[0].id;
    const p = `${base}/api/p/${id}`;
    // The task list: a waiting task, a draft, and the one the chat added.
    await api(p, '/tasks', { base: 'main', title: 'Add a farewell function', prompt: 'Add farewell(name) next to greet(name), with a test.' });
    await api(p, '/tasks', { base: 'main', title: 'Make the README friendlier, with an example of how to call greet() and what it prints', prompt: 'Rewrite README.md for people new to the project: what it does, how to install it, an example.' });
    await api(p, '/tasks', { base: 'main', title: 'Translate the greeting', prompt: 'Greet in Finnish when asked.', draft: true });
    // The chat's command card: run it for real (npm test in the demo project), so it shows a finished job.
    await api(p, '/chat/run/approve', { branch: 'main', id: 'tour-run-1' }).catch((err) => log(`Couldn't run the chat's command: ${err.message}`));
    // The Console: a finished job with output, and the queue in three slots: one still running in slot 1 with one
    // waiting behind it there, one running in slot 2, and slot 3 free (so moving the waiting one there is offered).
    await api(p, '/job-slots', { slots: 3 });
    await api(p, '/console/jobs', { branch: 'main', command: 'for i in $(seq 1 40); do echo "Line $i of a long output that is wider than a phone screen, to see how it wraps or scrolls"; done', name: 'Long output' });
    await api(p, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Slow job', queue: true, slot: 1 });
    await api(p, '/console/jobs', { branch: 'main', command: 'echo waited in line', name: 'Next in line', queue: true, slot: 1 });
    await api(p, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Plots', queue: true, slot: 2 });
    await sleep(3000);
    if (!fs.existsSync(path.join(demoPath, '.git'))) throw new Error('The demo project disappeared while the sample data was made.');
    // Unsaved edits in the demo's own folder (the tour's temporary copy), for the "unsaved changes" window.
    fs.appendFileSync(path.join(demoPath, 'README.md'), '\nA note written by hand, not saved yet.\n');
    fs.appendFileSync(path.join(demoPath, 'greet.js'), '\n// TODO: greet in other languages too\n');
    // A second project, "notes" (another copy of the demo, in the tour's own folder), opened after the checks above:
    // the demo then has a neighbour below it, for the peek at the next project (peek-next-project).
    const notesPath = path.join(root, 'notes');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), notesPath], { env, stdio: 'ignore' });
    await api(base, '/api/projects/open', { target: notesPath });
    const opened = (await api(base, '/api/hello')).projects ?? [];
    const outside = opened.filter((o) => !String(o.path).startsWith(root));
    if (outside.length || opened[0]?.id !== id) throw new Error(`The test copy has unexpected projects open: ${opened.map((o) => o.path).join(', ')}`);
    return { url: `${base}/`, projectUrl: `${base}/p/${id}/`, notesUrl: `${base}/p/${opened[1]?.id}/`, base, root, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

// ---- the tour -----------------------------------------------------------------------------------------------------

async function main() {
  let opts;
  try {
    opts = parseTourArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const screens = SCREENS.filter((s) => !opts.only.length || opts.only.some((o) => s.name.startsWith(o)));
  if (opts.list) {
    for (const s of SCREENS) console.log(s.name);
    return;
  }
  if (!fs.existsSync(path.join(opts.app, 'dist', 'index.html'))) {
    console.log('Building the page first (npx vite build)…');
    execFileSync('npx', ['vite', 'build'], { cwd: opts.app, stdio: 'inherit' });
  }
  const log = (s) => console.log(s);
  const copy = await startTestCopy({ log, appDir: opts.app });
  let stopped = false;
  const finish = async () => {
    if (stopped) return null;
    stopped = true;
    const { changed } = await copy.stop();
    log('Test copy stopped and its temporary folders removed.');
    if (changed.length) log(`Note: these records of your real Branch Space changed while the tour ran (your own Branch Space may have been busy; the test copy could not reach them):\n- ${changed.join('\n- ')}`);
    return changed;
  };
  process.once('SIGINT', () => finish().then(() => process.exit(130)));
  process.once('SIGTERM', () => finish().then(() => process.exit(143)));
  try {
    if (opts.serve) {
      log(`Start screen: ${copy.url}\nProject:      ${copy.projectUrl}\nPress Ctrl-C to stop.`);
      await new Promise(() => {});
    }
    const out = path.resolve(opts.out ?? path.join(os.tmpdir(), `phone-tour-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`));
    fs.mkdirSync(out, { recursive: true });
    const sizes = [...opts.sizes.map((s) => ({ ...s, touch: !opts.mouse })), ...(opts.desktop ? [{ width: 1400, height: 1000, touch: false }] : [])];
    const jobs = sizes.flatMap((size) => screens.map((screen) => ({ size, screen })));
    const rows = new Array(jobs.length);
    let next = 0;
    // A few browsers at a time (each its own, see screenshot.mjs).
    const worker = async () => {
      for (let i = next++; i < jobs.length; i = next++) {
        const { size, screen } = jobs[i];
        const file = path.join(out, `${screen.name}-${size.width}x${size.height}.png`);
        let found = null;
        let error = null;
        try {
          await screenshot({
            url: screen.page === 'launcher' ? copy.url : screen.page === 'notes' ? copy.notesUrl : copy.projectUrl, out: file, width: size.width, height: size.height, touch: size.touch,
            wait: screen.wait ?? 1200, timeout: 60000, steps: screen.steps, measure: MEASURE,
          }, { log: () => {}, onMeasure: (v) => (found = v) });
        } catch (err) {
          error = err.message.split('\n')[0];
        }
        rows[i] = { screen: screen.name, size: `${size.width}x${size.height}`, file: path.basename(file), error, ...found };
        log(`${screen.name} ${size.width}x${size.height}: ${error ? `couldn't reach it (${error})` : found?.sideways ? 'SCROLLS SIDEWAYS' : found?.off?.length ? `${found.off.length} things off-screen` : 'ok'}`);
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(rows, null, 2));
    fs.writeFileSync(path.join(out, 'report.md'), report(rows));
    fs.writeFileSync(path.join(out, 'index.html'), gallery(rows));
    log(`\nScreenshots, report.md and index.html (all of them on one page) are in ${out}`);
  } finally {
    await finish();
  }
}

/** report.md: per screenshot, whether it was reached, scrolls sideways, has things off-screen or small tap targets. */
export function report(rows) {
  const lines = ['# Phone tour', '', 'Each screen at each size. "Off-screen": things that stick out of the screen sideways; "small": buttons smaller than 28 px (a finger needs about 44).', ''];
  lines.push('| Screen | Size | Picture | Sideways scroll | Off-screen | Small tap targets |', '| --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    const cell = (a) => (a?.length ? a.join('; ').replace(/\|/g, '/') : '–');
    lines.push(r.error
      ? `| ${r.screen} | ${r.size} | – | couldn't reach it: ${r.error.replace(/\|/g, '/')} | | |`
      : `| ${r.screen} | ${r.size} | ${r.file} | ${r.sideways ? `yes (${r.pageWidth}px)` : 'no'} | ${cell(r.off)} | ${cell(r.small)} |`);
  }
  return `${lines.join('\n')}\n`;
}

/** index.html: every screen's screenshots side by side, one row per screen, with what report.md says about each. */
export function gallery(rows) {
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const screens = [...new Set(rows.map((r) => r.screen))];
  const cell = (r) => {
    const notes = r.error ? [`couldn't reach it: ${r.error}`] : [r.sideways && `scrolls sideways (${r.pageWidth}px)`, r.off?.length && `off-screen: ${r.off.join('; ')}`, r.small?.length && `small: ${r.small.join('; ')}`].filter(Boolean);
    return `<figure><figcaption>${esc(r.size)}${notes.map((n) => `<br><em>${esc(n)}</em>`).join('')}</figcaption>${r.error ? '' : `<img src="${esc(r.file)}" loading="lazy">`}</figure>`;
  };
  return `<!doctype html><meta charset="utf-8"><title>Phone tour</title>
<style>body{background:#222;color:#ddd;font:14px sans-serif;margin:16px}section{margin-bottom:28px}h2{font-size:16px}
div{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap}figure{margin:0;max-width:420px}img{display:block;border:1px solid #555}em{color:#f9a}</style>
<h1>Phone tour</h1>
${screens.map((s) => `<section><h2>${esc(s)}</h2><div>${rows.filter((r) => r.screen === s).map(cell).join('')}</div></section>`).join('\n')}
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Phone tour failed: ${err.message}`);
    process.exit(1);
  });
}
