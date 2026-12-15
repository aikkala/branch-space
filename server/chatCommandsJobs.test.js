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
    // (No long paragraph about jobs: the buttons' hover text says it is kept in the Console, waits its turn, and that
    // "Start now" skips the queue.)
    assert.doesNotMatch(job, /A job, for a heavy or long run/);
    assert.match(job, /title="[^"]*kept and can be run again later[^"]*waits its turn[^"]*"[^>]*>Add to queue</);
    assert.match(job, /title="[^"]*kept and can be run again later[^"]*skips the queue[^"]*"[^>]*>Start now</);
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

test('a waiting card says the branch once, groups its buttons with Skip last, shows the slots to click, and says when it was asked in an earlier session', async (t) => {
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
    const { JobActionMessage } = await server.ssrLoadModule('/web/src/JobAction.jsx');
    const { QueuePaused } = await server.ssrLoadModule('/web/src/Slots.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const branches = [{ name: 'main' }, { name: 'feature/tool' }];
    const html = (m, props = {}, paused = false) => renderToStaticMarkup(createElement(QueuePaused.Provider, { value: paused },
      createElement(RunMessage, { m: { id: 'm1', role: 'run', command: 'npm test', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {}, onKeep: () => {}, ...props })));
    const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

    // A command asked about every time: no "Asked every time" line, the reason is in the run button's hover text.
    const cmd = html({ status: 'asking', canAlways: false, why: 'It runs code written right into the command.' }, { branches });
    assert.doesNotMatch(cmd, /Asked every time/);
    assert.match(cmd, /title="Run this command now[^"]*Asked about every time: It runs code written right into the command\."[^>]*>Run now</);
    // The branch once: "Runs on" with the picker (no separate "On another branch" or "Runs in …'s own copy" line).
    assert.match(cmd, /class="msg-run-on small"[^>]*>Runs on <select class="run-on-picker"/);
    assert.doesNotMatch(text(cmd), /On another branch|own copy\.|output comes back/);
    assert.match(cmd, /<option value="main" selected="">main \(main line\) \(this chat\)<\/option>/);
    // The groups: the main choice, then Edit (and Always allow), then Skip, last, in the same group as Edit.
    assert.match(cmd, /<span class="run-choice-group main"><button[^>]*>Run now<\/button><\/span><span class="run-choice-group rest"><button[^>]*>Edit<\/button><button class="msg-build run-skip"[^>]*>Skip<\/button><\/span>/);

    // On another branch than the chat's: the output comes back here, said once on the same line; no warning box.
    const other = html({ status: 'asking', canAlways: false, runOn: 'feature/tool' }, { branches });
    assert.match(text(other), /Runs on .*\(output comes back to this chat\)/);
    assert.doesNotMatch(other, /msg-run-warning|msg-run-branch/);
    assert.match(other, /<option value="feature\/tool" selected="">feature\/tool<\/option>/);
    // …and after it ran, plainly where.
    assert.match(text(html({ status: 'done', runOn: 'feature/tool', startedAt: 1, endedAt: 2, exitCode: 0 })), /Ran on feature\/tool/);
    assert.doesNotMatch(text(html({ status: 'done', startedAt: 1, endedAt: 2, exitCode: 0 })), /Ran on/, 'nothing to add on the chat\'s own branch');
    // The folder mismatch is still a warning, and Skip reads Cancel.
    const mm = html({ status: 'asking', canAlways: true, mismatch: { folderBranch: 'feature/tool' }, where: 'project' });
    assert.match(mm, /class="msg-run-warning small" role="alert"/);
    assert.match(mm, />Run anyway<\/button>/);
    assert.match(mm, /run-skip"[^>]*>Cancel</);

    // Asked before the chat was closed and reopened.
    assert.match(html({ status: 'asking', earlier: true }), /Asked in an earlier session/);
    assert.doesNotMatch(html({ status: 'asking' }), /earlier session/);
    const action = renderToStaticMarkup(createElement(JobActionMessage, { m: { id: 'a1', role: 'job-action', what: 'stop', status: 'asking', earlier: true, target: { command: 'sleep 9', status: 'running', branch: 'main' } }, branch: 'main', onRun: () => {} }));
    assert.match(action, /Asked in an earlier session/);

    // A job with several slots, some busy, one free: a row per slot (no dropdown, no "Add to slot N" button), with a
    // dot for what runs and each that waits, Claude's suggestion marked; "Start now" stays a button of its own.
    const jobs = [
      { id: 'r1', status: 'running', queue: true, slot: 1, name: 'train-1' },
      { id: 'w1', status: 'queued', slot: 1, queuedAt: 1 },
      { id: 'w2', status: 'queued', slot: 1, queuedAt: 2 },
      { id: 'r2', status: 'running', queue: true, slot: 2, name: 'plots' },
    ];
    const slots = html({ status: 'asking', job: true, toConsole: true, queue: true, canAlways: true, slotAsked: 2 }, { jobs, slots: 3 });
    assert.doesNotMatch(slots, /<select[^>]*aria-label="Slot to put it in"|Add to slot|Add to queue/);
    assert.equal((slots.match(/<button type="button" data-tour-wrap-ok="true" class="slot-row(?! new-slot)/g) ?? []).length, 3);
    assert.match(text(slots), /Slot 1 running “train-1”, 2 waiting Add here/);
    assert.match(text(slots), /Slot 3 free Add here/);
    assert.match(slots, /class="slot-row suggested"[^>]*>(?:(?!<\/button>).)*Slot 2(?:(?!<\/button>).)*Claude&#x27;s pick/);
    assert.equal((slots.match(/slot-dot running/g) ?? []).length, 2);
    assert.equal((slots.match(/slot-dot waiting/g) ?? []).length, 2);
    assert.match(slots, /slot-dot empty/);
    assert.match(slots, />Start now<\/button>/);
    // "Always allow this one" still puts it in a slot: the suggested one.
    assert.match(slots, /title="Add it to slot 2 of the queue as a job[^"]*"[^>]*>Always allow this one</);
    // A suggestion of a slot that isn't there is said plainly; a paused queue is said too.
    const missing = html({ status: 'asking', job: true, queue: true, slotAsked: 7 }, { jobs, slots: 3 }, true);
    assert.match(text(missing), /Claude suggested slot 7, but the project has only 3\./);
    assert.match(text(missing), /Queue paused: a job added now waits until you resume it/);
    // The folder mismatch: the rows say "anyway".
    assert.match(text(html({ status: 'asking', job: true, queue: true, mismatch: { folderBranch: 'x' } }, { jobs, slots: 3 })), /Add it to a slot anyway: .*Add here anyway/);
    // After the slots, one more row: "+ New slot", a temporary slot 4, which starts it right away; the computer's free
    // memory note comes after it.
    assert.match(text(slots), /Slot 3 free Add here \+ New slot slot 4, just for now: starts right away Add here/);
    assert.match(slots, /class="slot-row new-slot"[^>]*title="Add it to a new slot 4, just for now\. It starts right away[^"]*raise the usual number in Settings → Project → Job slots\."/);
    const withResources = html({ status: 'asking', job: true, queue: true }, { jobs, slots: 3, resources: { memory: { available: 8e9, total: 16e9 }, cpu: { cores: 8, busy: 12 } } });
    assert.match(text(withResources), /\+ New slot slot 4, just for now: starts right away Add here Memory [\d.]+ of [\d.]+ GB used · CPU 12%/, 'the computer\'s free memory and CPU right under it');
    // Paused: the new slot waits too, and says so.
    assert.match(text(missing), /\+ New slot slot 4, just for now: waits until you resume the queue/);
    // Temporary slots are rows like the others, marked "temporary"; the next new one comes after them.
    const temp = [...jobs, { id: 't1', status: 'running', queue: true, slot: 4, name: 'extra' }, { id: 't2', status: 'queued', slot: 4, queuedAt: 3 }];
    const withTemp = html({ status: 'asking', job: true, queue: true }, { jobs: temp, slots: 3 });
    assert.match(text(withTemp), /Slot 4 temporary running “extra”, 1 waiting Add here \+ New slot slot 5, just for now/);
    assert.match(withTemp, /class="slot-row temporary"/);
    // With a single slot: a plain "Add to queue" button, no rows; while something runs or waits in the queue, also
    // "+ New slot" (slot 2, just for now).
    const one = html({ status: 'asking', job: true, queue: true }, { jobs: [jobs[0]], slots: 1 });
    assert.match(one, />Add to queue<\/button>/);
    assert.doesNotMatch(one, /slot-row/);
    assert.match(one, /class="msg-build new-slot"[^>]*title="Add it to a new slot 2, just for now\.[^"]*"[^>]*>\+ New slot<\/button>/);
    assert.doesNotMatch(html({ status: 'asking', job: true, queue: true }, { jobs: [], slots: 1 }), /New slot/, 'an empty queue starts it right away anyway');
    // One slot plus a temporary one: the rows, as with several.
    const oneTemp = html({ status: 'asking', job: true, queue: true }, { jobs: [jobs[0], { id: 't1', status: 'running', queue: true, slot: 2 }], slots: 1 });
    assert.match(text(oneTemp), /Slot 1 running “train-1” Add here Slot 2 temporary running “a job” Add here \+ New slot slot 3/);
    assert.doesNotMatch(oneTemp, />Add to queue<\/button>/);
  } finally {
    await server.close();
  }
});
