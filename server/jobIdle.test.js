// Run with: npm test — a job's Claude can't set timers to wake itself, and one left waiting after its turn is ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { git } from './git.js';
import { readLog } from './appLog.js';

const ID = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];

const line = (ev) => `echo '${JSON.stringify(ev)}'`;
const init = line({ type: 'system', subtype: 'init', session_id: 's1' });
const said = (text) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const result = (text) => line({ type: 'result', subtype: 'success', result: text });

/**
 * A stand-in for the claude CLI. It notes its arguments and leaves a file. With the file `tour` in `dir`, it starts a
 * background command (as the phone tour is run), ends its turn while that still runs, waits longer than the grace
 * period, then the command ends, Claude is woken, finishes and exits by itself. With the file `orphan`, it starts a
 * watcher in the background, ends its turn, the watcher ends and nothing wakes Claude again (the stuck jobs seen with
 * `nohup … &` and an `until ! pgrep …` watcher). Otherwise it sets a ScheduleWakeup timer, ends its turn and stays open
 * (as the real one did, waiting for its timer).
 */
function fakeClaude(dir) {
  const fake = path.join(dir, 'fake-claude.sh');
  fs.writeFileSync(
    fake,
    `#!/bin/sh
cat > /dev/null
printf '%s\\n' "$@" > "${dir}/args.txt"
echo work > work.txt
${init}
${said('Working on it')}
if [ -e "${dir}/tour" ]; then
  ${line({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'tour1', task_type: 'local_bash' }] })}
  ${line({ type: 'system', subtype: 'task_started', task_id: 'tour1', is_backgrounded: true, task_type: 'local_bash' })}
  ${result('Started the phone tour; waiting for it')}
  sleep 1.5
  ${line({ type: 'system', subtype: 'task_updated', task_id: 'tour1', patch: { status: 'completed' } })}
  ${line({ type: 'system', subtype: 'task_notification', task_id: 'tour1', status: 'completed' })}
  ${line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })}
  ${init}
  ${said('The tour passed')}
  ${result('All done after the tour')}
  exit 0
fi
if [ -e "${dir}/orphan" ]; then
  ${line({ type: 'system', subtype: 'task_started', task_id: 'watch1', is_backgrounded: true, task_type: 'local_bash' })}
  ${line({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'watch1', task_type: 'local_bash' }] })}
  ${result('The tour runs detached; the watcher will wake me')}
  sleep 0.3
  ${line({ type: 'system', subtype: 'task_updated', task_id: 'watch1', patch: { status: 'completed' } })}
  ${line({ type: 'system', subtype: 'task_notification', task_id: 'watch1', status: 'completed' })}
  ${line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })}
  exec sleep 30
fi
${line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'ScheduleWakeup', input: { delaySeconds: 1500 } }] } })}
${result('All done')}
exec sleep 30
`,
    { mode: 0o755 },
  );
  return fake;
}

async function withProject(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-space-job-idle-'));
  const saved = { home: process.env.BRANCH_SPACE_HOME, bin: process.env.CLAUDE_BIN, log: process.env.BRANCH_SPACE_LOG_FILE };
  process.env.BRANCH_SPACE_HOME = path.join(dir, 'home');
  process.env.CLAUDE_BIN = fakeClaude(dir);
  process.env.BRANCH_SPACE_LOG_FILE = path.join(dir, 'app.log');
  const { openProject } = await import('./project.js');
  let project;
  let server;
  try {
    const app = path.join(dir, 'app');
    fs.mkdirSync(app);
    await git(['init', '-q', '-b', 'main'], { cwd: app });
    fs.writeFileSync(path.join(app, 'a.txt'), 'a');
    await git(['add', '.'], { cwd: app });
    await git([...ID, 'commit', '-q', '-m', 'start'], { cwd: app });
    project = await openProject(app, {
      dataDir: path.join(dir, 'data'),
      log: { log() {}, error() {} },
      syncSeconds: 0,
      prCheckSeconds: 0,
      linkCheckSeconds: 0,
    });
    project.jobs.idleAfterResultMs = 200; // (3 min in the app)
    const web = express();
    web.use(express.json());
    web.use('/api', project.router);
    server = http.createServer(web);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const call = async (url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api${url}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    };
    const until = async (check, what) => {
      for (let i = 0; i < 320 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(check(), what);
    };
    await fn({ dir, project, call, until, logFile: process.env.BRANCH_SPACE_LOG_FILE });
  } finally {
    server?.close();
    project?.close();
    for (const [key, value] of [['BRANCH_SPACE_HOME', saved.home], ['CLAUDE_BIN', saved.bin], ['BRANCH_SPACE_LOG_FILE', saved.log]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a job is started with the timer tools blocked', async () => {
  await withProject(async ({ dir, call, until, project }) => {
    fs.writeFileSync(path.join(dir, 'tour'), '');
    const r = await call('/branches', { from: 'main', name: 'feature/args', prompt: 'Do a thing' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    await until(() => fs.existsSync(path.join(dir, 'args.txt')), 'Claude was started');
    const args = fs.readFileSync(path.join(dir, 'args.txt'), 'utf8').split('\n');
    const blocked = args[args.indexOf('--disallowedTools') + 1] ?? '';
    assert.ok(args.includes('--disallowedTools'), 'a --disallowedTools list is given');
    for (const tool of ['ScheduleWakeup', 'CronCreate', 'CronDelete', 'Monitor']) assert.ok(blocked.split(',').includes(tool), `${tool} is blocked`);
    // The hook that turns down detaching and wait loops is given in --settings.
    assert.ok(args.includes('--settings'), 'a --settings is given');
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
    const hook = settings.hooks.PreToolUse.find((h) => h.matcher === 'Bash');
    assert.match(hook.hooks[0].command, /job-hook\.js/);
    await until(() => project.jobs.list()['feature/args']?.status === 'done', 'the job finished');
  });
});

test('a job that gave its final result with nothing running but never exits is ended and marked unfinished', async () => {
  await withProject(async ({ project, call, until, logFile }) => {
    const r = await call('/branches', { from: 'main', name: 'feature/stuck', prompt: 'Do a thing' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const job = () => project.jobs.list()['feature/stuck'];
    await until(() => job()?.status !== 'running', 'the job ended');
    assert.equal(job().status, 'failed');
    assert.equal(job().activity, 'Not finished');
    assert.match(job().unfinishedReason, /left waiting on a background command/);
    assert.equal(job().summary, 'All done');
    const log = fs.readFileSync(project.jobs.jobs.get('feature/stuck').log, 'utf8');
    assert.match(log, /Claude was left waiting on a background command after its final message, with nothing running that would wake it, so Branch Space ended it/);
    // The timer it set is named, in the short reason on the "unfinished" note and in the app log; the panel shows no
    // separate note about waits.
    assert.deepEqual(job().backgroundWaits?.timers, ['ScheduleWakeup']);
    assert.equal(job().backgroundWaits.note, undefined);
    assert.match(job().unfinishedReason, /set a timer to wake itself later \(ScheduleWakeup\)/);
    const warns = (readLog({ file: logFile }) ?? []).filter((e) => e.level === 'warn' && /feature\/stuck/.test(e.text));
    assert.equal(warns.length, 2, 'the timer, and being left waiting');
    assert.match(warns[0].text, /ScheduleWakeup/);
    assert.match(warns[1].text, /left waiting on a background command.*marked the work unfinished/);
    const files = (await git(['ls-tree', '--name-only', 'feature/stuck'], { cwd: project.repo.path })).stdout;
    assert.match(files, /work\.txt/, 'its work is saved on the branch');
  });
});

test('a job with a background command still running after its result is not ended; it waits for it', async () => {
  await withProject(async ({ dir, project, call, until }) => {
    fs.writeFileSync(path.join(dir, 'tour'), '');
    const r = await call('/branches', { from: 'main', name: 'feature/tour', prompt: 'Run the phone tour' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const job = () => project.jobs.list()['feature/tour'];
    await until(() => job()?.summary === 'Started the phone tour; waiting for it', 'the first result came');
    // Well past the grace period (200 ms here): still running, as the tour still runs.
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(job().status, 'running', 'not ended while its background command runs');
    await until(() => job()?.status === 'done', 'it finished by itself');
    assert.equal(job().summary, 'All done after the tour', 'Claude was woken by the tour and finished');
    const log = fs.readFileSync(project.jobs.jobs.get('feature/tour').log, 'utf8');
    assert.doesNotMatch(log, /so Branch Space ended it/);
    assert.equal(job().backgroundWaits, undefined, 'a normal wait is not flagged');
  });
});

test('a job whose last background command ended without waking it is ended after the grace period and marked unfinished', async () => {
  await withProject(async ({ dir, project, call, until, logFile }) => {
    fs.writeFileSync(path.join(dir, 'orphan'), '');
    const r = await call('/branches', { from: 'main', name: 'feature/orphan', prompt: 'Run the long benchmark' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const job = () => project.jobs.list()['feature/orphan'];
    await until(() => job()?.summary === 'The tour runs detached; the watcher will wake me', 'the result came');
    // (The watcher still runs for 0.3 s: not ended meanwhile, though that is past the grace period.)
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(job().status, 'running', 'not ended while its watcher runs');
    await until(() => job()?.status !== 'running', 'ended once the watcher had ended and nothing followed');
    assert.equal(job().status, 'failed');
    assert.match(job().unfinishedReason, /left waiting on a background command/);
    const log = fs.readFileSync(project.jobs.jobs.get('feature/orphan').log, 'utf8');
    assert.match(log, /so Branch Space ended it/);
    const warns = (readLog({ file: logFile }) ?? []).filter((e) => e.level === 'warn' && /feature\/orphan/.test(e.text));
    assert.equal(warns.length, 1);
    assert.match(warns[0].text, /left waiting on a background command/);
    // Its work is kept, and it can be continued.
    const files = (await git(['ls-tree', '--name-only', 'feature/orphan'], { cwd: project.repo.path })).stdout;
    assert.match(files, /work\.txt/);
    assert.equal(project.jobs.isUnfinished('feature/orphan'), true);
  });
});
