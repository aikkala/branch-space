// Run with: npm test
// How the shared Console looks (web/src): a window of its own, apart from the chat, with a tab per job and
// its runs as a history, one "Run again" in its top bar whose menu holds "Run again on another branch…" and "Edit and run again…", "+ New job", closed tabs to reopen; "Move to
// Console" on a chat's job card; plain words ("commit", never "version"); and the old terminals gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const panel = read('Console.jsx');
const chat = read('ChatPanel.jsx');
const card = read('ChatRun.jsx');
const css = read('styles.css');

test('the Console is a window of its own, not a panel inside the chat', () => {
  const win = read('ConsoleWindow.jsx');
  assert.match(win, /useWindow\(\{ id: 'console', name: 'console'/, 'a movable window that remembers its place');
  assert.match(win, /<Window as="aside" className=\{`console-win[^]*win=\{win\}[^]*follow=\{follow\}/);
  assert.match(win, /followChatBox\(/, 'a resized Console next to the chat follows it');
  assert.match(win, /const ConsoleContents = memo\(Console\)/, 'the window holds the Console (memoised, so moving the window alone doesn\'t redraw it)');
  assert.match(win, /<ConsoleContents tabs=\{tabs\}/);
  assert.match(win, /besideChatBox\(/, 'put beside the chat until moved');
  assert.match(win, /Back to chat/, 'a way back on a phone or narrow screen');
  assert.doesNotMatch(panel, /<Window\b/, 'the Console itself is only what goes inside the window');
  // Nothing of the old panel is left in the chat: no Console, no tall button on its edge, no divider, no wider chat.
  assert.doesNotMatch(chat, /<Console\b|chat-consoles|ConsolesDivider|withConsolesBox|TypeIcon/);
  assert.equal(existsSync(new URL('../web/src/ConsolesDivider.jsx', import.meta.url)), false);
  assert.doesNotMatch(read('chatPlacement.js'), /withConsolesBox|ConsolesWidth/);
  assert.doesNotMatch(css, /chat-consoles|with-consoles|chat-split/);
  assert.match(css, /\.console-win \{/);
});

test('the top bar has a Console button beside "Chat with Claude" that opens and closes the window and says what runs', () => {
  const app = read('App.jsx');
  const chatButton = app.lastIndexOf("'Chat with Claude'", app.indexOf('consoles-toggle'));
  const consoleButton = app.indexOf('consoles-toggle');
  assert.ok(chatButton > 0 && consoleButton > chatButton && consoleButton - chatButton < 600, 'right after the chat button');
  const button = app.slice(consoleButton, app.indexOf('</button>', consoleButton));
  assert.match(button, /consoleOpen \? setConsoleOpen\(false\) : showConsoleTab\(null\)/);
  assert.match(button, /runningMark\(consoleRunningNow\)/);
  assert.match(app, /<ConsoleWindow[^]*onClose=\{\(\) => setConsoleOpen\(false\)\}/);
  // Whatever brings up the Console opens its window on the tab, without opening the chat.
  const show = app.slice(app.indexOf('const showConsoleTab'), app.indexOf('const showConsolePage'));
  assert.match(show, /setConsoleOpen\(true\)/);
  assert.match(show, /setConsoleLook\(run \? \{ tab, run \} : tab\)/, 'the tab, or one run of it (see Console\'s `look`)');
  assert.doesNotMatch(show, /openChat/);
  assert.match(app, /onShowConsole=\{showConsoleTab\}/);
  assert.match(app, /onPage=\{showConsolePage\}/);
  // The chat hands "Keep as a job", a job's line and web pages to the page.
  assert.match(chat, /showTab\(res\.tab\?\.id\)/);
  assert.match(chat, /const showTab = \(id\) => onShowConsole\?\.\(/);
  assert.match(chat, /const openPage = \(p\) => onPage\?\.\(/);
});

test('a tab offers Run again (with another branch and Edit and run again in its menu) and Close; runs show as a history; New job and Closed are there', () => {
  for (const words of ['<RerunMenu ', 'Close tab', '+ New job', 'Closed (', 'Run {i + 1}']) assert.ok(panel.includes(words), words);
  const menu = read('RerunMenu.jsx');
  for (const words of ["'Run again'", "'Run again on another branch…'", "'Edit and run again…'"]) assert.ok(menu.includes(words), words);
  assert.doesNotMatch(panel, /Re-run/);
  assert.match(panel, /<JobInput job=\{run\}(?: quiet=\{[^}]+\})? \/>/, 'a running job can still be typed to (in its Terminal view too)');
  assert.match(panel, /\/stop`/);
  assert.match(card, /Keep as a job/);
  assert.match(card, /<MovedLine m=\{m\} state=\{tabState\} onShowTab=\{onShowTab\} \/>/);
});

test('the Console speaks of commits, never versions', () => {
  for (const text of [panel, read('consoleTabs.js')]) {
    const words = [...text.matchAll(/'([^'\n]*)'|`([^`\n]*)`|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? m[3]).join('\n');
    // (Another project's version is named as its picker names it: "which version to use".)
    assert.doesNotMatch(words.replace(/which version to use/g, ''), /(?<![\w-])version(?![\w-])/i);
  }
});

test('the old terminals are gone: no real terminals, no full terminal, no "Let Claude see what I run here"', () => {
  for (const gone of ['Consoles.jsx', 'LiveTerminal.jsx', 'FullTerminal.jsx', 'termBlocks.js']) assert.equal(existsSync(new URL(`../web/src/${gone}`, import.meta.url)), false, gone);
  for (const gone of ['shell.js', 'askpass.js']) assert.equal(existsSync(new URL(`./${gone}`, import.meta.url)), false, gone);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies ?? {}).some((d) => d.includes('xterm')), false);
  assert.doesNotMatch(chat + panel, /Let Claude see what I run here|Full terminal/);
  assert.doesNotMatch(css, /\.liveterm|\.fullterm/);
});

test('the tab\'s top bar holds how it stands, Stop, Run again (with its menu), Close and Expand, above the output', () => {
  const top = panel.indexOf('className="console-run-top"');
  const output = panel.indexOf('<JobOutput', top);
  assert.ok(top > 0 && output > top);
  const bar = panel.slice(top, panel.indexOf('</div>\n      {error && <span className="error small">', top));
  for (const words of ['card.state', "'Stop'", "'Run again'", '<RerunMenu ', "way === 'edit'", 'Close tab', "'Expand'"]) assert.ok(bar.includes(words), words);
  // Expand lets the output fill the Console.
  assert.match(panel, /<JobOutput [^>]*fill=\{expanded\}/);
  assert.match(css, /\.console-tab\.expanded \.console-job \{ flex: 1 1 auto/);
});
