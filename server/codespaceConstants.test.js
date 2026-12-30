// Run with: npm test — Code Space reads exported constants, so their descriptions aren't "no longer in the code".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { findConstants, findDefinitions } from './codemap.js';
import { extractFile, CodeSpace, confirmDescriptions, describeStatus, runMapCommand, stampFingerprints, parseDescriptions } from './codespace.js';

const JS = [
  "import x from './x.js';", // 1
  '',
  '/** The prompt a job gets. */',
  'export const PROMPT = `Do the work.', // 4
  'Use ${x} here, not {this}.',
  '`;', // 6
  '',
  'export const DEFAULTS = {', // 8
  "  model: 'sonnet',",
  "  note: '}',",
  '};', // 11
  'export const run = (a) => a + 1;', // 12: a function, not a constant
  'export const LIMIT = 4', // 13
  '  + 2;', // 14
  'const hidden = 1;', // 15: not exported
  'export function go() {', // 16
  '  return 1;',
  '}',
  'export const NAMES = [\'a\', // 19',
  "  'b'] // 20",
  'export let counter = 0;', // 21: not a const
].join('\n');

test('exported constants are found with the lines they span, functions and unexported ones left out', () => {
  const found = findConstants(JS, 'js').map((c) => [c.name, c.line, c.end, c.kind]);
  assert.deepEqual(found, [
    ['PROMPT', 4, 6, 'constant'],
    ['DEFAULTS', 8, 11, 'constant'],
    ['LIMIT', 13, 14, 'constant'],
    ['NAMES', 19, 20, 'constant'],
  ]);
  assert.ok(findDefinitions(JS, 'js').some((d) => d.name === 'run'), 'run stays a function');
});

test('constants in Python, Go and Rust', () => {
  const py = 'import os\n\nMAX_SIZE = 10\nPROMPT = """Line one\nline two = 3\n"""\nlower = 1\nTABLE: dict = {\n    "a": 1,\n}\n\ndef f():\n    INNER = 2\n';
  assert.deepEqual(findConstants(py, 'py').map((c) => [c.name, c.line, c.end]), [['MAX_SIZE', 3, 3], ['PROMPT', 4, 6], ['TABLE', 8, 10]]);
  const go = 'package x\n\nconst Version = "1.0"\nconst hidden = 2\nvar Defaults = map[string]int{\n\t"a": 1,\n}\n';
  assert.deepEqual(findConstants(go, 'go').map((c) => [c.name, c.line, c.end]), [['Version', 3, 3], ['Defaults', 5, 7]]);
  const rs = 'pub const LIMIT: u32 = 5;\nconst HIDDEN: u32 = 1;\npub static NAMES: &[&str] = &[\n    "a",\n];\n';
  assert.deepEqual(findConstants(rs, 'rs').map((c) => [c.name, c.line, c.end]), [['LIMIT', 1, 1], ['NAMES', 3, 5]]);
});

test('extractFile gives constants a fingerprint and comment, apart from the classes and functions', () => {
  const ex = extractFile(JS, 'js');
  assert.ok(!ex.symbols.some((s) => s.kind === 'constant'), 'not drawn as symbols');
  const prompt = ex.constants.find((c) => c.name === 'PROMPT');
  assert.equal(prompt.docstring, 'The prompt a job gets.');
  assert.match(prompt.fingerprint, /^[0-9a-f]{8}$/);
  const changed = extractFile(JS.replace('Do the work.', 'Do it all.'), 'js').constants.find((c) => c.name === 'PROMPT');
  assert.notEqual(changed.fingerprint, prompt.fingerprint, 'changing the text inside changes the fingerprint');
});

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-constants-'));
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

test('a described constant: map status, map confirm, stamping after a job, and the picture', async () => {
  const dir = await makeRepo();
  try {
    write(dir, 'src/prompts.js', JS);
    write(dir, '.branch-space/system.yaml', 'summary: An app.\n');
    const start = await commitAll(dir, 'start');
    write(dir, '.branch-space/code/src/prompts.js.yaml', [
      'symbols:',
      '  PROMPT:',
      '    description: What every job is told.',
      '  DEFAULTS:',
      '    description: The settings a new project starts with.',
      '  hidden:',
      '    description: Not exported, so not read.',
    ].join('\n') + '\n');
    await commitAll(dir, 'describe');

    const lines = [];
    const out = (l) => lines.push(l);
    assert.equal(await runMapCommand(['status'], { cwd: dir, out, err: out }), 0);
    assert.deepEqual(lines, [
      'src/prompts.js#PROMPT: may be out of date',
      'src/prompts.js#DEFAULTS: may be out of date',
      'src/prompts.js#hidden: no longer in the code (only classes, functions, methods and exported constants can be described)',
    ]);
    assert.deepEqual((await confirmDescriptions(['src/prompts.js#PROMPT'], { cwd: dir })).map((d) => d.symbol), ['PROMPT']);
    assert.deepEqual((await describeStatus([], { cwd: dir })).map((s) => s.symbol), ['DEFAULTS', 'hidden']);
    await git(['checkout', '-q', '--', '.'], { cwd: dir });

    // After a job: the new constant descriptions get fingerprints like any other.
    const r = await stampFingerprints({ cwd: dir, from: start });
    assert.equal(r.stamped, 2);
    const d = parseDescriptions(fs.readFileSync(path.join(dir, '.branch-space/code/src/prompts.js.yaml'), 'utf8'));
    assert.match(d.symbols.DEFAULTS.fingerprint, /^[0-9a-f]{8}$/);
    assert.equal(d.symbols.hidden.fingerprint, null);

    // The picture: the file lists its described constants; only the unexported one is a leftover.
    const m = await new CodeSpace(new Repo(dir)).model('main');
    const file = m.nodes.find((n) => n.id === 'src/prompts.js');
    assert.deepEqual(file.constants.map((c) => [c.name, c.line, c.status, c.description]), [
      ['PROMPT', 4, 'fresh', 'What every job is told.'],
      ['DEFAULTS', 8, 'fresh', 'The settings a new project starts with.'],
    ]);
    assert.ok(!m.nodes.some((n) => n.id === 'src/prompts.js#PROMPT'), 'constants are not drawn as nodes');
    assert.deepEqual(m.leftovers.map((l) => l.symbol), ['hidden']);

    // Changing the constant's text makes its description possibly out of date.
    write(dir, 'src/prompts.js', JS.replace("model: 'sonnet'", "model: 'opus'"));
    lines.length = 0;
    await runMapCommand(['status'], { cwd: dir, out, err: out });
    assert.deepEqual(lines.filter((l) => !l.includes('#hidden')), ['src/prompts.js#DEFAULTS: may be out of date']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
