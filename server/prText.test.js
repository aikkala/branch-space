// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { Repo } from './repo.js';
import { withClosingLines } from './prs.js';
import { parsePrText, prTextPrompt, branchChanges, writePrText, askClaude, withSignature , withTagsLine } from './prText.js';

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];

async function commit(cwd, file, text, message) {
  fs.writeFileSync(path.join(cwd, file), text);
  await git(['add', file], { cwd });
  await git([...ID, 'commit', '-q', '-m', message], { cwd });
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-prtext-'));
  await git(['init', '-q', '-b', 'main'], { cwd: dir });
  await commit(dir, 'a.txt', 'one\n', 'start');
  await git(['checkout', '-q', '-b', 'feature/dark-mode'], { cwd: dir });
  await commit(dir, 'theme.css', 'body { background: black; }\n', 'Add a dark theme\n\nUses the system setting.');
  await commit(dir, 'a.txt', 'one\ntwo\n', 'Mention the theme');
  await git(['checkout', '-q', 'main'], { cwd: dir });
  return { dir, repo: new Repo(dir) };
}

test("Claude's reply becomes a title and description", () => {
  assert.deepEqual(parsePrText('{"title": "Add dark mode", "body": "## What\\n\\nDark."}'), { title: 'Add dark mode', body: '## What\n\nDark.' });
  // Inside a code fence, or with words around it.
  assert.deepEqual(parsePrText('Here it is:\n```json\n{"title":"T","body":"B"}\n```'), { title: 'T', body: 'B' });
  assert.deepEqual(parsePrText('Sure! {"title":"T2","body":"B2"} Hope that helps.'), { title: 'T2', body: 'B2' });
  // Tidied: one line, no heading marks, not too long; a missing body is fine.
  assert.deepEqual(parsePrText('{"title":"# Two\\n lines"}'), { title: 'Two lines', body: '' });
  assert.ok(parsePrText(JSON.stringify({ title: 'x'.repeat(300), body: '' })).title.length <= 100);
  assert.throws(() => parsePrText('I could not do that.'), /did not reply/);
  assert.throws(() => parsePrText('{"title": "  ", "body": "B"}'), /title/);
});

test('the description ends with the Branch Space line', () => {
  assert.equal(withSignature('Text\n'), 'Text\n\n_Made with Branch Space._');
  assert.equal(withSignature(''), '_Made with Branch Space._');
});

test("the request tells Claude the task, its summary, the issues and the branch's changes", () => {
  const prompt = prTextPrompt({
    branch: 'feature/x',
    base: 'main',
    commits: ['Add x\nwith details'],
    diffstat: ' x.js | 3 +++',
    diff: '+const x = 1;',
    job: { kind: 'task', prompt: 'Make x', summary: 'Made x.' },
    issues: [4, 9],
  });
  for (const part of ['`feature/x`', '`main`', 'Make x', 'Made x.', '#4, #9', 'Add x', 'with details', 'x.js | 3', '+const x = 1;', 'JSON']) {
    assert.ok(prompt.includes(part), `missing ${part}`);
  }
  // A continued task shows the original task; a conflict fix's prompt isn't a task.
  assert.ok(prTextPrompt({ branch: 'b', base: 'main', job: { prompt: 'Make x\n---\nPick up…', originalPrompt: 'Make x' } }).includes('Make x'));
  assert.ok(!prTextPrompt({ branch: 'b', base: 'main', job: { kind: 'resolve', prompt: 'Merge branch a' } }).includes('Merge branch a'));
  // After "Keep working on this branch", the earlier requests are told too (not skipped ones or conflict fixes).
  const followUp = prTextPrompt({
    branch: 'b',
    base: 'main',
    job: {
      kind: 'task',
      prompt: 'Make it remember the setting',
      followUp: true,
      earlier: [
        { kind: 'task', status: 'done', prompt: 'Add a dark mode' },
        { kind: 'task', status: 'skipped', prompt: 'Add a dark mode again' },
        { kind: 'catch-up', status: 'done', prompt: 'Bring main into b' },
      ],
    },
  });
  assert.match(followUp, /Earlier tasks on the same branch[^]*- Add a dark mode\n[^]*The latest task:\nMake it remember the setting/);
  assert.ok(!followUp.includes('again'));
  assert.ok(!followUp.includes('Bring main'));
});

test("a branch's changes are read compared with the branch it goes into", async () => {
  const { dir, repo } = await setup();
  const changes = await branchChanges(repo, 'feature/dark-mode', 'main');
  assert.deepEqual(changes.commits, ['Add a dark theme\nUses the system setting.', 'Mention the theme']);
  assert.match(changes.diffstat, /theme\.css/);
  assert.match(changes.diff, /\+body \{ background: black; \}/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("writePrText asks Claude and returns its text with the sign-off and closing lines", async () => {
  const { dir, repo } = await setup();
  let asked = null;
  const text = await writePrText(repo, {
    branch: 'feature/dark-mode',
    base: 'main',
    job: { prompt: 'Add dark mode', summary: 'Added it.' },
    issues: [7],
    closingLines: withClosingLines,
    ask: async (prompt) => {
      asked = prompt;
      return '{"title": "Add a dark mode", "body": "Lets people use a dark background."}';
    },
  });
  assert.match(asked, /Add dark mode/);
  assert.match(asked, /theme\.css/);
  assert.deepEqual(text, { title: 'Add a dark mode', body: 'Lets people use a dark background.\n\n_Made with Branch Space._\n\nCloses #7' });

  await assert.rejects(writePrText(repo, { branch: 'nope', base: 'main', ask: async () => '' }), /no branch/);
  await assert.rejects(writePrText(repo, { branch: 'main', base: 'main', ask: async () => '' }), /main line/);
  await git(['branch', 'empty'], { cwd: dir });
  await assert.rejects(writePrText(repo, { branch: 'empty', base: 'main', ask: async () => '' }), /no changes/);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the Claude process that prints `stdout` and exits with `code`. */
function fakeSpawn({ stdout = '', stderr = '', code = 0, never = false } = {}) {
  const calls = [];
  const spawn = (args, opts) => {
    calls.push({ args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('close', null));
    if (!never) {
      setImmediate(() => {
        if (stdout) child.stdout.emit('data', stdout);
        if (stderr) child.stderr.emit('data', stderr);
        child.emit('close', code);
      });
    }
    return child;
  };
  return { spawn, calls };
}

test('askClaude runs Claude without tools and resolves with its reply', async () => {
  const { spawn, calls } = fakeSpawn({ stdout: JSON.stringify({ type: 'result', result: '{"title":"T"}', is_error: false }) });
  assert.equal(await askClaude('the request', { cwd: '/tmp', spawn }), '{"title":"T"}');
  assert.equal(calls[0].opts.input, 'the request');
  assert.ok(calls[0].args.includes('-p'));
  assert.match(calls[0].args[calls[0].args.indexOf('--disallowedTools') + 1], /Bash.*Edit.*Write/);
  assert.match(calls[0].args[calls[0].args.indexOf('--disallowedTools') + 1], /ScheduleWakeup,CronCreate,CronDelete/);

  await assert.rejects(askClaude('x', { spawn: fakeSpawn({ stdout: JSON.stringify({ is_error: true, result: 'usage limit' }), code: 1 }).spawn }), /usage limit/);
  await assert.rejects(askClaude('x', { spawn: fakeSpawn({ stderr: 'boom', code: 1 }).spawn }), /boom/);
  await assert.rejects(askClaude('x', { spawn: fakeSpawn({ never: true }).spawn, timeoutMs: 20 }), /too long/);
});

test('a PR description gets its Branch Space tags on the line after the signature, once', () => {
  const body = 'Text\n\n_Made with Branch Space._\n\nCloses #7';
  const once = withTagsLine(body, 'made-for=bike-fit:fix');
  assert.equal(once, 'Text\n\n_Made with Branch Space._\nBranch Space tags: made-for=bike-fit:fix\n\nCloses #7');
  assert.equal(withTagsLine(once, 'made-for=bike-fit:fix'), once, 'not twice');
  assert.equal(withTagsLine(once, ''), body, 'taken out when there are none');
  assert.equal(withTagsLine('Mine', 'uses=lib:x'), 'Mine\n\nBranch Space tags: uses=lib:x');
});
