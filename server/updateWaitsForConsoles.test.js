// Restarting for an update waits for the jobs running in the shared Console too, not only for Claude's work, and the
// page says what it waits for. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './git.js';
import { openProject } from './project.js';
import { Updater, restartWaitsFor } from './update.js';
import { consolesInUse, waitSentence, waitShort, waitTitle } from '../web/src/updateWait.js';

const posix = process.platform !== 'win32';
const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

test('a waiting restart also waits for the Console\'s jobs, and tells the page when what it waits for changes', () => {
  let waiting = { claude: 0, commands: 1 };
  const busy = () => waiting.claude + waiting.commands > 0;
  let restarts = 0;
  const statuses = [];
  const u = new Updater({ isBusy: busy, waitingFor: () => waiting, restart: () => restarts++ });
  u.on('status', (s) => statuses.push(s));

  u.request();
  assert.equal(restarts, 0, 'a job running in the Console keeps the app from restarting');
  assert.equal(statuses.length, 1, 'asking tells the page once');
  assert.equal(u.check(), false);
  assert.equal(statuses.length, 1, 'nothing changed: the page isn\'t told again');

  waiting = { claude: 1, commands: 1 };
  assert.equal(u.check(), false);
  assert.equal(statuses.length, 2);

  waiting = { claude: 0, commands: 0 };
  assert.equal(u.check(), true);
  assert.equal(restarts, 1);
  assert.equal(statuses.at(-1).restarting, true);
});

test('what a restart waits for adds up the open projects, keeping the Console\'s jobs apart from Claude\'s work', () => {
  const project = (busy, commands) => ({ busyCount: () => busy, consolesInUse: () => ({ commands }) });
  // (A project's busyCount counts the Console's running jobs too.)
  assert.deepEqual(restartWaitsFor([project(3, 1), project(2, 2)]), { claude: 2, commands: 3 });
  assert.deepEqual(restartWaitsFor([]), { claude: 0, commands: 0 });
  assert.deepEqual(restartWaitsFor([{ busyCount: () => 1 }]), { claude: 1, commands: 0 });
});

test('in a project, a job the person runs in the Console counts as in use while it runs', { skip: !posix && 'needs a POSIX shell', timeout: 30000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-update-console-')));
  let project;
  try {
    const repoDir = path.join(dir, 'repo');
    fs.mkdirSync(repoDir);
    await git(['init', '-q', '-b', 'main'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n');
    await git(['add', '.'], { cwd: repoDir });
    await git([...ID, 'commit', '-q', '-m', 'first'], { cwd: repoDir });
    let changes = 0;
    project = await openProject(repoDir, { dataDir: path.join(dir, 'data'), log: { log() {}, error() {} }, syncSeconds: 0, prCheckSeconds: 0, onBusyChange: () => changes++ });
    assert.deepEqual(project.consolesInUse(), { commands: 0 });
    const { job } = await project.chats.consoleRun({ command: 'sleep 30', branch: 'main', defaultBranch: 'main' });
    assert.deepEqual(project.consolesInUse(), { commands: 1 });
    assert.deepEqual(restartWaitsFor([project]), { claude: 0, commands: 1 });
    assert.ok(changes > 0, 'the app hears that something started');
    project.chats.jobs.force(job.id);
    const end = Date.now() + 10000;
    while (project.consolesInUse().commands && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(project.consolesInUse(), { commands: 0 });
  } finally {
    project?.chats.jobs.endAll();
    project?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the page says in plain words what the restart waits for', () => {
  assert.equal(consolesInUse({}), '');
  assert.equal(consolesInUse({ commands: 1 }), 'a job running');
  assert.equal(consolesInUse({ commands: 3 }), '3 jobs running');

  // Only Claude: as before.
  assert.equal(waitShort({ busy: 2, consoles: { commands: 0 } }), 'when Claude is done (2 running)');
  assert.equal(waitShort(null, 1), 'when Claude is done (1 running)');
  assert.equal(waitSentence({ busy: 1 }), 'as soon as Claude has finished (1 job still running)');
  // Only the Console.
  assert.equal(waitShort({ busy: 0, consoles: { commands: 1 } }), 'when the Console is free (a job running)');
  assert.equal(waitSentence({ busy: 0, consoles: { commands: 1 } }), 'as soon as the Console\'s jobs have ended (a job running, which a restart would stop)');
  // Both.
  assert.equal(waitShort({ busy: 2, consoles: { commands: 1 } }), 'when Claude is done (2 running) and the Console is free (a job running)');
  assert.match(waitSentence({ busy: 2, consoles: { commands: 1 } }), /^as soon as Claude has finished \(2 jobs still running\) and the Console's jobs have ended/);

  assert.equal(waitTitle({ busy: 1 }), 'The app restarts once Claude has finished. Click to cancel.');
  assert.match(waitTitle({ busy: 0, consoles: { commands: 1 } }), /nothing runs in the Console any more \(a job running\)/);
  // (Nothing is said about full terminals any more: there are none.)
  assert.doesNotMatch(waitTitle({ busy: 0, consoles: { commands: 1 } }), /terminal/);
});
