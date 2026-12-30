// Run with: npm test — the check at the end of a job: when Claude's changes left Code Space descriptions out of date
// (or pointing at code it removed), its conversation is resumed once to fix them (see Jobs.codeSpaceCheck).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';
import { describable, extractFile, parseDescriptions, staleAfterJob, staleNudgeMessage, MAX_NUDGE_ENTRIES } from './codespace.js';
import { stepsFromLog } from './console.js';
import { languageOf } from './codemap.js';

const NUDGE = 'Branch Space checked the Code Space descriptions';

/**
 * A stand-in for the claude CLI. Each run appends { args, stdin, cwd } to runs.jsonl. A fresh run writes the files in
 * `edits` (JSON: path -> text, null removes it), commits and ends with "Did the task.". Resumed for the Code Space
 * check, it runs `branch-space map confirm` with the targets in the file `confirm` (if any), commits, and says so.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.cjs');
  fs.writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const dir = ${JSON.stringify(dir)};
let stdin = '';
process.stdin.on('data', (c) => (stdin += c));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  fs.appendFileSync(dir + '/runs.jsonl', JSON.stringify({ args, stdin, cwd: process.cwd() }) + '\\n');
  const say = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
  const read = (f) => { try { return fs.readFileSync(dir + '/' + f, 'utf8').trim(); } catch { return ''; } };
  const commit = (m) => execSync('git add -A && git -c user.name=T -c user.email=t@example.com commit -q --allow-empty -m "' + m + '"');
  say({ type: 'system', subtype: 'init', session_id: 's1' });
  say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working' }] } });
  if (stdin.includes(${JSON.stringify(NUDGE)})) {
    if (read('checkfails')) { process.stderr.write('API Error: Connection error.\\n'); process.exitCode = 1; return; }
    const targets = read('confirm');
    if (targets) execSync('branch-space map confirm ' + targets);
    commit('Code Space: confirm');
    return say({ type: 'result', result: 'Confirmed the descriptions.', total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 } });
  }
  for (const [f, text] of Object.entries(JSON.parse(read('edits') || '{}'))) {
    if (text === null) fs.rmSync(f, { force: true });
    else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  }
  commit('work');
  say({ type: 'result', result: 'Did the task.\\n\\nRelease-note: none', total_cost_usd: 1, usage: { input_tokens: 100, output_tokens: 50 } });
});
`,
    { mode: 0o755 },
  );
  return fake;
}

const A_JS = 'export function alpha() {\n  return 1;\n}\n\nexport function beta() {\n  return 2;\n}\n\nexport function gamma() {\n  return 3;\n}\n';
const B_JS = 'export function delta() {\n  return 4;\n}\n';

/** The fingerprint of `name` in JavaScript `text`. */
const fp = (text, name) => describable(extractFile(text, languageOf('a.js'))).get(name).fingerprint;

/**
 * A repo with src/a.js (alpha, beta, gamma) and src/b.js (delta). With `map`, it has descriptions of both: alpha and
 * beta up to date, gamma and delta already out of date before any job (a wrong fingerprint).
 */
async function setup({ map = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-cs-check-'));
  const saved = { bin: process.env.CLAUDE_BIN, home: process.env.BRANCH_SPACE_HOME, log: process.env.BRANCH_SPACE_LOG_FILE };
  process.env.CLAUDE_BIN = fakeClaude(dir);
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  process.env.BRANCH_SPACE_LOG_FILE = path.join(dir, 'app.log');
  const repoDir = path.join(dir, 'repo');
  const write = (f, text) => {
    fs.mkdirSync(path.dirname(path.join(repoDir, f)), { recursive: true });
    fs.writeFileSync(path.join(repoDir, f), text);
  };
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  write('README.md', 'hello\n');
  write('src/a.js', A_JS);
  write('src/b.js', B_JS);
  if (map) {
    write('.branch-space/system.yaml', 'summary: A test project.\n');
    write('.branch-space/code/src/a.js.yaml', [
      'description: Small numbers.',
      'symbols:',
      '  alpha:',
      '    description: Gives one.',
      `    fingerprint: ${fp(A_JS, 'alpha')}`,
      '  beta:',
      '    description: Gives two.',
      `    fingerprint: ${fp(A_JS, 'beta')}`,
      '  gamma:',
      '    description: Gives three.',
      '    fingerprint: deadbeef',
      '',
    ].join('\n'));
    write('.branch-space/code/src/b.js.yaml', 'symbols:\n  delta:\n    description: Gives four.\n    fingerprint: deadbeef\n');
  }
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  const jobs = new Jobs(new Repo(repoDir), path.join(dir, 'data'));
  const runs = () => fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const edits = (files) => fs.writeFileSync(path.join(dir, 'edits'), JSON.stringify(files));
  const cleanup = () => {
    for (const [k, v] of [['CLAUDE_BIN', saved.bin], ['BRANCH_SPACE_HOME', saved.home], ['BRANCH_SPACE_LOG_FILE', saved.log]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, repoDir, jobs, runs, edits, cleanup };
}

/** Start a job on `branch` and wait until it has ended. */
async function runJob(jobs, branch) {
  const done = new Promise((resolve) => {
    const on = (job) => {
      if (job.branch === branch && job.status !== 'running') {
        jobs.off('job', on);
        resolve(job);
      }
    };
    jobs.on('job', on);
  });
  await jobs.start({ branch, base: 'main', prompt: 'Change the numbers' });
  return done;
}

/** A file as it is on `branch`. */
const onBranch = async (repoDir, branch, file) => (await git(['show', `${branch}:${file}`], { cwd: repoDir })).stdout;

// alpha's code changes, beta is removed, gamma (out of date already) and b.js are left alone.
const A_CHANGED = 'export function alpha() {\n  return 10;\n}\n\nexport function gamma() {\n  return 3;\n}\n';

test('a project without a Code Space folder gets no check and no extra turn', async () => {
  const { repoDir, jobs, runs, edits, cleanup } = await setup({ map: false });
  try {
    edits({ 'src/a.js': A_CHANGED });
    const job = await runJob(jobs, 'feature/plain');
    assert.equal(job.status, 'done', `${job.status}: ${job.summary}`);
    assert.equal(runs().length, 1, 'Claude ran once');
    assert.equal(job.codeSpaceCheck, undefined);
    assert.equal(job.summary, 'Did the task.\n\nRelease-note: none');
    assert.doesNotMatch(fs.readFileSync(job.log, 'utf8'), /Code Space/);
    // (No folder was made either.)
    const { code } = await git(['cat-file', '-e', 'feature/plain:.branch-space'], { cwd: repoDir, allowFail: true });
    assert.notEqual(code, 0);
  } finally {
    cleanup();
  }
});

test('nothing out of date after the job: no extra turn (rewritten descriptions are stamped instead)', async () => {
  const { repoDir, jobs, runs, edits, cleanup } = await setup();
  try {
    // alpha changes, and Claude rewrote its description (it gets a fresh fingerprint after the job); beta is unchanged.
    const yaml = fs.readFileSync(path.join(repoDir, '.branch-space/code/src/a.js.yaml'), 'utf8').replace('Gives one.', 'Gives ten.');
    edits({ 'src/a.js': A_JS.replace('return 1;', 'return 10;'), '.branch-space/code/src/a.js.yaml': yaml });
    const job = await runJob(jobs, 'feature/fresh');
    assert.equal(job.status, 'done', `${job.status}: ${job.summary}`);
    assert.equal(runs().length, 1, 'Claude ran once');
    assert.equal(job.codeSpaceCheck, undefined);
    const desc = parseDescriptions(await onBranch(repoDir, 'feature/fresh', '.branch-space/code/src/a.js.yaml'));
    const code = await onBranch(repoDir, 'feature/fresh', 'src/a.js');
    assert.equal(desc.symbols.alpha.fingerprint, fp(code, 'alpha'), 'stamped after the job');
  } finally {
    cleanup();
  }
});

test('stale entries in files the job did not change are ignored', async () => {
  const { jobs, runs, edits, cleanup } = await setup();
  try {
    // gamma (src/a.js) and delta (src/b.js) were out of date before; the job only changes the README.
    edits({ 'README.md': 'hello again\n' });
    const job = await runJob(jobs, 'feature/readme');
    assert.equal(job.status, 'done', `${job.status}: ${job.summary}`);
    assert.equal(runs().length, 1, 'Claude ran once');
    assert.equal(job.codeSpaceCheck, undefined);
  } finally {
    cleanup();
  }
});

test('descriptions the job left out of date resume Claude exactly once, with the list, and its summary stays', async () => {
  const { dir, repoDir, jobs, runs, edits, cleanup } = await setup();
  try {
    edits({ 'src/a.js': A_CHANGED });
    // In the extra turn Claude confirms alpha, but leaves beta's entry (its code is gone): no second turn for it.
    fs.writeFileSync(path.join(dir, 'confirm'), 'src/a.js#alpha');
    const job = await runJob(jobs, 'feature/stale');
    assert.equal(job.status, 'done', `${job.status}: ${job.summary}`);
    const all = runs();
    assert.equal(all.length, 2, 'resumed exactly once');
    const [first, second] = all;
    assert.ok(!first.args.includes('--resume'));
    assert.equal(second.args[second.args.indexOf('--resume') + 1], 's1', 'its own conversation');
    assert.equal(second.cwd, first.cwd, 'in the same folder');
    // The list: the job's own changes only.
    assert.match(second.stdin, new RegExp(NUDGE));
    assert.match(second.stdin, /- src\/a\.js#alpha: may be out of date/);
    assert.match(second.stdin, /- src\/a\.js#beta: no longer in the code/);
    assert.doesNotMatch(second.stdin, /gamma/, 'out of date before, code untouched');
    assert.doesNotMatch(second.stdin, /delta|b\.js/, 'a file the job did not change');
    assert.match(second.stdin, /branch-space map confirm/);
    // The job's own final message stays its summary; the cost adds up.
    assert.equal(job.summary, 'Did the task.\n\nRelease-note: none');
    assert.equal(job.costUsd, 1.25);
    assert.equal(job.codeSpaceCheck.count, 2);
    assert.deepEqual(job.codeSpaceCheck.entries.map((e) => `${e.file}#${e.symbol}:${e.status}`), ['src/a.js#alpha:stale', 'src/a.js#beta:gone']);
    assert.equal(job.codeSpaceCheck.went, 'done');
    assert.equal(job.codeSpaceCheck.summary, undefined, 'not kept twice');
    // Claude's confirm landed on the branch; beta is still there (left for Code Space's own update).
    const desc = parseDescriptions(await onBranch(repoDir, 'feature/stale', '.branch-space/code/src/a.js.yaml'));
    assert.equal(desc.symbols.alpha.fingerprint, fp(A_CHANGED, 'alpha'));
    assert.ok(desc.symbols.beta);
    // The log and the console say why there was an extra turn.
    const log = fs.readFileSync(job.log, 'utf8');
    assert.match(log, /Claude's changes left 2 Code Space descriptions out of date/);
    const step = stepsFromLog(job.log).steps.find((s) => s.title?.startsWith('Code Space check'));
    assert.ok(step, 'the console has the step');
    assert.match(step.output, /src\/a\.js#alpha: may be out of date/);
  } finally {
    cleanup();
  }
});

test('a check turn that fails leaves the job done with its own summary', async () => {
  const { dir, jobs, runs, edits, cleanup } = await setup();
  try {
    edits({ 'src/a.js': A_CHANGED });
    fs.writeFileSync(path.join(dir, 'checkfails'), 'yes');
    const job = await runJob(jobs, 'feature/check-fails');
    assert.equal(job.status, 'done', `${job.status}: ${job.summary}`);
    assert.equal(runs().length, 2, 'resumed once, not started afresh');
    assert.equal(job.summary, 'Did the task.\n\nRelease-note: none');
    assert.equal(job.codeSpaceCheck.went, 'failed');
    assert.match(fs.readFileSync(job.log, 'utf8'), /The Code Space check turn did not end well/);
  } finally {
    cleanup();
  }
});

test('staleAfterJob looks at uncommitted changes too, catches new entries that name nothing and removed files', async () => {
  const { repoDir, cleanup } = await setup();
  try {
    const { stdout } = await git(['rev-parse', 'HEAD'], { cwd: repoDir });
    const from = stdout.trim();
    assert.deepEqual(await staleAfterJob({ cwd: repoDir, from }), [], 'nothing changed yet');
    // Not committed: delta's code changes (it was out of date already: now its code was touched too).
    fs.writeFileSync(path.join(repoDir, 'src/b.js'), B_JS.replace('4', '40'));
    // A new entry for something that isn't there.
    fs.appendFileSync(path.join(repoDir, '.branch-space/code/src/a.js.yaml'), '  omega:\n    description: Not there.\n');
    let found = await staleAfterJob({ cwd: repoDir, from });
    assert.deepEqual(found.map((e) => `${e.file}#${e.symbol}:${e.status}`).sort(), ['src/a.js#omega:gone', 'src/b.js#delta:stale']);
    // The whole file removed, its descriptions left.
    fs.rmSync(path.join(repoDir, 'src/b.js'));
    found = await staleAfterJob({ cwd: repoDir, from });
    assert.ok(found.some((e) => e.file === 'src/b.js' && e.symbol === null && e.status === 'gone'));
    // No folder: nothing, whatever changed.
    fs.rmSync(path.join(repoDir, '.branch-space'), { recursive: true });
    assert.deepEqual(await staleAfterJob({ cwd: repoDir, from }), []);
  } finally {
    cleanup();
  }
});

test('the message names each entry and caps a long list', () => {
  const entries = Array.from({ length: MAX_NUDGE_ENTRIES + 3 }, (_, i) => ({ file: 'a.js', symbol: `f${i}`, status: i ? 'stale' : 'gone' }));
  const text = staleNudgeMessage(entries);
  assert.match(text, /- a\.js#f0: no longer in the code/);
  assert.match(text, /- a\.js#f1: may be out of date/);
  assert.match(text, /… and 3 more/);
  assert.doesNotMatch(text, new RegExp(`f${MAX_NUDGE_ENTRIES}\\b`));
  assert.match(staleNudgeMessage([{ file: 'gone.js', symbol: null, status: 'gone' }]), /- gone\.js: no longer in the code/);
});
