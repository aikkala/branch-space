import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const rule = (selector) => {
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, `no rule for ${selector}`);
  return css.slice(start, css.indexOf('}', start));
};

test('beside the open task list, the colour key lines up with the bottom of the list', () => {
  const listBottom = rule('.tasks').match(/[ ;]bottom: (\d+px)/)[1];
  for (const list of ['.tasks.win', '.tasks.win.beside-chat']) {
    assert.match(rule(`.app:has(${list}:not(.floating):not(.full)) .legend-key`), new RegExp(`bottom: ${listBottom};`));
  }
});

test('with the list closed the key stays above the Tasks button, and slides between the two places', () => {
  assert.match(rule('.legend-key'), /bottom: 62px;/);
  assert.match(rule('.legend-key'), /transition: left 0\.25s, bottom 0\.25s;/);
});
