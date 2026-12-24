import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WINDOW_LAYERS, WINDOW_Z_BASE, bringForward, windowZ } from '../web/src/windowOrder.js';

// The project page's movable windows (the chat, the branch/commit panel, the task list and the Console) used to be
// layered in a fixed order: the Console always covered the chat, even after the chat was clicked. Now whichever one
// is pressed, typed in, moved or opened comes to the top, like windows on a desktop. And the top bar's menus (the
// project chooser, "More", usage, the queue) used to open behind the windows, as the bar's own z-index capped them.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a fresh page keeps the old layering: the chat at the bottom, the Console on top', () => {
  assert.deepEqual(WINDOW_LAYERS, ['chat', 'panel', 'tasks', 'console']);
  assert.equal(windowZ(WINDOW_LAYERS, 'chat'), 7);
  assert.equal(windowZ(WINDOW_LAYERS, 'console'), 10);
});

test('the window brought forward goes on top; the others keep their order below it', () => {
  const order = bringForward(WINDOW_LAYERS, 'chat');
  assert.deepEqual(order, ['panel', 'tasks', 'console', 'chat']);
  assert.ok(windowZ(order, 'chat') > windowZ(order, 'console'), 'the clicked chat is above the Console');
  assert.deepEqual(bringForward(order, 'tasks'), ['panel', 'console', 'chat', 'tasks']);
});

test('bringing forward the window already on top changes nothing (so the page is not drawn again)', () => {
  const order = bringForward(WINDOW_LAYERS, 'panel');
  assert.equal(bringForward(order, 'panel'), order);
  assert.equal(bringForward(order, 'not-a-window'), order);
});

test('every window stays inside the band the windows use (7–10), below menus, dialogs, messages and the dock', () => {
  let order = WINDOW_LAYERS;
  for (const name of ['console', 'chat', 'tasks', 'panel', 'chat', 'console', 'panel']) {
    order = bringForward(order, name);
    const zs = WINDOW_LAYERS.map((n) => windowZ(order, n));
    assert.deepEqual([...zs].sort((a, b) => a - b), [7, 8, 9, 10], 'each window has its own z-index, 7 to 10');
    assert.equal(windowZ(order, name), WINDOW_Z_BASE + WINDOW_LAYERS.length - 1);
  }
  assert.equal(windowZ(order, 'cs-panel'), null, 'a window not in the order keeps its own');
  const css = read('../web/src/styles.css');
  const z = (sel) => Number(css.match(new RegExp(`\\n${sel.replace(/[.]/g, '\\.')} \\{[^}]*z-index: (\\d+)`))?.[1]);
  for (const sel of ['.backdrop', '.toasts', '.win-dock', '.project-menu', '.usage-menu', '.queue-list', '.tb-more-menu']) {
    assert.ok(z(sel) > 10, `${sel} is above every window (${z(sel)})`);
  }
});

test('the windows take their z-index from the order, falling back to the old numbers', () => {
  const css = read('../web/src/styles.css');
  const block = (sel) => css.match(new RegExp(`\\n${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
  assert.match(block('.chat'), /z-index: var\(--win-z, 7\)/);
  assert.match(block('.panel'), /z-index: var\(--win-z, 6\)/);
  assert.match(block('.tasks'), /z-index: var\(--win-z, 8\)/);
  assert.match(block('.console-win'), /z-index: var\(--win-z, 10\)/);
  // Full screen and the phone and narrow-page layouts keep their own numbers.
  assert.match(block('.chat.full'), /z-index: 15/);
  assert.match(block('.win.full'), /z-index: 15/);
  // (Only while the full-screen chat is open: closed, it keeps its classes as it fades, see chatFrame.)
  assert.match(css, /\.app:has\(\.chat\.full:not\(\.closed\)\) \.console-win \{ z-index: 16; \}/);
});

test('each of the four windows takes part, and the page keeps the order in its own state', () => {
  assert.match(read('../web/src/ChatPanel.jsx'), /useWindowLayer\('chat', panelRef\)/);
  const side = read('../web/src/SidePanel.jsx');
  assert.equal((side.match(/<Window as="aside" className="panel"[^>]*layer="panel"/g) ?? []).length, 4, 'every kind of side panel');
  assert.match(read('../web/src/TasksPanel.jsx'), /<Window[^>]*layer="tasks"/);
  assert.match(read('../web/src/ConsoleWindow.jsx'), /<Window[^>]*layer="console" restoreKey=\{focus\}/);
  const win = read('../web/src/Window.jsx');
  assert.match(win, /onPointerDownCapture: raise, onFocusCapture: raise/, 'pressing or focusing anywhere in it, also on a resize grip');
  const app = read('../web/src/App.jsx');
  assert.match(app, /useState\(WINDOW_LAYERS\)/);
  assert.match(app, /<WindowOrder\.Provider value=\{windowStack\}>/);
});

test('the top bar comes above the windows only while one of its menus (or a dialog in it) is open', () => {
  const css = read('../web/src/styles.css');
  assert.match(css, /\n\.topbar \{[^}]*z-index: 5;/, 'closed, the bar stays under the windows');
  const open = css.match(/\n\.topbar:has\(([^)]*)\) \{ z-index: (\d+); \}/);
  assert.ok(open, 'a rule lifts the bar while a menu is open');
  for (const menu of ['.project-menu', '.tb-more-menu.open', '.usage-menu', '.queue-list']) assert.ok(open[1].includes(menu), menu);
  assert.ok(Number(open[2]) > 17, 'above every window, also full-page Consoles and phone sheets');
  assert.match(css, /\n\.topbar:has\(\.backdrop:not\(\.minimised\)\) \{ z-index: 20; \}/);
});

test('menus opened inside a window are drawn outside it, so no window covers them whatever the order', () => {
  // The Console's "Split" and tab menus: drawn into the page itself, fixed in place, above every window.
  for (const file of ['ConsoleSplit.jsx', 'ConsoleTabRow.jsx']) {
    const src = read(`../web/src/${file}`);
    assert.match(src, /createPortal\(/, `${file} draws its menu outside the window`);
    assert.match(src, /className="dep-menu /, `${file}'s menu is a .dep-menu`);
  }
  const css = read('../web/src/styles.css');
  assert.match(css, /\n\.dep-menu \{\s*position: fixed; z-index: 40;/);
});
