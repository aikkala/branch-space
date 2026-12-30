// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { findDefinitions, definitionAt, parseDiff, importsInLine, resolveImport, languageOf, fileRole, parseHunks, fileDiff } from './codemap.js';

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
  assert.equal(resolveImport('lib.core', 'tests/test_core.py', new Set(['src/lib/core.py'])), 'src/lib/core.py', 'the src/ layout');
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
    const rev = async (r) => (await git(['rev-parse', r], { cwd: dir })).stdout.trim();
    const map = { mergeBase: await rev('main'), headSha: await rev('feature') };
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

test('findDefinitions: methods and arrows whose default argument calls a function are found', () => {
  const src = [
    'class Jobs {',
    '  pathsOf(job, vars = this.varsOf()) {',
    '    return 1;',
    '  }',
    '  other(a = f(g(1))) {',
    '  }',
    '  field = (x = f()) => x;',
    '}',
    'const top = (a = f()) => a;',
    '',
  ].join('\n');
  const names = findDefinitions(src, 'js').map((d) => d.qualified);
  assert.ok(names.includes('Jobs.pathsOf'));
  assert.ok(names.includes('Jobs.field'));
  assert.ok(names.includes('top'));
});

test('reads a diff of files whose names git quotes (non-ASCII, quotes, tabs)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-codemap-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'ünï.py'), 'a = 1\n');
    fs.writeFileSync(path.join(dir, 'old ä.txt'), 'same\nsame\nsame\n');
    await git(['add', '.'], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', 'one'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'ünï.py'), 'a = 2\n');
    fs.writeFileSync(path.join(dir, 'ブランチ.js'), 'x\n');
    fs.writeFileSync(path.join(dir, 'empty "q".txt'), '');
    fs.renameSync(path.join(dir, 'old ä.txt'), path.join(dir, 'new\tö.txt'));
    await git(['add', '-A'], { cwd: dir });
    await git([...ID, 'commit', '-q', '-m', 'two'], { cwd: dir });
    const { stdout } = await git(['diff', '--no-color', '--no-ext-diff', '-U0', '--find-renames', 'HEAD~1', 'HEAD'], { cwd: dir });
    const files = parseDiff(stdout);
    assert.deepEqual(files.map((f) => [f.path, f.status, f.oldPath]).sort(), [
      ['empty "q".txt', 'added', null],
      ['new\tö.txt', 'renamed', 'old ä.txt'],
      ['ünï.py', 'changed', null],
      ['ブランチ.js', 'added', null],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('languageOf knows C and C++ files', () => {
  for (const f of ['a.c', 'a.h', 'src/a.cc', 'a.cpp', 'a.cxx', 'a.hpp', 'a.hh', 'A.CPP']) assert.equal(languageOf(f), 'c', f);
  assert.equal(fileRole('src/main.c'), 'code');
});

test('finds functions in C, with Allman and K&R braces, and skips prototypes, calls and statements', () => {
  const src = [
    '#include <stdio.h>', //                 1
    '#include "util.h"',
    '',
    'int add(int a, int b);', //             4  prototype
    '',
    'static inline int add(int a, int b) {', // 6
    '    return helper(a,', //               7
    '                  b);',
    '}', //                                  9
    '',
    'char *name_of(struct node *n)', //      11
    '{',
    '    if (n) {',
    '        printf("x");',
    '    }',
    '    return n->name;',
    '}', //                                  17
    '',
    'int main(int argc,', //                 19
    '         char **argv) {',
    '    return add(1, 2);',
    '}', //                                  22
  ].join('\n');
  const defs = findDefinitions(src, 'c');
  assert.deepEqual(defs.map((d) => [d.name, d.kind, d.line, d.end]), [
    ['add', 'function', 6, 9],
    ['name_of', 'function', 11, 17],
    ['main', 'function', 19, 22],
  ]);
});

test('finds structs, unions and enums in C, not forward declarations or functions returning them', () => {
  const src = [
    'struct node;', //                       1
    'typedef struct list {', //              2
    '    int len;',
    '    struct node *head;',
    '} list_t;', //                          5
    '',
    'struct node *make_node(void) {', //     7
    '    struct node *n = malloc(sizeof *n);',
    '    return n;',
    '}', //                                  10
    '',
    'enum color { RED, GREEN };', //         12
    'union u {', //                          13
    '    int i;',
    '};', //                                 15
  ].join('\n');
  const defs = findDefinitions(src, 'c');
  assert.deepEqual(defs.map((d) => [d.name, d.kind, d.line, d.end]), [
    ['list', 'class', 2, 5],
    ['make_node', 'function', 7, 10],
    ['color', 'class', 12, 12],
    ['u', 'class', 13, 15],
  ]);
});

test('finds C++ classes, inline methods and out-of-class methods', () => {
  const src = [
    '#include "shape.hpp"', //               1
    '',
    'namespace geo {', //                    3
    '',
    'template <typename T>', //              5
    'class Shape : public Base {', //        6
    'public:', //                            7
    '    Shape(int n) : n_(n) {}', //        8   no return type: constructor not found (ok)
    '    virtual double area() const {', //  9
    '        return compute(n_,', //         10
    '                       2);',
    '    }', //                              12
    '    static Shape *make(int n);', //     13  prototype
    '};', //                                 14
    '', //                                   15
    'double Shape::perimeter() const', //    16
    '{', //                                  17
    '    return std::sqrt(2.0);', //         18
    '}', //                                  19
    '', //                                   20
    'Shape::Shape(int n) : n_(n) {', //      21
    '}', //                                  22
    '', //                                   23
    '}  // namespace geo', //                24
  ].join('\n');
  const defs = findDefinitions(src, 'c');
  assert.deepEqual(defs.map((d) => [d.qualified, d.kind, d.line, d.end]), [
    ['Shape', 'class', 6, 14],
    ['Shape.area', 'method', 9, 12],
    ['Shape.perimeter', 'method', 16, 19],
    ['Shape.Shape', 'method', 21, 22],
  ]);
});

test('reads #include "…" lines and resolves them in a C project', () => {
  assert.deepEqual(importsInLine('#include "util.h"', 'c'), ['util.h']);
  assert.deepEqual(importsInLine('  # include "sub/a.hpp"', 'c'), ['sub/a.hpp']);
  assert.deepEqual(importsInLine('#include <stdio.h>', 'c'), []);
  const files = new Set(['src/main.c', 'src/util.h', 'include/api.h', 'lib/x.h']);
  assert.equal(resolveImport('util.h', 'src/main.c', files), 'src/util.h');
  assert.equal(resolveImport('api.h', 'src/main.c', files), 'include/api.h');
  assert.equal(resolveImport('lib/x.h', 'src/main.c', files), 'lib/x.h');
  assert.equal(resolveImport('missing.h', 'src/main.c', files), null);
});
