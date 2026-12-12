// Run with: npm test
// How command output is shown (web/src/outputText.js): text size and wrapping, kept in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clampSize, DEFAULT_SIZE, keptSize, keptWrap, MAX_SIZE, MIN_SIZE, applyOutputText } from '../web/src/outputText.js';

const memory = (start = {}) => {
  const all = new Map(Object.entries(start));
  return { getItem: (k) => all.get(k) ?? null, setItem: (k, v) => all.set(k, v), removeItem: (k) => all.delete(k) };
};

test('the size is 12px unless kept, and always between 8 and 20', () => {
  assert.equal(keptSize(memory()), DEFAULT_SIZE);
  assert.equal(keptSize(memory({ 'branch-space:output-size': '15' })), 15);
  assert.equal(keptSize(memory({ 'branch-space:output-size': '99' })), MAX_SIZE);
  assert.equal(keptSize(memory({ 'branch-space:output-size': '2' })), MIN_SIZE);
  assert.equal(keptSize(memory({ 'branch-space:output-size': 'big' })), DEFAULT_SIZE);
  assert.equal(clampSize(12.4), 12);
});

test('long lines wrap unless the person turned it off', () => {
  assert.equal(keptWrap(memory()), true);
  assert.equal(keptWrap(memory({ 'branch-space:output-wrap': 'off' })), false);
});

test('the size and wrapping are put on the page as a variable and a marker', () => {
  const root = { style: { props: {}, setProperty(k, v) { this.props[k] = v; } }, dataset: {} };
  applyOutputText({ size: 14, wrap: false }, root);
  assert.equal(root.style.props['--output-size'], '14px');
  assert.equal(root.dataset.outputWrap, 'off');
});

test('the style sheet uses the variable and the marker, with no fixed colours added', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.run-output \{[^}]*font-size: var\(--output-size, 12px\)/);
  assert.match(css, /html\[data-output-wrap='off'\] \.run-output \{[^}]*white-space: pre;/);
});
