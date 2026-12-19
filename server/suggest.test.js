// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Suggestions, parseSuggestions, branchNameFor, suggestPrompt } from './suggest.js';

test('reads a bare JSON list of ideas and gives each a branch name', () => {
  const ideas = parseSuggestions(
    JSON.stringify([
      { kind: 'feature', title: 'Add a dark mode toggle', why: 'Easier on the eyes', prompt: 'Add a toggle…' },
      { kind: 'FIX', title: 'Signup accepts an empty email', prompt: 'Validate the email' },
      { kind: 'cleanup', title: 'Tidy the settings code' },
      { kind: 'weird', title: 'Something else' },
    ]),
    ['feature/add-dark-mode-toggle'],
  );
  assert.equal(ideas.length, 4);
  assert.deepEqual(ideas.map((i) => i.name), [
    'feature/add-dark-mode-toggle-2', // the plain name is already taken
    'fix/signup-accepts-empty-email',
    'chore/tidy-settings-code',
    'feature/something-else',
  ]);
  assert.deepEqual(ideas.map((i) => i.kind), ['feature', 'fix', 'cleanup', 'feature']);
  assert.equal(ideas[2].prompt, 'Tidy the settings code'); // no prompt: falls back to the title
  assert.equal(new Set(ideas.map((i) => i.id)).size, 4);
});

test('finds the list inside a code fence or surrounding text', () => {
  const fenced = 'Here you go:\n```json\n[{"kind":"test","title":"Test prices"}]\n```\nEnjoy.';
  assert.equal(parseSuggestions(fenced)[0].name, 'test/test-prices');
  const prose = 'Ideas: [{"kind":"docs","title":"Explain setup"}] — done';
  assert.equal(parseSuggestions(prose)[0].name, 'docs/explain-setup');
  assert.equal(parseSuggestions('{"suggestions":[{"title":"X"}]}')[0].title, 'X');
  // Claude's own short name wins over the title, without any prefix it added.
  assert.equal(parseSuggestions('[{"kind":"fix","title":"Stop the progress line from sticking","name":"fix/stuck-progress"}]')[0].name, 'fix/stuck-progress');
});

test('rejects replies without usable ideas', () => {
  assert.throws(() => parseSuggestions('I could not find anything.'), /did not reply with a list/);
  assert.throws(() => parseSuggestions('[{"why":"no title"}]'), /anything usable/);
});

test('branch names avoid clashes and filler words', () => {
  const taken = new Set(['fix/broken-login', 'fix/broken-login-2']);
  assert.equal(branchNameFor('fix', 'The broken login!', taken), 'fix/broken-login-3');
  assert.equal(branchNameFor('feature', '???', new Set()), 'feature/idea');
});

test('the request names existing branches and earlier tasks', () => {
  const text = suggestPrompt({ branch: 'main', defaultBranch: 'main', branches: ['main', 'fix/a'], tasks: ['Do A'], commits: ['first'] });
  assert.match(text, /- fix\/a/);
  assert.match(text, /- Do A/);
  assert.match(text, /\(the main line\)/);
});

test('asks Claude in a separate read-only checkout and stores the ideas', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-ideas-'));
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
    await git(['add', '.'], { cwd: repoDir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });

    // A stand-in for the claude CLI: records where it ran and what it was allowed, then replies.
    const reply = JSON.stringify([{ kind: 'fix', title: 'Fix the greeting', why: 'It is rude', prompt: 'Say hi nicely' }]);
    const fake = path.join(dir, 'fake-claude.sh');
    fs.writeFileSync(
      fake,
      `#!/bin/sh
cat > "${dir}/stdin.txt"
pwd > "${dir}/cwd.txt"
echo "$@" > "${dir}/args.txt"
ls > "${dir}/files.txt"
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"README.md"}}]}}'
printf '%s\\n' '${JSON.stringify({ type: 'result', result: reply })}'
`,
      { mode: 0o755 },
    );

    const ideas = new Suggestions(new Repo(repoDir), path.join(dir, 'data'), { bin: fake });
    const started = await ideas.start('main', { defaultBranch: 'main', branches: ['main'], tasks: [], commits: ['first'] });
    assert.equal(started.status, 'thinking');
    // Asking again while Claude is still thinking does not start a second run.
    assert.equal(await ideas.start('main', {}), started);

    let entry;
    do [entry] = await once(ideas, 'suggestions');
    while (entry.status === 'thinking');

    assert.equal(entry.status, 'done', entry.error);
    assert.deepEqual(entry.ideas.map((i) => i.name), ['fix/fix-greeting']);
    assert.match(fs.readFileSync(path.join(dir, 'stdin.txt'), 'utf8'), /branch `main`/);
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /--disallowedTools \S*Edit/);
    assert.match(fs.readFileSync(path.join(dir, 'args.txt'), 'utf8'), /--disallowedTools \S*ScheduleWakeup,CronCreate,CronDelete/);
    assert.equal(fs.readFileSync(path.join(dir, 'files.txt'), 'utf8').trim(), 'README.md');
    const cwd = fs.readFileSync(path.join(dir, 'cwd.txt'), 'utf8').trim();
    assert.notEqual(cwd, repoDir);
    assert.equal(fs.existsSync(cwd), false, 'the temporary checkout is removed afterwards');

    // Saved to disk, and an idea can be removed once it has been used.
    const reloaded = new Suggestions(new Repo(repoDir), path.join(dir, 'data'));
    assert.equal(reloaded.list().main.ideas.length, 1);
    reloaded.remove('main', entry.ideas[0].id);
    assert.equal(reloaded.list().main.ideas.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reports a failure when Claude cannot be started', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-ideas-'));
  try {
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: dir });
    const ideas = new Suggestions(new Repo(dir), path.join(dir, '.git', 'bs-data'), { bin: path.join(dir, 'no-such-claude') });
    await ideas.start('main', { branches: [] });
    let entry;
    do [entry] = await once(ideas, 'suggestions');
    while (entry.status === 'thinking');
    assert.equal(entry.status, 'failed');
    assert.match(entry.error, /Could not start Claude/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
