// Run with: npm test — Code Space's semantic model: extraction, fingerprints, staleness, stamping, map confirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import {
  extractFile, fingerprint, parseDescriptions, parseSystem, entryStatus, fileStatus, stampText, globToRegExp,
  buildModel, CodeSpace, stampFingerprints, confirmDescriptions, describeStatus, runMapCommand, codeSpacePrompt,
  descriptionPath, sourcePathOf, matchDescriptions, STAMP_MESSAGE, README_FILE, parseNameStatus,
  mapDigest, cleanFocus, focusLabel, describePrompt, compareUsage, jobTokens,
} from './codespace.js';

const PY = [
  '"""Runs simulations of a rider on a bike."""', // 1
  'import numpy',
  'from .model import Rider',
  '',
  '',
  'class SimulationManager:', // 6
  '    """Owns one simulation."""',
  '',
  '    def __init__(self, config):', // 9
  '        self.config = config',
  '',
  '    def step(self, action):', // 12
  '        """Advance by one action.',
  '',
  '        More detail here.',
  '        """',
  '        return self.config',
  '',
  '',
  '# Builds a manager from a file.', // 20
  'def load(path):',
  '    return SimulationManager(path)',
].join('\n');

const JS = [
  '/**', // 1
  ' * The repo helpers.',
  ' */',
  '',
  "import { git } from './git.js';", // 5
  '',
  '/** Everything about the repository. */',
  'export class Repo {', // 8
  '  // The branches, newest first.',
  '  async branches() {', // 10
  '    return [];',
  '  }',
  '}',
  '',
  '// ---- helpers ----',
  'export function plain(a) {', // 16
  '  return a;',
  '}',
].join('\n');

test('extracts classes, methods and functions with docstrings, comments and imports', () => {
  const py = extractFile(PY, 'py');
  const by = Object.fromEntries(py.symbols.map((s) => [s.qualified, s]));
  assert.deepEqual(Object.keys(by), ['SimulationManager', 'SimulationManager.__init__', 'SimulationManager.step', 'load']);
  assert.equal(by['SimulationManager.step'].kind, 'method');
  assert.equal(by['SimulationManager.step'].line, 12);
  assert.equal(by.SimulationManager.docstring, 'Owns one simulation.');
  assert.equal(by['SimulationManager.step'].docstring, 'Advance by one action.', 'only the first paragraph');
  assert.equal(by.load.docstring, 'Builds a manager from a file.', 'a leading comment when there is no docstring');
  assert.equal(by['SimulationManager.__init__'].docstring, null);
  assert.equal(py.docstring, 'Runs simulations of a rider on a bike.');
  assert.deepEqual(py.imports, ['numpy', '.model']);
  for (const s of py.symbols) assert.match(s.fingerprint, /^[0-9a-f]{8}$/);

  const js = extractFile(JS, 'js');
  const jby = Object.fromEntries(js.symbols.map((s) => [s.qualified, s]));
  assert.equal(js.docstring, 'The repo helpers.');
  assert.equal(jby.Repo.docstring, 'Everything about the repository.');
  assert.equal(jby['Repo.branches'].docstring, 'The branches, newest first.');
  assert.equal(jby.plain.docstring, null, 'a section divider is not a description');
  assert.deepEqual(js.imports, ['./git.js']);
});

test('fingerprints ignore whitespace but notice real changes; a class ignores its methods\' bodies', () => {
  assert.equal(fingerprint('def f(x):\n    return x'), fingerprint('def f(x):\n        return   x\n'));
  assert.notEqual(fingerprint('def f(x):\n    return x'), fingerprint('def f(x):\n    return x + 1'));

  const before = Object.fromEntries(extractFile(PY, 'py').symbols.map((s) => [s.qualified, s.fingerprint]));
  const bodyChanged = Object.fromEntries(extractFile(PY.replace('return self.config', 'return self.config * 2'), 'py').symbols.map((s) => [s.qualified, s.fingerprint]));
  assert.notEqual(bodyChanged['SimulationManager.step'], before['SimulationManager.step']);
  assert.equal(bodyChanged.SimulationManager, before.SimulationManager, 'a change inside a method leaves the class as it was');
  assert.equal(bodyChanged.load, before.load);

  const renamed = Object.fromEntries(extractFile(PY.replace('def step(', 'def advance('), 'py').symbols.map((s) => [s.qualified, s.fingerprint]));
  assert.notEqual(renamed.SimulationManager, before.SimulationManager, 'renaming a method changes the class');

  const moved = Object.fromEntries(extractFile('\n\n\n' + PY, 'py').symbols.map((s) => [s.qualified, s.fingerprint]));
  assert.deepEqual(moved, before, 'moving code down the file is not a change');
});

test('reads description files and tells fresh, out of date, gone and undescribed apart', () => {
  const ex = extractFile(PY, 'py');
  const fp = Object.fromEntries(ex.symbols.map((s) => [s.qualified, s.fingerprint]));
  const yaml = [
    'description: Coordinates running simulations.',
    'symbols:',
    '  SimulationManager:',
    '    description: Owns one simulation from setup to teardown.',
    '    responsibilities:',
    '      - Set up the environment',
    '      - Step the simulation',
    '    notes: Not thread-safe.',
    `    fingerprint: ${fp.SimulationManager}`,
    '  SimulationManager.step:',
    '    description: Advances the simulation.',
    '    fingerprint: deadbeef',
    '  load: Builds a manager.',
    '  Gone.method:',
    '    description: Used to exist.',
    `    fingerprint: ${fp.load}`,
  ].join('\n');
  const d = parseDescriptions(yaml);
  assert.equal(d.error, null);
  assert.equal(d.description, 'Coordinates running simulations.');
  assert.deepEqual(d.symbols.SimulationManager.responsibilities, ['Set up the environment', 'Step the simulation']);
  assert.equal(d.symbols.load.description, 'Builds a manager.', 'a bare string is a description');

  const by = new Map(ex.symbols.map((s) => [s.qualified, s]));
  assert.equal(entryStatus(d.symbols.SimulationManager, by.get('SimulationManager')), 'fresh');
  assert.equal(entryStatus(d.symbols['SimulationManager.step'], by.get('SimulationManager.step')), 'stale');
  assert.equal(entryStatus(d.symbols.load, by.get('load')), 'stale', 'never stamped');
  assert.equal(entryStatus(d.symbols['Gone.method'], by.get('Gone.method')), 'gone');

  const st = fileStatus(ex, d);
  assert.deepEqual(st.undescribed, ['SimulationManager.__init__']);
  assert.deepEqual(Object.fromEntries(st.entries.map((e) => [e.symbol, e.status])), {
    SimulationManager: 'fresh', 'SimulationManager.step': 'stale', load: 'stale', 'Gone.method': 'gone',
  });

  assert.match(parseDescriptions('symbols: [unclosed').error, /Not valid YAML/);
});

test('stamping keeps the file\'s layout and comments', () => {
  const yaml = '# kept\ndescription: A file.\nsymbols:\n  run:\n    description: Runs it.   # also kept\n  bare: Just text.\n';
  const out = stampText(yaml, { run: 'aaaa1111', bare: 'bbbb2222', missing: 'cccc3333' });
  assert.match(out, /^# kept/);
  assert.match(out, /# also kept/);
  const d = parseDescriptions(out);
  assert.equal(d.symbols.run.fingerprint, 'aaaa1111');
  assert.equal(d.symbols.bare.fingerprint, 'bbbb2222');
  assert.equal(d.symbols.bare.description, 'Just text.');
  assert.equal(d.symbols.missing, undefined, 'no entry is made up');
  assert.equal(stampText(out, { run: 'aaaa1111' }), out, 'nothing to change');
});

test('globs from system.yaml', () => {
  assert.ok(globToRegExp('src/sim/**').test('src/sim/a/b.py'));
  assert.ok(globToRegExp('src/sim/**').test('src/sim/b.py'));
  assert.ok(!globToRegExp('src/sim/**').test('src/simple.py'));
  assert.ok(globToRegExp('server/').test('server/x.js'));
  assert.ok(globToRegExp('server').test('server/x.js'));
  assert.ok(globToRegExp('**/*.test.js').test('server/a.test.js'));
  assert.ok(globToRegExp('**/*.test.js').test('a.test.js'));
  assert.ok(globToRegExp('web/*.{js,jsx}').test('web/a.jsx'));
  assert.ok(!globToRegExp('web/*.js').test('web/src/a.js'));
});

test('paths of description files mirror the source files', () => {
  assert.equal(descriptionPath('src/sim/manager.py'), '.branch-space/code/src/sim/manager.py.yaml');
  assert.equal(sourcePathOf('.branch-space/code/src/sim/manager.py.yaml'), 'src/sim/manager.py');
  assert.equal(sourcePathOf('.branch-space/system.yaml'), null);
});

test('a descriptions file written without the source file\'s extension still counts for that file', () => {
  const paths = ['src/app.py', 'src/app/__init__.py', 'src/util.py', 'src/util.js', 'src/done.py', 'Makefile'];
  const m = matchDescriptions([
    '.branch-space/code/src/app.yaml', // the slip: src/app.py
    '.branch-space/code/src/app/__init__.yaml',
    '.branch-space/code/src/util.yaml', // two files match: no guessing
    '.branch-space/code/src/done.py.yaml', // properly named
    '.branch-space/code/src/done.yaml', // …so the short one doesn't take its place
    '.branch-space/code/src/gone.yaml',
    '.branch-space/system.yaml',
  ], paths);
  assert.deepEqual(Object.fromEntries(m), {
    '.branch-space/code/src/app.yaml': 'src/app.py',
    '.branch-space/code/src/app/__init__.yaml': 'src/app/__init__.py',
    '.branch-space/code/src/util.yaml': 'src/util',
    '.branch-space/code/src/done.py.yaml': 'src/done.py',
    '.branch-space/code/src/done.yaml': 'src/done',
    '.branch-space/code/src/gone.yaml': 'src/gone',
  });
});

test('the model groups files into subsystems and links them by imports', () => {
  const files = [
    { path: 'src/sim/manager.py', language: 'py', extraction: extractFile(PY, 'py') },
    { path: 'src/sim/model.py', language: 'py', extraction: extractFile('class Rider:\n    pass\n', 'py') },
    { path: 'tools/run.py', language: 'py', extraction: extractFile('from src.sim.manager import load\n', 'py') },
    { path: 'setup.py', language: 'py', extraction: extractFile('', 'py') },
  ];
  const system = parseSystem('summary: Bike fit.\nsubsystems:\n  - id: simulation\n    name: Simulation\n    description: Runs it.\n    files: [src/sim/**]\n');
  const descriptions = new Map([
    ['src/sim/manager.py', parseDescriptions('description: Coordinates.\nsymbols:\n  load:\n    description: Loads.\n')],
    ['src/old.py', parseDescriptions('description: Old.\nsymbols:\n  f: Gone.\n')],
  ]);
  const m = buildModel({ files, descriptions, system });
  const by = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
  assert.equal(m.system.summary, 'Bike fit.');
  assert.equal(by['subsystem:simulation'].descriptionSource, 'claude');
  assert.equal(by['src/sim/manager.py'].parent, 'subsystem:simulation');
  assert.equal(by['tools/run.py'].parent, 'folder:tools', 'files matching no subsystem go by their top folder');
  assert.equal(by['setup.py'].parent, 'folder:');
  assert.equal(by['src/sim/manager.py'].description, 'Coordinates.');
  assert.equal(by['src/sim/model.py'].descriptionSource, null);
  assert.equal(by['src/sim/manager.py#SimulationManager.step'].parent, 'src/sim/manager.py#SimulationManager');
  assert.equal(by['src/sim/manager.py#SimulationManager.step'].descriptionSource, 'docstring');
  assert.equal(by['src/sim/manager.py#load'].descriptionSource, 'claude');
  assert.equal(by['src/sim/manager.py#load'].status, 'stale');
  assert.equal(by['src/sim/manager.py#SimulationManager'].status, 'undescribed');
  assert.deepEqual(by['src/sim/manager.py'].uses, ['src/sim/model.py']);
  assert.deepEqual(by['src/sim/manager.py'].usedBy, ['tools/run.py']);
  assert.deepEqual(by['folder:tools'].uses, ['subsystem:simulation']);
  assert.deepEqual(m.leftovers.map((l) => `${l.path}#${l.symbol}`), ['src/old.py#null', 'src/old.py#f']);
  assert.equal(m.counts.gone, 1);
  assert.equal(m.counts.stale, 1);
  assert.equal(by['src/sim/manager.py'].staleCount, 1, 'a file says how many of its descriptions may be out of date');
  assert.equal(by['src/sim/model.py'].staleCount, 0);

  const limited = buildModel({ files, descriptions, system, only: ['src/sim/model.py'] });
  assert.ok(!limited.nodes.some((n) => n.id.startsWith('src/sim/manager.py#')));
  assert.ok(limited.nodes.some((n) => n.id === 'src/sim/model.py#Rider'));
  assert.equal(limited.omitted.symbols, 4);
  // Files say how many classes and functions they have even when those weren't sent (the view sizes them by it).
  assert.equal(limited.nodes.find((n) => n.id === 'src/sim/manager.py').symbolCount, 4);
  assert.equal(limited.nodes.find((n) => n.id === 'setup.py').symbolCount, 0);
});

// ---- with a real repository -------------------------------------------------------------------------------

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-codespace-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await git(['config', 'user.name', 'T'], { cwd: dir });
  await git(['config', 'user.email', 't@example.com'], { cwd: dir });
  return dir;
}
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const commitAll = async (dir, msg) => {
  await git(['add', '-A'], { cwd: dir });
  await git(['commit', '-q', '-m', msg], { cwd: dir });
  return (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
};

test('the whole-tree model of a commit, read once per file', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/sim/manager.py', PY);
    write(dir, 'src/sim/model.py', 'class Rider:\n    pass\n');
    write(dir, 'README.md', 'hi');
    write(dir, '.branch-space/system.yaml', 'summary: Bike fit.\nsubsystems:\n  - id: sim\n    name: Simulation\n    files: [src/sim/**]\n');
    write(dir, '.branch-space/code/src/sim/manager.py.yaml', 'description: Coordinates.\nsymbols:\n  load: Loads.\n');
    const first = await commitAll(dir, 'one');
    const cs = new CodeSpace(new Repo(dir));
    const m = await cs.model('main');
    assert.equal(m.sha, first);
    assert.equal(m.hasFolder, true);
    assert.deepEqual(m.errors, []);
    const ids = m.nodes.map((n) => n.id);
    assert.ok(ids.includes('subsystem:sim'));
    assert.ok(ids.includes('src/sim/manager.py#SimulationManager.step'));
    assert.ok(!ids.includes('README.md'), 'only code files');
    assert.ok(!ids.some((i) => i.startsWith('.branch-space')));
    assert.equal(cs.extractions.size, 2);

    write(dir, 'src/sim/model.py', 'class Rider:\n    def pedal(self):\n        pass\n');
    write(dir, '.branch-space/code/src/sim/manager.py.yaml', 'symbols: [broken');
    await commitAll(dir, 'two');
    const m2 = await cs.model('main');
    assert.equal(cs.extractions.size, 3, 'only the changed file was read again');
    assert.ok(m2.nodes.some((n) => n.id === 'src/sim/model.py#Rider.pedal'));
    assert.equal(m2.errors[0].path, '.branch-space/code/src/sim/manager.py.yaml');
    assert.equal((await cs.model(first)).sha, first, 'an older commit still works');

    const src = await cs.source('main', 'src/sim/manager.py', 'SimulationManager.step');
    assert.equal(src.line, 12);
    assert.match(src.text, /^ {4}def step/);
    await assert.rejects(cs.source('main', 'src/sim/manager.py', 'Nope'), /There is no Nope/);
    await assert.rejects(cs.model('--all'), /Which branch/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a job, descriptions whose text changed get fresh fingerprints in a follow-up commit', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'app.py', 'def run():\n    return 1\n\n\ndef stop():\n    return 0\n');
    write(dir, '.branch-space/system.yaml', 'summary: An app.\n');
    write(dir, '.branch-space/code/app.py.yaml', 'symbols:\n  run:\n    description: Runs the app.\n    fingerprint: 00000000\n');
    const start = await commitAll(dir, 'start');
    assert.equal((await stampFingerprints({ cwd: dir, from: start })).committed, true, 'the README is added');
    assert.ok(fs.existsSync(path.join(dir, README_FILE)));
    const afterReadme = (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();

    // "Claude" changes both functions but only rewrites stop's description (a new entry).
    write(dir, 'app.py', 'def run():\n    return 2\n\n\ndef stop():\n    return -1\n');
    write(dir, '.branch-space/code/app.py.yaml', 'symbols:\n  run:\n    description: Runs the app.\n    fingerprint: 00000000\n  stop:\n    description: Stops the app.\n  ghost:\n    description: Not in the code.\n');
    await commitAll(dir, 'work');
    const r = await stampFingerprints({ cwd: dir, from: afterReadme });
    assert.equal(r.stamped, 1);
    assert.equal(r.committed, true);
    assert.equal((await git(['log', '-1', '--format=%s'], { cwd: dir })).stdout.trim(), STAMP_MESSAGE);
    const d = parseDescriptions(fs.readFileSync(path.join(dir, '.branch-space/code/app.py.yaml'), 'utf8'));
    const ex = new Map(extractFile(fs.readFileSync(path.join(dir, 'app.py'), 'utf8'), 'py').symbols.map((s) => [s.qualified, s]));
    assert.equal(entryStatus(d.symbols.stop, ex.get('stop')), 'fresh');
    assert.equal(entryStatus(d.symbols.run, ex.get('run')), 'stale', 'an unchanged description stays out of date');
    assert.equal(d.symbols.ghost.fingerprint, null);
    assert.equal((await git(['status', '--porcelain'], { cwd: dir })).stdout, '');

    const again = await stampFingerprints({ cwd: dir, from: (await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim() });
    assert.equal(again.committed, false, 'nothing to do, no commit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('branch-space map confirm and status', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/app.py', 'class App:\n    def run(self):\n        return 1\n\n\ndef helper():\n    pass\n');
    write(dir, '.branch-space/code/src/app.py.yaml', 'symbols:\n  App:\n    description: The app.\n  App.run:\n    description: Runs.\n  old:\n    description: Gone.\n');
    await commitAll(dir, 'start');
    const lines = [];
    const out = (l) => lines.push(l);
    assert.equal(await runMapCommand(['status'], { cwd: dir, out, err: out }), 0);
    assert.deepEqual(lines, [
      'src/app.py#App: may be out of date',
      'src/app.py#App.run: may be out of date',
      'src/app.py#old: no longer in the code',
    ]);

    // From inside src/, with a path relative to there.
    const done = await confirmDescriptions(['app.py#App.run'], { cwd: path.join(dir, 'src') });
    assert.deepEqual(done.map((d) => d.symbol), ['App.run']);
    assert.deepEqual((await describeStatus([], { cwd: dir })).map((s) => s.symbol), ['App', 'old']);

    await assert.rejects(confirmDescriptions(['src/app.py#helper'], { cwd: dir }), /no entry for helper/);
    await assert.rejects(confirmDescriptions(['src/app.py#old'], { cwd: dir }), /remove its entry/);
    await assert.rejects(confirmDescriptions(['src/none.py#x'], { cwd: dir }), /no descriptions yet/);

    // A whole file: every entry whose code is still there.
    lines.length = 0;
    assert.equal(await runMapCommand(['confirm', 'src/app.py'], { cwd: dir, out, err: out }), 0);
    assert.deepEqual(lines, ['Confirmed src/app.py#App', 'Confirmed src/app.py#App.run']);
    assert.deepEqual((await describeStatus(['src'], { cwd: dir })).map((s) => s.status), ['gone']);
    assert.equal(await runMapCommand(['confirm'], { cwd: dir, out, err: out }), 2);
    assert.equal(await runMapCommand(['nonsense'], { cwd: dir, out, err: out }), 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('descriptions files named without the extension: shown, stamped and renamed after a job, checked by map', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/sim/manager.py', PY);
    write(dir, 'src/sim/model.py', 'class Rider:\n    pass\n');
    write(dir, '.branch-space/system.yaml', 'summary: Bike fit.\n');
    const start = await commitAll(dir, 'start');
    // What "Describe this project" wrote in a Python project: manager.yaml, not manager.py.yaml.
    write(dir, '.branch-space/code/src/sim/manager.yaml', 'description: Coordinates.\nsymbols:\n  load:\n    description: Loads.\n');
    write(dir, '.branch-space/code/src/sim/model.yaml', 'description: The rider.\n');
    const described = await commitAll(dir, 'describe');

    const cs = new CodeSpace(new Repo(dir));
    const m = await cs.model('main');
    const by = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
    assert.equal(by['src/sim/manager.py'].descriptionSource, 'claude');
    assert.equal(by['src/sim/model.py'].description, 'The rider.');
    assert.equal(by['src/sim/manager.py#load'].description, 'Loads.');
    assert.deepEqual(m.leftovers, []);
    const cmp = await cs.model('main', { base: start });
    assert.equal(cmp.nodes.find((n) => n.id === 'src/sim/manager.py').descriptionChanged, true);

    const lines = [];
    assert.equal(await runMapCommand(['status'], { cwd: dir, out: (l) => lines.push(l), err: (l) => lines.push(l) }), 0);
    assert.deepEqual(lines, ['src/sim/manager.py#load: may be out of date'], 'not "no longer in the code"');
    assert.deepEqual((await confirmDescriptions(['src/sim/manager.py#load'], { cwd: dir })).map((d) => d.symbol), ['load']);
    assert.deepEqual(await describeStatus([], { cwd: dir }), []);
    await git(['checkout', '-q', '--', '.'], { cwd: dir });

    // After the job: given their proper names, with fingerprints, in the follow-up commit.
    const r = await stampFingerprints({ cwd: dir, from: start });
    assert.equal(r.committed, true);
    assert.equal(r.stamped, 1);
    assert.deepEqual(r.renamed.sort(), ['.branch-space/code/src/sim/manager.yaml', '.branch-space/code/src/sim/model.yaml']);
    assert.ok(!fs.existsSync(path.join(dir, '.branch-space/code/src/sim/manager.yaml')));
    const d = parseDescriptions(fs.readFileSync(path.join(dir, '.branch-space/code/src/sim/manager.py.yaml'), 'utf8'));
    assert.equal(d.description, 'Coordinates.');
    assert.match(d.symbols.load.fingerprint, /^[0-9a-f]{8}$/);
    assert.ok(fs.existsSync(path.join(dir, '.branch-space/code/src/sim/model.py.yaml')));
    assert.equal((await git(['status', '--porcelain'], { cwd: dir })).stdout, '');
    assert.notEqual((await git(['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim(), described);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('jobs get the Code Space instructions only in projects with a .branch-space folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-prompt-'));
  try {
    assert.deepEqual(codeSpacePrompt(dir), []);
    fs.mkdirSync(path.join(dir, '.branch-space'));
    const text = codeSpacePrompt(dir).join('\n');
    assert.match(text, /`\.branch-space\/code\/src\/app\.py\.yaml` for `src\/app\.py`/);
    assert.match(text, /\.branch-space\/system\.yaml/);
    assert.match(text, /branch-space map confirm/);
    assert.match(text, /Never write signatures/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reads which files changed between two commits', () => {
  const out = parseNameStatus('M\0a.py\0A\0b.py\0D\0c.py\0R087\0old.py\0new.py\0');
  assert.deepEqual(out, [
    { status: 'modified', path: 'a.py', oldPath: null },
    { status: 'added', path: 'b.py', oldPath: null },
    { status: 'removed', path: 'c.py', oldPath: null },
    { status: 'renamed', path: 'new.py', oldPath: 'old.py' },
  ]);
});

test('comparing a branch with its base marks new, changed, removed and re-described code', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/app.py', 'class App:\n    def run(self):\n        return 1\n\n    def stop(self):\n        return 0\n\n\ndef helper():\n    pass\n');
    write(dir, 'src/same.py', 'def same():\n    return 1\n');
    write(dir, 'src/old.py', 'def gone():\n    return 1\n');
    write(dir, 'lib/moved.py', 'def moving():\n    return 1\n\n\ndef other():\n    return 2\n');
    write(dir, '.branch-space/code/src/app.py.yaml', 'symbols:\n  helper:\n    description: Helps.\n');
    write(dir, '.branch-space/code/src/same.py.yaml', 'symbols:\n  same:\n    description: Same as ever.\n');
    await commitAll(dir, 'start');
    await git(['checkout', '-q', '-b', 'work'], { cwd: dir });
    // run changes, stop goes away, start is new; helper keeps its code but gets a new description.
    write(dir, 'src/app.py', 'class App:\n    def run(self):\n        return 2\n\n    def start(self):\n        return 3\n\n\ndef helper():\n    pass\n');
    write(dir, '.branch-space/code/src/app.py.yaml', 'symbols:\n  helper:\n    description: Helps a lot.\n');
    write(dir, '.branch-space/code/src/same.py.yaml', 'symbols:\n  same:\n    description: Same as ever, really.\n');
    write(dir, 'src/fresh.py', 'def brand_new():\n    return 1\n');
    fs.rmSync(path.join(dir, 'src/old.py'));
    fs.renameSync(path.join(dir, 'lib/moved.py'), path.join(dir, 'src/moved.py'));
    await commitAll(dir, 'work');
    // The main line moves on too; that is not part of the branch's changes.
    await git(['checkout', '-q', 'main'], { cwd: dir });
    write(dir, 'src/same.py', 'def same():\n    return 99\n');
    await commitAll(dir, 'main moves on');

    const cs = new CodeSpace(new Repo(dir));
    const plain = await cs.model('work');
    assert.equal(plain.compare, undefined);
    assert.equal(plain.nodes.find((n) => n.id === 'src/app.py').change, undefined, 'no marks without a base');

    const m = await cs.model('work', { base: 'main' });
    const node = (id) => m.nodes.find((n) => n.id === id);
    assert.equal(m.compare.base, 'main');
    assert.equal(m.compare.mergeBase, (await git(['rev-parse', 'main~1'], { cwd: dir })).stdout.trim());
    assert.equal(node('src/app.py').change, 'changed');
    assert.equal(node('src/app.py#App').change, 'changed', 'a method was added and one removed');
    assert.equal(node('src/app.py#App.run').change, 'changed');
    assert.equal(node('src/app.py#App.start').change, 'new');
    assert.equal(node('src/app.py#App.stop').change, 'removed');
    assert.equal(node('src/app.py#App.stop').parent, 'src/app.py#App');
    assert.equal(node('src/app.py#App.stop').line, 5, 'its old place');
    assert.equal(node('src/app.py#helper').change, null);
    assert.equal(node('src/app.py#helper').descriptionChanged, true);
    assert.equal(node('src/app.py#helper').previousDescription, 'Helps.');
    assert.equal(node('src/same.py').change, null, 'the main line moving on does not count');
    assert.equal(node('src/same.py#same').descriptionChanged, true, 'descriptions change without code changing');
    assert.equal(node('src/same.py').changedInside, true, 'so its file is not dimmed');
    assert.equal(node('src/fresh.py').changedInside, true);
    assert.equal(node('src/fresh.py').change, 'new');
    assert.equal(node('src/fresh.py#brand_new').change, 'new');
    assert.equal(node('src/old.py').change, 'removed');
    assert.equal(node('src/old.py#gone').change, 'removed');
    assert.equal(node('src/moved.py').change, 'changed');
    assert.equal(node('src/moved.py').oldPath, 'lib/moved.py');
    assert.equal(node('src/moved.py#moving').change, null, 'moved, not changed');
    assert.ok(!m.nodes.some((n) => n.id === 'lib/moved.py'), 'a moved file is no ghost');
    assert.equal(node('folder:lib'), undefined, 'nor its old folder');
    assert.deepEqual(m.compare.files, { new: 1, changed: 2, removed: 1 });
    assert.deepEqual(m.compare.symbols, { new: 2, changed: 2, removed: 2 });
    assert.equal(m.compare.descriptions, 2);
    assert.equal(m.counts.files, 4, 'ghosts are not counted as files');

    // Only some files' classes and functions: the marks come along.
    const some = await cs.model('work', { base: 'main', only: ['src/app.py'] });
    assert.equal(some.nodes.find((n) => n.id === 'src/app.py#App.stop').change, 'removed');
    assert.ok(!some.nodes.some((n) => n.id === 'src/old.py#gone'));
    assert.equal(some.nodes.find((n) => n.id === 'src/old.py').change, 'removed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- stage 4: working from the map ----

test('the map digest: summary, parts, and the component a task starts from with its neighbours', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/sim/manager.py', PY);
    write(dir, 'src/sim/model.py', 'class Rider:\n    pass\n');
    write(dir, 'src/cli.py', 'from .sim.manager import load\n\ndef main():\n    load(1)\n');
    write(dir, 'tools/x.py', 'def x():\n    pass\n');
    await commitAll(dir, 'code');
    const cs = new CodeSpace(new Repo(dir));
    assert.equal(await cs.hasMap('main'), false);
    assert.equal(await cs.digest('main'), null, 'no map, no digest');

    write(dir, '.branch-space/system.yaml', 'summary: Bike fit.\nsubsystems:\n  - id: sim\n    name: Simulation\n    description: Runs the model.\n    files: [src/sim/**]\n');
    write(dir, '.branch-space/code/src/sim/manager.py.yaml', 'description: Coordinates simulations.\nsymbols:\n  SimulationManager:\n    description: Owns one simulation.\n    notes: Not thread-safe.\n  load:\n    description: Loads a manager.\n');
    write(dir, '.branch-space/code/src/cli.py.yaml', 'description: The command line.\n');
    await commitAll(dir, 'map');
    assert.equal(await cs.hasMap('main'), true);

    const plain = await cs.digest('main');
    assert.match(plain, /What the project is: Bike fit\./);
    assert.match(plain, /- Simulation \(src\/sim\/\*\*; 2 files\): Runs the model\./);
    assert.match(plain, /- tools\/ \(tools\/; 1 file\)$/m, 'folder groups have no made-up description');
    assert.doesNotMatch(plain, /started from/);

    const cls = await cs.digest('main', { id: 'src/sim/manager.py#SimulationManager', kind: 'class', name: 'SimulationManager', path: 'src/sim/manager.py' });
    assert.match(cls, /started from the class `SimulationManager` in `src\/sim\/manager\.py`/);
    assert.match(cls, /What it is for: Owns one simulation\./);
    assert.match(cls, /Good to know: Not thread-safe\./);
    assert.match(cls, /Its methods:\n- __init__\n- step: Advance by one action\./);
    assert.match(cls, /Its file `src\/sim\/manager\.py`: Coordinates simulations\./);
    assert.match(cls, /Files that use its file:\n- `src\/cli\.py`: The command line\./);

    // A function: what it calls or creates and what calls it (worked out from the code).
    const fn = await cs.digest('main', { id: 'src/sim/manager.py#load', kind: 'function', name: 'load', path: 'src/sim/manager.py' });
    assert.match(fn, /What it calls or creates:\n- `src\/sim\/manager\.py#SimulationManager`: Owns one simulation\./);
    assert.match(fn, /What calls or creates it:\n- `src\/cli\.py#main`/);

    const file = await cs.digest('main', { id: 'src/sim/manager.py', kind: 'file', name: 'manager.py', path: 'src/sim/manager.py' });
    assert.match(file, /Its classes and functions:\n- SimulationManager: Owns one simulation\. \(may be out of date\)\n- load: Loads a manager\./);

    const part = await cs.digest('main', { id: 'subsystem:sim', kind: 'subsystem', name: 'Simulation', path: null });
    assert.match(part, /started from the part of the project “Simulation”/);
    assert.match(part, /Its files:\n- `src\/sim\/manager\.py`: Coordinates simulations\.\n- `src\/sim\/model\.py`/);

    const gone = await cs.digest('main', { id: 'src/nope.py#f', kind: 'function', name: 'f', path: 'src/nope.py' });
    assert.match(gone, /not in the code this task starts from/);

    const model = await cs.model('main');
    assert.ok(mapDigest(model, { maxChars: 120 }).length <= 120, 'kept short');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a task\'s starting point from Code Space is cleaned up and named plainly', () => {
  assert.equal(cleanFocus(null), null);
  assert.equal(cleanFocus({ id: 'a.js', kind: 'weird' }), null);
  assert.deepEqual(cleanFocus({ id: ' a.js#f ', kind: 'function', name: 'f', path: 'a.js', extra: 1 }), { id: 'a.js#f', kind: 'function', name: 'f', path: 'a.js' });
  assert.equal(focusLabel({ id: 'a.js#C.m', kind: 'method', name: 'm', path: 'a.js' }), 'the method `C.m` in `a.js`');
  assert.equal(focusLabel({ id: 'a.js', kind: 'file', name: 'a.js', path: 'a.js' }), 'the file `a.js`');
});

test('the Describe this project task: system.yaml first, then the chosen parts', () => {
  const all = describePrompt();
  assert.match(all, /First write `\.branch-space\/system\.yaml`/);
  assert.match(all, /\.branch-space\/code\/<path>\.yaml/);
  assert.match(all, /`src\/sim\/manager\.py` is described in `\.branch-space\/code\/src\/sim\/manager\.py\.yaml`/, 'the extension is kept');
  assert.match(all, /branch-space map status/);
  assert.match(all, /Never write signatures/);
  assert.doesNotMatch(all, /Only describe/);
  const some = describePrompt({ parts: ['server/'], others: ['web/'], existing: true });
  assert.match(some, /already there: keep it/);
  assert.match(some, /Only describe the code of these parts of the project: server\//);
  assert.match(some, /The rest \(web\/\)/);
  assert.doesNotMatch(some, /partly described/);
});

test('Describe the rest: in a partly described part, only the files without a description', () => {
  const p = describePrompt({
    parts: ['server/', 'Tests'], others: ['web/'], existing: true,
    missing: { 'server/': ['server/jobs.js', 'server/tasks.js'], Tests: [] },
  });
  assert.match(p, /already there: keep it, and add to it/);
  assert.match(p, /Only describe the code of these parts of the project: server\/, Tests/);
  assert.match(p, /This part is already partly described\. In it, describe only the files listed/);
  assert.match(p, /- server\/: `server\/jobs\.js`, `server\/tasks\.js`/);
  assert.doesNotMatch(p, /- Tests:/, 'a part with nothing listed is described as before');
  assert.match(p, /Leave the description files that are already there as they are/);
  assert.match(p, /small helper/);
  assert.match(p, /Change no code/);
  // Every part chosen: no "only these parts", but the missing files are still listed.
  const whole = describePrompt({ existing: true, missing: { 'server/': ['server/index.js'], 'web/': ['web/src/api.js'] } });
  assert.doesNotMatch(whole, /Only describe the code/);
  assert.match(whole, /These parts are already partly described/);
  assert.match(whole, /- server\/: `server\/index\.js`\n- web\/: `web\/src\/api\.js`/);
  assert.doesNotMatch(whole, /out of date: the code has changed/);
});

test('Describe the rest also checks descriptions that may be out of date', () => {
  const p = describePrompt({
    existing: true,
    missing: { 'server/': ['server/jobs.js'] },
    stale: { 'server/': ['server/repo.js'], 'web/': ['web/src/App.jsx', 'web/src/api.js'], Tests: [] },
  });
  assert.match(p, /unless one is plainly wrong or out of date/);
  assert.match(p, /Some descriptions may be out of date/);
  assert.match(p, /- server\/: `server\/repo\.js`\n- web\/: `web\/src\/App\.jsx`, `web\/src\/api\.js`/);
  assert.doesNotMatch(p, /- Tests:/);
  assert.match(p, /branch-space map status <path>/);
  assert.match(p, /branch-space map confirm <path>#<name>/);
  assert.match(p, /rewrite it/);
  assert.match(p, /In web\/, every file is described already: write no new descriptions there/);
  assert.doesNotMatch(p, /In server\/, every file/);
});

test('how far along describing each part is counts only code files', async () => {
  const { partProgress, partsToDescribe, progressText } = await import('../web/src/describeProgress.js');
  const f = (path, extra = {}) => ({ id: path, kind: 'file', path, language: path.endsWith('.js') ? 'js' : null, descriptionSource: null, ...extra });
  const server = [
    f('server/a.js', { descriptionSource: 'claude' }), f('server/b.js', { descriptionSource: 'docstring' }), f('server/c.js'),
    f('server/gone.js', { change: 'removed' }), f('server/package.json'),
  ];
  const web = [f('web/x.js', { descriptionSource: 'claude' }), f('web/styles.css')];
  const docs = [f('docs/readme.md')];
  assert.deepEqual(partProgress(server), { total: 3, described: 1, missing: ['server/b.js', 'server/c.js'], stale: [], staleCount: 0 });
  const groups = [{ id: 'folder:server' }, { id: 'folder:web' }, { id: 'folder:docs' }];
  const filesOf = new Map([['folder:server', server], ['folder:web', web], ['folder:docs', docs]]);
  assert.deepEqual(partsToDescribe(groups, filesOf).map((p) => p.group.id), ['folder:server']);
  assert.equal(progressText({ total: 14, described: 12 }), '12 of 14 files described');
  assert.equal(progressText({ total: 2, described: 2 }), 'all 2 files described');
  assert.equal(progressText({ total: 0, described: 0 }), 'no code files');
});

test('a fully described part with out-of-date descriptions still needs work', async () => {
  const { partProgress, partsToDescribe, progressText, describeMoreLabel } = await import('../web/src/describeProgress.js');
  const f = (path, extra = {}) => ({ id: path, kind: 'file', path, language: 'js', descriptionSource: 'claude', staleCount: 0, ...extra });
  const web = [f('web/a.js', { staleCount: 2 }), f('web/b.js'), f('web/c.js', { staleCount: 1 })];
  const server = [f('server/a.js'), f('server/b.js', { descriptionSource: null })];
  const done = [f('lib/x.js')];
  assert.deepEqual(partProgress(web), { total: 3, described: 3, missing: [], stale: ['web/a.js', 'web/c.js'], staleCount: 3 });
  const groups = [{ id: 'folder:web' }, { id: 'folder:server' }, { id: 'folder:lib' }];
  const filesOf = new Map([['folder:web', web], ['folder:server', server], ['folder:lib', done]]);
  const parts = partsToDescribe(groups, filesOf);
  assert.deepEqual(parts.map((p) => p.group.id), ['folder:web', 'folder:server']);
  assert.equal(progressText(parts[0]), 'all 3 files described, 3 may be out of date');
  assert.equal(describeMoreLabel(parts), 'Describe the rest and update…');
  assert.equal(describeMoreLabel([parts[0]]), 'Update out-of-date descriptions…');
  assert.equal(describeMoreLabel([parts[1]]), 'Describe the rest…');
});

test('comparing usage with and without the map digest', () => {
  const job = (digest, tokens, extra = {}) => ({
    kind: 'task', status: 'done', map: { digest }, costUsd: tokens / 1e6, startedAt: 1000, endedAt: 61000,
    usage: { input: 0, cacheWrite: 0, cacheRead: tokens, output: 0, turns: tokens / 1000 }, ...extra,
  });
  assert.equal(jobTokens({}), null);
  const jobs = [
    job(true, 1000), job(true, 2000), job(true, 3000),
    job(false, 4000), job(false, 4000),
    job(true, 1, { purpose: 'describe' }), job(true, 1, { status: 'failed' }), job(true, 1, { attempts: [{}] }),
    { kind: 'task', status: 'done', usage: { input: 5 } }, // the project had no map
  ];
  let c = compareUsage(jobs);
  assert.equal(c.withDigest.tasks, 3);
  assert.equal(c.withDigest.tokens, 2000);
  assert.equal(c.withDigest.turns, 2);
  assert.equal(c.withDigest.seconds, 60);
  assert.equal(c.withoutDigest.tokens, 4000);
  assert.equal(c.change, null, 'too few tasks without the digest to say');
  c = compareUsage([...jobs, job(false, 4000)]);
  assert.equal(c.change, -0.5);
});
