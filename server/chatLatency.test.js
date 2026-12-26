// Chat replies: the stats kept with each (timings, tokens, context size), the system prompt staying the same from
// turn to turn, and the parts of the turn message that repeat being sent in full only when they changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats, chatStandingSections, chatSystemPrompt, taskListNote, taskListTurn } from './chat.js';
import { answeringModel, contextLimit, contextSize, replyStats } from './chatStats.js';
import { toldSections, unchangedLine } from './chatTold.js';
import { contextWindowFor } from './models.js';
import { issuesNote, prsNote } from './github.js';

// A `result` event as Claude Code 2.1 writes it (trimmed), for a reply that read two files: three API calls.
const RESULT = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  duration_ms: 9039,
  duration_api_ms: 8120,
  num_turns: 3,
  result: 'It spawns Claude in run().',
  session_id: 's1',
  total_cost_usd: 0.0731,
  usage: {
    input_tokens: 10,
    cache_creation_input_tokens: 5880,
    cache_read_input_tokens: 145984,
    output_tokens: 728,
    iterations: [
      { input_tokens: 4, output_tokens: 120, cache_read_input_tokens: 34432, cache_creation_input_tokens: 2100, type: 'message' },
      { input_tokens: 2, output_tokens: 90, cache_read_input_tokens: 36532, cache_creation_input_tokens: 1900, type: 'message' },
      { input_tokens: 4, output_tokens: 518, cache_read_input_tokens: 38432, cache_creation_input_tokens: 1880, type: 'message' },
    ],
  },
  modelUsage: {
    'claude-opus-5-5': { inputTokens: 10, outputTokens: 728, cacheReadInputTokens: 145984, cacheCreationInputTokens: 5880, costUSD: 0.0731, contextWindow: 1000000 },
    'claude-haiku-5-5': { inputTokens: 300, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.0003, contextWindow: 1000000 },
  },
};

test('the context size is the last API call\'s input, cache-read and cache-write tokens', () => {
  assert.equal(contextSize(RESULT), 4 + 38432 + 1880, 'not the totals summed over the three calls');
  // Without iterations: the last assistant event's usage, else the totals (a one-call reply).
  const plain = { ...RESULT, usage: { input_tokens: 2, cache_read_input_tokens: 12333, cache_creation_input_tokens: 10822, output_tokens: 7 } };
  assert.equal(contextSize(plain, { input_tokens: 1, cache_read_input_tokens: 30000, cache_creation_input_tokens: 500 }), 30501);
  assert.equal(contextSize(plain), 2 + 12333 + 10822);
  assert.equal(contextSize(null), null);
  assert.equal(contextSize({ usage: {} }), null);
});

test('the context limit comes from the model that answered, else the table in models.js', () => {
  assert.equal(answeringModel(RESULT), 'claude-opus-5-5', 'the one that wrote the most, not a small model on the side');
  assert.equal(answeringModel(RESULT, 'claude-sonnet-5-5'), 'claude-sonnet-5-5', 'the model the stream named wins');
  assert.equal(contextLimit(RESULT, 'claude-opus-5-5'), 1_000_000);
  assert.equal(contextLimit({}, 'claude-sonnet-4-5'), 200_000);
  assert.equal(contextLimit({}, 'claude-sonnet-4-5[1m]'), 1_000_000);
  assert.equal(contextLimit({}, 'claude-opus-5-5'), 1_000_000);
  assert.equal(contextWindowFor('opus'), 1_000_000);
  assert.equal(contextWindowFor(null), null);
});

test('a reply\'s stats: timings from the person\'s message, tokens, duration and cost from the result', () => {
  const stats = replyStats(RESULT, {
    times: { at: 1000, spawnedAt: 1120, firstEventAt: 1430, firstTextAt: 7400, endedAt: 9500 },
    prepMs: { folder: 86.4, issues: 3 },
    resumed: 's1',
  });
  assert.deepEqual(stats, {
    at: 1000,
    spawnMs: 120,
    firstEventMs: 430,
    firstTextMs: 6400,
    totalMs: 8500,
    inputTokens: 10,
    cacheReadTokens: 145984,
    cacheWriteTokens: 5880,
    outputTokens: 728,
    durationMs: 9039,
    apiMs: 8120,
    costUsd: 0.0731,
    steps: 3,
    model: 'claude-opus-5-5',
    contextTokens: 40316,
    contextLimit: 1_000_000,
    resumed: true,
    prepMs: { folder: 86, issues: 3 },
  });
  assert.equal(replyStats(RESULT, { compacted: true }).compacted, true);
  assert.equal(replyStats(null).contextTokens, null, 'no result: nothing made up');
});

test('the system prompt is the same whatever changes between turns; the changes come with the message', () => {
  const base = { branch: 'feature/x', defaultBranch: 'main', github: 'acme/shop' };
  const one = { asking: null, working: false, here: '', env: null, tools: [], missing: '', vars: '', code: '', others: [], models: null, jobLog: false, branches: ['main', 'feature/a'] };
  const two = {
    asking: { question: 'Blue or green?' },
    working: true,
    here: 'IMPORTANT: that folder is on branch `feature/y` right now, NOT on `feature/x`.',
    env: { kind: 'uv' },
    tools: [],
    missing: 'The project folder\'s dependencies aren\'t installed.',
    vars: 'Your variables: SEED=7.',
    code: '',
    others: ['bike-fit'],
    models: { planModels: { suggest: true, allowed: ['opus', 'sonnet'], full: ['opus'] }, buildDefault: null },
    jobLog: true,
    branches: ['main', 'feature/a', 'feature/b'],
  };
  // (What the turn passes in: extra fields such as `working` are not part of the prompt any more.)
  assert.equal(chatSystemPrompt({ ...base, ...one }), chatSystemPrompt({ ...base, ...two }));
  const told = (o) => chatStandingSections({ ...base, ...o }).map((s) => s.text).join('');
  const second = told(two);
  for (const part of ['Blue or green?', 'Claude is working on this branch right now', 'NOT on `feature/x`', 'uv run', 'dependencies aren\'t installed', 'SEED=7', '"bike-fit"', '"Model: <model id>"', 'job state', '`feature/b`']) {
    assert.ok(second.includes(part), `told with the message: ${part}`);
    assert.ok(!chatSystemPrompt({ ...base, ...two }).includes(part), `not in the system prompt: ${part}`);
  }
  assert.match(told(one), /not working on this branch right now/);
});

test('repeated sections are sent once, then as one unchanged line, again in full when they change', () => {
  const sections = (branches, working) => chatStandingSections({ branch: 'main', working, branches });
  const first = toldSections(sections(['main', 'a', 'b'], false), null);
  assert.equal(first.unchanged.length, 0, 'a conversation told afresh gets everything');
  assert.match(first.parts.join(''), /other branches[^)]*`a`, `b`/);
  // Same branches (in another order) and the same working state: nothing repeated, one line instead.
  const second = toldSections(sections(['main', 'b', 'a'], false), first.keys);
  assert.deepEqual(second.parts, []);
  assert.deepEqual(second.unchanged, ['whether Claude is working on this branch: it is not', 'the project\'s other branches']);
  assert.match(unchangedLine(second.unchanged), /^\(Unchanged since an earlier message in this conversation, so not repeated here: whether Claude is working on this branch: it is not and the project's other branches\. Rely on what you were told then\.\)\n$/);
  // A new branch and Claude starting work: both in full again.
  const third = toldSections(sections(['main', 'a', 'b', 'c'], true), second.keys);
  assert.match(third.parts.join(''), /Claude is working on this branch right now/);
  assert.match(third.parts.join(''), /`c`/);
  // A section that has gone empty says so once.
  const asked = toldSections(chatStandingSections({ branch: 'main', asking: { question: 'Which?' } }), null);
  const answered = toldSections(chatStandingSections({ branch: 'main' }), asked.keys);
  assert.match(answered.parts.join(''), /no longer paused on a question/);
  assert.equal(unchangedLine([]), '');
});

const TASKS = [
  { id: '1', title: 'Dark mode', prompt: 'Add a dark theme.', status: 'waiting' },
  { id: '2', title: 'Help page', prompt: 'x'.repeat(2500), status: 'waiting' },
  { id: '3', title: 'Old work', prompt: 'Done long ago.', status: 'done' },
];

test('the task list is sent in full first, as nothing when unchanged, and as what changed afterwards', () => {
  const tasksFile = '/data/tasks.json';
  const first = taskListTurn(TASKS, { tasksFile });
  assert.equal(first.text, taskListNote(TASKS, { tasksFile }), 'in full the first time');
  assert.match(first.text, /cut at 2,000 characters: the full text is task 2 in \/data\/tasks\.json/, 'the cut with the pointer stays');
  const same = taskListTurn(TASKS, { tasksFile, before: first.keys });
  assert.deepEqual([same.text, same.same], ['', true]);
  // Task 1 started, task 4 added, task 3 left the list: only those, each saying whether it can still be changed.
  const later = [{ ...TASKS[0], status: 'building' }, TASKS[1], { id: '4', title: 'Faster chat', prompt: 'Cut the latency.', status: 'waiting' }];
  const changed = taskListTurn(later, { tasksFile, before: first.keys });
  assert.equal(changed.same, false);
  assert.match(changed.text, /task list changed since you were last told it/);
  assert.match(changed.text, /Changed: - \(already started or finished, so it can NOT be changed or removed\) Task 1: "Dark mode" \(Claude is building it\)/);
  assert.match(changed.text, /New: - \(still waiting, so you may change it[^)]*\) Task 4: "Faster chat"\n {2}Cut the latency\./);
  assert.match(changed.text, /Task 3 is no longer on the list/);
  assert.doesNotMatch(changed.text, /Help page/, 'an unchanged task is not repeated');
  // When the changes would be longer than the list itself, the list is sent whole.
  const all = taskListTurn(TASKS.map((t) => ({ ...t, title: `${t.title}!` })), { tasksFile, before: first.keys });
  assert.equal(all.text, taskListNote(TASKS.map((t) => ({ ...t, title: `${t.title}!` })), { tasksFile }));
});

test('no open issues or PRs is one line, and an open list told before is not repeated', () => {
  assert.equal(issuesNote({ github: 'acme/shop' }), "(This project's GitHub issues (acme/shop): none open.)\n");
  const open = [{ number: 7, title: 'Broken cart' }];
  assert.match(issuesNote({ github: 'acme/shop', open }), /#7: Broken cart/);
  assert.equal(issuesNote({ github: 'acme/shop', open, same: true }), "(This project's open GitHub issues (acme/shop): unchanged since an earlier message in this conversation.)\n");
  // A mentioned issue is always given in full; only the list is left out.
  const mentioned = issuesNote({ github: 'acme/shop', open, same: true, details: [{ number: 7, issue: { number: 7, title: 'Broken cart', body: 'It breaks.', state: 'OPEN' } }] });
  assert.match(mentioned, /It breaks\./);
  assert.match(mentioned, /Open issues: unchanged since an earlier message/);
  assert.doesNotMatch(mentioned, /- #7: Broken cart/);
  assert.match(prsNote({ github: 'acme/shop', open: [{ number: 9, title: 'Faster' }], same: true }), /open GitHub PRs \(acme\/shop\): unchanged/);
});

/**
 * A stand-in for the claude CLI that records each run's arguments and input as JSON lines and replies with a result
 * that has token use. It resumes the session it is given (or "s1").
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
const session = resume ?? 's1';
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\\n');
out({ type: 'system', subtype: 'init', session_id: session, model: 'claude-opus-5-5' });
out({ type: 'assistant', session_id: session, message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Sure.' }], usage: { input_tokens: 3, cache_read_input_tokens: 150000, cache_creation_input_tokens: 2000, output_tokens: 10 } } });
out({ ...${JSON.stringify(RESULT)}, session_id: session, usage: { input_tokens: 3, cache_read_input_tokens: 150000, cache_creation_input_tokens: 2000, output_tokens: 10 }, result: 'Sure.' });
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

test('in a real chat: the same system prompt on every turn, the task list once, stats and context kept', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-chat-latency-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir);
  await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello');
  await git(['add', '.'], { cwd: repoDir });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first'], { cwd: repoDir });
  let tasks = TASKS.slice();
  let working = false;
  let others = [];
  const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
    bin: fakeClaude(dir),
    listTasks: () => tasks,
    editTask: async () => {},
    workStatus: () => (working ? 'running' : null),
    otherProjects: () => others.map((name) => ({ id: name, name })),
  });

  await chats.send('First?', 'main', { defaultBranch: 'main' });
  let view = await settle(chats, 'main');
  const reply = view.messages.at(-1);
  assert.equal(reply.role, 'claude');
  assert.equal(reply.stats.contextTokens, 152003, 'from the last assistant event, since this result has no iterations');
  assert.equal(reply.stats.cacheReadTokens, 150000);
  assert.equal(reply.stats.model, 'claude-opus-5-5');
  assert.ok(reply.stats.spawnMs >= 0 && reply.stats.firstTextMs >= reply.stats.firstEventMs && reply.stats.totalMs >= reply.stats.firstTextMs);
  assert.ok('folder' in reply.stats.prepMs && 'issues' in reply.stats.prepMs, 'the preparation by part');
  assert.deepEqual(view.context, { tokens: 152003, limit: 1_000_000, model: 'claude-opus-5-5', at: reply.stats.at });
  assert.equal(view.told, undefined, 'what Claude was told stays on the server');

  // Between the turns: a new branch, Claude starts working, another project opens.
  await git(['branch', 'feature/new'], { cwd: repoDir });
  working = true;
  others = ['bike-fit'];
  await chats.send('Second?', 'main', { defaultBranch: 'main' });
  await settle(chats, 'main');
  // Nothing changes before the third.
  await chats.send('Third?', 'main', { defaultBranch: 'main' });
  await settle(chats, 'main');
  // The task list changes before the fourth.
  tasks = [...TASKS, { id: '5', title: 'New idea', prompt: 'Try it.', status: 'waiting' }];
  await chats.send('Fourth?', 'main', { defaultBranch: 'main' });
  await settle(chats, 'main');

  const [first, second, third, fourth] = runs(dir);
  assert.equal(systemOf(second), systemOf(first), 'the system prompt stayed the same');
  assert.equal(systemOf(third), systemOf(first));
  assert.equal(systemOf(fourth), systemOf(first));
  assert.ok(second.args.includes('--resume'));

  assert.match(first.input, /This project's task list right now/);
  assert.doesNotMatch(second.input, /task list right now/);
  assert.match(second.input, /Unchanged since an earlier message[^)]*the task list/);
  assert.match(second.input, /`feature\/new`/, 'the new branch, in full');
  assert.match(second.input, /Claude is working on this branch right now/);
  assert.match(second.input, /"bike-fit"/);
  assert.match(third.input, /Unchanged since an earlier message[^)]*the task list[^)]*whether Claude is working[^)]*the project's other branches/);
  assert.doesNotMatch(third.input, /`feature\/new`/);
  assert.match(fourth.input, /task list changed since you were last told it[\s\S]*New: [^\n]*Task 5: "New idea"/);
  assert.doesNotMatch(fourth.input, /Dark mode/, 'unchanged tasks are not repeated');

  // When the conversation can't be continued, it is told afresh: everything in full again.
  const chat = chats.chats.get('main');
  chat.sessionId = 'gone';
  chat.told = { ...chat.told, session: 'gone' };
  await chats.send('Fifth?', 'main', { defaultBranch: 'main' });
  view = await settle(chats, 'main');
  const fresh = runs(dir).at(-1);
  assert.ok(!fresh.args.includes('--resume'));
  assert.match(fresh.input, /This project's task list right now/);
  assert.match(fresh.input, /Dark mode/);
  assert.doesNotMatch(fresh.input, /Unchanged since an earlier message/);
  assert.equal(systemOf(fresh), systemOf(first));
});

test('the context indicator: hidden before a reply, quiet below 65% of the limit, a warning past it', async () => {
  const { contextView, detailRows, tokensShort, CONTEXT_WARN_AT } = await import('../web/src/chatStats.js');
  assert.equal(contextView(null), null, 'nothing until the first reply has finished');
  const quiet = contextView({ tokens: 84_321, limit: 200_000 });
  assert.equal(quiet.text, 'Context 84k / 200k');
  assert.equal(quiet.warn, false);
  assert.match(quiet.title, /re-reads with every reply/);
  assert.match(quiet.title, /slower and uses more of your usage limit; starting a new chat resets it/);
  assert.equal(CONTEXT_WARN_AT, 0.65);
  assert.equal(contextView({ tokens: 130_000, limit: 200_000 }).warn, true);
  assert.equal(contextView({ tokens: 40_316, limit: 1_000_000 }).text, 'Context 40k / 1M');
  assert.equal(tokensShort(1_500_000), '1.5M');
  // The Details rows: timings and tokens, each explained in its hover text.
  const rows = detailRows(replyStats(RESULT, { times: { at: 0, spawnedAt: 120, firstEventAt: 430, firstTextAt: 6400, endedAt: 8500 }, prepMs: { folder: 86 } }));
  const by = Object.fromEntries(rows.map((r) => [r.label, r]));
  assert.equal(by['Claude started'].value, 'after 0.12 s');
  assert.match(by['Claude started'].title, /folder 86 ms/);
  assert.equal(by['First words'].value, 'after 6.4 s');
  assert.equal(by['Tokens read'].value, '145,984 from cache · 5,880 new · 10 uncached');
  assert.equal(by.Context.value, '40,316 of 1,000,000');
  assert.ok(rows.every((r) => r.title));
  assert.deepEqual(detailRows(null), []);
});
