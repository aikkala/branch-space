// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { CodeSpace, linesPerSymbol } from './codespace.js';
import { reviewView, reviewLayers, reviewLayersText, doneCriteria, askedForBranch, askedForPr, mismatchOf } from './reviewView.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, files, msg) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    if (text == null) await git(['rm', '-q', file], { cwd });
    else {
      fs.writeFileSync(path.join(cwd, file), text);
      await git(['add', file], { cwd });
    }
  }
  await git([...ID, 'commit', '-q', '-m', msg], { cwd });
}

const STORE = (body, extra = '') => `export class Store {\n  get(k) {\n    return ${body};\n  }\n${extra}}\n`;
const LONG = (n, word) => Array.from({ length: n }, (_, i) => `  const v${i} = '${word}${i}';`).join('\n');

async function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-review-view-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await commit(dir, {
    '.branch-space/system.yaml': 'summary: A shop.\nsubsystems:\n  - id: data\n    name: Data\n    description: Keeps things.\n    files: [src/store.js]\n  - id: web\n    name: Web\n    files: [src/api.js, src/other.js, src/page.js]\n',
    '.branch-space/code/src/api.js.yaml': 'description: The shop API.\nsymbols:\n  big:\n    description: Does a big thing.\n  quiet:\n    description: Stays the same.\n',
    'src/store.js': STORE('k'),
    'src/api.js': `import { Store } from './store.js';\nexport function list() {\n  return new Store().get(1);\n}\nexport function big() {\n${LONG(3, 'a')}\n}\nexport function quiet() {\n  return 0;\n}\n`,
    'src/other.js': "import { list } from './api.js';\nexport function show() {\n  return list();\n}\n",
    'src/page.js': "export function page() {\n  return 'p';\n}\n",
    'README.md': '# hi\n',
  }, 'start');
  await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
  await commit(dir, {
    '.branch-space/code/src/api.js.yaml': 'description: The shop API.\nsymbols:\n  big:\n    description: Does a big thing.\n  quiet:\n    description: Stays the same, reworded.\n',
    'src/store.js': STORE('k * 2', '\n  put(k) {\n    return k;\n  }\n'),
    'src/api.js': `import { Store } from './store.js';\nexport function list() {\n  return new Store().get(1);\n}\nexport function big() {\n${LONG(14, 'b')}\n}\nexport function quiet() {\n  return 0;\n}\nexport function add() {\n  return new Store().put(1);\n}\n`,
    'README.md': '# hello\n',
  }, 'feature work');
  // The main line moves on meanwhile: that is not part of the branch's changes.
  await git(['checkout', '-q', 'main'], { cwd: dir });
  await commit(dir, { 'src/later.js': 'export const later = 1;\n' }, 'later');
  return dir;
}

test('Code Space marks what may be affected: unchanged code that uses the changed code', async () => {
  const dir = await makeProject();
  try {
    const m = await new CodeSpace(new Repo(dir)).model('feature', { base: 'main' });
    const node = (id) => m.nodes.find((n) => n.id === id);
    // list() creates a Store, which changed; show() only calls list(), which didn't: one step out only.
    assert.equal(node('src/api.js#list').change, null);
    assert.equal(node('src/api.js#list').affected, true);
    assert.deepEqual(node('src/api.js#list').affectedBy, ['src/store.js#Store'], 'it creates a Store, whose methods changed');
    assert.equal(node('src/other.js#show').affected, undefined);
    // other.js imports api.js, which changed.
    assert.equal(node('src/other.js').affected, true);
    assert.deepEqual(node('src/other.js').affectedBy, ['src/api.js']);
    assert.equal(node('src/page.js').affected, undefined, 'it uses nothing that changed');
    assert.equal(node('src/store.js#Store.get').affected, undefined, 'changed code is not "affected"');
    assert.deepEqual(m.compare.affected, { files: 1, symbols: 1 });
    // How much changed: lines per file and per class or function, and the files that aren't code.
    assert.equal(node('src/api.js#big').linesChanged > 10, true);
    assert.equal(node('src/store.js#Store.get').linesChanged, 2);
    assert.ok(node('src/api.js').added > 0);
    assert.deepEqual(m.compare.others.map((o) => [o.path, o.status, o.role]), [['README.md', 'changed', 'docs']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the review view leads from the parts of the project down to what to look at closely', async () => {
  const dir = await makeProject();
  try {
    const repo = new Repo(dir);
    const v = await reviewView(new CodeSpace(repo), { ref: 'feature', base: 'main', asked: { source: 'task', text: 'x' } });
    assert.equal(v.asked.source, 'task');
    assert.equal(v.compared.base, 'main');
    assert.equal(v.compared.to, (await git(['rev-parse', 'feature'], { cwd: dir })).stdout.trim());
    // Step 3: the parts touched, and the files with their classes and functions.
    assert.deepEqual(v.design.subsystems.map((s) => s.name).sort(), ['Data', 'Web']);
    assert.ok(v.design.subsystems.every((s) => s.fromSystem));
    const files = Object.fromEntries(v.design.files.map((f) => [f.path, f]));
    assert.deepEqual(Object.keys(files).sort(), ['src/api.js', 'src/store.js']);
    assert.deepEqual(files['src/store.js'].symbols.map((s) => [s.qualified, s.change]), [['Store', 'changed'], ['Store.get', 'changed'], ['Store.put', 'new']]);
    assert.deepEqual(files['src/api.js'].symbols.map((s) => [s.qualified, s.change]), [['big', 'changed'], ['add', 'new']]);
    assert.deepEqual(v.design.others.map((o) => o.path), ['README.md']);
    // Step 4: big() changed a lot but its description didn't; quiet() was reworded but its code didn't change;
    // add() and Store.put are new with no description, but small.
    const why = Object.fromEntries(v.closer.mismatches.map((m) => [m.id, m.reason]));
    assert.equal(why['src/api.js#big'], 'code');
    assert.equal(why['src/api.js#quiet'], 'description');
    assert.equal(why['src/api.js#add'], undefined, 'a three-line helper needs no description');
    assert.equal(why['src/store.js#Store.put'], undefined, 'nor does a method');
    assert.equal(why['src/api.js#list'], undefined);
    assert.equal(v.closer.mismatches[0].reason, 'code', 'the biggest worry first');
    assert.deepEqual(v.closer.affected.map((a) => [a.path, a.file, a.symbols.map((s) => s.qualified)]), [
      ['src/api.js', false, ['list']],
      ['src/other.js', true, []],
    ]);
    // The same, in words, for Claude's review.
    const text = reviewLayersText(v);
    assert.match(text, /src\/store\.js \[changed, \+\d+ −\d+\]: Store changed, Store\.get\(\) changed, Store\.put\(\) new/);
    assert.match(text, /src\/api\.js big: code changed but its description did not/);
    assert.match(text, /may be affected\): 1 file\(s\), 1 class\(es\) or function\(s\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('what counts as done is read from the task or PR text', () => {
  assert.deepEqual(doneCriteria('Make it blue.\n\n## Done when\n- the button is blue\n- tests pass\n\nMore text.'), ['the button is blue', 'tests pass']);
  assert.deepEqual(doneCriteria('Make it.\nDone when: the page loads fast.'), ['the page loads fast.']);
  assert.deepEqual(doneCriteria('**Acceptance criteria**\n1. one\n2. two\n   and more'), ['one', 'two and more']);
  assert.deepEqual(doneCriteria('Todo\n- [ ] a\n- [x] b'), ['a', 'b']);
  assert.deepEqual(doneCriteria('Just do it.'), []);

  const asked = askedForBranch({ job: { prompt: 'Continue…', originalPrompt: 'Add a page\n\nDone when:\n- it shows', status: 'failed', unfinishedReason: 'Tests fail.' } });
  assert.equal(asked.source, 'task');
  assert.equal(asked.title, 'Add a page');
  assert.deepEqual(asked.done, ['it shows']);
  assert.deepEqual(asked.outcome, { status: 'failed', unfinished: 'Tests fail.', question: false });
  const none = askedForBranch({ commits: [{ subject: 'Fix the header' }] });
  assert.equal(none.source, 'commits');
  assert.deepEqual(none.commits, ['Fix the header']);
  const pr = askedForPr({ title: 'Faster', body: '- [ ] loads in 1s', state: 'open' });
  assert.deepEqual([pr.source, pr.title, pr.done], ['pr', 'Faster', ['loads in 1s']]);
});

test('description mismatches and line counts, worked out from the nodes', () => {
  const sym = { kind: 'function', descriptionSource: 'claude', descriptionChanged: false, status: 'fresh' };
  assert.equal(mismatchOf({ ...sym, change: 'changed', linesChanged: 3 }), null, 'a small change');
  assert.equal(mismatchOf({ ...sym, change: 'changed', linesChanged: 3, status: 'stale' }).reason, 'code', 'not checked since');
  assert.equal(mismatchOf({ ...sym, change: 'changed', linesChanged: 30, descriptionChanged: true }), null, 'both changed');
  assert.equal(mismatchOf({ ...sym, change: null, descriptionChanged: true, previousDescription: null }), null, 'newly described is fine');
  assert.equal(mismatchOf({ kind: 'function', change: 'new', descriptionSource: null, linesChanged: 20 }, { hasFolder: false }), null, 'no descriptions in the project');
  assert.equal(mismatchOf({ kind: 'function', change: 'new', descriptionSource: null, linesChanged: 2 }), null, 'a small helper');
  assert.equal(mismatchOf({ kind: 'function', change: 'new', descriptionSource: null, linesChanged: 9 }).reason, 'undescribed');
  assert.throws(() => reviewLayers({ nodes: [] }), /nothing to compare/);

  const counts = linesPerSymbol({ newLines: [2, 3, 6], oldLines: [2] }, [
    { qualified: 'A', line: 1, end: 8 }, { qualified: 'A.m', line: 5, end: 7 },
  ], [{ qualified: 'A', line: 1, end: 4 }]);
  assert.deepEqual(Object.fromEntries(counts), { A: 3, 'A.m': 1 });
});
