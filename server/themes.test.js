// Run with: npm test — checks the themes chosen in Settings and the line shapes they draw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES, DEFAULT_THEME, themeById, loadTheme, saveTheme, vineLeaves, applyTheme, themeTone, systemDefaultTheme, followSystemTheme } from '../web/src/themes.js';
import { flowPath, mergePath, DX } from '../web/src/layout.js';

const memory = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
};

test('there is a space, jungle, circuit board and sewer theme, each dark and light, space being the default', () => {
  assert.deepEqual(THEMES.map((t) => t.id),
    ['space', 'space-light', 'jungle', 'jungle-light', 'circuit', 'circuit-light', 'sewer', 'sewer-light']);
  assert.equal(themeById('circuit-light').name, 'Circuit board (light)');
  assert.equal(themeById('space-light').name, 'Space (light)');
  assert.equal(themeById('jungle-light').name, 'Jungle (light)');
  assert.equal(themeById('sewer-light').name, 'Sewer (light)');
  assert.equal(DEFAULT_THEME, 'space');
  for (const t of THEMES) assert.ok(t.name && t.description && t.shape && t.backdrop, t.id);
});

test('each light theme draws like its dark version: the same line shape, backdrop and leaves', () => {
  const light = THEMES.filter((t) => t.light);
  assert.deepEqual(light.map((t) => t.id), ['space-light', 'jungle-light', 'circuit-light', 'sewer-light']);
  for (const t of light) {
    const dark = themeById(t.id.replace(/-light$/, ''));
    assert.notEqual(dark.id, t.id);
    assert.ok(!dark.light, `${dark.id} is dark`);
    assert.equal(t.shape, dark.shape, t.id);
    assert.equal(t.backdrop, dark.backdrop, t.id);
    assert.equal(Boolean(t.leaves), Boolean(dark.leaves), t.id);
  }
  assert.equal(themeById('jungle-light').leaves, true);
});

test('a light theme puts data-tone="light" on the page, a dark one "dark", and says which theme it now is', () => {
  const doc = { documentElement: { dataset: {} } };
  const events = [];
  const win = { dispatchEvent: (e) => events.push(e) };
  for (const t of THEMES) {
    applyTheme(t.id, doc, win);
    assert.equal(doc.documentElement.dataset.theme, t.id);
    assert.equal(doc.documentElement.dataset.tone, t.light ? 'light' : 'dark', t.id);
    assert.equal(themeTone(t.id), t.light ? 'light' : 'dark');
    assert.equal(events.at(-1).type, 'branch-space-theme');
    assert.equal(events.at(-1).detail, t.id);
  }
  applyTheme('sewer-light', doc, win);
  applyTheme('nope', doc, win);
  assert.deepEqual(doc.documentElement.dataset, { theme: 'space', tone: 'dark' }, 'an unknown theme is the default, dark');
  assert.equal(themeTone('space-light'), 'light');
  applyTheme('space', undefined, win); // no page (tests, the server): nothing to do
});

test('an unknown or missing theme falls back to the default', () => {
  assert.equal(themeById('nope').id, 'space');
  assert.equal(themeById(undefined).id, 'space');
  assert.equal(loadTheme(memory()), 'space');
  assert.equal(loadTheme(memory({ 'branch-space:theme': 'gone' })), 'space');
  assert.equal(loadTheme(undefined), 'space');
  assert.equal(loadTheme({ getItem: () => { throw new Error('blocked'); } }), 'space');
});

test('the light theme can be chosen and loads again', () => {
  const s = memory();
  assert.equal(saveTheme('circuit-light', s), 'circuit-light');
  assert.equal(s.map.get('branch-space:theme'), 'circuit-light');
  assert.equal(loadTheme(s), 'circuit-light');
  const t = themeById(loadTheme(s));
  assert.equal(t.shape, 'trace', 'its wires bend like the dark circuit board');
  assert.equal(t.backdrop, 'circuit');
});

test('a chosen theme is remembered', () => {
  const s = memory();
  assert.equal(saveTheme('sewer', s), 'sewer');
  assert.equal(loadTheme(s), 'sewer');
  assert.equal(saveTheme('bogus', s), 'space', 'unknown ids are stored as the default');
});

test('every theme sets the same colours and line settings in styles.css', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  const varsOf = (id) => {
    const m = css.match(new RegExp(`\\[data-theme="${id}"\\] \\{([^}]*)\\}`));
    assert.ok(m, `styles.css has a block for ${id}`);
    return [...m[1].matchAll(/(--[\w-]+):/g)].map((x) => x[1]).sort();
  };
  const space = varsOf('space');
  assert.ok(space.includes('--line-core-width') && space.includes('--c-default'));
  for (const t of THEMES) assert.deepEqual(varsOf(t.id), space, `${t.id} sets the same variables as space`);
});

const points = [{ x: 0, y: 0 }, { x: 200, y: 78 }];

test('the space and jungle lines bend in a smooth curve; others square off', () => {
  assert.equal(flowPath(points), flowPath(points, 'curve'));
  assert.match(flowPath(points, 'curve'), /C/);
  const trace = flowPath(points, 'trace');
  assert.doesNotMatch(trace, /[CQ]/, 'a wire is all straight pieces');
  const pipe = flowPath(points, 'pipe');
  assert.match(pipe, /Q/, 'a pipe has rounded elbows');
  for (const d of [trace, pipe]) {
    assert.ok(d.startsWith('M0,0'), d);
    assert.ok(d.endsWith(' L200,78'), `${d} ends where the line ends`);
    assert.ok(d.includes(`${DX / 2},`), `${d} turns halfway into the bend`);
  }
});

test('a wire turns with 45° corners', () => {
  const nums = flowPath(points, 'trace').match(/-?[\d.]+/g).map(Number);
  const pts = [];
  for (let i = 0; i < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  for (let i = 1; i < pts.length; i++) {
    const dx = Math.abs(pts[i].x - pts[i - 1].x);
    const dy = Math.abs(pts[i].y - pts[i - 1].y);
    assert.ok(dx === 0 || dy === 0 || Math.abs(dx - dy) < 1e-9, `segment ${i} is straight across, up/down or at 45°`);
  }
});

test('merge strands and drag lines going backwards still draw in every shape', () => {
  for (const shape of ['curve', 'trace', 'pipe']) {
    assert.doesNotMatch(mergePath({ x: 0, y: 0 }, { x: 128, y: -78 }, shape), /NaN/);
    assert.doesNotMatch(mergePath({ x: 100, y: 0 }, { x: 20, y: 50 }, shape), /NaN/);
    assert.equal(mergePath({ x: 0, y: 0 }, { x: 100, y: 0 }, shape).includes('NaN'), false);
  }
});

test('vine leaves grow along straight stretches, alternating sides, never on a bend', () => {
  const leaves = vineLeaves([{ x: 0, y: 0 }, { x: 300, y: 78 }], { dx: 64 });
  assert.ok(leaves.length >= 5);
  for (const l of leaves) {
    assert.equal(l.y, 78);
    assert.ok(l.x > 64 && l.x < 300, `leaf at ${l.x} is past the bend and before the end`);
  }
  leaves.slice(1).forEach((l, i) => assert.equal(l.side, -leaves[i].side));
  assert.deepEqual(vineLeaves([{ x: 0, y: 0 }]), []);
});

// The colours every theme shares (`:root, [data-theme]` blocks) are picked for a dark page. The shared light layer
// (`:root[data-tone="light"]`) must turn each of them around, or a pale colour meant for a dark page shows on a light
// one; and each light theme's own page block must set every tint that layer takes from it.
const cssText = () => readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const blockOf = (css, selector) => {
  const all = [...css.matchAll(/(?<=^|\})\s*([^{}]+?)\s*\{([^}]*)\}/g)].filter((m) => m[1].trim() === selector);
  return all.map((m) => Object.fromEntries([...m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((d) => [d[1], d[2].trim()])));
};

test('the light layer sets every shared colour, except those only shown on the dark output', () => {
  const css = cssText();
  const COLOUR = /#[0-9a-f]{3,8}\b|rgba?\(/i;
  const shared = new Set();
  for (const m of css.matchAll(/(^|\})\s*:root(, \[data-theme\])?\s*\{([^}]*)\}/g)) {
    for (const d of m[3].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) if (COLOUR.test(d[2])) shared.add(d[1]);
  }
  assert.ok(shared.size > 300, `found the shared colours (${shared.size})`);
  const layer = blockOf(css, ':root[data-tone="light"]');
  assert.equal(layer.length, 1, 'one shared light layer, on the page itself (:root, so it wins over the shared blocks)');
  // Only ever drawn on job output and terminals, which stay dark in the light themes too.
  const dark = (v) => /^--c-ansi-\d+$/.test(v) || v === '--c-term-selection';
  for (const t of THEMES.filter((x) => x.light)) {
    const own = blockOf(css, `[data-theme="${t.id}"]`);
    const page = blockOf(css, `:root[data-theme="${t.id}"]`);
    assert.equal(own.length, 1, `${t.id} has one block like the other themes'`);
    assert.equal(page.length, 1, `${t.id} has one page block for its tints`);
    const set = new Set([...Object.keys(own[0]), ...Object.keys(layer[0]), ...Object.keys(page[0])]);
    const missing = [...shared].filter((v) => !set.has(v) && !dark(v) && !/^--c-(frond|brick|brick-edge|pcb-[\w-]+)$/.test(v));
    assert.deepEqual(missing, [], `shared colours ${t.id} leaves as they are for dark pages`);
    // every variable the layer (and the output's rules) take from the theme is set by its page block
    const used = new Set([...css.slice(css.indexOf(':root[data-tone="light"]')).matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]));
    const fromTheme = [...used].filter((v) => !layer[0][v] && !shared.has(v) && !own[0][v] && /^--c-(ink|edge|shade|scrim)-rgb$|^--c-grey|^--c-out-/.test(v));
    for (const v of fromTheme) assert.ok(page[0][v], `${t.id} sets ${v}`);
    for (const v of ['--text', '--muted', '--c-ink-rgb', '--c-edge-rgb', '--c-shade-rgb', '--c-scrim-rgb', '--c-output-bg']) assert.ok(page[0][v], `${t.id} sets ${v}`);
  }
  // each backdrop gets its daylight colours from the light theme that draws it
  assert.ok(blockOf(css, ':root[data-theme="jungle-light"]')[0]['--c-frond']);
  assert.ok(blockOf(css, ':root[data-theme="sewer-light"]')[0]['--c-brick']);
  assert.ok(blockOf(css, ':root[data-theme="circuit-light"]')[0]['--c-pcb-trace']);
  // program output stays dark in every light theme
  assert.match(css, /\[data-tone="light"\] :is\(\.console, \.term, [^)]*\) \{[^}]*--text: #/);
});

test('the light themes have clearly visible borders and a light colour scheme', () => {
  const css = cssText();
  for (const t of THEMES.filter((x) => x.light)) {
    const own = blockOf(css, `[data-theme="${t.id}"]`)[0];
    const alpha = Number(own['--border'].match(/rgba\([^)]*,\s*([\d.]+)\)/)[1]);
    assert.ok(alpha >= 0.32 && alpha <= 0.4, `${t.id} border alpha ${alpha}`);
  }
  assert.equal(blockOf(css, ':root[data-tone="light"]')[0]['--color-scheme'], 'light');
});

// Text on the light panels must stay readable: every opaque colour the light themes set (their text, greys and the
// darker shades of the accents) reaches 4.5:1 on the panel, a card on it and the window background. Skipped are
// colours that are never text on a panel: backgrounds, line-only colours, the dark output's own and white ink.
test('text colours in the light themes reach 4.5:1 contrast on their panels, cards and windows', () => {
  const css = cssText();
  const hex = (h) => { h = h.slice(1); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  const parse = (v) => {
    if (v.startsWith('#')) return [...hex(v), 1];
    const m = v.match(/^rgba?\(([^)]*)\)$/);
    if (!m) return null;
    const p = m[1].split(',').map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  };
  const over = (fg, bg) => fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3]));
  const lum = (c) => {
    const [r, g, b] = c.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const NOT_TEXT = /-bg$|-soft$|-rgb$|anon|^--bg|^--panel|-ink$|-text$|-knob|-page|^--c-out-|term-fg|term-cursor|output$|modal|topbar|star|frond|-faint$|line-no|-track|merged$|^--c-time-|^--line-|^--c-(primary|focus|switch-on)$/;
  const layer = blockOf(css, ':root[data-tone="light"]')[0];
  for (const t of THEMES.filter((x) => x.light)) {
    const vars = { ...layer, ...blockOf(css, `[data-theme="${t.id}"]`)[0], ...blockOf(css, `:root[data-theme="${t.id}"]`)[0] };
    const resolve = (v, depth = 0) => (depth > 8 ? v : v.replace(/var\((--[\w-]+)\)/g, (_, n) => resolve(vars[n] ?? '', depth + 1)));
    const panel = over(parse(resolve(vars['--panel'])), hex(vars['--bg']));
    const grounds = [panel, hex(vars['--c-modal-bg']), over(parse(resolve(vars['--c-card-bg'])), panel)];
    const low = [];
    for (const [name, value] of Object.entries(vars)) {
      const c = parse(resolve(value));
      if (!c || c[3] < 1 || (NOT_TEXT.test(name) && name !== '--text')) continue;
      const worst = Math.min(...grounds.map((g) => contrast(c.slice(0, 3), g)));
      if (worst < 4.5) low.push(`${name} ${resolve(value)} ${worst.toFixed(2)}:1`);
    }
    assert.deepEqual(low, [], `${t.id}: text colours below 4.5:1`);
    assert.ok(contrast(hex(vars['--text']), panel) > 12, `${t.id}: body text is near black`);
    // white words on the main buttons
    assert.ok(contrast([255, 255, 255], hex(vars['--c-primary'])) >= 4.5, `${t.id}: words on the main button`);
    assert.ok(contrast([255, 255, 255], hex(vars['--c-primary-hover'])) >= 4.5, `${t.id}: words on the main button, pointed at`);
  }
});

const scheme = (light) => ({ matchMedia: (q) => ({ matches: light && q.includes('light') }) });

test('with no saved theme the system colour scheme picks the start; a saved or unknown theme behaves as described', () => {
  assert.equal(loadTheme(memory(), scheme(true)), 'space-light');
  assert.equal(loadTheme(memory(), scheme(false)), 'space');
  assert.equal(loadTheme(memory(), {}), 'space'); // no matchMedia
  assert.equal(loadTheme(memory(), undefined), 'space');
  assert.equal(systemDefaultTheme({ matchMedia: () => { throw new Error('x'); } }), 'space');
  assert.equal(loadTheme(memory({ 'branch-space:theme': 'jungle' }), scheme(true)), 'jungle'); // saved wins
  assert.equal(loadTheme(memory({ 'branch-space:theme': 'gone' }), scheme(true)), 'space-light'); // unknown: system
  assert.equal(loadTheme({ getItem: () => { throw new Error('blocked'); } }, scheme(true)), 'space-light');
  const s = memory();
  loadTheme(s, scheme(true));
  assert.equal(s.map.size, 0); // nothing saved
});

test('followSystemTheme re-applies the default on a change, but not once a theme is saved', () => {
  let fire;
  let light = false;
  const events = [];
  const win = {
    matchMedia: () => ({
      get matches() { return light; },
      addEventListener: (_t, f) => { fire = f; },
      removeEventListener: () => { fire = null; },
    }),
    dispatchEvent: (e) => events.push(e.detail),
  };
  const doc = { documentElement: { dataset: {} } };
  const s = memory();
  const stop = followSystemTheme(s, win, doc);
  light = true;
  fire();
  assert.equal(doc.documentElement.dataset.theme, 'space-light');
  assert.equal(doc.documentElement.dataset.tone, 'light');
  s.setItem('branch-space:theme', 'circuit');
  fire();
  assert.equal(doc.documentElement.dataset.theme, 'circuit');
  stop();
  assert.equal(fire, null);
  assert.equal(typeof followSystemTheme(s, {}, doc), 'function');
});
