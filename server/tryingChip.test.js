// Run with: npm test
// The "Trying feature/x ▾" chip by the logo while Branch Space tries a branch or a PR (web/src/tryingChip.js,
// TryingChip in web/src/MyVersion.jsx): one chip for the customised copy and the self-hosted app, in place of the old
// "trying a branch" tag, the "Trying …" label, the "Back to …" buttons and "Suggest <branch>" in the top bar. And the
// "More" menu drawn as a menu: neutral rows in groups, measured at their bar width (TopBarFit.jsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tryingChip, triedText } from '../web/src/tryingChip.js';
import { FOLD_ORDER } from '../web/src/topbarFit.js';

const file = (name) => new URL(`../${name}`, import.meta.url);
const read = (name) => readFileSync(file(name), 'utf8');

const trying = (t = {}, extra = {}) => ({ running: true, trying: { branch: 'feature/x', from: 'mine', merged: false, gone: false, newer: 0, ...t }, ...extra });
const ids = (chip) => chip.actions.map((a) => a.id);
const words = (chip) => `${chip.lead}${chip.name}${chip.tail}`;

test('nothing is tried: no chip', () => {
  assert.equal(tryingChip({ myVersion: null, update: null, defaultBranch: 'main' }), null);
  assert.equal(tryingChip({ myVersion: { running: true, trying: null }, update: null, defaultBranch: 'main' }), null);
  // Self-hosted on the main line, or not self-hosted at all.
  assert.equal(tryingChip({ update: { canSwitch: true, tried: { kind: 'branch', label: 'main', branch: 'main' } }, defaultBranch: 'main' }), null);
  assert.equal(tryingChip({ update: { canSwitch: false, tried: { kind: 'branch', label: 'feature/x', branch: 'feature/x' } }, defaultBranch: 'main' }), null);
});

test('trying a branch of the customised copy: "Trying feature/x", the ways back and suggesting it', () => {
  const chip = tryingChip({ myVersion: trying(), customisation: { suggestions: [] }, defaultBranch: 'main' });
  assert.equal(chip.kind, 'mine');
  assert.equal(chip.state, 'trying');
  assert.equal(words(chip), 'Trying feature/x');
  assert.equal(chip.short, 'Trying');
  assert.match(chip.title, /feature\/x/, 'the full name is in the hover text');
  assert.deepEqual(ids(chip), ['mine', 'official', 'suggest']);
  assert.deepEqual(chip.actions.map((a) => a.label), ['Back to my version', 'Back to the official version', 'Suggest feature/x to Branch Space']);
  // Tried from the official version: no "Back to my version".
  assert.deepEqual(ids(tryingChip({ myVersion: trying({ from: 'official' }), customisation: {}, defaultBranch: 'main' })), ['official', 'suggest']);
  // Already suggested, or no customisation known: not offered again.
  assert.deepEqual(ids(tryingChip({ myVersion: trying(), customisation: {}, triedSuggestion: { number: 3 }, defaultBranch: 'main' })), ['mine', 'official']);
  assert.deepEqual(ids(tryingChip({ myVersion: trying(), customisation: null, defaultBranch: 'main' })), ['mine', 'official']);
});

test('merged and removed say so on the chip, merged in the accepted colour', () => {
  const merged = tryingChip({ myVersion: trying({ from: 'official', merged: true }), customisation: {}, defaultBranch: 'main' });
  assert.equal(merged.state, 'merged');
  assert.equal(words(merged), 'feature/x is in your version now');
  assert.equal(ids(merged)[0], 'mine', 'merged: back to my version, which has it, even when tried from the official one');
  const gone = tryingChip({ myVersion: trying({ gone: true }), customisation: {}, defaultBranch: 'main' });
  assert.equal(gone.state, 'removed');
  assert.equal(words(gone), 'feature/x was removed');
  assert.deepEqual(ids(gone), ['mine', 'official'], 'a removed branch is not offered as a suggestion');
  assert.deepEqual(ids(tryingChip({ myVersion: trying({ gone: true, from: 'official' }), customisation: {}, defaultBranch: 'main' })), ['official']);
  // The CSS gives merged (and the self-hosted "done") the accepted colour, removed a muted one, from the variables.
  const css = read('web/src/styles.css');
  assert.match(css, /\.my-version-tag\.trying-chip:is\(\.merged, \.done\) \{ color: var\(--c-my-version-accepted\);/);
  assert.match(css, /\.my-version-tag\.trying-chip\.removed \{ color: var\(--muted\);/);
});

test('the server\'s reasons not to switch disable the actions, with the reason as hover text', () => {
  const chip = tryingChip({ myVersion: trying({}, { blocked: { switch: 'Uncommitted changes', back: 'Runs from a project folder' } }), customisation: {}, defaultBranch: 'main' });
  assert.equal(chip.actions.find((a) => a.id === 'mine').blocked, 'Uncommitted changes');
  assert.equal(chip.actions.find((a) => a.id === 'official').blocked, 'Runs from a project folder');
  assert.equal(chip.actions.find((a) => a.id === 'suggest').blocked, null);
});

test('while the app waits to switch or restarts, the chip offers nothing (the update button says so)', () => {
  for (const update of [{ pending: true }, { restarting: true }]) {
    assert.deepEqual(tryingChip({ myVersion: trying(), update, customisation: {}, defaultBranch: 'main' }).actions, []);
    assert.deepEqual(tryingChip({ update: { ...update, canSwitch: true, tried: { kind: 'branch', label: 'feature/y', branch: 'feature/y' } }, defaultBranch: 'main' }).actions, []);
  }
});

test('the self-hosted app trying a branch or a PR gets the same chip, with "Back to main"', () => {
  const update = { canSwitch: true, tried: { kind: 'branch', label: 'feature/y', branch: 'feature/y' } };
  const chip = tryingChip({ update, defaultBranch: 'main', prs: { 'feature/y': { state: 'open', runApp: true } } });
  assert.equal(chip.kind, 'self');
  assert.equal(chip.state, 'trying');
  assert.equal(words(chip), 'Trying feature/y');
  assert.match(chip.title, /until its PR is accepted/);
  assert.deepEqual(chip.actions.map((a) => [a.id, a.label]), [['main', 'Back to main']]);
  // Done: accepted, closed or merged into main, in the accepted colour ('done').
  const pr = (prState) => tryingChip({ update: { canSwitch: true, tried: { kind: 'pr', label: 'PR #7', number: 7, prState } }, defaultBranch: 'main' });
  assert.deepEqual([pr('merged').state, words(pr('merged'))], ['done', 'PR #7 was accepted']);
  assert.deepEqual([pr('closed').state, words(pr('closed'))], ['done', 'PR #7 was closed']);
  const merged = tryingChip({ update: { ...update, tried: { ...update.tried, merged: true } }, defaultBranch: 'main' });
  assert.deepEqual([merged.state, words(merged), merged.short], ['done', 'feature/y is in main now', 'Merged']);
  assert.equal(triedText(update, { defaultBranch: 'main' }).name, 'feature/y');
});

test('trying is no longer a button that folds: the old keys, label and buttons are gone', () => {
  assert.ok(!FOLD_ORDER.includes('trying'));
  assert.doesNotMatch(read('web/src/TopBarFit.jsx'), /'trying'/);
  const app = read('web/src/App.jsx');
  assert.doesNotMatch(app, /TryingButton|barItem\('trying'\)|trying: </);
  assert.doesNotMatch(read('web/src/Trying.jsx'), /export function (TryingButton|triedText)/);
  const mv = read('web/src/MyVersion.jsx');
  assert.doesNotMatch(mv, /trying-label|trying a branch<\/|Trying \{name\}/);
  assert.doesNotMatch(read('web/src/Suggest.jsx'), /Suggest \{tried\} to Branch Space/);
  assert.doesNotMatch(read('web/src/styles.css'), /\.trying-label|button\.run-from/);
  // The chip is in the title, which never folds.
  assert.match(app, /<div className="title" data-tb="title">[\s\S]*?<MyVersionTag myVersion=\{state\.myVersion\} update=\{update\}[\s\S]*?\{projectSwitcher\}\s*<\/div>/);
});

test('the "More" menu is drawn as a menu, and folded buttons are still measured at their bar width', () => {
  const css = read('web/src/styles.css');
  // Neutral rows (no outline, a hover background), only inside the menus; colour only as dots and Discard's red.
  assert.match(css, /\.branch-topbar \.tb-menu button\.fit \{[^}]*border: 1px solid transparent;[^}]*background: transparent;[^}]*color: var\(--text\);/);
  assert.match(css, /\.branch-topbar \.tb-menu button\.fit:hover:not\(:disabled\)[^{]*\{ background: var\(--c-button-hover\); \}/);
  assert.match(css, /\.branch-topbar \.tb-menu button\.fit\.danger \{ color: var\(--c-danger\); \}/);
  for (const state of ['waiting', 'accepted', 'turned-down']) {
    assert.match(css, new RegExp(`\\.branch-topbar \\.tb-menu button\\.fit\\.suggestion-${state} \\{ --c-menu-dot: var\\(--c-suggestion-${state}\\); \\}`));
  }
  assert.match(css, /\.branch-topbar \.tb-menu button\.fit\.sync-error \{ --c-menu-dot: var\(--c-conflict\); \}/);
  // Groups: headings, a line between the shown ones, empty ones hidden.
  assert.match(css, /\.tb-menu-group:not\(:has\(> \.tb-item:not\(:empty\)\)\) \{ display: none; \}/);
  assert.match(css, /\.tb-menu-group:has\(> \.tb-item:not\(:empty\)\) ~ \.tb-menu-group:has\(> \.tb-item:not\(:empty\)\) \{ border-top: 1px solid var\(--border\);/);
  // The menus lift the bar above the windows while open.
  assert.match(css, /\n\.topbar:has\([^)]*\.trying-chip-menu[^)]*\) \{ z-index: 18; \}/);
  // A folded button is measured from a copy in the bar's hidden measuring spot, where the bar's styles apply.
  const fit = read('web/src/TopBarFit.jsx');
  assert.match(fit, /measure && el\.closest\('\.tb-more-menu'\) \? barWidth\(el, measure\) : el\.getBoundingClientRect\(\)\.width/);
  assert.match(fit, /<span className="tb-measure" aria-hidden="true" \/>/);
  assert.match(css, /\n\.tb-measure \{ position: absolute;[^}]*visibility: hidden;/);
});

/** Components of the page rendered to HTML (null when the development packages aren't installed). */
async function render(module, list) {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
  }
  const server = await vite.createServer({
    root: fileURLToPath(file('')),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const mod = await server.ssrLoadModule(module);
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    return list.map(([name, props]) => renderToStaticMarkup(createElement(mod[name], props)));
  } finally {
    await server.close();
  }
}

test('the page draws the chip in place of the tag, and the old buttons draw nothing while trying', async (t) => {
  const common = { toast() {}, showUpdate() {}, busyAll: 0, defaultBranch: 'main', prs: {}, onTry() {}, suggest: { suggestBranch() {} } };
  const long = 'feature/a-really-long-branch-name-that-would-crowd-the-bar';
  const html = await render('/web/src/MyVersion.jsx', [
    ['MyVersionTag', { ...common, myVersion: trying({ branch: long }), customisation: { suggestions: [] } }],
    ['MyVersionTag', { ...common, myVersion: trying({ merged: true }), customisation: {} }],
    ['MyVersionTag', { ...common, myVersion: trying(), update: { pending: true }, customisation: {} }],
    ['MyVersionTag', { ...common, myVersion: null, update: { canSwitch: true, tried: { kind: 'branch', label: 'feature/y', branch: 'feature/y' } } }],
    ['MyVersionTag', { ...common, myVersion: { running: true, trying: null } }],
    ['MyVersionButtons', { ...common, myVersion: trying(), update: null }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [chip, merged, waiting, self, yours, buttons] = html;
  assert.match(chip, /^<span class="trying-chip-wrap"><button class="my-version-tag trying trying-chip trying" aria-haspopup="menu" aria-expanded="false" title="[^"]*feature\/a-really-long-branch-name-that-would-crowd-the-bar[^"]*Click for the ways back and to suggest it\.">/);
  assert.match(chip, /<span class="tc-long">Trying <span class="tc-name">feature\/a-really-long-branch-name-that-would-crowd-the-bar<\/span><\/span><span class="tc-short">Trying<\/span><span class="caret" aria-hidden="true">▾<\/span>/);
  assert.doesNotMatch(chip, /trying a branch/);
  assert.match(merged, /class="my-version-tag trying trying-chip merged"/);
  assert.match(merged, /<span class="tc-name">feature\/x<\/span> is in your version now/);
  // Waiting to switch: a plain tag, nothing to press.
  assert.match(waiting, /<span class="my-version-tag trying trying-chip trying" title=/);
  assert.doesNotMatch(waiting, /<button|▾/);
  // Self-hosted: the same chip.
  assert.match(self, /<button class="my-version-tag trying trying-chip trying"[^>]*>.*Trying <span class="tc-name">feature\/y<\/span>/);
  // Running one's own version without trying: the plain "your version" tag, as before.
  assert.match(yours, /^<span class="my-version-tag" title="[^"]*">your version<\/span>$/);
  assert.equal(buttons, '', 'no "Trying …" label or "Back to …" buttons among the folding ones');
});

test('the suggestion buttons leave out the tried branch, and Discard is a button of its own', async (t) => {
  const suggest = { suggestBranch() {}, showSuggestion() {}, showAll() {}, discardCustomisation() {} };
  const customisation = { isCustomisation: true, suggestions: [] };
  const html = await render('/web/src/Suggest.jsx', [
    ['SuggestButtons', { customisation, myVersion: trying(), update: null, suggest }],
    ['DiscardButton', { customisation, myVersion: null, update: null, suggest }],
    ['DiscardButton', { customisation: { ...customisation, isCustomisation: false }, myVersion: null, update: null, suggest }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [buttons, discard, notCopy] = html;
  assert.doesNotMatch(buttons, /Suggest feature\/x to Branch Space|Discard/);
  assert.match(buttons, /Suggest all of my version/);
  assert.match(discard, /^<button class="fit danger"[^>]*>Discard this customisation<\/button>$/);
  assert.equal(notCopy, '');
});
