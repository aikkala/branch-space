import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../web/src/ChatPanel.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

test('the chat\'s Send button carries the fixed-width class', () => {
  assert.match(panel, /<button type="submit" className="primary chat-send"/);
});

test('the Send button keeps one width and one line whatever its label', () => {
  const rule = css.match(/\.chat-actions button\.chat-send \{([^}]*)\}/);
  assert.ok(rule, 'a .chat-actions button.chat-send rule exists');
  assert.match(rule[1], /min-width: 7em/);
  assert.match(rule[1], /text-align: center/);
  assert.match(rule[1], /white-space: nowrap/);
});
