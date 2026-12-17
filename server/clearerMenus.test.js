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

test('the GitHub count says it is about GitHub, in the bar and in More; Settings comes before the upkeep buttons', () => {
  const app = read('App.jsx');
  assert.match(app, /`GitHub: \$\{plural\(githubOverview\.data\.prs\.length, 'PR', 'PRs'\)\} · /);
  assert.match(app, /: 'GitHub: PRs & issues'/);
  const order = app.match(/const TOPBAR_MENU_ORDER = \[([^\]]+)\]/)[1].match(/'(\w+)'/g).map((k) => k.slice(1, -1));
  assert.ok(order.indexOf('settings') < order.indexOf('github'), `Settings is above the GitHub check: ${order}`);
  assert.ok(order.indexOf('settings') < order.indexOf('clear') && order.indexOf('settings') === order.indexOf('codespace') + 1);
  // Code Space says what it is.
  assert.match(app, /className="tb-hint">Explore the code: parts, files and how they connect</);
});

test('"Open another project…" swaps the menu for a view that says where it opens and offers the ways in', () => {
  const src = read('Projects.jsx');
  assert.match(src, /onClick=\{\(\) => setView\('another'\)\}[\s\S]*Open another project…/);
  assert.doesNotMatch(src, /<a className="menu-action" href=\{projectPage\(null\)\} target="_blank" rel="noreferrer" title="Opens the start screen in a new tab">\s*Open another project…/);
  const view = src.slice(src.indexOf('function OpenAnother'), src.indexOf('export function ProjectClosed'));
  assert.match(view, /It opens beside this one: this project stays open/);
  for (const hash of ['#open', '#download', '#new']) assert.ok(view.includes(hash), hash);
  assert.match(view, /Start a new project…/);
});

test('recent projects for "Open another project…": the open ones are left out, the folders that are gone too', () => {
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

test('start screen: a one-line Status, the legend for "open" and ×, a × that says why it cannot remove an open project, a findable accounts button', () => {
  const src = read('Launcher.jsx');
  assert.match(src, /<details className="launcher-status"/);
  assert.match(src, /<b>Status<\/b>/);
  // The test copy's /tmp path is inside the folded details, not on the screen's first lines.
  assert.ok(src.indexOf('<details className="launcher-status"') < src.indexOf('info.testCopy.home'));
  assert.ok(src.indexOf('info.testCopy.home') < src.indexOf('</details>'));
  assert.match(src, /title="Already open in Branch Space: click to go to it"/);
  assert.match(src, /is already open in Branch Space: click it to go there/);
  assert.match(src, /removes a project from this list only; nothing is deleted or stopped/);
  // An open project has a Close button of its own on the start screen.
  assert.match(src, /className="recent-close"/);
  assert.match(src, /\/api\/p\/\$\{encodeURIComponent\(r\.id\)\}\/close/);
  assert.match(src, /title="Remove from this list\. Nothing is deleted or stopped/);
  assert.match(src, /className="accounts-button"[\s\S]*Claude accounts…<\/button>[\s\S]*Sign in or add the accounts projects use/);
  // The recent projects come before the choices, which come before everything else.
  assert.ok(src.indexOf('recent-projects') < src.indexOf('launcher-choices'));
});
