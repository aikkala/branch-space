// Run with: npm test
// Commands and jobs (see server/chatRuns.js): a ```run block is a command, which runs straight away on its card in the
// chat ("Command 2"); a ```job block is a job, which goes to the Console ("Job 3") and the project's queue once approved.
// The numbers the chat's commands go by, and how the two kinds of card look on the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { commandNumbers } from './chatRuns.js';
import { commandNumbers as pageNumbers, numbered, runCard } from '../web/src/chatRun.js';

test('the chat\'s commands are numbered in order; jobs are left out, and a command kept as a job keeps its number', () => {
  const messages = [
    { role: 'user', text: 'hi' },
    { role: 'run', id: 'a', jobId: 'ja', status: 'done' },
    { role: 'run', id: 'skipped', status: 'skipped' },
    { role: 'run', id: 'job', jobId: 'jj', toConsole: true, job: true, status: 'queued', movedTo: 't1' },
    { role: 'run', id: 'b', jobId: 'jb', status: 'done', movedTo: 't2', kept: true },
    { role: 'later', id: 'l', jobId: 'jl', status: 'running' },
    { role: 'later', id: 'l2', status: 'waiting' },
    { role: 'run', id: 'c', jobId: 'jc', status: 'running' },
  ];
  const want = [['a', 1], ['b', 2], ['l', 3], ['c', 4]];
  assert.deepEqual([...commandNumbers(messages)], want);
  assert.deepEqual([...pageNumbers(messages)], want, 'the page numbers them the same way');
  assert.equal(numbered('Ran:', 2), 'Command 2 · Ran:');
  assert.equal(numbered('Claude wants to run:', null), 'Claude wants to run:');
  assert.equal(runCard({ status: 'asking', job: true }).label, 'Claude wants to run this as a job:');
  assert.equal(runCard({ status: 'asking' }).label, 'Claude wants to run:');
});

test('a command\'s card offers only "Run now" before it runs, and "Keep as a job" once it has finished; a job\'s offers the queue and "Start now"', async (t) => {
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return t.skip('needs the development packages (npm install)');
  }
  const server = await vite.createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    appType: 'custom',
    esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { RunMessage } = await server.ssrLoadModule('/web/src/ChatRun.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (m, props = {}) => renderToStaticMarkup(createElement(RunMessage, { m: { id: 'm1', role: 'run', command: 'npm test', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {}, onKeep: () => {}, ...props }));

    // A command waiting for the person: run now (or always allow, edit, skip); never the Console or the queue.
    const asking = html({ status: 'asking', canAlways: true });
    assert.match(asking, />Run now</);
    assert.match(asking, />Always allow this one</);
    assert.doesNotMatch(asking, /Add to queue|In the Console|Move to Console|Start now/);
    // …even one an older Claude marked for them.
    assert.doesNotMatch(html({ status: 'asking', queue: true }), /Add to queue|In the Console/);

    // A job waiting for the person: the queue first (something runs in it), or "Start now" first (it is empty).
    const busyQueue = [{ id: 'q', status: 'running', queue: true }];
    const job = html({ status: 'asking', job: true, toConsole: true, queue: true }, { jobs: busyQueue });
    assert.match(job, /Claude wants to run this as a job:/);
    assert.match(job, /goes to the Console/);
    assert.match(job, /class="msg-build primary"[^>]*>Add to queue<\/button><button class="msg-build"[^>]*>Start now</);
    assert.doesNotMatch(job, /Run now|In the Console/);
    assert.match(html({ status: 'asking', job: true, toConsole: true, queue: true }), /class="msg-build primary"[^>]*>Start now<\/button><button class="msg-build"[^>]*>Add to queue</, 'an empty queue: both start it at once');

    // Running: its number and Stop, but neither "Move to Console" nor "Keep as a job" yet.
    const running = html({ status: 'running', jobId: 'j1', startedAt: Date.now() }, { n: 2 });
    assert.match(running, /Command 2 · Running:/);
    assert.match(running, />Stop</);
    assert.doesNotMatch(running, /Keep as a job|Move to Console/);

    // Finished: "Keep as a job".
    for (const status of ['done', 'failed', 'stopped']) {
      const ended = html({ status, jobId: 'j1', startedAt: 1, endedAt: 2, exitCode: status === 'failed' ? 1 : 0 }, { n: 2 });
      assert.match(ended, /Command 2 · Ran:/);
      assert.match(ended, />Keep as a job</, status);
      assert.doesNotMatch(ended, /Move to Console/);
    }

    // Kept: one line naming its job, which opens it.
    assert.match(html({ status: 'done', jobId: 'j1', movedTo: 't1', tabN: 3, kept: true }), /<button[^>]*>Kept as Job 3 in the Console<\/button>/);
  } finally {
    await server.close();
  }
});
