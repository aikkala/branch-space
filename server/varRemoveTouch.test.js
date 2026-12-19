// Run with: npm test
// The ✕ that removes a variable (VarRows in web/src/RunVars.jsx) is big enough for a finger on a touch screen: at
// least 44px square, not just its 17px glyph (the phone tour flagged it on "Edit and run again").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const runVars = readFileSync(new URL('../web/src/RunVars.jsx', import.meta.url), 'utf8');

// The bodies of every `@media (pointer: coarse)` block (only those, not ones that also need a narrow screen).
const coarseBlocks = () => {
  const out = [];
  const re = /@media \(pointer: coarse\) \{/g;
  for (let m; (m = re.exec(css));) {
    let depth = 1, i = re.lastIndex;
    for (; i < css.length && depth; i++) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; }
    out.push(css.slice(re.lastIndex, i - 1));
  }
  return out;
};

test('the remove button of a variable row is the var-remove class', () => {
  assert.match(runVars, /className="var-remove"/);
});

test('on a touch screen the ✕ that removes a variable is at least 44px square', () => {
  const rule = coarseBlocks().map((b) => b.match(/\.var-row \.var-remove \{([^}]*)\}/)).find(Boolean);
  assert.ok(rule, 'a (pointer: coarse) rule for .var-row .var-remove');
  const px = (prop) => Number((rule[1].match(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`)) || [])[1]);
  assert.ok(px('min-width') >= 44, 'min-width at least 44px');
  assert.ok(px('min-height') >= 44, 'min-height at least 44px');
});
