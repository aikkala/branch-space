// Commands Branch Space runs in their own process group (Console jobs, handed-over RUN-AFTER commands) are ended when
// the app is stopped by a signal, which doesn't reach them by itself (processTree.js: trackGroup, endTrackedGroups;
// howItEnded.js: stopBySignal; the handler in server/index.js). Run with npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseLog } from './appLog.js';
import { endTrackedGroups, trackGroup, trackedGroups } from './processTree.js';
import { endedCommandsText, receivedText, stopBySignal } from './howItEnded.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const posix = process.platform !== 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const groupAlive = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a group is noted while it runs and forgotten once it ended', { skip: !posix }, () => {
  const forget = trackGroup(424242);
  assert.ok(trackedGroups().includes(424242));
  forget();
  assert.ok(!trackedGroups().includes(424242));
  trackGroup(undefined)();
  trackGroup(1)();
  assert.ok(!trackedGroups().includes(1), 'never pid 1 (or none)');
});

test('ending the noted groups: SIGTERM to each group and what it started, then a reaper for SIGKILL', { skip: !posix }, () => {
  const sent = [];
  let reaped = null;
  trackGroup(5001);
  trackGroup(6001);
  const n = endTrackedGroups({
    forceAfterMs: 1234,
    // 5001 started 5002, which started 5003 (say in a group of its own); 7001 is someone else's.
    table: () => [{ pid: 5002, ppid: 5001 }, { pid: 5003, ppid: 5002 }, { pid: 7001, ppid: 1 }, { pid: process.pid, ppid: 6001 }],
    kill: (pid, sig) => sent.push([pid, sig]),
    reaper: (targets, ms) => (reaped = { targets, ms }),
  });
  assert.equal(n, 2);
  assert.deepEqual(sent, [[-5001, 'SIGTERM'], [-6001, 'SIGTERM'], [5002, 'SIGTERM'], [5003, 'SIGTERM']]);
  assert.deepEqual(reaped, { targets: [-5001, -6001, 5002, 5003], ms: 1234 });
  assert.deepEqual(trackedGroups(), [], 'all forgotten');
  assert.equal(endTrackedGroups({ reaper: () => assert.fail('nothing to reap') }), 0, 'nothing running: nothing done');
});

test('a signal is noted, the commands are ended and said so, then the app ends by that signal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-stop-signal-'));
  const file = path.join(dir, 'app.log');
  const before = process.env.BRANCH_SPACE_LOG_FILE;
  process.env.BRANCH_SPACE_LOG_FILE = file;
  try {
    const killed = [];
    const proc = { platform: 'linux', pid: 99, removeAllListeners: () => {}, kill: (pid, sig) => killed.push([pid, sig]) };
    stopBySignal('SIGINT', { proc, endCommands: () => 2 });
    assert.deepEqual(killed, [[99, 'SIGINT']]);
    assert.deepEqual(parseLog(fs.readFileSync(file, 'utf8')).map((e) => e.text), [receivedText('SIGINT').text, endedCommandsText(2)]);
    // Supervised by the `branch-space` command (which notes the signal itself), with nothing running.
    fs.rmSync(file);
    stopBySignal('SIGTERM', { proc, supervised: true, endCommands: () => 0 });
    assert.ok(!fs.existsSync(file), 'nothing to say');
    // Ending the commands failing doesn't keep the app running.
    stopBySignal('SIGHUP', { proc, supervised: true, endCommands: () => { throw new Error('ps is gone'); } });
    assert.deepEqual(killed.at(-1), [99, 'SIGHUP']);
    assert.equal(endedCommandsText(1), 'Ended 1 command Branch Space was running (Console jobs or handed-over RUN-AFTER commands).');
  } finally {
    if (before === undefined) delete process.env.BRANCH_SPACE_LOG_FILE;
    else process.env.BRANCH_SPACE_LOG_FILE = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A stand-in server: starts a Console job (startCommand) and a handed-over command (runCommand) as the app does, one
// of them ignoring SIGTERM, prints their process groups and handles signals as server/index.js does.
const STAND_IN = (dir) => `
import { startCommand } from ${JSON.stringify(pathToFileURL(path.join(here, 'chatRuns.js')).href)};
import { runCommand } from ${JSON.stringify(pathToFileURL(path.join(here, 'handOver.js')).href)};
import { stopBySignal } from ${JSON.stringify(pathToFileURL(path.join(here, 'howItEnded.js')).href)};
const consoleJob = startCommand('exec sleep 301', ${JSON.stringify(dir)}, {});
const stubborn = startCommand("trap '' TERM; sleep 302; true", ${JSON.stringify(dir)}, {});
const { child } = runCommand('exec sleep 303', { cwd: ${JSON.stringify(dir)}, env: process.env, shell: '/bin/sh', log: ${JSON.stringify(path.join(dir, 'run-after.log'))} });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => stopBySignal(sig));
console.log(JSON.stringify([consoleJob.pid, stubborn.pid, child.pid]));
setInterval(() => {}, 1000);
`;

for (const sig of ['SIGINT', 'SIGHUP']) {
  test(`${sig} to the app ends its Console jobs and RUN-AFTER commands too, even one that ignores SIGTERM`, { skip: !posix }, async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-end-commands-')));
    const script = path.join(dir, 'stand-in.mjs');
    fs.writeFileSync(script, STAND_IN(dir));
    const env = { ...process.env, BRANCH_SPACE_LOG_FILE: path.join(dir, 'app.log') };
    const app = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let groups = [];
    try {
      groups = await new Promise((resolve, reject) => {
        let out = '';
        app.stdout.on('data', (d) => {
          out += d;
          if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0]));
        });
        app.on('exit', () => reject(new Error('the stand-in ended early')));
      });
      assert.equal(groups.length, 3);
      await sleep(300); // (the stubborn one's trap is set)
      for (const g of groups) assert.ok(groupAlive(g), `group ${g} runs`);
      const ended = new Promise((r) => app.on('exit', (code, signal) => r({ code, signal })));
      // As Ctrl-C or a closed terminal does: the app's own process gets it, the commands' groups don't.
      app.kill(sig);
      assert.deepEqual(await ended, { code: null, signal: sig }, 'the app still ends by the signal');
      const until = Date.now() + 6000;
      while (Date.now() < until && groups.some(groupAlive)) await sleep(100);
      assert.deepEqual(groups.filter(groupAlive), [], 'no command outlives the app');
      const log = parseLog(fs.readFileSync(path.join(dir, 'app.log'), 'utf8')).map((e) => e.text);
      assert.deepEqual(log, [receivedText(sig).text, endedCommandsText(3)]);
    } finally {
      for (const g of groups) {
        try {
          process.kill(-g, 'SIGKILL');
        } catch {
          /* gone */
        }
      }
      app.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
