import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The usage limits menu opens inside the top bar's .tb-item, which keeps buttons on one line (white-space: nowrap).
// Without its own rule the menu's explanations ran off the side of the window instead of wrapping.
test('the usage limits menu wraps its text and stays within the screen', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.tb-item \{[^}]*white-space: nowrap/, 'the top bar items still keep to one line');
  const block = css.match(/\n\.usage-menu \{([^}]*)\}/);
  assert.ok(block, 'styles.css has a .usage-menu block');
  assert.match(block[1], /white-space: normal/);
  assert.match(block[1], /max-width: calc\(100vw/);
});
