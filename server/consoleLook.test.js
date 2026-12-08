// Run with: npm test
// How the shared Console looks (web/src): one panel beside the chat (not a window of its own) with a tab per job and
// its runs as a history, "Run again", "Run again on…" and "Edit and run again" in its top bar, "+ New job", closed tabs to reopen; "Move to
// Console" on a chat's job card; plain words ("version", never "commit"); and the old terminals gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const panel = read('Console.jsx');
const chat = read('ChatPanel.jsx');
const card = read('ChatRun.jsx');
const css = read('styles.css');

test('the Console is a panel beside the chat, behind the tall button along its right side', () => {
  assert.match(chat, /<Console tabs=\{consoleTabs\}/);
  assert.match(chat, /className=\{`chat-consoles-edge[\s\S]{0,600}<TypeIcon type="terminal" \/>/);
  assert.doesNotMatch(panel, /<Window\b/, 'not a separate window');
  const at = css.indexOf('.chat button.chat-consoles-edge {');
  assert.match(css.slice(at, css.indexOf('}', at)), /top: 0; bottom: 0; right: 0/);
});

test('a tab offers Run again, Run again on…, Edit and run again and Close; runs show as a history; New job and Closed are there', () => {
  for (const words of ['Run again', 'Run again on…', 'Edit and run again…', 'Close tab', '+ New job', 'Closed (', 'Run {i + 1}']) assert.ok(panel.includes(words), words);
  assert.doesNotMatch(panel, /Re-run/);
  assert.match(panel, /<JobInput job=\{run\} \/>/, 'a running job can still be typed to');
  assert.match(panel, /\/stop`/);
  assert.match(card, /Move to Console/);
  assert.match(card, /<MovedLine m=\{m\} onShowTab=\{onShowTab\} \/>/);
});

test('the Console speaks of versions, never commits', () => {
  for (const text of [panel, read('consoleTabs.js')]) {
    const words = [...text.matchAll(/'([^'\n]*)'|`([^`\n]*)`|>([^<>{}\n]+)</g)].map((m) => m[1] ?? m[2] ?? m[3]).join('\n');
    assert.doesNotMatch(words, /\bcommit/i);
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

test('the tab\'s top bar holds how it stands, Stop, Run again, Edit and run again, Close and Expand, above the output', () => {
  const top = panel.indexOf('className="console-run-top"');
  const output = panel.indexOf('<JobOutput', top);
  assert.ok(top > 0 && output > top);
  const bar = panel.slice(top, panel.indexOf('</div>\n      {editing', top));
  for (const words of ['card.state', "'Stop'", "'Run again'", 'Edit and run again…', 'Close tab', "'Expand'"]) assert.ok(bar.includes(words), words);
  // Expand lets the output fill the Console.
  assert.match(panel, /<JobOutput [^>]*fill=\{expanded\}/);
  assert.match(css, /\.console-tab\.expanded \.console-job \{ flex: 1 1 auto/);
});
