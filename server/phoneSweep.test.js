// Run with: npm test — the phone sweep: where the branch picture opens on a phone, the phone top bar's two-line
// labels, the phone-only styles it added (web/src/touch.js, web/src/styles.css), and the phone tour's own checks
// (scripts/phone-tour.mjs: its command line, the check that its test copy is sealed off, and its report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { phoneFitView, phoneButtonLines, measureHeads, PHONE_MIN_FIT, PHONE_SMALLEST_FIT, PHONE_MAIN_FIT, PHONE_LABEL_ROOM, PHONE_QUERY } from '../web/src/touch.js';
import { parseTourArgs, tourTip, isolationProblems, tourProjectId, report, gallery, SCREENS, screensFor, onlyLine } from '../scripts/phone-tour.mjs';
import { projectId } from './project.js';

const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
// Where a point of the picture is drawn on screen for a view.
const onScreen = (v, x, y) => ({ x: x * v.k + v.x, y: y * v.k + v.y });

test('on a phone the picture opens with readable names, not shrunk to fit a desktop-sized margin', () => {
  // The demo project: about 360 units of history, four lines.
  const graph = { width: 360, minX: 0, minY: -90, maxY: 60 };
  const v = phoneFitView({ width: 390, height: 844 }, graph);
  assert.ok(v.k >= PHONE_MIN_FIT, `zoom ${v.k} keeps names at least ${13.5 * PHONE_MIN_FIT}px`);
  // The newest work (the tips) and the names after them are in sight.
  const tipEnd = onScreen(v, graph.width + PHONE_LABEL_ROOM, 0);
  assert.ok(tipEnd.x <= 390 - 12 + 1e-9, `names end at ${tipEnd.x}`);
  assert.ok(onScreen(v, graph.width, 0).x > 0);
  // Upright between the top bar and the task buttons.
  const mid = onScreen(v, 0, (graph.minY + graph.maxY) / 2).y;
  assert.ok(mid > 130 && mid < 844 - 70);
});

test('with the branch ends measured, every branch end and the longest name are in sight on a small phone', () => {
  // The demo at 360px: main ends left of the three newer branches, and one name has a long line under it.
  const graph = { width: 360, minX: 0, minY: -90, maxY: 60 };
  const heads = { left: 150, right: 640 };
  const v = phoneFitView({ width: 360, height: 740 }, graph, { heads });
  assert.ok(v.k >= PHONE_SMALLEST_FIT && v.k < PHONE_MIN_FIT, `zoom ${v.k}`);
  assert.ok(onScreen(v, heads.left, 0).x >= 0, 'the branch end furthest left is on the screen');
  assert.ok(onScreen(v, heads.right, 0).x <= 360, 'the longest name ends on the screen');
  // A picture that fits whole at a readable size is shown whole.
  const small = phoneFitView({ width: 390, height: 844 }, { width: 100, minX: 0, minY: 0, maxY: 40 }, { heads: { left: 0, right: 300 } });
  assert.ok(small.k >= PHONE_MIN_FIT);
  assert.ok(onScreen(small, 0, 0).x >= 12 && onScreen(small, 300, 0).x <= 390 - 12);
});

test('a wide picture keeps main\'s own name in view on a phone, zooming out further only then', () => {
  const graph = { width: 360, minX: 0, minY: -90, maxY: 60 };
  const screen = { width: 360, height: 740 };
  // Main's name sits left of the other branch ends and the longest name is far right: right-aligned it is cut off.
  const heads = { left: 0, right: 700 };
  const before = phoneFitView(screen, graph, { heads });
  assert.ok(onScreen(before, 40, 0).x < 12, 'without main, its name is cut off');
  const main = { left: 40, right: 200 };
  const v = phoneFitView(screen, graph, { heads, main });
  assert.ok(v.k < PHONE_SMALLEST_FIT && v.k >= PHONE_MAIN_FIT, `zoom ${v.k}`);
  assert.ok(onScreen(v, main.left, 0).x >= 12 - 1e-9, 'main\'s name starts on the screen');
  assert.ok(onScreen(v, heads.right, 0).x <= 360 - 12 + 1e-9, 'the longest name still ends on the screen');
  // Too wide even at the least zoom: main's name wins over the far right.
  const huge = phoneFitView(screen, graph, { heads: { left: 0, right: 3000 }, main });
  assert.equal(huge.k, PHONE_MAIN_FIT);
  assert.ok(Math.abs(onScreen(huge, main.left, 0).x - 12) < 1e-9);
  // Main already in view: nothing changes.
  const same = phoneFitView(screen, graph, { heads: { left: 150, right: 640 }, main: { left: 160, right: 300 } });
  assert.deepEqual(same, phoneFitView(screen, graph, { heads: { left: 150, right: 640 } }));
});

test('the branch ends are measured from the drawn picture', () => {
  const head = (branch, box, remote) => ({ dataset: { branch, ...(remote ? { remote: 'origin' } : {}) }, getBBox: () => box });
  const svg = { querySelectorAll: () => [head('main', { x: -16, y: -10, width: 120, height: 20 }), head('feature/a', { x: -8, y: -10, width: 300, height: 30 }), head('gone', { x: 0, y: 0, width: 1, height: 1 })] };
  const lines = [{ name: 'main', tip: { x: 100, y: 0 } }, { name: 'feature/a', tip: { x: 200, y: 40 } }];
  assert.deepEqual(measureHeads(svg, lines), { left: 84, right: 492 });
  assert.equal(measureHeads({ querySelectorAll: () => [] }, lines), null);
  assert.equal(measureHeads(null, lines), null);
  assert.deepEqual(measureHeads(svg, lines, 'main'), { left: 84, right: 204 });
  assert.equal(measureHeads(svg, lines, 'feature/zzz'), null);
});

test('a small picture is centred on a phone and not blown up past the usual largest zoom', () => {
  const v = phoneFitView({ width: 390, height: 844 }, { width: 40, minX: 0, minY: 0, maxY: 0 });
  assert.ok(v.k <= 1.3);
  const left = onScreen(v, 0, 0).x;
  const right = onScreen(v, 40 + PHONE_LABEL_ROOM, 0).x;
  assert.ok(Math.abs(left - (390 - right)) < 1e-6, 'as much room on the left as on the right');
});

test('folded older history (minX < 0) still keeps the newest tips in sight on a phone', () => {
  const graph = { width: 2000, minX: -160, minY: -200, maxY: 200 };
  const v = phoneFitView({ width: 360, height: 740 }, graph);
  assert.equal(v.k, PHONE_MIN_FIT);
  assert.ok(Math.abs(onScreen(v, graph.width + PHONE_LABEL_ROOM, 0).x - (360 - 12)) < 1e-6);
});

test('the phone top bar puts how a button stands on its own small line', () => {
  assert.deepEqual(phoneButtonLines('Console · 1 running · 1 queued'), ['Console', '1 running · 1 queued']);
  assert.deepEqual(phoneButtonLines('Chat · Claude is replying…'), ['Chat', 'Claude is replying…']);
  assert.deepEqual(phoneButtonLines('Chat with Claude'), ['Chat with Claude', null]);
  assert.deepEqual(phoneButtonLines('Console'), ['Console', null]);
});

test('the phone sweep\'s styles are phone-only, apart from touch tap areas and one link colour', () => {
  const at = css.indexOf('/* Found with the phone tour');
  assert.ok(at > 0, 'the phone tour block is in styles.css');
  const block = css.slice(at);
  // The same rule as the rest of the phone layout (touch.js's PHONE_QUERY).
  assert.ok(block.includes(`@media ${PHONE_QUERY.replace(/\s+/g, ' ')}`) || block.includes(`@media ${PHONE_QUERY}`));
  for (const fix of ['.console-win-head { flex-wrap: wrap', '.task-move button, .task-edit { min-width: 40px', '.gh-panel a.gh-title, .rv-meta a, .rv-msg-top a { display: inline-flex; align-items: center; min-height: 44px', '.restart-row { flex-direction: column', '.tb-sub']) {
    assert.ok(block.includes(fix), `has ${fix}`);
  }
  // Wide chat tables keep words whole on every screen (this rule moved out of the phone-only block on purpose).
  assert.match(css.slice(0, at), /\.md \.md-table td, \.md \.md-table th \{ word-break: normal;/);
  // The link-looking buttons take taps around their words on touch screens only, and no colour is written inline.
  assert.match(block, /@media \(pointer: coarse\) \{\s*button\.link \{ position: relative; \}\s*button\.link::after \{ content: ''; position: absolute; inset: -12px -4px; \}/);
  assert.match(block, /\.report a:not\(\[class\]\) \{ color: var\(--c-link\); \}/);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'colours come from the CSS variables');
});

test('the queue gives a waiting job\'s name room on every screen, and the terminal\'s padding is where the fitting counts it', () => {
  const at = css.indexOf('/* Found with the phone tour');
  const rest = css.slice(0, at);
  assert.match(rest, /\.queue-row \{ display: flex; flex-wrap: wrap;/);
  assert.match(rest, /\.queue-cmd \{ flex: 1 1 12em; min-width: min\(8em, 100%\);/);
  // The name itself wraps onto a second line before anything is cut; only the smaller line under it is shortened.
  assert.match(rest, /\.queue-name \{[^}]*-webkit-line-clamp: 2;[^}]*overflow-wrap: anywhere;/);
  assert.match(rest, /\.queue-cmd \.menu-hint \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
  assert.doesNotMatch(rest.match(/\.queue-cmd \{[^}]*\}/)[0], /white-space: nowrap/, 'the name is not kept to one line');
  assert.match(rest, /\.job-terminal \{[^}]*padding: 0;/);
  assert.match(rest, /\.job-terminal \.xterm \{[^}]*padding: var\(--term-pad\);[^}]*box-sizing: border-box;/);
});

test('the phone tour suggests the quicker partial run only on a full run', () => {
  const full = tourTip(parseTourArgs([]));
  assert.match(full, /^Tip: this full run takes about 18 minutes/);
  assert.match(full, /--only <screens> --phone-only/);
  assert.match(full, /--list/);
  assert.equal(tourTip(parseTourArgs(['--only', 'chat'])), null);
  assert.equal(tourTip(parseTourArgs(['--only', 'chat', '--phone-only'])), null);
});

test('--only picks the screens by name prefix, and names them; a prefix matching nothing is an error', () => {
  const screens = [{ name: 'customise-a' }, { name: 'customise-b' }, { name: 'customised-c' }, { name: 'chat' }];
  assert.deepEqual(screensFor(screens, []), screens);
  assert.deepEqual(screensFor(screens, ['customise']).map((s) => s.name), ['customise-a', 'customise-b', 'customised-c']);
  assert.deepEqual(screensFor(screens, ['customise-', 'chat']).map((s) => s.name), ['customise-a', 'customise-b', 'chat']);
  assert.throws(() => screensFor(screens, ['custom', 'nope']), /No screen starts with "nope"/);
  assert.equal(onlyLine(['customise-'], screensFor(screens, ['customise-'])),
    '--only customise- picks 2 screens: customise-a, customise-b');
  assert.equal(onlyLine(['chat'], screensFor(screens, ['chat'])), '--only chat picks 1 screen: chat');
});

test('the phone tour reads its command line', () => {
  const o = parseTourArgs(['--out', 'shots', '--sizes', '390x844,360x740', '--only', 'chat,console', '--phone-only']);
  assert.equal(o.out, 'shots');
  assert.deepEqual(o.sizes, [{ width: 390, height: 844 }, { width: 360, height: 740 }]);
  assert.deepEqual(o.only, ['chat', 'console']);
  assert.equal(o.phoneOnly, true);
  assert.deepEqual(parseTourArgs([]).sizes, [{ width: 390, height: 844 }, { width: 360, height: 740 }]);
  assert.throws(() => parseTourArgs(['--sizes', 'big']), /390x844/);
  assert.throws(() => parseTourArgs(['--port', '3001']), /Unknown option/);
  assert.throws(() => parseTourArgs(['--out']), /needs a value/);
});

test('the phone tour works out the demo project\'s id the way the app does', () => {
  for (const p of ['/tmp/phone-tour-abc/demo', '/home/someone/projects/thing']) assert.equal(tourProjectId(p), projectId(p));
});

test('the phone tour stops unless its test copy is sealed off', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-tour-test-'));
  const home = path.join(root, 'branch-space-home');
  const demoPath = path.join(root, 'demo');
  const realHome = path.join(root, 'person');
  for (const d of [home, demoPath, path.join(realHome, '.branch-space')]) fs.mkdirSync(d, { recursive: true });
  const ok = { app: 'branch-space', home, testCopy: true, projects: [{ id: 'demo-1', path: demoPath }] };
  try {
    assert.deepEqual(isolationProblems(ok, { home, demoPath, realHome }), []);
    // The person's own Branch Space folder, another home, another project, or not a test copy: each is refused.
    assert.ok(isolationProblems({ ...ok, home: path.join(realHome, '.branch-space') }, { home, demoPath, realHome }).some((p) => /real ~\/\.branch-space/.test(p)));
    assert.ok(isolationProblems({ ...ok, home: path.join(root, 'other') }, { home, demoPath, realHome }).length > 0);
    assert.ok(isolationProblems({ ...ok, testCopy: false }, { home, demoPath, realHome }).some((p) => /test copy/.test(p)));
    assert.ok(isolationProblems({ ...ok, projects: [...ok.projects, { id: 'x', path: '/home/someone/real' }] }, { home, demoPath, realHome }).some((p) => /not just the demo/.test(p)));
    assert.ok(isolationProblems({ app: 'something-else' }, { home, demoPath, realHome }).length > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the phone tour covers every screen the task named, and its report says what went wrong where', () => {
  const names = SCREENS.map((s) => s.name);
  for (const want of ['launcher', 'main', 'more', 'project-menu', 'branch-done', 'chat', 'console', 'queue', 'queue-paused', 'console-queue-paused', 'tasks', 'new-task',
    'settings-look', 'settings-project', 'settings-claude', 'settings-app', 'app-log', 'report-issue', 'review', 'diff',
    'project-put-on-github', 'github-prs', 'pr-review', 'pr-review-claude', 'pr-review-said', 'codespace', 'chat-issue-check']) {
    assert.ok(names.includes(want), `tours ${want}`);
  }
  assert.equal(new Set(names).size, names.length, 'each screen has its own name');
  const md = report([
    { screen: 'chat', size: '390x844', file: 'chat-390x844.png', shot: true, sideways: false, off: [], small: ['Edit 25×44'] },
    { screen: 'queue', size: '360x740', error: 'Nothing to click' },
  ]);
  assert.match(md, /### chat\n\n- \*\*390x844\*\* · chat-390x844\.png\n {2}- Too small to tap: Edit 25×44/);
  assert.match(md, /### queue\n\n- \*\*360x740\*\*\n {2}- Didn't reach it: Nothing to click/);
  const page = gallery([
    { screen: 'chat', size: '390x844', file: 'chat-390x844.png', shot: true, sideways: false, off: [], small: [] },
    { screen: 'chat', size: '360x740', file: 'chat-360x740.png', shot: true, sideways: true, pageWidth: 420, off: ['<b>'], small: [] },
  ]);
  assert.match(page, /<h2>chat<\/h2>/);
  assert.match(page, /src="chat-360x740\.png"/);
  assert.match(page, /Scrolls sideways:<\/b> the page is 420px wide/);
  assert.match(page, /&lt;b&gt;/);
});
