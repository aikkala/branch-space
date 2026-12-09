import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const themes = ['space', 'jungle', 'circuit', 'sewer'];
const vars = ['--c-primary', '--c-primary-border', '--c-primary-hover', '--c-focus', '--c-switch-on'];

test('every theme sets its own button and highlight colours', () => {
  const values = {};
  for (const t of themes) {
    const start = css.indexOf(t === 'space' ? ':root, [data-theme="space"] {' : `[data-theme="${t}"] {`);
    assert.ok(start >= 0, t);
    const block = css.slice(start, css.indexOf('\n}', start));
    values[t] = vars.map((v) => {
      const m = block.match(new RegExp(`${v}:\\s*([^;]+);`));
      assert.ok(m, `${t} lacks ${v}`);
      return m[1];
    }).join('|');
  }
  assert.equal(new Set(Object.values(values)).size, themes.length);
});

test('buttons and focus rings use the theme variables, not fixed blue', () => {
  assert.ok(!/#5c7cfa;\s*outline-offset|solid #5c7cfa/.test(css));
  assert.match(css, /button\.primary \{ background: var\(--c-primary\)/);
});
