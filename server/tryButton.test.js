// Run with: npm test
// Trying a branch of the customised copy of Branch Space from its side panel (web/src/Trying.jsx): only
// "Switch to this branch". The old "Try in a test copy" (a separate Branch Space started from the branch's folder,
// listed in the top bar with Stop) is gone, from the page and from the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = (name) => new URL(`../${name}`, import.meta.url);
const read = (name) => readFileSync(file(name), 'utf8');

/** The page's TryButton rendered to HTML with `props` (null when the development packages aren't installed). */
async function renderTryButton(props) {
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
    const { TryButton } = await server.ssrLoadModule('/web/src/Trying.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    return props.map((p) => renderToStaticMarkup(createElement(TryButton, p)));
  } finally {
    await server.close();
  }
}

const customised = (extra = {}) => ({
  defaultBranch: 'main',
  customisation: { isCustomisation: true },
  myVersion: { isCustomisation: true, canSwitch: true, ...extra.myVersion },
  update: extra.update ?? null,
  testCopies: [{ branch: 'feature/x', status: 'running', port: 3002 }],
});
// What the page used to hand the panel for test copies: it must not bring the old button back.
const oldTestCopyActions = { start() {}, open() {}, askStop() {}, starting: null, dialog: null };

test('a customised copy\'s branch panel offers only "Switch to this branch", with no test copy and no choice between two', async (t) => {
  const html = await renderTryButton([
    { branch: 'feature/x', state: customised(), running: false, onTry() {}, testCopy: oldTestCopyActions },
    { branch: 'feature/x', state: customised(), running: true, onTry() {} },
    { branch: 'feature/x', state: customised({ update: { pending: true, action: 'try', target: 'feature/x' } }), running: false, onTry() {} },
    { branch: 'feature/x', state: customised({ myVersion: { trying: { branch: 'feature/x', newer: 2 } } }), running: false, onTry() {} },
    { branch: 'main', state: customised(), running: false, onTry() {}, testCopy: oldTestCopyActions },
  ]);
  if (!html) return t.skip('needs the development packages (npm install)');
  const [ready, working, waiting, trying, onMain] = html;

  assert.match(ready, /<div class="try-choices"><button class="wide"[^>]*>Switch to this branch<\/button>/);
  assert.match(ready, /Your Branch Space itself restarts and runs this branch, until you go back\./);
  assert.equal((ready.match(/<button/g) ?? []).length, 1, 'one button only');
  for (const h of html) {
    assert.doesNotMatch(h, /test copy/i);
    assert.doesNotMatch(h, /Projects you open in a test copy are the real ones/);
    assert.doesNotMatch(h, /Safe: opens separately/);
  }
  // Switching works as before: it waits for Claude, says when it will switch, and offers the branch's latest.
  assert.match(working, /disabled=""[^>]*title="Wait for Claude to finish this branch first"/);
  assert.match(waiting, /Branch Space will switch to this branch when Claude has finished\./);
  assert.match(trying, /Your Branch Space is running this branch now\..*Switch to its latest \(2 new commits\)/);
  // The main line has nothing to switch to (it is "Use my version").
  assert.equal(onMain, '');
});

test('the page has no test copy list in the top bar, and no code for starting or stopping one', () => {
  for (const gone of ['web/src/TestCopy.jsx', 'web/src/testCopy.js', 'server/testCopy.js']) {
    assert.ok(!existsSync(file(gone)), `${gone} is removed`);
  }
  const app = read('web/src/App.jsx');
  assert.doesNotMatch(app, /TestCopiesBar|useTestCopies|testcopies/);
  assert.doesNotMatch(read('web/src/SidePanel.jsx'), /testCopy/);
  assert.doesNotMatch(read('web/src/topbarFit.js'), /testcopies/);
  assert.doesNotMatch(read('web/src/TopBarFit.jsx'), /testcopies/);
  // The "test copy" label of a Branch Space started with --home stays.
  assert.match(app, /<TestCopyTag testCopy=\{state\.testCopy\} \/>/);
});

test('the server neither starts, follows nor stops test copies of branches, but still knows when it is one (--home)', () => {
  const index = read('server/index.js');
  assert.doesNotMatch(index, /\/test-copy/);
  assert.doesNotMatch(index, /TestCopies|testCopies|startTestCopy|stopTestCopy|test-copies/);
  assert.match(index, /const testCopy = isTestCopy\(STATE_DIR\);/);
  assert.match(index, /testCopy: testCopy \? \{ home: STATE_DIR \} : null/);
});
