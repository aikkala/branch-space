// Run with: npm test
// Which Claude runs start without MCP servers and claude.ai connectors: the chat and the read-only helpers do,
// building does not (a task may rely on a connector).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnClaude, mcpOptions, setAccountLookup, setModelChoices, plainToolActivity, claudeStartError, plainClaudeError, SIGNED_OUT_TEXT } from './claude.js';
import { projectAccount } from './accounts.js';
import { readModelChoices } from './models.js';

/** Start one run of kind `use` with a stand-in claude that prints its options and the connector setting. */
async function startOptions(use, bin, dir) {
  const child = spawnClaude(['-p'], { cwd: dir, input: 'hi', bin, use });
  let out = '';
  child.stdout.on('data', (c) => (out += c));
  await new Promise((resolve) => child.on('close', resolve));
  const [args, connectors] = out.split('\n');
  return { args, connectors };
}

test('chats, planning, reviews and PR texts start without MCP servers or claude.ai connectors; building keeps them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-claude-mcp-'));
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, '#!/bin/sh\ncat >/dev/null\necho "args: $*"\necho "connectors: ${ENABLE_CLAUDEAI_MCP_SERVERS:-on}"\n', { mode: 0o755 });
  setAccountLookup(() => null);
  setModelChoices(() => ({}));
  const saved = process.env.ENABLE_CLAUDEAI_MCP_SERVERS;
  delete process.env.ENABLE_CLAUDEAI_MCP_SERVERS;
  try {
    for (const use of ['chat', 'plan', 'review', 'write']) {
      const { args, connectors } = await startOptions(use, bin, dir);
      assert.match(args, /--strict-mcp-config/, `${use}: no configured MCP servers`);
      assert.doesNotMatch(args, /--mcp-config/, `${use}: and none given instead`);
      assert.equal(connectors, 'connectors: false', `${use}: no claude.ai connectors`);
    }
    const build = await startOptions('build', bin, dir);
    assert.doesNotMatch(build.args, /mcp/);
    assert.equal(build.connectors, 'connectors: on');
    // A connector setting of the person's own is left alone for building.
    process.env.ENABLE_CLAUDEAI_MCP_SERVERS = 'true';
    assert.equal((await startOptions('build', bin, dir)).connectors, 'connectors: true');
    assert.equal((await startOptions('chat', bin, dir)).connectors, 'connectors: false');
  } finally {
    if (saved === undefined) delete process.env.ENABLE_CLAUDEAI_MCP_SERVERS;
    else process.env.ENABLE_CLAUDEAI_MCP_SERVERS = saved;
    setAccountLookup((project) => projectAccount(project));
    setModelChoices(() => readModelChoices());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mcpOptions names the options only for the kinds of work that go without connectors', () => {
  assert.deepEqual(mcpOptions('chat'), { args: ['--strict-mcp-config'], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  assert.deepEqual(mcpOptions('build'), { args: [], env: {} });
  assert.deepEqual(mcpOptions(null), { args: [], env: {} });
});

const say = (name, input) => plainToolActivity({ type: 'tool_use', name, input });

test('plainToolActivity says one plain sentence per kind of tool', () => {
  assert.equal(say('Read', { file_path: '/home/me/project/web/src/Settings.jsx' }), 'Reading Settings.jsx');
  assert.equal(say('Read', {}), 'Reading a file');
  assert.equal(say('Glob', { pattern: 'server/**/*.test.js' }), 'Finding files named *.test.js');
  assert.equal(say('Glob', { pattern: '**/' }), 'Finding files');
  assert.equal(say('Bash', { command: 'rm -rf node_modules' }), 'Running a command');
  assert.equal(say('WebSearch', { query: 'node test runner  options' }), 'Searching the web for node test runner options');
  assert.equal(say('WebFetch', { url: 'https://example.com' }), 'Opening a web page');
});

test('plainToolActivity never shows a tool\'s internal name', () => {
  assert.equal(say('Edit', { file_path: '/p/web/a.css' }), 'Changing a.css');
  assert.equal(say('Write', { file_path: 'b.js' }), 'Writing b.js');
  assert.equal(say('Edit', {}), 'Changing a file');
  assert.equal(say('TodoWrite', { todos: [] }), 'Updating its to-do list');
  for (const name of ['mcp__slack__post', 'Task', undefined]) {
    assert.equal(say(name, { file_path: 'a.js' }), 'Working…');
  }
  assert.equal(plainToolActivity({}), 'Working…');
  assert.equal(plainToolActivity(null), 'Working…');
});

test('plainToolActivity makes search patterns readable', () => {
  assert.equal(say('Grep', { pattern: 'Check for updates|Update now' }), 'Searching the code for “Check for updates” or “Update now”');
  assert.equal(say('Grep', { pattern: 'describeTool' }), 'Searching the code for “describeTool”');
  assert.equal(say('Grep', { pattern: 'foo\\s+bar.*baz' }), 'Searching the code for “foo bar baz”');
  assert.equal(say('Grep', { pattern: '(?i)Looking\\ at\\.' }), 'Searching the code for “Looking at.”');
  assert.equal(say('Grep', { pattern: 'function\\s+\\w+\\(' }), 'Searching the code for “function”');
});

test('plainToolActivity keeps search texts short and falls back when a pattern is unreadable', () => {
  const long = say('Grep', { pattern: 'x'.repeat(200) });
  assert.match(long, /^Searching the code for “x+…”$/);
  assert.ok(long.length < 90);
  assert.ok(say('Grep', { pattern: 'alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda' }).endsWith(' …'));
  for (const pattern of ['^\\s*$', '.*', '[a-z]+\\d{3}', '\\W+', '', undefined]) {
    assert.equal(say('Grep', { pattern }), 'Searching the code', String(pattern));
  }
  assert.equal(say('WebSearch', { query: 'q'.repeat(100) }).length, 'Searching the web for '.length + 60);
});

test('claudeStartError says a missing claude command is not installed, and keeps other reasons', () => {
  const missing = claudeStartError(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
  assert.match(missing, /^Could not start Claude: Claude Code is not installed, or is not on the PATH/);
  assert.match(missing, /CLAUDE_BIN/);
  assert.doesNotMatch(missing, /ENOENT/);
  assert.equal(claudeStartError(Object.assign(new Error('spawn claude EACCES'), { code: 'EACCES' })), 'Could not start Claude: spawn claude EACCES');
});

test('plainClaudeError turns Claude Code\'s "Please run /login" into where to sign in here, and keeps other errors', () => {
  assert.equal(plainClaudeError('Not logged in · Please run /login'), SIGNED_OUT_TEXT);
  assert.match(SIGNED_OUT_TEXT, /Claude accounts/);
  assert.doesNotMatch(SIGNED_OUT_TEXT, /\/login/);
  assert.equal(plainClaudeError('Claude AI usage limit reached'), 'Claude AI usage limit reached');
  assert.equal(plainClaudeError('The user is not logged in to GitHub, so gh failed'), 'The user is not logged in to GitHub, so gh failed');
  assert.equal(plainClaudeError(null), null);
});

test('identityEnv: the fallback author only when git has no identity', async () => {
  const { identityEnv, FALLBACK_IDENTITY } = await import('./claude.js');
  const { mkdtempSync } = await import('node:fs');
  const os = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ident-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.useConfigOnly', 'true'], { cwd: dir });
  const bare = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  assert.deepEqual(identityEnv(dir, bare).GIT_COMMITTER_EMAIL, FALLBACK_IDENTITY.email);
  assert.deepEqual(identityEnv(dir, { ...bare, GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b.c', GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b.c' }), {});
});
