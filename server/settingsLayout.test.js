// Run with: npm test — every part of the Settings window has one layout (web/src/SettingsLayout.jsx): a card whose parts
// are spaced by one gap, and rows with a bold name and a short hint on the left and the control at the right edge,
// whichever file the part is in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const css = read('styles.css');
const rule = (selector) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `no rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

// The files with parts of the Settings window.
const SECTION_FILES = ['Settings.jsx', 'Accounts.jsx', 'BringAlong.jsx', 'Slots.jsx', 'TimeBreakdown.jsx', 'DiskUse.jsx',
  'Leftover.jsx', 'Notifications.jsx', 'LoginStart.jsx', 'DeviceLogin.jsx', 'ModelOutcomes.jsx'];

test('every Settings part uses the shared card, row and switch, not a frame handed in or a layout of its own', () => {
  for (const f of SECTION_FILES) {
    const src = read(f);
    assert.match(src, /from '\.\/SettingsLayout\.jsx'/, `${f} uses SettingsLayout.jsx`);
    assert.doesNotMatch(src, /\{ Section(, Switch)? \}\)/, `${f} takes no Section/Switch props`);
    assert.doesNotMatch(src, /<Section |<Switch /, `${f} draws no frame handed in`);
    // Rows are SettingRow (or a fieldset made the same way), never a bare sentence before a button.
    assert.doesNotMatch(src, /<div className="setting-row[^"]*">\s*<p/, `${f}: no <p> in a hand-made row`);
    assert.doesNotMatch(src, /setting-controls|skip-add|in-list|inList|notify-event"|outcomes-switch/, `${f}: no one-off row layouts`);
  }
  // Settings itself keeps no copies of the shared parts.
  const settings = read('Settings.jsx');
  assert.doesNotMatch(settings, /^function (SettingsSection|SettingSwitch)\b/m);
});

test('one spacing rule: a card\'s gap spaces its heading and rows, and its parts bring no margins of their own', () => {
  assert.match(rule('.settings'), /--setting-gap: 12px/);
  assert.match(rule('.settings-section'), /display: flex; flex-direction: column; gap: var\(--setting-gap\);/);
  assert.match(rule('.modal .settings .settings-section > *'), /margin: 0;/);
  assert.doesNotMatch(rule('.settings-section > header'), /margin/);
  // The per-component margins it replaces are gone.
  for (const old of ['.modal label.setting-switch.in-list', '.settings .setting-switch-slot', '.settings .skip-add', '.settings .notify-phone',
    '.settings .hidden-pr-lines', '.plan-models', '.join-options', '.settings .web-sites-edit', '.settings .device-qr-part', '.model-list']) {
    assert.ok(!css.includes(`\n${old} {`), `${old} is gone`);
  }
  // Grouped rows (greyed out together, a used project's list) keep the same gap.
  assert.match(rule('.settings :is(.leftover-options, .bring-along-linked)'), /gap: var\(--setting-gap\)/);
});

test('one note style: a card\'s explanation goes right under its heading', () => {
  const layout = read('SettingsLayout.jsx');
  assert.match(layout, /<\/header>\s*\{note && <div className="muted setting-note" title=\{noteTitle\}>\{note\}<\/div>\}\s*\{children\}/);
  assert.match(rule('.settings .setting-note'), /font-size: 12\.5px/);
  assert.doesNotMatch(rule('.settings .setting-note'), /margin/);
  // Explanations that sat in a card as a paragraph of their own are its note now.
  for (const [f, words] of [['Settings.jsx', 'How the picture looks, in every project.'], ['Slots.jsx', "Jobs (heavy or long runs) wait in the project's queue"],
    ['DiskUse.jsx', 'Branch Space keeps its own records'], ['Leftover.jsx', 'Your Claude plan gives a 5-hour'],
    ['Notifications.jsx', 'Get told when Claude needs you'], ['BringAlong.jsx', 'Claude works on each branch in a copy of the project']]) {
    const src = read(f);
    const at = src.indexOf(words);
    assert.ok(at > 0, `${f} still says "${words}"`);
    assert.match(src.slice(Math.max(0, at - 400), at), /note=\{?/, `${f}: "${words}" is the card's note`);
  }
});

test('on a phone a picker or box to type in goes under the words at full width; switches, number boxes and buttons stay at their own width', () => {
  const phone = css.slice(css.indexOf('/* Settings: the tabs share the width'));
  assert.match(phone, /\.settings \.setting-row \{ flex-wrap: wrap;/);
  assert.match(phone, /\.settings \.setting-control:not\(\.compact\):has\(> :is\(select, input:not\(\.switch\), textarea[^)]*\)\) \{ flex: 1 1 100%; align-items: stretch; \}/);
  assert.match(phone, /\.settings \.setting-control:not\(\.compact\) > :is\(select, input:not\(\.switch\), textarea\),/);
  assert.match(phone, /\.settings \.setting-control:not\(\.compact\) > :is\(button, \.leftover-hours\) \{ align-self: flex-start; \}/);
  // Nothing makes every control full width any more.
  assert.doesNotMatch(phone, /\.settings \.setting-control \{ flex: 1 1 100%; width: 100%; \}/);
});

test('the shared row: name and hint on the left, the control in the slot; switches and number boxes are compact', async (t) => {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { SettingRow, SettingSwitch, SettingsSection } = await server.ssrLoadModule('/web/src/SettingsLayout.jsx');
    const { MainLineSection, JoinMethodSection, UpdateSection } = await server.ssrLoadModule('/web/src/Settings.jsx');
    const { createElement: h } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (el) => renderToStaticMarkup(el);

    assert.equal(html(h(SettingRow, { name: 'Slots', hint: 'How many at once.' }, h('button', null, 'Change…'))),
      '<div class="setting-row"><span class="setting-text"><strong>Slots</strong><span class="muted">How many at once.</span></span>'
      + '<span class="setting-control"><button>Change…</button></span></div>');
    assert.match(html(h(SettingSwitch, { checked: true, onChange: () => {}, title: 'On', hint: 'Why' })),
      /^<label class="setting-row setting-switch"><span class="setting-text"><strong>On<\/strong><span class="muted">Why<\/span><\/span><span class="setting-control compact"><input type="checkbox" role="switch" class="switch" checked=""\/><\/span><\/label>$/);
    assert.match(html(h(SettingsSection, { title: 'Disk use', scope: 'On this computer', note: 'What it holds.' }, h(SettingRow, { name: 'x' }, h('button', null, 'y')))),
      /^<section class="settings-section"><header><h3>Disk use<\/h3><span class="settings-scope">On this computer<\/span><\/header><div class="muted setting-note">What it holds\.<\/div><div class="setting-row">/);

    // Parts that used to put their words in a bare paragraph or a summary box: now every row has a name, a hint and the slot.
    const project = { mainLine: { chosen: null, automatic: 'main' }, branches: [{ name: 'main' }, { name: 'dev' }], defaultBranch: 'main', mergeMethod: 'merge' };
    const update = { available: false, from: 'github', canChooseReleases: true, releasesOnly: true, release: 'v1.2' };
    for (const [name, el] of [['Main line', h(MainLineSection, { project })], ['Join', h(JoinMethodSection, { project })],
      ['App updates', h(UpdateSection, { update, checking: false, onCheck: () => {} })]]) {
      const out = html(el);
      const rows = out.match(/<(div|label) class="setting-row[^"]*"/g) ?? [];
      assert.ok(rows.length > 0, `${name} has rows`);
      assert.equal((out.match(/<span class="setting-text"><strong>/g) ?? []).length, rows.length, `${name}: each row has a bold name`);
      assert.equal((out.match(/<span class="setting-control/g) ?? []).length, rows.length, `${name}: each row has the control slot`);
      assert.doesNotMatch(out, /<p class="muted">/, `${name}: no bare paragraph`);
    }
  } finally {
    await server.close();
  }
});
