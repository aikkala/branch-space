import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { queueLabel } from '../web/src/runQueue.js';
import { consoleWorkLabel } from '../web/src/consoleTabs.js';
import { recentRows } from '../web/src/recentProjects.js';

const read = (f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8');

test('the job queue says "queued" like the Console does, and "Job" so it is not the task list\'s count', () => {
  const jobs = [{ id: 'a', status: 'queued', queue: true }];
  assert.equal(queueLabel(jobs), 'Job queue: 1 queued');
  assert.equal(queueLabel(jobs, true), 'Job queue paused: 1 queued');
  assert.equal(queueLabel([], true), 'Job queue paused');
  assert.match(consoleWorkLabel({ running: 1, queued: 1 }), /1 queued/);
  // The task list's pill counts tasks still to build, not "waiting".
  assert.match(read('TasksPanel.jsx'), /`\$\{waiting\.length\} to build`/);
});

test('the GitHub count says it is about GitHub, in the bar and in More; More is in groups, Discard on its own, Settings last', () => {
  const app = read('App.jsx');
  assert.match(app, /`GitHub: \$\{plural\(githubOverview\.data\.prs\.length, 'PR', 'PRs'\)\} · /);
  assert.match(app, /: 'GitHub: PRs & issues'/);
  // The menu's groups, in order: [heading or null, [keys]].
  const block = app.match(/const TOPBAR_MENU_ORDER = \[([\s\S]*?)\n\];/)[1];
  const groups = [...block.matchAll(/\{ (?:heading: '([^']+)', )?keys: \[([^\]]+)\] \}/g)]
    .map(([, heading, keys]) => [heading ?? null, keys.match(/'(\w+)'/g).map((k) => k.slice(1, -1))]);
  assert.deepEqual(groups, [
    [null, ['goto', 'prs', 'queue', 'codespace']],
    ['Suggestions', ['suggest']],
    ['Your version', ['myversion']],
    ['Project', ['clear', 'github', 'latest', 'usage']],
    [null, ['discard']],
    [null, ['settings']],
  ]);
  // Every key that may fold is in exactly one group, and trying a branch is not among them (it is a chip in the title).
  const keys = groups.flatMap(([, k]) => k);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(!keys.includes('trying'));
  // Each group is drawn with its heading, and the empty ones are left out.
  assert.match(app, /keys\.length > 0 && \(\s*<div className="tb-menu-group"/);
  assert.match(app, /group\.heading && <div className="tb-menu-heading">\{group\.heading\}<\/div>/);
  // Code Space says what it is.
  assert.match(app, /className="tb-hint">Explore the code: parts, files and how they connect</);
});

test('"Open another project…" is a plain link to the start screen, also one for a new tab; no sub-view', () => {
  const src = read('Projects.jsx');
  assert.match(src, /<a className="menu-action" href=\{projectPage\(null\)\} role="menuitem"[\s\S]*?Open another project…\s*<\/a>/);
  assert.match(src, /<a className="menu-action" href=\{projectPage\(null\)\} target="_blank" rel="noreferrer"[\s\S]*?Open another project in a new tab ↗/);
  assert.match(src, /This project stays open/);
  assert.doesNotMatch(src, /OpenAnother|setView/);
});

test('recent projects on the start screen: the open ones are left out, the folders that are gone too', () => {
  const info = {
    open: [{ id: 'a', path: '/p/a', name: 'a' }],
    recent: [
      { path: '/p/a', name: 'a', openedAt: 5 },
      { path: '/p/b', name: 'b', openedAt: 4 },
      { path: '/p/gone', name: 'gone', openedAt: 3, exists: false },
    ],
  };
  const rows = recentRows(info, true).rows.filter((r) => !r.open && r.exists);
  assert.deepEqual(rows.map((r) => r.name), ['b']);
});

test('start screen: a "This computer" card with the Status and the accounts button, and the explanations in hover text', () => {
  const src = read('Launcher.jsx');
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(src, /<h3>This computer<\/h3>/);
  assert.match(src, /<details className="launcher-status"/);
  assert.match(src, /<b>Status<\/b>/);
  // The test copy's /tmp path is inside the folded details, not on the screen's first lines.
  assert.ok(src.indexOf('<details className="launcher-status"') < src.indexOf('info.testCopy.home'));
  assert.ok(src.indexOf('info.testCopy.home') < src.indexOf('</details>'));
  // The accounts button is outside the details (opening them never moves it), and says what it is for in its hover text.
  const card = src.slice(src.indexOf('className="launcher-computer"'), src.indexOf('</section>', src.indexOf('className="launcher-computer"')));
  assert.ok(card.indexOf('className="accounts-button"') < card.indexOf('<details'), 'the button comes before the details, not inside');
  assert.match(card, /className="accounts-button"[^\n]*\n\s*title=\{`Sign in to a Claude account/);
  assert.doesNotMatch(src, /Sign in or add the accounts projects use/, 'no sentence after the button');
  // Each chip says its check in hover text; open, the detailed list takes the chips' place.
  assert.match(src, /className=\{`status-chip [^`]*`\} title=\{c\.message\}/);
  assert.match(css, /\.launcher-status\[open\] > summary :is\(\.status-chip, \.my-version-tag\) \{ display: none; \}/);
  assert.match(css, /\.launcher-computer \{[^}]*background: var\(--c-card-bg\)/);
  // No legend under the list: "open", Close and Remove from list explain themselves in hover text.
  assert.doesNotMatch(src, /recent-legend/);
  assert.match(src, /title="Already open in Branch Space: click to go to it, or press Close to close it"/);
  // An open project has a Close button of its own on the start screen.
  assert.match(src, /className="recent-close"/);
  assert.match(src, /\/api\/p\/\$\{encodeURIComponent\(r\.id\)\}\/close/);
  assert.match(src, /title="Remove from this list\. Nothing is deleted or stopped[^"]*" onClick=\{\(\) => forgetRecent\(r\)\}>Remove from list<\/button>/);
  // The recent projects come before the choices, which come before everything else (on a phone the choices come
  // first, compact: see startScreenForms.test.js).
  assert.ok(src.indexOf('recent-projects"') < src.indexOf('!phone && choiceTiles'));
});
