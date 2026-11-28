// Run with: npm test — Code Space's calls between classes and functions (server/calls.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankOut, callLinks } from './calls.js';
import { extractFile, buildModel } from './codespace.js';
import { languageOf } from './codemap.js';

/** callLinks() of a little project given as { path: text }, as plain { from: [to…] } with sorted lists. */
function linksOf(project) {
  const files = Object.entries(project).map(([p, text]) => ({
    path: p, language: languageOf(p), extraction: extractFile(text, languageOf(p), { jsx: !p.endsWith('.ts') }),
  }));
  const { uses } = callLinks(files, new Set(Object.keys(project)));
  return Object.fromEntries([...uses].map(([k, v]) => [k, [...v].sort()]).sort(([a], [b]) => a.localeCompare(b)));
}

test('comments, strings and regular expressions are blanked out, keeping every line in its place', () => {
  const js = [
    "const a = 'call(x)'; // helper()",
    'const b = `text ${go(1)} more ${`inner ${deep()}`}`;',
    "const re = /['\"(]/g; run(re);",
    '/* block',
    '   stop() */ end();',
    'const half = total / 2; tail(half / 3);',
  ].join('\n');
  const { code, noComments } = blankOut(js, 'js');
  assert.equal(code.length, js.length);
  assert.equal(code.split('\n').length, js.split('\n').length);
  assert.ok(!code.includes('call(') && !code.includes('helper') && !code.includes('stop'), code);
  assert.ok(code.includes('go(1)') && code.includes('deep()'), 'code inside ${…} stays');
  assert.ok(code.includes('run(re)') && code.includes('end()') && code.includes('tail(half / 3)'), 'a regex or a division ends where it should');
  assert.ok(noComments.includes("'call(x)'") && !noComments.includes('helper'), 'noComments keeps strings');

  const py = ['x = "f(1)"  # g(2)', 'y = """', 'h(3)', '"""', "z = k('(')"].join('\n');
  const p = blankOut(py, 'py').code;
  assert.ok(!/[fgh]\(/.test(p) && p.includes('k('), p);
});

test('JavaScript: calls to its own functions and methods, imported ones, classes it creates and components it draws', () => {
  const links = linksOf({
    'src/util.js': [
      'export function helper(x) {',
      '  return x;',
      '}',
      'export class Store {',
      '  static open(name) {',
      '    return new Store(name);',
      '  }',
      '  get(key) {',
      '    return this.#read(key);',
      '  }',
      '  #read(key) {',
      '    return key;',
      '  }',
      '}',
      'export default function main() {',
      '  return helper(1);',
      '}',
    ].join('\n'),
    'src/app.jsx': [
      "import main, { helper as help, Store } from './util.js';",
      "import * as util from './util.js';",
      "import { Panel } from './Panel.jsx';",
      '',
      'export function App() {',
      '  const s = Store.open("x");',
      '  help(2);',
      '  util.helper(3);',
      '  main();',
      '  return <Panel store={s} />;',
      '}',
      '',
      'function load() {',
      '  return new Store("y");',
      '}',
    ].join('\n'),
    'src/Panel.jsx': [
      'export function Panel({ store }) {',
      '  return <div>{store.get("k")}</div>;',
      '}',
    ].join('\n'),
  });
  assert.deepEqual(links, {
    'src/app.jsx#App': ['src/Panel.jsx#Panel', 'src/util.js#Store.open', 'src/util.js#helper', 'src/util.js#main'],
    'src/app.jsx#load': ['src/util.js#Store'],
    'src/util.js#Store.get': ['src/util.js#Store.#read'],
    'src/util.js#Store.open': ['src/util.js#Store'],
    'src/util.js#main': ['src/util.js#helper'],
  });
});

test('JavaScript: what can\'t be told for sure is left out', () => {
  const links = linksOf({
    'a.js': [
      "import { run } from './b.js';",
      "import { again } from './index.js';",
      'export function first(run) {', // a parameter hides the imported run
      '  return run();',
      '}',
      'export function second() {',
      '  const run = () => 1;', // so does a variable
      '  return run();',
      '}',
      'export function third(x) {',
      '  // run() in a comment',
      '  const s = "run()";',
      '  x.run();', // a method of something unknown
      '  return third(x - 1);', // calling itself
      '}',
      'export function fourth() {',
      '  return again();', // re-exported from index.js: not followed
      '}',
      'export function fifth() {',
      '  const handlers = { first(e) { return e; } };', // defines a method, doesn't call first
      '  return handlers;',
      '}',
      'class Child extends Base {',
      '  go() {',
      '    return this.inherited();', // only Base would know
      '  }',
      '}',
    ].join('\n'),
    'b.js': 'export function run() {\n  return 1;\n}\n',
    'index.js': "export { again } from './c.js';\n",
    'c.js': 'export function again() {\n  return 2;\n}\n',
  });
  assert.deepEqual(links, {});
});

test('TypeScript: <Type> is not a component, but calls still count', () => {
  const links = linksOf({
    'm.ts': [
      'export interface Shape { size: number }',
      'export function area(s: Shape): number {',
      '  const t = <Shape>s;',
      '  return scale(t.size);',
      '}',
      'export function scale(n: number): number {',
      '  return n * 2;',
      '}',
    ].join('\n'),
  });
  assert.deepEqual(links, { 'm.ts#area': ['m.ts#scale'] });
});

test('Python: self and cls methods, imported functions and modules, and the classes it creates', () => {
  const links = linksOf({
    'pkg/__init__.py': '',
    'pkg/model.py': [
      'class Rider:',
      '    """A rider."""',
      '',
      '    def __init__(self, height):',
      '        self.height = self.clean(height)',
      '',
      '    def clean(self, h):',
      '        return h',
      '',
      '    @classmethod',
      '    def tall(cls):',
      '        return cls.make(2)',
      '',
      '    @classmethod',
      '    def make(cls, h):',
      '        return cls(h)',
      '',
      '',
      'def fit(rider):',
      '    """Calls nothing(): this is a docstring."""',
      '    return Rider.tall()',
    ].join('\n'),
    'pkg/sim.py': [
      'from .model import Rider, fit as fit_rider',
      'from . import model',
      'import pkg.model as m',
      '',
      '',
      'class Manager:',
      '    def run(self):',
      '        r = Rider(1)',
      '        fit_rider(r)',
      '        model.fit(r)',
      '        return self.finish(m.Rider.tall())',
      '',
      '    def finish(self, x):',
      '        def inner(y):',
      '            return y',
      '        return inner(x)',
      '',
      '',
      'def shadowed(fit_rider):',
      '    return fit_rider(1)',
      '',
      '',
      'def assigned():',
      '    Rider = dict',
      '    for model in []:',
      '        model.fit(1)',
      '    return Rider()',
    ].join('\n'),
  });
  assert.deepEqual(links, {
    'pkg/model.py#Rider.__init__': ['pkg/model.py#Rider.clean'],
    'pkg/model.py#Rider.tall': ['pkg/model.py#Rider.make'],
    'pkg/model.py#fit': ['pkg/model.py#Rider.tall'],
    'pkg/sim.py#Manager.finish': ['pkg/sim.py#Manager.finish.inner'],
    'pkg/sim.py#Manager.run': ['pkg/model.py#Rider', 'pkg/model.py#Rider.tall', 'pkg/model.py#fit', 'pkg/sim.py#Manager.finish'],
  });
});

test('Python: calls inside f-strings count, also from methods of classes nested in classes', () => {
  const py = [
    'x = f"{{not_a_call(1)}} {go(2):.1f} {d[\'k\']} {fmt(\'a(b\')!r:>{width(3)}}"',
    "y = rf'{raw(4)}' + 'plain {nope(5)}' + F\"\"\"",
    '{multi(6)}',
    '"""',
  ].join('\n');
  const { code } = blankOut(py, 'py');
  assert.equal(code.length, py.length);
  assert.ok(['go(2)', 'fmt(', 'width(3)', 'raw(4)', 'multi(6)'].every((c) => code.includes(c)), code);
  assert.ok(!code.includes('not_a_call') && !code.includes('nope') && !code.includes('a(b'), code);

  // As in bike-fit: torso_angle is only called inside an f-string, in a method of a class nested in a class, and
  // from a test that imports it from a package kept in src/.
  const links = linksOf({
    'src/fit/metrics/justin.py': [
      'def torso_angle(up):',
      '    return up[0]',
      '',
      'class Metric:',
      '    class ShoulderRule:',
      '        def visualize(self, up):',
      '            return [f"lean {torso_angle(up):.1f} deg",',
      '                    f"plain {up}"]',
    ].join('\n'),
    'tests/test_shoulder.py': [
      'from fit.metrics.justin import torso_angle',
      '',
      'def test_lean():',
      '    assert torso_angle([1]) == 1',
    ].join('\n'),
  });
  assert.deepEqual(links['src/fit/metrics/justin.py#Metric.ShoulderRule.visualize'], ['src/fit/metrics/justin.py#torso_angle']);
  assert.deepEqual(links['tests/test_shoulder.py#test_lean'], ['src/fit/metrics/justin.py#torso_angle']);
});

test('the model links classes and functions by their calls, files still by their imports', () => {
  const sources = {
    'src/a.py': 'from .b import helper\n\n\ndef main():\n    return helper()\n',
    'src/b.py': 'def helper():\n    return 1\n',
    'src/c.go': 'package main\n\nfunc Run() {\n\tHelp()\n}\n\nfunc Help() {}\n',
  };
  const files = Object.entries(sources).map(([p, text]) => ({ path: p, language: languageOf(p), extraction: extractFile(text, languageOf(p)) }));
  const model = buildModel({ files, allPaths: Object.keys(sources) });
  const by = Object.fromEntries(model.nodes.map((n) => [n.id, n]));
  assert.deepEqual(by['src/a.py#main'].uses, ['src/b.py#helper']);
  assert.deepEqual(by['src/b.py#helper'].usedBy, ['src/a.py#main']);
  assert.deepEqual(by['src/a.py'].uses, ['src/b.py'], 'files keep their imports');
  assert.equal(by['src/a.py'].callLinks, true);
  assert.equal(by['src/c.go'].callLinks, false, 'Go: no calls worked out, so its functions borrow the file\'s links');
  assert.deepEqual(by['src/c.go#Run'].uses, []);

  // A link to a class or function that isn't sent (big projects) is still there.
  const some = buildModel({ files, allPaths: Object.keys(sources), only: ['src/b.py'] });
  assert.deepEqual(some.nodes.find((n) => n.id === 'src/b.py#helper').usedBy, ['src/a.py#main']);
});

test('linking up a big project stays quick', () => {
  const files = [];
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const lines = [`import { f${(i + 1) % N} } from './m${(i + 1) % N}.js';`, `import { C${(i + 7) % N} } from './m${(i + 7) % N}.js';`];
    lines.push(`import * as other from './m${(i + 13) % N}.js';`);
    lines.push(`export class C${i} {`);
    for (let j = 0; j < 8; j++) lines.push(`  m${j}(a) {`, `    this.m${(j + 1) % 8}(a);`, `    other.f${(i + 13) % N}(a);`, '    return a.map((x) => x + 1);', '  }');
    lines.push('}');
    for (let j = 0; j < 6; j++) lines.push(`export function ${j ? `g${j}_${i}` : `f${i}`}(x) {`, `  const y = f${(i + 1) % N}(x);`, `  return new C${(i + 7) % N}(y);`, '}');
    const text = lines.join('\n');
    files.push({ path: `m${i}.js`, language: 'js', text });
  }
  const t0 = performance.now();
  for (const f of files) f.extraction = extractFile(f.text, 'js');
  const t1 = performance.now();
  const links = callLinks(files, new Set(files.map((f) => f.path)));
  const t2 = performance.now();
  assert.deepEqual([...links.uses.get('m5.js#f5')].sort(), ['m12.js#C12', 'm6.js#f6']);
  assert.ok(links.uses.get('m5.js#C5.m0').has('m18.js#f18'));
  // Generous limits (slow machines): reading is done once per file version and cached; linking once per commit.
  assert.ok(t1 - t0 < 8000, `reading took ${Math.round(t1 - t0)} ms`);
  assert.ok(t2 - t1 < 3000, `linking took ${Math.round(t2 - t1)} ms`);
});
