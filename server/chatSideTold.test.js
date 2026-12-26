// Run with: npm test
// The side chat (while Claude is still building the branch): its system prompt stays the same from turn to turn, and
// what changes (the other open projects, the models a task may suggest, what the builder was asked, the task list,
// the job to look into) is told with the message, in full only the first time and when it changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, duringBuildPrompt, duringBuildStandingSections, duringBuildSystemPrompt, JOB_LOG_RULE } from './chat.js';
import { Jobs } from './jobs.js';
import { toldSections } from './chatTold.js';

const MODELS = { planModels: { suggest: true, allowed: ['opus', 'sonnet'], full: ['opus'] }, buildDefault: null };

test('the side chat\'s system prompt is the same whatever changes between turns; the changes come with the message', () => {
  const base = { branch: 'feature/x', folder: '/work/x', github: 'acme/shop' };
  const one = { others: [], issueOthers: [], models: null, jobLog: false, task: 'Add dark mode' };
  const two = { others: ['bike-fit'], issueOthers: ['bike-fit'], models: MODELS, jobLog: true, task: 'Add a dark theme, with a toggle' };
  // (Extra fields such as `others` or `models` are not part of the prompt any more.)
  assert.equal(duringBuildSystemPrompt({ ...base, ...one }), duringBuildSystemPrompt({ ...base, ...two }));
  const system = duringBuildSystemPrompt({ ...base, ...two });
  const told = duringBuildStandingSections({ github: base.github, ...two }).map((s) => s.text).join('');
  for (const part of ['"bike-fit"', '"Model: <model id>"', JOB_LOG_RULE, 'with a toggle']) {
    assert.ok(told.includes(part), `told with the message: ${part}`);
    assert.ok(!system.includes(part), `not in the system prompt: ${part}`);
  }
  // What stays: the side chat is read-only, cut off from the builder, and says how unchanged notes are marked.
  assert.match(system, /You can NOT change anything/);
  assert.match(system, /\/work\/x/);
  assert.match(system, /Parts that have not changed since an earlier message are not repeated/);
  assert.match(system, /```task/, 'it still says how to add a task');
  assert.match(system, /```project-issue/, 'and how to draft an issue for the project on GitHub');
});

test('the side chat\'s sections are told once, then as one unchanged line, and again when they change', () => {
  const sections = (o) => duringBuildStandingSections({ task: 'Add dark mode', ...o });
  const first = toldSections(sections({ others: ['bike-fit'] }), null);
  assert.match(first.parts.join(''), /The builder was asked to:\n"""\nAdd dark mode/);
  assert.match(first.parts.join(''), /"bike-fit"/);
  const second = toldSections(sections({ others: ['bike-fit'] }), first.keys);
  assert.deepEqual(second.parts, []);
  assert.deepEqual(second.unchanged, ['what the builder was asked to do', 'the other open projects']);
  // The other project closed: said once.
  const third = toldSections(sections({}), second.keys);
  assert.match(third.parts.join(''), /No other project is open in Branch Space now/);
  // The turn text: the standing notes in place of the builder's task, the task list as told in this turn.
  const turn = duringBuildPrompt({ text: 'Hi', branch: 'b', live: { task: 'Add dark mode' }, standing: '(Unchanged since …: what the builder was asked to do.)\n', taskNote: '' });
  assert.doesNotMatch(turn, /asked to:/);
  assert.match(turn, /Unchanged since …: what the builder was asked to do/);
  assert.doesNotMatch(turn, /task list right now/);
});

/**
 * A stand-in for the claude CLI that records each run's arguments and input as JSON lines. It resumes the session
 * it is given (else "side-1"; "gone" can't be resumed). With a file `big` in `dir`, the reply says the conversation
 * has filled 90% of the model's context.
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs';
const input = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(path.join(dir, 'runs.jsonl'))}, JSON.stringify({ args, input }) + '\\n');
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null;
if (resume === 'gone') { console.error('No conversation found with session ID: gone'); process.exit(1); }
const session = resume ?? 'side-1';
const read = fs.existsSync(${JSON.stringify(path.join(dir, 'big'))}) ? 900000 : 20000;
const usage = { input_tokens: 3, cache_read_input_tokens: read, cache_creation_input_tokens: 2000, output_tokens: 10 };
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-opus-5-5' });
out({ type: 'assistant', session_id: session, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'So far so good.' }], usage } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'So far so good.', session_id: session, usage, modelUsage: { 'claude-opus-5-5': { outputTokens: 10, contextWindow: 1000000 } } });
`, { mode: 0o755 });
  return fake;
}

const runs = (dir) => fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const systemOf = (run) => run.args[run.args.indexOf('--append-system-prompt') + 1];

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

const TASKS = [
  { id: '1', title: 'Dark mode', prompt: 'Add a dark theme.', status: 'building' },
  { id: '2', title: 'Help page', prompt: 'Write a help page.', status: 'waiting' },
];

test('in a real side chat: the same system prompt on every turn, what repeats told once, afresh when needed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-side-told-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A project with a branch Claude is building right now.
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await commit(repoDir, 'first');
  const startSha = (await git(['rev-parse', 'HEAD'], { cwd: repoDir })).stdout.trim();
  const repo = new Repo(repoDir);
  const dataDir = path.join(dir, 'data');
  const jobs = new Jobs(repo, dataDir);
  const worktree = jobs.worktreeFor('feature/dark');
  await git(['worktree', 'add', '-q', '-b', 'feature/dark', worktree, 'main'], { cwd: repoDir });
  const log = path.join(dataDir, 'logs', 'feature_dark.jsonl');
  fs.writeFileSync(log, `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'build-1' })}\n`);
  jobs.jobs.set('feature/dark', { branch: 'feature/dark', base: 'main', baseSha: startSha, startSha, kind: 'task', status: 'running', prompt: 'Add a dark theme', worktree, log, sessionId: 'build-1', activity: 'Write: a.css' });

  let tasks = TASKS.slice();
  let others = [];
  let models = null;
  const chats = new Chats(repo, dataDir, {
    bin: fakeClaude(dir),
    buildSession: (b) => jobs.buildSession(b),
    building: (b) => jobs.liveWork(b),
    listTasks: () => tasks,
    editTask: async () => {},
    addTask: () => ({ id: 't9', title: 'T', prompt: 'P' }),
    sendTask: async () => {},
    taskModels: () => models,
    otherProjects: () => others.map((name) => ({ id: name, name })),
  });

  const ask = async (text) => {
    await chats.send(text, 'feature/dark', { defaultBranch: 'main' });
    return settle(chats, 'feature/dark');
  };
  let view = await ask('First?');
  assert.equal(view.messages.at(-1).duringBuild, true, 'it went to the side chat');
  assert.equal(view.sideTold, undefined, 'what Claude was told stays on the server');
  // Between the turns: another project opens and Claude may now suggest models.
  others = ['bike-fit'];
  models = MODELS;
  await ask('Second?');
  // Nothing changes before the third; the task list changes before the fourth.
  await ask('Third?');
  tasks = [...TASKS, { id: '3', title: 'New idea', prompt: 'Try it.', status: 'waiting' }];
  await ask('Fourth?');

  const [first, second, third, fourth] = runs(dir);
  for (const run of [second, third, fourth]) {
    assert.equal(systemOf(run), systemOf(first), 'the system prompt stayed the same');
    assert.ok(run.args.includes('--resume'), 'the side conversation is continued');
  }
  assert.ok(!systemOf(first).includes('bike-fit'));
  assert.match(first.input, /The builder was asked to:\n"""\nAdd a dark theme/);
  assert.match(first.input, /This project's task list right now/);
  assert.match(first.input, /Write: a\.css/, 'how the work stands now');

  assert.match(second.input, /"bike-fit"/, 'the new project, with the message');
  assert.match(second.input, /"Model: <model id>"/, 'the models, with the message');
  assert.doesNotMatch(second.input, /The builder was asked to/);
  assert.doesNotMatch(second.input, /task list right now/);
  assert.match(second.input, /Unchanged since an earlier message[^)]*what the builder was asked to do[^)]*the task list/);
  assert.match(second.input, /Write: a\.css/, 'how the work stands is told every turn');

  assert.doesNotMatch(third.input, /bike-fit/);
  assert.match(third.input, /Unchanged since an earlier message[^)]*the other open projects[^)]*the models a task may suggest/);
  assert.match(fourth.input, /task list changed since you were last told it[\s\S]*New: [^\n]*Task 3: "New idea"/);
  assert.doesNotMatch(fourth.input, /Help page/, 'unchanged tasks are not repeated');

  // A conversation that has filled most of the model's context is told everything in full again with the next message.
  fs.writeFileSync(path.join(dir, 'big'), '');
  await ask('Fifth?');
  fs.rmSync(path.join(dir, 'big'));
  const sixthView = await ask('Sixth?');
  const sixth = runs(dir).at(-1);
  assert.ok(sixth.args.includes('--resume'));
  assert.match(sixth.input, /The builder was asked to/);
  assert.match(sixth.input, /"bike-fit"/);
  assert.doesNotMatch(sixth.input, /Unchanged since an earlier message/);
  assert.equal(systemOf(sixth), systemOf(first));
  assert.equal(sixthView.status, 'idle');

  // When the side conversation can't be continued, it is told afresh: everything in full again.
  chats.chats.get('feature/dark').sideSessionId = 'gone';
  chats.chats.get('feature/dark').sideTold.session = 'gone';
  await ask('Seventh?');
  const fresh = runs(dir).at(-1);
  assert.ok(!fresh.args.includes('--resume'));
  assert.match(fresh.input, /This project's task list right now/);
  assert.match(fresh.input, /The builder was asked to/);
  assert.doesNotMatch(fresh.input, /Unchanged since an earlier message/);
  assert.equal(systemOf(fresh), systemOf(first));
});
