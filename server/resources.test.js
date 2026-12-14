// Run with: npm test
// The computer's resources (memory, CPU, graphics card): reading them, the Console's strip, and the line Claude in the
// chat is told with every message (also while Claude is still building the branch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { git } from './git.js';
import { Repo } from './repo.js';
import { Chats } from './chat.js';
import { Jobs } from './jobs.js';
import { runHowTo } from './chatRuns.js';
import { Resources, cpuBusy, memoryLow, parseMeminfo, parseNvidiaSmi, resourcesLine } from './resources.js';
import { LOW_MEMORY_WARNING, lowMemory, resourceParts, resourceTitle } from '../web/src/resources.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const MEMINFO = `MemTotal:       16384000 kB
MemFree:          512000 kB
MemAvailable:    3460300 kB
Buffers:          100000 kB
Cached:          2000000 kB
SwapTotal:       2097148 kB
`;

test('reads total and available memory from /proc/meminfo, using MemAvailable rather than just "free"', () => {
  assert.deepEqual(parseMeminfo(MEMINFO), { total: 16384000 * 1024, available: 3460300 * 1024 });
  // An old kernel without MemAvailable: free plus buffers and cache.
  assert.deepEqual(parseMeminfo('MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 200 kB\n'), { total: 1000 * 1024, available: 350 * 1024 });
  assert.equal(parseMeminfo(''), null);
  assert.equal(parseMeminfo('nonsense'), null);
  assert.equal(parseMeminfo(undefined), null);
});

test("reads each graphics card from nvidia-smi's output, skipping lines it can't read", () => {
  const out = 'NVIDIA GeForce RTX 5060 Ti, 3174, 8151, 37\nTesla T4, 0, 15360, [N/A]\n\ngarbage line\nBroken, x, 10, 3\n';
  assert.deepEqual(parseNvidiaSmi(out), [
    { name: 'NVIDIA GeForce RTX 5060 Ti', used: 3174 * MB, total: 8151 * MB, busy: 37 },
    { name: 'Tesla T4', used: 0, total: 15360 * MB, busy: null },
  ]);
  assert.deepEqual(parseNvidiaSmi(''), []);
  assert.deepEqual(parseNvidiaSmi(undefined), []);
});

test('CPU use comes from the difference between two readings of the cores', () => {
  const t = (user, idle) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });
  assert.equal(cpuBusy([t(100, 100), t(100, 100)], [t(160, 140), t(130, 170)]), 45); // 90 busy of 200
  assert.equal(cpuBusy(null, [t(1, 1)]), null, 'nothing to compare with yet');
  assert.equal(cpuBusy([t(1, 1)], [t(1, 1)]), null, 'no time went by');
  assert.equal(cpuBusy([t(1, 1)], [t(1, 1), t(1, 1)]), null, 'a different number of cores');
});

test('memory counts as low below about 10% or 1 GB free', () => {
  assert.equal(memoryLow({ total: 16 * GB, available: 3 * GB }), false);
  assert.equal(memoryLow({ total: 16 * GB, available: 1.5 * GB }), true, 'below 10%');
  assert.equal(memoryLow({ total: 4 * GB, available: 0.9 * GB }), true, 'below 1 GB');
  assert.equal(memoryLow(null), false);
  // The page decides the same way.
  assert.equal(lowMemory({ memory: { total: 16 * GB, available: 1.5 * GB } }), true);
  assert.equal(lowMemory({ memory: { total: 16 * GB, available: 3 * GB } }), false);
});

const sample = {
  memory: { total: 16 * GB, available: 3.3 * GB },
  cpu: { busy: 40, cores: 8 },
  gpus: [{ name: 'NVIDIA GeForce RTX 5060 Ti', used: 5.9 * GB, total: 8 * GB, busy: 12 }],
};

test('the line Claude in the chat is told says how much is free, in plain words', () => {
  assert.equal(resourcesLine(sample), '(This computer right now: memory 3.3 of 16 GB free, CPU 40% busy on 8 cores, graphics card 2.1 of 8 GB free, 12% busy.)\n');
  // No graphics card: no part about one, and no error.
  assert.equal(resourcesLine({ ...sample, gpus: [] }), '(This computer right now: memory 3.3 of 16 GB free, CPU 40% busy on 8 cores.)\n');
  // Several cards are named.
  const two = resourcesLine({ ...sample, gpus: [sample.gpus[0], { name: 'Tesla T4', used: 0, total: 16 * GB, busy: null }] });
  assert.match(two, /graphics card 1 \(NVIDIA GeForce RTX 5060 Ti\) 2\.1 of 8 GB free, 12% busy, graphics card 2 \(Tesla T4\) 16 of 16 GB free\./);
  // Low memory is said out loud.
  assert.match(resourcesLine({ ...sample, memory: { total: 16 * GB, available: 0.8 * GB } }), /memory 0\.8 of 16 GB free.*Memory is low right now\.\)/);
  // CPU not measured yet: just the cores.
  assert.match(resourcesLine({ ...sample, cpu: { busy: null, cores: 8 } }), /16 GB free, 8 CPU cores,/);
  assert.equal(resourcesLine(null), '', 'nothing known: nothing said');
});

test("Claude's instructions tell it to look at the line before a heavy command", () => {
  assert.match(runHowTo(), /This computer right now.*before proposing anything heavy.*suggest a job, which waits its turn in the\s+queue, or waiting/s);
});

test("the Console's strip: memory used, CPU and the graphics card, and a warning when memory is low", () => {
  assert.deepEqual(resourceParts({ memory: { total: 16 * GB, available: 3.3 * GB }, cpu: { busy: 64, cores: 8 }, gpus: [{ name: 'X', used: 3.1 * GB, total: 8 * GB, busy: 5 }] }),
    ['Memory 12.7 of 16 GB used', 'CPU 64%', 'GPU 3.1 of 8 GB']);
  assert.deepEqual(resourceParts({ memory: { total: 16 * GB, available: 3.3 * GB }, cpu: { busy: null, cores: 8 }, gpus: [] }), ['Memory 12.7 of 16 GB used']);
  assert.deepEqual(resourceParts(null), []);
  assert.match(resourceTitle(sample), /3\.3 GB of 16 GB free\nCPU: 40% busy on 8 cores\nNVIDIA GeForce RTX 5060 Ti: 5\.9 of 8 GB used, 12% busy/);
  assert.match(LOW_MEMORY_WARNING, /running low on memory/);
});

/** A reader with stand-ins for the computer. */
function reader({ meminfo = MEMINFO, smi = async () => 'Card, 1024, 8192, 50\n', platform = 'linux', clock } = {}) {
  let tick = 0;
  const calls = { smi: 0 };
  const t = { now: 0 };
  const r = new Resources({
    platform,
    readFile: async () => meminfo,
    totalmem: () => 8 * GB,
    freemem: () => 2 * GB,
    cpus: () => {
      tick += 1;
      return [{ times: { user: tick * 50, nice: 0, sys: 0, idle: tick * 50, irq: 0 } }, { times: { user: tick * 50, nice: 0, sys: 0, idle: tick * 50, irq: 0 } }];
    },
    nvidiaSmi: async (timeout) => {
      calls.smi += 1;
      calls.timeout = timeout;
      return smi();
    },
    now: clock ?? (() => t.now),
  });
  return { r, calls, t };
}

test('the reader gives memory, CPU and the graphics card, and runs nvidia-smi only every few seconds, with a time-out', async () => {
  const { r, calls, t } = reader();
  const updates = [];
  r.on('update', (u) => updates.push(u));
  const first = await r.read();
  assert.deepEqual(first.memory, { total: 16384000 * 1024, available: 3460300 * 1024 });
  assert.deepEqual(first.cpu, { busy: null, cores: 2 }, 'CPU needs two readings');
  assert.deepEqual(first.gpus, [{ name: 'Card', used: 1024 * MB, total: 8192 * MB, busy: 50 }]);
  assert.equal(first.low, false);
  assert.ok(calls.timeout > 0 && calls.timeout <= 5000, 'nvidia-smi is timed out');
  t.now = 1000;
  const second = await r.read();
  assert.equal(second.cpu.busy, 50);
  assert.equal(calls.smi, 1, 'not run again within a few seconds');
  t.now = 6000;
  await r.read();
  assert.equal(calls.smi, 2);
  assert.equal(updates.length, 3);
});

test('without nvidia-smi, or when it fails, there is no graphics card part and no error', async () => {
  const missing = Object.assign(new Error('spawn nvidia-smi ENOENT'), { code: 'ENOENT' });
  const { r, calls, t } = reader({ smi: async () => { throw missing; } });
  assert.deepEqual((await r.read()).gpus, []);
  t.now = 60_000;
  assert.deepEqual((await r.read()).gpus, []);
  assert.equal(calls.smi, 1, 'a missing nvidia-smi is not looked for again for a while');
  assert.doesNotMatch(resourcesLine(r.latest), /graphics/);

  const timedOut = Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
  const b = reader({ smi: async () => { throw timedOut; } });
  assert.deepEqual((await b.r.read()).gpus, []);
  b.t.now = 6000;
  await b.r.read();
  assert.equal(b.calls.smi, 2, 'one that failed is tried again a few seconds later');
});

test('away from Linux (or without /proc/meminfo), memory comes from Node', async () => {
  const mac = reader({ platform: 'darwin' });
  assert.deepEqual((await mac.r.read()).memory, { total: 8 * GB, available: 2 * GB });
  const broken = reader({ meminfo: '' });
  assert.deepEqual((await broken.r.read()).memory, { total: 8 * GB, available: 2 * GB });
});

test('the reader reads only while someone is looking', async () => {
  let looking = false;
  const r = new Resources({ active: () => looking, readMs: 10, nvidiaSmi: async () => '', readFile: async () => MEMINFO });
  let n = 0;
  r.on('update', () => (n += 1));
  r.start();
  try {
    await new Promise((res) => setTimeout(res, 60));
    assert.equal(n, 0);
    looking = true;
    await new Promise((res) => setTimeout(res, 60));
    assert.ok(n > 0);
  } finally {
    r.stop();
  }
});

// ---- the line reaches Claude with every message -------------------------------------------------------------------

const commit = (cwd, msg) => git(['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', msg], { cwd });

function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(fake, `#!/bin/sh
input=$(cat)
{ echo "=== run"; echo "stdin: $input"; } >> "${dir}/runs.log"
echo '{"type":"system","subtype":"init","session_id":"s1"}'
echo '{"type":"result","result":"ok","session_id":"s1"}'
`, { mode: 0o755 });
  return fake;
}

async function settle(chats, branch) {
  let b, view;
  do [b, view] = await once(chats, 'chat');
  while (b !== branch || view.status === 'thinking');
  return view;
}

const LINE = /\(This computer right now: memory 3\.3 of 16 GB free, CPU 40% busy on 8 cores, graphics card 2\.1 of 8 GB free, 12% busy\.\)/;

test('every message to Claude in the chat carries the line, and a failing reader changes nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-resources-'));
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'x');
    await git(['add', '.'], { cwd: repoDir });
    await commit(repoDir, 'first');
    let mode = 'ok';
    const chats = new Chats(new Repo(repoDir), path.join(dir, 'data'), {
      bin: fakeClaude(dir),
      resources: async () => {
        if (mode === 'throw') throw new Error('boom');
        return mode === 'none' ? null : sample;
      },
    });
    await chats.send('Can I train now?', 'main');
    await settle(chats, 'main');
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), LINE);

    for (const m of ['throw', 'none']) {
      mode = m;
      fs.writeFileSync(path.join(dir, 'runs.log'), '');
      await chats.send(`And now (${m})?`, 'main');
      const view = await settle(chats, 'main');
      assert.equal(view.messages.at(-1).text, 'ok');
      assert.doesNotMatch(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), /This computer right now/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a side message while Claude still builds the branch carries the line too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-resources-side-'));
  try {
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
    const worktree = jobs.worktreeFor('feature/x');
    await git(['worktree', 'add', '-q', '-b', 'feature/x', worktree, 'main'], { cwd: repoDir });
    const log = path.join(dataDir, 'logs', 'feature_x.jsonl');
    fs.writeFileSync(log, JSON.stringify({ type: 'system', subtype: 'init', session_id: 'build-1' }) + '\n');
    jobs.jobs.set('feature/x', { branch: 'feature/x', base: 'main', baseSha: startSha, startSha, kind: 'task', status: 'running', prompt: 'Do it', worktree, log, sessionId: 'build-1' });
    const chats = new Chats(repo, dataDir, { bin: fakeClaude(dir), buildSession: (b) => jobs.buildSession(b), building: (b) => jobs.liveWork(b), resources: async () => sample });
    await chats.send('Is the computer busy?', 'feature/x', { defaultBranch: 'main' });
    const view = await settle(chats, 'feature/x');
    assert.equal(view.messages.at(-1).duringBuild, true, 'it went to the side chat');
    assert.match(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8'), LINE);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
