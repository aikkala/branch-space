// Run with: npm test
// Settings says what is really used and what things are: the model and reasoning level behind "Default" (from Claude
// Code's own settings), the project's toolchain and variables first in "How the code runs", the skipped folders that
// can be restored, what "Disk use → Other" holds, the build-time bar in the list's order with hover text for each
// part, the app log opening at its latest problem, and "Report an issue" offering the app log and version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { claudeCodeDefaults, modelsRouter } from './models.js';
import { changeSkipFolders, removedDefaults, skipFolderRows } from './skipFolders.js';
import { appLogSection } from './report.js';
import { defaultEffortOption, defaultModelOption, defaultsTitle, describeModel } from '../web/src/taskModel.js';
import { codeRunsSummary, envNote, varsWords } from '../web/src/environment.js';
import { otherLine } from '../web/src/diskUse.js';
import { TIME_CATEGORIES, partsByTime, timeParts } from '../web/src/buildTime.js';
import { problemIndexes, stepProblem } from '../web/src/appLog.js';
import { withAppLog } from '../web/src/reportShare.js';

const read = (name) => fs.readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-settings-'));

test('the default model and reasoning level are read from Claude Code’s settings, environment variables first', () => {
  const home = tmp();
  try {
    assert.deepEqual(claudeCodeDefaults({ env: {}, home }), { model: null, effort: null, modelFrom: null, effortFrom: null },
      'nothing set anywhere: nothing to name');
    fs.mkdirSync(path.join(home, '.claude'));
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'high', theme: 'dark' }));
    assert.deepEqual(claudeCodeDefaults({ env: {}, home }), { model: 'opus', effort: 'high', modelFrom: '~/.claude/settings.json', effortFrom: '~/.claude/settings.json' });
    const env = { ANTHROPIC_MODEL: 'claude-sonnet-5-5', CLAUDE_CODE_EFFORT_LEVEL: 'low' };
    assert.deepEqual(claudeCodeDefaults({ env, home }), { model: 'claude-sonnet-5-5', effort: 'low', modelFrom: 'ANTHROPIC_MODEL', effortFrom: 'CLAUDE_CODE_EFFORT_LEVEL' });
    // CLAUDE_MODEL is what Branch Space itself passes on (see modelArgs), so it wins.
    assert.equal(claudeCodeDefaults({ env: { ...env, CLAUDE_MODEL: 'haiku' }, home }).model, 'haiku');
    // An unknown reasoning level is ignored rather than shown.
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ effortLevel: 'turbo' }));
    assert.equal(claudeCodeDefaults({ env: {}, home }).effort, null);
    // Another account's settings folder (CLAUDE_CONFIG_DIR).
    const other = path.join(home, 'acct');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'settings.json'), JSON.stringify({ model: 'fable' }));
    const d = claudeCodeDefaults({ env: { CLAUDE_CONFIG_DIR: other }, home });
    assert.equal(d.model, 'fable');
    assert.equal(d.modelFrom, path.join(other, 'settings.json'));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('GET /api/models says what "Default" is', async () => {
  const dir = tmp();
  const app = express();
  app.use('/api/models', modelsRouter(dir, { defaults: () => ({ model: 'opus', effort: null, modelFrom: '~/.claude/settings.json', effortFrom: null }) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/models`);
    const data = await res.json();
    assert.equal(data.defaults.model, 'opus');
    assert.equal(defaultModelOption(data), 'Default (Opus)');
    assert.equal(defaultEffortOption(data), 'Claude Code’s default reasoning');
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the "Default" options name the model and level, or say they are Claude Code’s default', () => {
  assert.equal(defaultModelOption(null), 'Claude Code’s default');
  assert.equal(defaultModelOption({ defaults: { model: 'sonnet' } }), 'Default (Sonnet)');
  assert.equal(defaultModelOption({ defaults: { model: 'claude-opus-5-5' } }), 'Default (Opus 5.5)');
  assert.equal(defaultEffortOption({ defaults: { effort: 'xhigh' } }), 'Default reasoning (extra high)');
  assert.match(defaultsTitle({ defaults: { model: 'opus', modelFrom: 'ANTHROPIC_MODEL' } }), /Default model: Opus, from ANTHROPIC_MODEL/);
  assert.match(defaultsTitle(null), /no model is set in its settings/);
  assert.equal(describeModel({ model: 'haiku', effort: '' }, { defaults: { model: 'opus' } }), 'Haiku', 'a chosen model is never replaced');
  // Settings and New task use them instead of a bare "Default model" / "default".
  const settings = read('Settings.jsx');
  assert.match(settings, /defaultModelOption\(data\)/);
  assert.match(settings, /defaultEffortOption\(data\)/);
  assert.doesNotMatch(settings, /'Default model'|'Default reasoning'/);
  const pick = read('ModelPick.jsx');
  assert.doesNotMatch(pick, /'default model'/);
  assert.match(pick, /Claude Code’s default/);
});

test('"How the code runs" leads with the toolchain, lists the variables or says none yet, and keeps Save in sight', () => {
  assert.equal(varsWords([]), 'none yet');
  assert.equal(varsWords(null), 'none yet');
  assert.equal(varsWords([{ name: 'CUDA_VISIBLE_DEVICES' }, { name: 'API_KEY', secret: true }]), 'CUDA_VISIBLE_DEVICES, API_KEY (secret)');
  assert.equal(varsWords([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }, { name: 'E' }, { name: 'F' }]), 'A, B, C, D and 2 more');
  const node = codeRunsSummary({ effective: null, python: false, saved: null, guess: { kind: 'none' }, tools: [{ label: 'Node (npm)' }] });
  assert.equal(`${node.label}: ${node.text}`, 'Runs with: Node (npm)');
  assert.doesNotMatch(node.note, /^It doesn’t look like a Python project/, 'Python comes after what was found');
  const settings = read('Settings.jsx');
  assert.match(settings, /Variables for its commands: \{vars === undefined \? '…' : varsWords\(vars\)\}/);

  const env = read('Environment.jsx');
  // Not Python: "Runs with: …" first, then the variables, the Python note last.
  const lead = env.indexOf('className="env-tools-lead"');
  const vars = env.indexOf('{varsList}');
  const noPython = env.indexOf('No Python environment to pick');
  assert.ok(lead > 0 && lead < vars && vars < noPython, 'toolchain, then variables, then the Python note');
  // "none yet" above "+ Add a variable", and the secrets note right after the rows.
  assert.match(env, /rows\.length === 0 && <p[^>]*>Variables now: none yet\.<\/p>\}\n\s+\{rows && <VarRows[^\n]*\n\s+<p className="check-note env-secret-note/);
  // The choice says whether it is saved; Save stays pinned to the bottom at every size.
  assert.match(env, /picked, not saved yet/);
  assert.match(env, /<span className="env-saved"> · saved<\/span>/);
  assert.match(env, /className="environment-window"/);
  assert.match(env, /<div className="actions keep-in-reach">\n\s+\{pending && <span className="env-unsaved/);
  assert.match(read('styles.css'), /\.modal\.environment-window \.actions\.keep-in-reach \{\n\s+position: sticky; bottom: 0;/);
  // The guess is said once, beside the choice and Save, not again in the note under the choices.
  const state = { saved: null, effective: { kind: 'uv', guessed: true, why: 'uv.lock' } };
  assert.match(envNote(state), /^Not saved yet/);
  assert.equal(envNote(state, { guessSaid: true }), null);
});

test('skipped folders: taken-off defaults can be restored, keeping the names added', () => {
  let s = changeSkipFolders(null, { remove: 'venv' });
  s = changeSkipFolders(s, { remove: '.cache' });
  s = changeSkipFolders(s, { add: 'data_cache/' });
  s = changeSkipFolders(s, { add: 'target' }); // (skipped always now, not only beside a Cargo.toml)
  assert.deepEqual(removedDefaults(s), ['venv', '.cache']);
  const back = changeSkipFolders(s, { restore: true });
  assert.deepEqual(removedDefaults(back), []);
  assert.deepEqual(back.added, ['data_cache', 'target'], 'a trailing slash is fine, and the added names stay');
  const rows = skipFolderRows(back);
  assert.ok(rows.some((r) => r.name === 'venv' && !r.own));
  assert.ok(rows.some((r) => r.name === 'target' && r.own && !r.cargo), 'target still skipped always');
  assert.throws(() => changeSkipFolders(back, { remove: '.git' }), /never looked in/);

  const src = read('Settings.jsx');
  assert.match(src, /change\(\{ restore: true \}\)/);
  assert.match(src, />Restore defaults<\/button>/);
  assert.match(src, /\.git\/ always stays: git’s own files are never a run’s\./, '.git/ says why, in the note’s hover text');
  assert.match(src, /\{r\.fixed && <span className="skip-chip-note">· always<\/span>\}/);
  assert.match(src, /<SettingRow name="Add a folder name" hint="Just the name, with or without a trailing \/\." className="setting-add">/, 'a setting row of its own, apart from the bring-along path box');
  assert.doesNotMatch(src.slice(src.indexOf('export function SkipFoldersSection'), src.indexOf('export function MainLineSection')), /bring-along-add/);
});

test('Disk use says what "Other" holds, and why Clean up is greyed in one short line', () => {
  const data = {
    total: 5000,
    groups: [
      { id: 'logs', bytes: 1000 },
      { id: 'other', bytes: 3_400_000, about: 'The project’s lists and records: tasks, chats, jobs, reviews, build times and settings.', biggest: [{ name: 'jobs.json', bytes: 3_300_000 }, { name: 'chats.json', bytes: 100_000 }] },
    ],
  };
  assert.equal(otherLine(data), 'Other: the project’s lists and records: tasks, chats, jobs, reviews, build times and settings. Most of it: jobs.json 3.3 MB, chats.json 100 KB.');
  assert.equal(otherLine({ groups: [{ id: 'other', bytes: 0 }] }), null);
  const src = read('DiskUse.jsx');
  assert.match(src, /name=\{sentence \? 'Can be cleaned up' : 'Nothing to clean up'\}/);
  assert.match(src, /'It all belongs to work still going on\.'/);
  assert.match(src, /title=\{sentence \? undefined : NOTHING_DETAIL\}/, 'the long list of reasons is hover text');
  assert.match(src, /<li key=\{g\.id\} title=\{g\.about\}>/);
});

test('build time: the bar is in the list’s order, and tests vs building and checking are told apart on hover', () => {
  for (const c of TIME_CATEGORIES) assert.ok(c.hint, `${c.id} has hover text`);
  const byId = Object.fromEntries(TIME_CATEGORIES.map((c) => [c.id, c]));
  assert.match(byId.tests.hint, /never under building and checking/);
  assert.match(byId.build.hint, /without running its tests/);
  const parts = partsByTime(timeParts({ tests: 10, thinking: 50, build: 30 }));
  assert.deepEqual(parts.map((p) => p.id), ['thinking', 'build', 'tests']);
  const src = read('TimeBreakdown.jsx');
  assert.match(src, /const parts = partsByTime\(timeParts\(totals\)\);/, 'one order for the bar and the list');
  assert.doesNotMatch(src, /\{partsByTime\(parts\)\.map/);
});

test('the app log opens at the latest problem and steps through problems', () => {
  const entries = [{ level: 'info' }, { level: 'error' }, { level: 'info' }, { level: 'warn' }, { level: 'info' }, { level: 'info' }];
  const at = problemIndexes(entries);
  assert.deepEqual(at, [1, 3]);
  assert.equal(stepProblem(at, null, 1), 3, 'with none picked: the latest');
  assert.equal(stepProblem(at, 3, -1), 1);
  assert.equal(stepProblem(at, 1, -1), 1, 'stays at the first');
  assert.equal(stepProblem(at, 1, 1), 3);
  assert.equal(stepProblem([], null, 1), null);
  const src = read('AppLog.jsx');
  assert.match(src, /‹ Previous problem/);
  assert.match(src, /Next problem ›/);
  assert.match(src, /const target = at \?\? problemsAt\.at\(-1\);/);
  assert.match(src, /\{onReport && <button onClick=\{onReport\}/, 'a way on to "Report an issue"');
  assert.match(read('Settings.jsx'), /onReport=\{\(\) => \{ setShowingLog\(false\); setReporting\('log'\); \}\}/);
});

test('"Attach the app log and version" adds the version and the latest problems, cleaned of private details', () => {
  const text = appLogSection({
    version: 'abcdef1234567890',
    system: 'Linux 6 (linux, x64), Node v22',
    home: '/home/alex',
    entries: [
      { at: '2026-12-24T10:00:00Z', level: 'info', text: 'Started' },
      { at: '2026-12-24T10:01:00Z', level: 'error', text: 'Could not read /home/alex/project/x.json for alex@example.com' },
    ],
  });
  assert.match(text, /^Branch Space version: abcdef123456/);
  assert.match(text, /System: Linux 6/);
  assert.match(text, /The app log's latest problem:/);
  assert.match(text, /error: Could not read ~\/project\/x\.json for \[email removed\]/);
  assert.doesNotMatch(text, /Started/, 'only problems');
  assert.match(appLogSection({ version: null, system: 'x', entries: [] }), /has no problems/);
  assert.equal(withAppLog('', ''), '');
  assert.equal(withAppLog('From Claude', ''), 'From Claude');
  assert.equal(withAppLog('From Claude', 'v1'), 'From Claude\n\n### App log and version\n\nv1');
  assert.equal(withAppLog('', 'v1'), '### App log and version\n\nv1');
});

test('the Claude tab and Project → Claude account point to each other', () => {
  const src = read('Settings.jsx');
  assert.match(src, /jump\('project', 'Claude account'\)/);
  assert.match(src, /onModels=\{\(\) => jump\('claude', 'Claude models'\)\}/);
  assert.match(read('Accounts.jsx'), /\{onModels && \(/);
});
