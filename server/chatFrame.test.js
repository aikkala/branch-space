// The chat's frame (chatFrame in chatPlacement.js): the open and the closed chat are drawn at the same place, so
// closing a moved or full-screen chat fades it out where it was instead of flashing at the built-in place on the left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chatFrame } from '../web/src/chatPlacement.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const box = { x: 700, y: 120, w: 420, h: 520 };

test('a moved chat is drawn in its box, fitted into the page', () => {
  const f = chatFrame({ box, area: { W: 1400, H: 900 } });
  assert.equal(f.className, ' floating');
  assert.deepEqual(f.style, { left: 700, top: 120, width: 420, height: 520, bottom: 'auto' });
  assert.deepEqual(f.shown, box);
  const small = chatFrame({ box, area: { W: 1000, H: 600 } });
  assert.deepEqual(small.shown, { x: 580, y: 80, w: 420, h: 520 }, 'pulled back inside a smaller page');
});

test('before the page is measured a moved chat is still drawn in its saved box, not at the built-in place', () => {
  const f = chatFrame({ box, area: null });
  assert.equal(f.className, ' floating');
  assert.deepEqual(f.style, { left: 700, top: 120, width: 420, height: 520, bottom: 'auto' });
});

test('while dragged it is drawn where the drag has it', () => {
  const live = { x: 10, y: 20, w: 400, h: 400 };
  assert.deepEqual(chatFrame({ box, liveBox: live, area: { W: 1400, H: 900 } }).shown, live);
  assert.equal(chatFrame({ box: null, liveBox: live }).className, ' floating', 'also when dragged out of the built-in place');
});

test('full screen, the built-in place and a phone', () => {
  assert.deepEqual(chatFrame({ box, full: true, area: { W: 1400, H: 900 } }), { className: ' full', style: undefined, shown: null });
  assert.deepEqual(chatFrame({ box: null }), { className: '', style: undefined, shown: null });
  assert.deepEqual(chatFrame({ box: null, belowBar: 90 }).style, { top: 98 }, 'below a wrapped top bar');
  assert.equal(chatFrame({ box: null, belowBar: 40 }).style, undefined, 'a one-row bar leaves the place from styles.css');
  assert.deepEqual(chatFrame({ box, full: true, phone: true }), { className: ' phone', style: undefined, shown: null });
});

test('the closed chat keeps the frame of the open one, and a moved or full-screen one only fades', () => {
  const chat = read('../web/src/ChatPanel.jsx');
  const closed = chat.split('\n').find((l) => l.includes('if (!branch) return'));
  assert.ok(closed, 'the closed chat returns early');
  assert.match(closed, /className=\{`chat\$\{frame\.className\} closed`\}/, 'it keeps the placement\'s classes');
  assert.match(closed, /style=\{frameStyle\}/, 'and its box');
  assert.match(chat, /<aside className=\{`chat\$\{frame\.className\}/, 'the open chat uses the same frame');
  const css = read('../web/src/styles.css');
  assert.match(css, /\.chat\.closed\.floating, \.chat\.closed\.full \{ transform: none; \}/, 'no slide to the left away from the built-in place');
  assert.match(css, /\.chat\.closed \{ transform: translateX\(-30px\); opacity: 0;/, 'the built-in place still slides and fades');
  assert.match(css, /\.app:has\(\.chat\.full:not\(\.closed\)\) \.console-win/, 'a closed full-screen chat does not lift the Console');
});

test('a closing chat keeps its last contents for the fade, then lets them go', () => {
  const chat = read('../web/src/ChatPanel.jsx');
  assert.match(chat, /export function ChatPanel\(props\)/, 'a wrapper holds the last open props');
  assert.match(chat, /<ChatPanelBody \{\.\.\.last\.current\} \{\.\.\.\{ open: false/, 'it renders them closed while fading');
  assert.match(chat, /setTimeout\(\(\) => setFading\(false\), FADE_MS\)/, 'and stops after the fade');
  assert.match(chat, /\$\{open \? '' : ' closed'\}/, 'the full chat takes the closed class');
});

test('a closed chat is hidden and inert once faded, keeping its contents', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const jsx = readFileSync(new URL('../web/src/ChatPanel.jsx', import.meta.url), 'utf8');
  assert.match(css, /\.chat\.closed \{ visibility: hidden; transition: [^}]*visibility 0s 0\.25s/);
  assert.match(css, /\.chat\.closed\.floating, \.chat\.closed\.full \{ transition: [^}]*visibility 0s 0\.25s/);
  assert.match(jsx, /inert=\{open \? undefined : ''\}/);
});
