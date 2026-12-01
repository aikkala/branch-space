// Run with: npm test
// Which Claude runs start without MCP servers and claude.ai connectors: the chat and the read-only helpers do,
// building does not (a task may rely on a connector).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnClaude, mcpOptions, setAccountLookup, setModelChoices } from './claude.js';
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
