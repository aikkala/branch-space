// Run with: npm test — the branch panel's cards, rendered (web/src/SidePanel.jsx, KeptOutputs.jsx, ChatRun.jsx): the
// one "Into main" card with "⇪ Create a PR…" and "Merge into main locally…" side by side, which of them is the main
// button, the state notes it keeps, and the untracked files from Claude's copy shown as the same folder tree chat runs use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

/** Elements from the page's modules rendered to HTML: `list` is [[module, name, props]]; null without the dev packages. */
async function render(list) {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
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
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const out = [];
    for (const [file, name, props] of list) {
      const mod = await server.ssrLoadModule(file);
      out.push(renderToStaticMarkup(typeof props === 'function' ? props(mod, createElement) : createElement(mod[name], props)));
    }
    return out;
  } finally {
    await server.close();
  }
}

const text = (h) => h.replace(/<\/?(?:b|code|a|span|i)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
/** The buttons in the card's row, in order, as { label, primary }. */
const rowButtons = (h) => {
  const row = h.slice(h.indexOf('class="card-row"'));
  return [...row.slice(0, row.indexOf('</div>')).matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)]
    .map((m) => ({ label: text(m[2]), primary: /class="primary"/.test(m[1]) }));
};

const SIDE = '/web/src/SidePanel.jsx';
const base = { defaultBranch: 'main', prs: {}, vsDefault: {}, mergedInto: {}, update: null };
const into = (props) => [SIDE, 'IntoMain', (mod, h) => {
  return h(mod.IntoMain, {
    branch: 'idea', state: base, vs: { status: 'clean' }, pr: null, viaPr: true, canCreate: true, openPr: false,
    unfinished: false, askAgain: null, onCreatePr() {}, onResolve() {}, copy: null,
    ...props,
    // The merge button as SidePanel makes it (MergeHereButton isn't exported: the same markup).
    mergeHere: props.mergeHere === undefined
      ? h('button', { className: props.viaPr === false ? 'primary' : '' }, 'Merge into main locally…')
      : props.mergeHere,
  });
}];

test('"Into main": in a project that takes PRs, the PR is the main button and merging here sits beside it', async (t) => {
  const html = await render([
    into({}),
    into({ unfinished: true }),
    into({ unfinished: true, unfinishedText: 'Claude ran out of usage on “Make the greeting excited”, with 1 of 3 planned steps done.' }),
    into({ viaPr: false }),
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [viaPr, unfinished, unfinishedWhy, local] = html;
  assert.match(text(unfinishedWhy), /Unfinished\. Claude ran out of usage on “Make the greeting excited”, with 1 of 3 planned steps done\. A PR or a merge takes it into main as it is\./);
  assert.match(text(viaPr), /^INTO MAIN|^Into main/i);
  assert.deepEqual(rowButtons(viaPr), [{ label: '⇪ Create a PR…', primary: true }, { label: 'Merge into main locally…', primary: false }]);
  assert.match(text(viaPr), /This project takes changes in through PRs on GitHub\./);
  // Claude didn't finish: the PR isn't the main button, and the card says, in one line, what a PR or a merge takes in.
  assert.deepEqual(rowButtons(unfinished).map((b) => b.primary), [false, false]);
  assert.match(text(unfinished), /Unfinished\. Claude didn't finish this branch\. A PR or a merge takes it into main as it is\./);
  // A project that doesn't take PRs: merging here is the main button.
  assert.deepEqual(rowButtons(local), [{ label: '⇪ Create a PR…', primary: false }, { label: 'Merge into main locally…', primary: true }]);
  assert.doesNotMatch(text(local), /takes changes in through PRs/);
  for (const h of html) {
    assert.doesNotMatch(h, /button-note|Merge here instead|Propose this change/);
    assert.equal((h.match(/<section/g) ?? []).length, 1, 'one card');
  }
});

test('"Into main" keeps clashes, "already in main" and a PR\'s end as state lines in the same card', async (t) => {
  const html = await render([
    into({ vs: { status: 'conflict', files: ['greet.js', 'README.md'] }, mergeHere: null }),
    into({ vs: { status: 'merged' }, mergeHere: null }),
    into({ vs: { status: 'merged', combined: 'abcdef1234' }, mergeHere: null }),
    into({ pr: { state: 'closed', number: 4, url: 'https://example.com/4' } }),
    into({ pr: { state: 'merged', number: 5, url: 'https://example.com/5', base: 'main' }, vs: { status: 'merged' }, mergeHere: null }),
    into({ vs: null, canCreate: false, viaPr: false, mergeHere: null }),
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [clash, merged, combined, closed, accepted, nothing] = html;
  assert.match(text(clash), /Clashes with main in: greet\.js README\.md/);
  assert.deepEqual(rowButtons(clash).map((b) => b.label), ['⇪ Create a PR…', 'Resolve with Claude']);
  assert.match(text(merged), /Everything here is already in main\./);
  assert.doesNotMatch(merged, /<button/, 'nothing to propose or merge');
  assert.match(text(combined), /Already in main as one squash commit \(abcdef1\)\./);
  assert.match(text(closed), /PR #4 was closed without being accepted\./);
  assert.match(rowButtons(closed)[0].label, /Create a PR/);
  assert.match(text(accepted), /PR #5 was accepted into main\./);
  assert.equal(nothing, '', 'nothing to say or do: no card');
});

test('the untracked files from Claude\'s copy show as the folder tree chat runs use, without a job\'s links', async (t) => {
  const files = [
    { path: 'results/farewells.csv', size: 40 },
    { path: 'results/plots/lengths.svg', size: 70 },
    { path: 'run.log', size: 30 },
  ];
  const html = await render([
    ['/web/src/ChatRun.jsx', 'OtherFiles', { jobId: null, files, more: 2, label: null, here: true }],
    ['/web/src/ChatRun.jsx', 'OtherFiles', { jobId: 'job-1', files, here: false }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [kept, job] = html;
  // One row for the folder (closed at first: there is a loose file beside it), then the loose file, then "and 2 more".
  assert.match(kept, /class="also-made-toggle" aria-expanded="false"/);
  assert.match(text(kept), /▸results\/2 files 110 bytes/);
  assert.match(text(kept), /run\.log/);
  assert.match(text(kept), /and 2 more/);
  // No links to a job's routes, no "Other files" label, no folder or download buttons.
  assert.doesNotMatch(kept, /href=|Other files|Download|Open this folder|Show in its folder/);
  assert.doesNotMatch(kept, /also-made here/);
  // A job's files keep their links and label.
  assert.match(job, /Other files/);
  assert.match(job, /href="[^"]*\/api\/chat-jobs\/job-1\/files\/run\.log/);
});

test('"Check the work" lists the first few commits since main and folds the rest; "See the diff" under them', async (t) => {
  const commits = (n) => Array.from({ length: n }, (_, i) => ({ sha: `sha${i}`, subject: `Commit ${i + 1}`, when: '2 hours ago' }));
  const html = await render([
    [SIDE, 'ChangesList', { details: { commits: commits(12), comparedTo: 'main' }, fold: true, heading: true, onDiff() {} }],
    [SIDE, 'ChangesList', { details: { commits: commits(3), comparedTo: 'main' }, fold: true, heading: true, onDiff() {} }],
    [SIDE, 'ChangesList', { details: { commits: commits(12) } }],
    [SIDE, 'ChangesList', { details: { commits: commits(2), comparedTo: 'main', unreviewable: 'Already in main' }, fold: true, heading: true, onDiff() {} }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [many, few, mainLine, inMain] = html;
  assert.match(text(many), /^Changes since main Commit 1/);
  assert.equal((many.match(/<li /g) ?? []).length, 5);
  assert.match(text(many), /Commit 5 · 2 hours ago Show 7 more commits ± See the diff$/);
  assert.equal((few.match(/<li /g) ?? []).length, 3);
  assert.doesNotMatch(few, /more commits/);
  // The main line's recent commits: all of them, no heading of its own (its card has one), no diff.
  assert.equal((mainLine.match(/<li /g) ?? []).length, 12);
  assert.doesNotMatch(mainLine, /<h4|See the diff|more commits/);
  assert.doesNotMatch(inMain, /See the diff/);
});
