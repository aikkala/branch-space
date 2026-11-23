// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { findDefinitions, definitionAt, parseDiff, touchedSymbols, importsInLine, resolveImport, languageOf, fileRole, codeMap, codeMapText, parseHunks, fileDiff } from './codemap.js';
import { codeMapLayout, NODE_W } from '../web/src/codemapLayout.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

test('finds classes, methods and functions in JavaScript, with where each one ends', () => {
  const src = [
    "import { x } from './x.js';", //   1
    '',
    'export class Repo {', //           3
    '  constructor(dir) {', //          4
    '    this.dir = dir;',
    '  }',
    '',
    '  async branches() {', //          8
    '    if (this.dir) {',
    '      return [];',
    '    }',
    '  }', //                           12
    '}', //                             13
    '',
    'export function helper(a,', //     15
    '  b) {',
    '  const inner = () => 1;', //      17
    '  return a + b;',
    '}', //                             19
    'const arrow = async (n) => {', //  20
    '  return n;',
    '};',
  ].join('\n');
  const defs = findDefinitions(src, 'js');
  const by = Object.fromEntries(defs.map((d) => [d.qualified, d]));
  // `inner` is a small helper inside `helper`: part of it, not listed on its own.
  assert.deepEqual(Object.keys(by), ['Repo', 'Repo.constructor', 'Repo.branches', 'helper', 'arrow']);
  assert.equal(by.Repo.kind, 'class');
  assert.equal(by['Repo.branches'].kind, 'method');
  assert.equal(by.helper.kind, 'function');
  assert.deepEqual([by.Repo.line, by.Repo.end], [3, 13]);
  assert.deepEqual([by['Repo.branches'].line, by['Repo.branches'].end], [8, 12]);
  assert.deepEqual([by.helper.line, by.helper.end], [15, 19]);
  assert.equal(definitionAt(defs, 10).qualified, 'Repo.branches');
  assert.equal(definitionAt(defs, 17).qualified, 'helper');
  assert.equal(definitionAt(defs, 1), null);
});

test('finds classes and functions in Python and Go', () => {
  const py = ['class Shop:', '    def buy(self, item):', '        return item', '', 'def main():', '    Shop().buy(1)'].join('\n');
  const defs = findDefinitions(py, 'py');
  assert.deepEqual(defs.map((d) => [d.qualified, d.kind, d.line, d.end]), [
    ['Shop', 'class', 1, 3],
    ['Shop.buy', 'method', 2, 3],
    ['main', 'function', 5, 6],
  ]);
  const go = ['type Server struct {', '  port int', '}', '', 'func (s *Server) Start() error {', '  return nil', '}', 'func main() {', '}'].join('\n');
  assert.deepEqual(findDefinitions(go, 'go').map((d) => [d.qualified, d.kind]), [
    ['Server', 'class'],
    ['Server.Start', 'method'],
    ['main', 'function'],
  ]);
});

test('reads a diff: which lines of which files changed, renames, new and removed files', () => {
  const diff = [
    'diff --git a/src/a.js b/src/a.js',
    'index 1..2 100644',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -3,2 +3,3 @@ function x() {',
    '--- a markdown rule that was removed',
    '-old',
    '+new',
    '+newer',
    '+newest',
    'diff --git a/new.py b/new.py',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.py',
    '@@ -0,0 +1 @@',
    '+print(1)',
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    'diff --git a/old/name.js b/new/name.js',
    'similarity index 90%',
    'rename from old/name.js',
    'rename to new/name.js',
  ].join('\n');
  const files = parseDiff(diff);
  assert.deepEqual(files.map((f) => [f.path, f.status, f.oldPath, f.added, f.removed]), [
    ['src/a.js', 'changed', null, 3, 2],
    ['new.py', 'added', null, 1, 0],
    ['gone.txt', 'removed', 'gone.txt', 0, 1],
    ['new/name.js', 'renamed', 'old/name.js', 0, 0],
  ]);
  assert.deepEqual(files[0].newLines, [3, 4, 5]);
  assert.deepEqual(files[0].oldLines, [3, 4]);
});

test('names the functions a change adds, changes and removes', () => {
  const oldDefs = findDefinitions('function keep() {\n  return 1;\n}\nfunction drop() {\n  return 2;\n}\n', 'js');
  const newDefs = findDefinitions('function keep() {\n  return 10;\n}\nfunction fresh() {\n  return 3;\n}\n', 'js');
  const { symbols, other } = touchedSymbols({ newLines: [2, 4, 5, 6], oldLines: [2, 4, 5, 6] }, newDefs, oldDefs);
  const by = Object.fromEntries(symbols.map((s) => [s.qualified, s.status]));
  assert.deepEqual(by, { keep: 'changed', fresh: 'added', drop: 'removed' });
  assert.equal(other, 0);
  assert.equal(touchedSymbols({ newLines: [9] }, newDefs, oldDefs).other, 1);
});

test('finds what a line imports and which project file that is', () => {
  const files = new Set(['server/repo.js', 'server/git.js', 'web/src/App.jsx', 'pkg/__init__.py', 'pkg/models.py', 'pkg/views.py']);
  assert.deepEqual(importsInLine("import { git } from './git.js';", 'js'), ['./git.js']);
  assert.deepEqual(importsInLine("const x = require('../server/repo')", 'js'), ['../server/repo']);
  assert.equal(resolveImport('./git.js', 'server/repo.js', files), 'server/git.js');
  assert.equal(resolveImport('../../server/repo', 'web/src/App.jsx', files), 'server/repo.js');
  assert.equal(resolveImport('react', 'web/src/App.jsx', files), null);
  assert.deepEqual(importsInLine('from .models import Shop', 'py'), ['.models']);
  assert.deepEqual(importsInLine('from . import models, views', 'py'), ['.models', '.views']);
  assert.equal(resolveImport('.models', 'pkg/views.py', files), 'pkg/models.py');
  assert.equal(resolveImport('pkg.models', 'pkg/views.py', files), 'pkg/models.py');
  assert.equal(languageOf('a/b.tsx'), 'js');
  assert.equal(languageOf('README.md'), null);
  assert.equal(fileRole('server/repo.test.js'), 'test');
  assert.equal(fileRole('README.md'), 'docs');
  assert.equal(fileRole('web/src/styles.css'), 'style');
});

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

test('makes the code map of a branch: files, functions and who uses whom', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-codemap-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await commit(dir, {
      'src/store.js': 'export class Store {\n  get(k) {\n    return k;\n  }\n}\n',
      'src/api.js': "import { Store } from './store.js';\nexport function list() {\n  return new Store().get(1);\n}\n",
      'src/other.js': "import { list } from './api.js';\nlist();\n",
      'README.md': '# hi\n',
    }, 'start');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, {
      'src/store.js': 'export class Store {\n  get(k) {\n    return k * 2;\n  }\n\n  put(k) {\n    return k;\n  }\n}\n',
      'src/api.js': "import { Store } from './store.js';\nexport function list() {\n  return new Store().get(1);\n}\nexport function add() {\n  return new Store().put(1);\n}\n",
      'README.md': '# hello\n',
    }, 'feature work');
    // Main moves on meanwhile: that change must not show up in the branch's map.
    await git(['checkout', '-q', 'main'], { cwd: dir });
    await commit(dir, { 'src/later.js': 'export const later = 1;\n' }, 'later');

    const map = await codeMap(new Repo(dir), 'main', 'feature');
    assert.deepEqual(map.files.map((f) => f.path), ['README.md', 'src/api.js', 'src/store.js']);
    const by = Object.fromEntries(map.files.map((f) => [f.path, f]));
    assert.deepEqual(by['src/store.js'].symbols.map((s) => [s.qualified, s.kind, s.status]), [
      ['Store.get', 'method', 'changed'],
      ['Store.put', 'method', 'added'],
    ]);
    assert.deepEqual(by['src/api.js'].symbols.map((s) => [s.qualified, s.status]), [['add', 'added']]);
    assert.deepEqual(by['src/api.js'].imports, ['src/store.js']);
    assert.deepEqual(by['src/store.js'].usedBy, ['src/api.js']);
    assert.equal(by['src/api.js'].usedByOthers, 1); // src/other.js, unchanged
    assert.deepEqual(by['src/api.js'].usedByOtherFiles, ['src/other.js']);
    assert.equal(by['README.md'].role, 'docs');
    assert.equal(map.totals.files, 3);
    assert.match(codeMapText(map), /src\/store\.js \[changed, \+\d+ −\d+\]: Store\.get\(\) changed, Store\.put\(\) added/);

    // The diagram puts the file that uses another to its left, and the README on its own below.
    const g = codeMapLayout(map.files);
    const at = Object.fromEntries(g.nodes.map((n) => [n.file.path, n]));
    assert.ok(at['src/api.js'].x < at['src/store.js'].x);
    assert.ok(at['README.md'].loose);
    assert.ok(at['README.md'].y > at['src/api.js'].y);
    assert.deepEqual(g.edges.map((e) => [e.from, e.to]), [['src/api.js', 'src/store.js']]);
    assert.ok(g.width >= 2 * NODE_W);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the diagram copes with files that use each other in a circle, and draws only the biggest changes', () => {
  const f = (p, imports, usedBy, size = 1) => ({ path: p, folder: '', imports, usedBy, added: size, removed: 0 });
  const g = codeMapLayout([f('a.js', ['b.js'], ['b.js']), f('b.js', ['a.js'], ['a.js'])]);
  assert.equal(g.nodes.length, 2);
  assert.equal(g.edges.length, 2);
  const many = Array.from({ length: 50 }, (_, i) => f(`f${i}.js`, [], [], i));
  const big = codeMapLayout(many, { maxNodes: 10 });
  assert.equal(big.nodes.length, 10);
  assert.equal(big.hidden, 40);
  assert.ok(big.nodes.every((n) => Number(n.file.path.slice(1, -3)) >= 40));
});

test('reads the changed parts of a diff, with line numbers on each side', () => {
  const text = [
    'diff --git a/x.js b/x.js', 'index 1..2 100644', '--- a/x.js', '+++ b/x.js',
    '@@ -2,3 +2,3 @@ function f() {', ' a', '-b', '+c', ' d', '\\ No newline at end of file',
  ].join('\n');
  const { binary, hunks } = parseHunks(text);
  assert.equal(binary, false);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].context, 'function f() {');
  assert.deepEqual(hunks[0].lines.map((l) => [l.t, l.text, l.old, l.new]), [
    ['same', 'a', 2, 2], ['del', 'b', 3, null], ['add', 'c', null, 3], ['same', 'd', 4, 4],
  ]);
  assert.equal(parseHunks('diff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n').binary, true);
});

test('shows the changes to one file, or only those to one function', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-diff-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    const fns = (a, b) => [
      'export function one() {', `  return ${a};`, '}', '', '// a', '// b', '// c', '// d', '// e', '// f', '// g', '// h', '',
      'export function two() {', `  return ${b};`, '}', '',
    ].join('\n');
    await commit(dir, { 'src/m.js': fns(1, 2) }, 'start');
    await git(['checkout', '-q', '-b', 'feature'], { cwd: dir });
    await commit(dir, { 'src/m.js': fns(10, 20) }, 'change both');
    const repo = new Repo(dir);
    const map = await codeMap(repo, 'main', 'feature');
    const whole = await fileDiff(repo, map.mergeBase, map.headSha, { path: 'src/m.js' });
    assert.equal(whole.hunks.length, 2);
    assert.equal(whole.symbol, null);

    const two = await fileDiff(repo, map.mergeBase, map.headSha, { path: 'src/m.js', symbol: 'two', kind: 'function' });
    assert.equal(two.symbol.found, true);
    assert.deepEqual(two.symbol.newLines, [14, 16]);
    assert.equal(two.hunks.length, 1);
    const changed = two.hunks[0].lines.filter((l) => l.t !== 'same');
    assert.deepEqual(changed.map((l) => [l.t, l.text.trim(), l.inside]), [['del', 'return 2;', true], ['add', 'return 20;', true]]);

    // A name that isn't there: all the file's changes, saying so.
    const missing = await fileDiff(repo, map.mergeBase, map.headSha, { path: 'src/m.js', symbol: 'three', kind: 'function' });
    assert.equal(missing.symbol.found, false);
    assert.equal(missing.hunks.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a definition does not run on into the comment of the next one', () => {
  const js = 'const a = (p) => p + 1;\n\n/**\n * About b.\n */\nfunction b() {\n  return 1;\n  // its own comment\n}\n';
  assert.deepEqual(findDefinitions(js, 'js').map((d) => [d.name, d.line, d.end]), [['a', 1, 1], ['b', 6, 9]]);
  const py = 'def c():\n    pass\n    # inside c\n\n# About d.\ndef d():\n    pass\n';
  assert.deepEqual(findDefinitions(py, 'py').map((d) => [d.name, d.line, d.end]), [['c', 1, 3], ['d', 6, 7]]);
});
