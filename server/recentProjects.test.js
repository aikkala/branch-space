// Run with: npm test — which projects the start screen's "Recent projects" section lists
// (web/src/recentProjects.js, used by web/src/Launcher.jsx) and how its account picker shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recentLine, recentRows, RECENT_SHOWN } from '../web/src/recentProjects.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, 'web', 'src', f), 'utf8');

const rec = (n, extra = {}) => ({ path: `/p/${n}`, name: n, openedAt: 1000 - n.charCodeAt(0), exists: true, remote: `git@x:${n}.git`, openId: null, account: 'default', ...extra });

test('nothing to show when there are no open or recent projects', () => {
  assert.deepEqual(recentRows({ open: [], recent: [] }), { rows: [], hidden: 0 });
  assert.deepEqual(recentRows({}), { rows: [], hidden: 0 });
});

test('recent projects are listed newest first, about five, with the rest behind "Show all"', () => {
  const recent = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => rec(n));
  recent.reverse(); // not in order on purpose
  const { rows, hidden } = recentRows({ open: [], recent });
  assert.deepEqual(rows.map((r) => r.name), ['a', 'b', 'c', 'd', 'e'].slice(0, RECENT_SHOWN));
  assert.equal(hidden, 2);
  const all = recentRows({ open: [], recent }, true);
  assert.equal(all.rows.length, 7);
  assert.equal(all.hidden, 0);
});

test('open projects always show, at the top, even when missing from the recent list', () => {
  const recent = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => rec(n));
  const open = [{ id: 'x1', path: '/p/zz', name: 'zz', busy: 2, remote: null, account: 'work' }, { id: 'x2', path: '/p/f', name: 'f', busy: 0, remote: 'git@x:f.git' }];
  const { rows, hidden } = recentRows({ open, recent });
  assert.deepEqual(rows.map((r) => r.name), ['zz', 'f', 'a', 'b', 'c']);
  assert.equal(hidden, 2); // d and e
  assert.equal(rows[0].open, true);
  assert.equal(rows[0].recent, false, 'not on the list, so no ×');
  assert.equal(rows[1].recent, true);
  assert.equal(rows.filter((r) => r.name === 'f').length, 1, 'an open project that is also recent shows once');
  assert.equal(rows[0].id, 'x1');
});

test('many open projects are all shown, however many there are', () => {
  const open = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n, i) => ({ id: `i${i}`, path: `/p/${n}`, name: n, busy: 0 }));
  const { rows, hidden } = recentRows({ open, recent: [rec('z')] });
  assert.equal(rows.length, 7);
  assert.equal(hidden, 1);
});

test('the line under the name: Claude working, the remote or folder, or that the folder is gone', () => {
  assert.equal(recentLine({ exists: true, busy: 3, open: true, path: '/p/a', remote: 'r' }), 'Claude is working (3)');
  assert.equal(recentLine({ exists: true, busy: 0, open: true, path: '/p/a', remote: 'git@x:a.git' }), 'git@x:a.git');
  assert.equal(recentLine({ exists: true, busy: 0, open: true, path: '/p/a', remote: null }), '/p/a');
  assert.equal(recentLine({ exists: true, busy: 0, open: false, path: '/p/a', remote: null }), 'no remote repository');
  assert.equal(recentLine({ exists: false, busy: 0, open: false, path: '/p/a' }), 'folder no longer there');
});

test('the start screen: account picker only with more than one usable account, beside the link in the card\'s button row, not on it', () => {
  const src = read('Launcher.jsx');
  assert.match(src, /usableAccounts\(info\.accounts\)\?\.length \?\? 0\) > 1/);
  const row = src.slice(src.indexOf('className={`recent-row'), src.indexOf('</li>', src.indexOf('className={`recent-row')));
  // The picker is next to the link that opens the project, never inside it (a click on it must not open the project):
  // it is in the row of the project's own buttons, before Close or Remove from list.
  assert.match(row, /<\/a>\s*\) : \(\s*<button[\s\S]*<\/button>\s*\)\}\s*<div className="recent-actions">\s*\{r\.exists && picker\(r\)\}/);
  assert.ok(row.indexOf('picker(r)') < row.indexOf('recent-close') && row.indexOf('recent-close') < row.indexOf('recent-forget'));
  assert.match(src, /quiet/);
  // The other place (Settings) keeps its own look.
  assert.match(read('Accounts.jsx'), /className="no-label"/);
});

test('the quiet picker uses colour variables and has phone-sized tap targets', () => {
  const css = fs.readFileSync(path.join(root, 'web', 'src', 'styles.css'), 'utf8');
  const quiet = css.slice(css.indexOf('.account-picker.quiet {'), css.indexOf('.accounts > p'));
  assert.doesNotMatch(quiet, /#[0-9a-f]{3,6}\b|rgba?\(/i, 'no colours written inline');
  assert.match(css, /\.recent-actions \.account-picker\.quiet \{[^}]*min-height: 44px/);
  assert.match(css, /\.recent-close, \.recent-forget \{ min-height: 44px/);
});
