import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../web/src/ChatPanel.jsx', import.meta.url), 'utf8');

test('the chat starts below the top bar\'s real height, as the Console does', () => {
  assert.match(src, /querySelector\('\.branch-topbar'\)/);
  assert.match(src, /belowBar \+ 8/);
  assert.match(src, /new ResizeObserver\(measure\)/);
});
