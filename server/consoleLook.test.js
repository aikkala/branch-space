// Run with: npm test
// How the chat's consoles look (web/src): one row per console, "busy" rather than "free", a quiet finished line, dark
// typing boxes, and the tall Consoles button along the chat's right side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const consoles = read('Consoles.jsx');
const chat = read('ChatPanel.jsx');
const css = read('styles.css');
const rule = (selector) => css.split('\n').find((line) => line.startsWith(selector)) ?? '';

test('a console is described once, on its tab, which says "busy" only while something runs', () => {
  assert.doesNotMatch(consoles, /term-tab-head|>free</);
  assert.match(consoles, /\{busy && <span className="term-busy"[^\n]*>busy<\/span>\}/);
});

test('how a command ended sits in its upper right corner, grey when it went well', () => {
  assert.equal(consoles.match(/<RunState /g).length, 2, 'your commands and Claude\'s');
  assert.match(rule('.console-state.term-when {'), /margin-left: auto/);
  assert.match(rule('.console-state.term-when.ok'), /var\(--muted\)/);
});

test('the consoles\' typing boxes have the chat\'s dark background', () => {
  for (const selector of ['.chat-input textarea', '.term-input input {', '.term-typeinto input[type="text"]', '.term-rename input', '.console-password input']) {
    const at = css.indexOf(`\n${selector}`);
    assert.ok(at >= 0, selector);
    assert.match(css.slice(at, css.indexOf('}', at)), /background: var\(--c-field-bg\)/, selector);
  }
});

test('Consoles is a tall button with an icon along the chat\'s right side', () => {
  assert.match(chat, /className=\{`chat-consoles-edge[\s\S]{0,600}<TypeIcon type="terminal" \/>/);
  assert.doesNotMatch(chat, /chat-consoles-toggle/);
  const at = css.indexOf('.chat button.chat-consoles-edge {');
  assert.match(css.slice(at, css.indexOf('}', at)), /top: 0; bottom: 0; right: 0/);
});
