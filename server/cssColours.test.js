// Run with: npm test — no colour is written straight into a rule in web/src/styles.css: colours live in the CSS
// variables (custom properties, set per theme), so a new raw colour can't quietly break the light theme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');

const RAW = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/g;
const NAMED = /\b(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink|silver|gold|cyan|magenta)\b/;
const COLOUR_PROP = /(?:^|[\s;{])(?:color|background(?:-color|-image)?|border(?:-[a-z]+)*(?:-color)?|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|caret-color|accent-color|text-decoration-color|column-rule-color|scrollbar-color)\s*:/;

// Raw colours outside variable declarations: comments and `--name: value;` declarations are removed first.
// A mask only uses a colour's opacity, so `#000` in mask(-image) gradients is fine.
export function rawColours(source) {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const found = [];
  noComments.split('\n').forEach((line, i) => {
    const text = line
      .replace(/--[\w-]+\s*:[^;{}]*;?/g, ' ')
      .replace(/(?:-webkit-)?mask(?:-image)?\s*:[^;}]*/g, ' ');
    const named = text.split(';').some((decl) => COLOUR_PROP.test(decl) && NAMED.test(decl.replace(/var\([^)]*\)/g, '')));
    if (text.match(RAW) || named) found.push(`${i + 1}: ${line.trim().slice(0, 100)}`);
  });
  return found;
}

test('styles.css has no colour written straight into a rule, outside the variable blocks', () => {
  assert.deepEqual(rawColours(css), [], 'use a CSS variable (set for every theme, the light one too) instead');
});

test('the colour check itself sees raw colours and leaves variables, masks and comments alone', () => {
  assert.equal(rawColours('.a { color: #fff; }').length, 1);
  assert.equal(rawColours('.a { box-shadow: 0 0 2px rgba(0,0,0,.4); }').length, 1);
  assert.equal(rawColours('.a { border: 1px solid white; }').length, 1);
  assert.equal(rawColours('.a { background: hsl(10 20% 30%); }').length, 1);
  assert.deepEqual(rawColours(':root { --c-x: #fff; --c-y: rgba(0,0,0,.5); }'), []);
  assert.deepEqual(rawColours('[data-theme="x"] {\n  --c-x: #fff;\n  --c-y: rgba(0,0,0,.5);\n}'), []);
  assert.deepEqual(rawColours('.a { color: var(--c-x, #fff); }').length, 1);
  assert.deepEqual(rawColours('.a { mask-image: linear-gradient(#000, transparent); }'), []);
  assert.deepEqual(rawColours('/* color: #fff; */ .a { color: var(--text); content: "white"; }'), []);
});
