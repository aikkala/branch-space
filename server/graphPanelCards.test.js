// Run with: npm test — the panels opened from the picture besides a branch's own (a commit, a branch only on GitHub,
// a PR from someone else's fork; web/src/SidePanel.jsx and Releases.jsx) follow the branch panel's cards: every group a
// `side-card` with its heading, buttons in `card-row`s rather than loose full-width buttons, and explanations that
// don't depend on the state in hover text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(new URL('../web/src/SidePanel.jsx', import.meta.url), 'utf8');

/** The source of one top-level function in SidePanel.jsx, up to the next top-level declaration. */
function body(name) {
  const start = SRC.indexOf(`\nfunction ${name}(`);
  assert.ok(start >= 0, `${name} not found in SidePanel.jsx`);
  const rest = SRC.slice(start + 1);
  const end = rest.search(/\n(?:function |export |const |\/\*\*|\/\/ )/);
  return end < 0 ? rest : rest.slice(0, end);
}

for (const name of ['CommitPanel', 'CombinedStep', 'RemotePanel', 'ForkPrPanel']) {
  test(`${name}: every group is a side-card and no button is a loose full-width one`, () => {
    const src = body(name);
    const sections = [...src.matchAll(/<section\b([^>]*)>/g)].map((m) => m[1]);
    assert.ok(sections.length > 0, `${name} has no sections`);
    for (const attrs of sections) assert.match(attrs, /className="side-card\b/, `${name}: <section${attrs}> is not a side-card`);
    assert.doesNotMatch(src, /className="[^"]*\bwide\b[^"]*"/, `${name} still has a loose "wide" button`);
    assert.doesNotMatch(src, /className=\{[^}]*'[^']*\bwide\b/, `${name} still has a loose "wide" button`);
  });
}

test('the commit panel keeps its own class names next to side-card, and the roll-back explanation is hover text', () => {
  const src = body('CommitPanel');
  assert.match(src, /className="side-card from-commit"/);
  assert.match(src, /className="side-card rollback"/);
  assert.match(body('CombinedStep'), /className="side-card combined-step"/);
  // The note under "Go back to this point" became the roll-back buttons' title.
  assert.doesNotMatch(src, /<p[^>]*>\s*Puts a branch back/);
  assert.match(src, /title=\{`Puts \$\{b\.name\} back the way it was at this commit/);
  // What says something about the current state stays visible.
  assert.match(src, /This is an older point:/);
  assert.match(src, /notOnBranchText\(info\.remoteBranches/);
});

/** Renders the page's ReleaseSection to HTML; null without the dev packages. */
async function renderRelease(props, name = 'ReleaseSection') {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false, logLevel: 'silent', appType: 'custom', esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
  });
  try {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const mod = await server.ssrLoadModule('/web/src/Releases.jsx');
    return renderToStaticMarkup(createElement(mod[name], props));
  } finally {
    await server.close();
  }
}

test('ReleaseSection is a card with its buttons in a row and its explanation in hover text', async (t) => {
  const state = { defaultBranch: 'main', releases: [{ name: 'v1.0', sha: 'abc', time: 1700000000, notes: 'First.' }] };
  const unmarked = await renderRelease({ sha: 'def', subject: 'x', state, onMainLine: false });
  if (unmarked === null) return t.skip('vite is not installed');
  assert.match(unmarked, /^<section class="side-card release-section">/);
  assert.match(unmarked, /<div class="card-row" data-tour-stack="true"><button title="Mark this point as a version people can use/);
  assert.doesNotMatch(unmarked, /<p[^>]*>Mark this point/);
  // Off the main line it still says so: that is about this commit.
  assert.match(unmarked, /It isn&#x27;t on the main line \(main\)/);
  const onMain = await renderRelease({ sha: 'def', subject: 'x', state, onMainLine: true });
  assert.doesNotMatch(onMain, /main line/);
  const marked = await renderRelease({ sha: 'abc', subject: 'x', state, onMainLine: true });
  // Fixing a release is offered once, in the commit panel's "Build on it" card, not here.
  assert.doesNotMatch(marked, /Fix v1\.0/);
  assert.match(marked, /Remove the v1\.0 mark/);
  assert.doesNotMatch(marked, /class="wide"/);
});

for (const name of ['NewerOnRemote', 'BringInRemote', 'SharedCopy']) {
  test(`${name} is a side-card with its buttons in card-rows, none loose and full-width`, () => {
    const src = body(name);
    for (const [, attrs] of src.matchAll(/<section\b([^>]*)>/g)) assert.match(attrs, /className="side-card\b/);
    assert.match(src, /className="card-row"/);
    assert.doesNotMatch(src, /\bwide\b/);
    assert.doesNotMatch(src, /<p className="muted small">/, `${name} still has a note under its button`);
  });
}

test('MainLineReleases and FixBranchSection are cards with their buttons in card-rows', async (t) => {
  const state = {
    defaultBranch: 'main', branches: [{ name: 'main', sha: 'abc' }, { name: 'fix', sha: 'def' }],
    releases: [{ name: 'v1.0', sha: 'abc', time: 1700000000 }], commits: [], vsDefault: {},
  };
  const main = await renderRelease({ branch: 'main', state: { ...state, releases: [] } }, 'MainLineReleases');
  if (main === null) return t.skip('vite is not installed');
  assert.match(main, /^<section class="side-card release-section">/);
  assert.match(main, /<div class="card-row" data-tour-stack="true"><button title="Mark a point as a version/);
  assert.doesNotMatch(main, /class="wide"|Mark a point as a version people can use, like <b>/);
  const fix = await renderRelease({ branch: 'fix', release: 'v1.0', state, busy: false }, 'FixBranchSection');
  assert.match(fix, /^<section class="side-card release-section fix-section">/);
  assert.match(fix, /<div class="card-row" data-tour-stack="true"><button/);
  assert.doesNotMatch(fix, /class="wide"/);
});
