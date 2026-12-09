import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
const themes = ['space', 'jungle', 'circuit', 'sewer'];

function themeBlock(t) {
  const start = css.indexOf(t === 'space' ? ':root, [data-theme="space"] {' : `[data-theme="${t}"] {`);
  assert.ok(start >= 0, t);
  return css.slice(start, css.indexOf('\n}', start));
}
const value = (block, name) => block.match(new RegExp(`\\s${name}:\\s*([^;]+);`))?.[1].trim();

function rgba(text) {
  if (text === 'transparent') return [0, 0, 0, 0];
  let m = text.match(/^#([0-9a-f]{6})$/i);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = text.match(/^rgba?\(([^)]+)\)$/);
  assert.ok(m, `not a colour: ${text}`);
  const p = m[1].split(',').map(Number);
  return [p[0], p[1], p[2], p[3] ?? 1];
}
const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)];
function luminance(rgb) {
  const [r, g, b] = rgb.map((c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('every theme has its own scrollbar colours, based on its button border colour', () => {
  const thumbs = new Set();
  for (const t of themes) {
    const b = themeBlock(t);
    const thumb = value(b, '--c-scroll-thumb'), hover = value(b, '--c-scroll-thumb-hover'), track = value(b, '--c-scroll-track');
    assert.ok(thumb && hover && track, `${t} lacks a scrollbar colour`);
    const [r, g, bl, a] = rgba(thumb), border = rgba(value(b, '--c-primary-border'));
    assert.deepEqual([r, g, bl], border.slice(0, 3), `${t}: thumb is not the button border colour`);
    assert.ok(a > 0 && a < 1, `${t}: thumb should be a little see-through`);
    assert.deepEqual(rgba(hover).slice(0, 3), [r, g, bl], `${t}: hover is another colour`);
    assert.ok(rgba(hover)[3] > a, `${t}: hover should be brighter`);
    thumbs.add(thumb);
  }
  assert.equal(thumbs.size, themes.length);
});

test('the thumb is easy to see and the track nearly invisible, in every theme', () => {
  for (const t of themes) {
    const b = themeBlock(t);
    for (const bgName of ['--bg', '--bg2', '--c-modal-bg']) {
      const bg = rgba(value(b, bgName)).slice(0, 3);
      const ratio = contrast(over(rgba(value(b, '--c-scroll-thumb')), bg), bg);
      assert.ok(ratio >= 2.2, `${t}: thumb on ${bgName} has contrast ${ratio.toFixed(2)}`);
      const track = contrast(over(rgba(value(b, '--c-scroll-track')), bg), bg);
      assert.ok(track < 1.2, `${t}: track stands out on ${bgName}`);
    }
  }
});

test('one set of rules styles every scrolling box, slim but easy to grab', () => {
  assert.match(css, /\* \{ scrollbar-width: thin; scrollbar-color: var\(--c-scroll-thumb\) var\(--c-scroll-track\); \}/);
  const size = css.match(/\n::-webkit-scrollbar \{ width: (\d+)px; height: (\d+)px; \}/);
  assert.ok(size, 'no ::-webkit-scrollbar size');
  for (const px of size.slice(1).map(Number)) assert.ok(px >= 8 && px <= 10, `${px}px`);
  assert.match(css, /\n::-webkit-scrollbar-track[^{]*\{ background: var\(--c-scroll-track\)/);
  assert.match(css, /\n::-webkit-scrollbar-thumb \{ background: var\(--c-scroll-thumb\); border-radius: \d+px/);
  assert.match(css, /\n::-webkit-scrollbar-thumb:hover[^{]*\{ background: var\(--c-scroll-thumb-hover\)/);
});

test('bars hidden on purpose stay hidden', () => {
  assert.match(css, /\.settings-tabs \{ scrollbar-width: none; \}/);
  assert.match(css, /\.win-dock \{[^}]*scrollbar-width: none;/);
  assert.match(css, /\.settings-tabs::-webkit-scrollbar, \.win-dock::-webkit-scrollbar \{ display: none; \}/);
  // The global rule must be weaker than a class, so `scrollbar-width: none` on a class still wins.
  assert.ok(!/(^|\n)\s*\*\s*\{[^}]*!important/.test(css.slice(css.indexOf('@supports not selector(::-webkit-scrollbar)'))));
});
