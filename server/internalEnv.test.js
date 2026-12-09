import test from 'node:test';
import assert from 'node:assert/strict';
import { withoutInternalEnv } from './internalEnv.js';
import { spawnClaude, setAccountLookup } from './claude.js';

test('Branch Space\'s internal settings are removed, the rest stays', () => {
  const out = withoutInternalEnv({
    PATH: '/bin', PORT: '3001', BRANCH_SPACE_HOME: '/h', BRANCH_SPACE_USE_API_KEY: '1',
    BRANCH_SPACE_ALSO_OPEN: '["/a"]', BRANCH_SPACE_REOPEN_FILE: '/r', BRANCH_SPACE_SUPERVISED: '1',
  });
  assert.deepEqual(out, { PATH: '/bin', BRANCH_SPACE_HOME: '/h', BRANCH_SPACE_USE_API_KEY: '1' });
});

test('a Claude run does not inherit them', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { BRANCH_SPACE_REOPEN_FILE: '/r', BRANCH_SPACE_ALSO_OPEN: '[]', PORT: '3001' });
  setAccountLookup(() => null);
  try {
    const child = spawnClaude(['-e', 'console.log(JSON.stringify(Object.keys(process.env)))'], { cwd: process.cwd(), input: '', bin: process.execPath });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await new Promise((r) => child.on('close', r));
    const keys = JSON.parse(out);
    assert.ok(keys.includes('PATH'));
    for (const k of ['BRANCH_SPACE_REOPEN_FILE', 'BRANCH_SPACE_ALSO_OPEN', 'PORT']) assert.ok(!keys.includes(k), k);
  } finally {
    process.env = saved;
  }
});
