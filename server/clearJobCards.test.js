// A job's or command's card in the chat, made clear and short (web/src/ChatRun.jsx, Slots.jsx,
// runQueue.js, chatRun.js, resources.js; server/chatRuns.js): Claude's one plain line on what a command does, above it;
// its reason for a slot; which slot is picked when Claude's doesn't exist; what each button does; the computer's
// numbers in one short line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { takeRuns, textAsked, runHowTo, MAX_ABOUT } from './chatRuns.js';
import { addWords, pickedSlot, startNowWords, suggestionWords, SLOTS_LINE } from '../web/src/runQueue.js';
import { choiceWords } from '../web/src/chatRun.js';
import { resourceShort } from '../web/src/resources.js';

const F = '```';

test('Claude\'s plain line on what a command does, and its reason for a slot, are read from the block', () => {
  const { runs } = takeRuns(`Here:\n\n${F}run about="Runs the project's tests"\nnpm test\n${F}\n\n${F}job name="eval" slot="1" because="it needs the results of train-1" about='Checks how good the model is'\npython eval.py\n${F}`);
  assert.equal(runs[0].about, "Runs the project's tests");
  assert.equal(runs[0].command, 'npm test');
  assert.equal(runs[1].about, 'Checks how good the model is');
  assert.equal(runs[1].because, 'it needs the results of train-1');
  assert.equal(runs[1].slot, 1);
  assert.equal(runs[1].name, 'eval');
  // Words inside them are never read as the block's other parts.
  const { runs: [tricky] } = takeRuns(`${F}job about="Runs on branch=other with name=x and slot=3" because="slot=2 is busy"\npython a.py\n${F}`);
  assert.equal(tricky.name, null);
  assert.equal(tricky.branch, undefined);
  assert.equal(tricky.slot, undefined);
  assert.equal(tricky.because, undefined, 'a reason without a slot is dropped');
  // None given: nothing; one far too long is cut.
  assert.equal(takeRuns(`${F}run\nnpm test\n${F}`).runs[0].about, undefined);
  assert.equal(textAsked(`about="${'x'.repeat(500)}"`, 'about').length, MAX_ABOUT);
  assert.equal(textAsked('about=""', 'about'), null);
  // Claude is asked for both.
  assert.match(runHowTo(), /ALWAYS put one short line saying what the command does[\s\S]*about="Runs the project's tests"/);
  assert.match(runHowTo(), /because="it needs Job 3's results"/);
});

test('the slot a job\'s card picks: the person\'s, else Claude\'s, else the first free one, said plainly when Claude\'s isn\'t there', () => {
  const jobs = [
    { id: 'r1', status: 'running', queue: true, slot: 1, name: 'train' },
    { id: 'w1', status: 'queued', slot: 1, queuedAt: 1 },
  ];
  assert.equal(pickedSlot(jobs, 2, 1, null), 1, "Claude's pick");
  assert.equal(pickedSlot(jobs, 2, 1, 2), 2, "the person's pick wins");
  assert.equal(pickedSlot(jobs, 2, 5, null), 2, 'no slot 5: the first free one');
  assert.equal(pickedSlot(jobs, 2, null, 'new'), 'new');
  assert.equal(pickedSlot(jobs, 2, null, 9), 2, 'a pick that is gone falls back');
  // Claude's pick busy while slot 2 is free: its reason, or that it gave none.
  assert.deepEqual(suggestionWords(jobs, 2, 1, 'it needs the training results'), { missing: '', why: "Claude's reason: it needs the training results" });
  assert.equal(suggestionWords(jobs, 2, 1, null).why, "Claude didn't say why. Slot 2 is free and would start it right away.");
  assert.equal(suggestionWords(jobs, 2, 1, null, true).why, "Claude didn't say why. Slot 2 is free and would start it as soon as you resume the queue.");
  assert.equal(suggestionWords(jobs, 2, 2, null).why, '', 'a free pick needs no excuse');
  // A slot that doesn't exist.
  assert.equal(suggestionWords(jobs, 2, 5).missing, 'Claude suggested slot 5, but the project has only 2 slots, so slot 2 is picked instead: it is free.');
  const full = [...jobs, { id: 'r2', status: 'running', queue: true, slot: 2 }, { id: 'w2', status: 'queued', slot: 2, queuedAt: 2 }, { id: 'w3', status: 'queued', slot: 1, queuedAt: 3 }];
  assert.equal(suggestionWords(full, 2, 5).missing, 'Claude suggested slot 5, but the project has only 2 slots, so slot 2 is picked instead: it has the fewest jobs waiting.');
  assert.deepEqual(suggestionWords(jobs, 2, null), { missing: '', why: '' });
  // The button names where it goes.
  assert.equal(addWords(3), 'Add to slot 3');
  assert.equal(addWords('new', 4, true), 'Add to new slot 4 anyway');
  assert.equal(SLOTS_LINE, 'Jobs in the same slot run one after another; different slots run side by side.');
});

test('what the buttons do, under them: where the job goes, "Start now" against a new slot, Skip and exactly what "Always allow" allows', () => {
  assert.match(startNowWords(), /outside the slots: nothing can be lined up behind it/);
  assert.match(startNowWords(true), /while the queue stays paused: it jumps ahead, and the jobs waiting in the slots keep waiting/);
  const cmd = choiceWords({ canAlways: true });
  assert.deepEqual(cmd, ['“Skip” doesn\'t run it; Claude hears that you skipped it. Writing a new message instead also leaves it unrun, but you can still run it after all.', '“Always allow” runs it now and, from now on, runs exactly this command, as written above, without asking you whenever Claude asks for it in this project.']);
  assert.deepEqual(choiceWords({ mismatched: true, canAlways: true }), ['“Cancel” doesn\'t run it. Writing a new message instead also leaves it unrun, but you can still run it after all.']);
  const job = choiceWords({ asJob: true, several: true, slotLine: 'Slot 3 is free, so it starts right away.', canAlways: true, alwaysSlot: 3 });
  assert.equal(job[0], 'Slot 3 is free, so it starts right away.');
  assert.match(job[1], /^“Start now” runs it right away, outside the slots/);
  assert.match(job[3], /^“Always allow” adds it to slot 3 now and, from now on, queues exactly this job without asking you/);
  // Paused: the paused notice says what "Start now" does, so it isn't said twice.
  assert.ok(!choiceWords({ asJob: true, several: true, paused: true, slotLine: 'x' }).some((w) => /Start now/.test(w)));
  // One busy slot, with "+ New slot".
  const one = choiceWords({ asJob: true, newSlot: 2 });
  assert.match(one[0], /“Add to queue” waits until the jobs before it in the queue have ended; “Start now” runs it right away/);
  assert.equal(one[1], '“+ New slot” adds a slot 2 just for now: it starts right away, and later jobs can wait behind it.');
});

test('the computer\'s numbers on a job\'s card are one short line', () => {
  assert.equal(resourceShort({ memory: { available: 8e9, total: 16e9 }, cpu: { busy: 25 }, gpus: [{ name: 'GPU', used: 1e9, total: 8e9 }] }), 'Computer now: 50% of memory free, CPU 25% busy');
  assert.equal(resourceShort({ memory: { available: 4e9, total: 16e9 } }), 'Computer now: 25% of memory free');
  assert.equal(resourceShort(null), '');
});

test('the card shows Claude\'s plain line above the command, and the paused queue\'s "Resume the queue" right there', async (t) => {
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
    const { QueuePaused } = await server.ssrLoadModule('/web/src/Slots.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (m, props = {}, paused = false) => renderToStaticMarkup(createElement(QueuePaused.Provider, { value: paused },
      createElement(RunMessage, { m: { id: 'm1', role: 'run', command: 'npm test', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {}, onKeep: () => {}, ...props })));
    const card = html({ status: 'asking', canAlways: true, about: 'Runs the project\'s tests' });
    assert.match(card, /<span class="msg-run-about"[^>]*>Runs the project&#x27;s tests<\/span><code class="msg-run-command">npm test<\/code>/);
    // Changed by the person: said to be about Claude's version.
    assert.match(html({ status: 'asking', about: 'Runs the tests', command: 'npm test -- --watch', suggested: 'npm test' }), /Runs the tests<span class="muted"> \(said of the command Claude suggested\)/);
    assert.doesNotMatch(html({ status: 'asking' }), /msg-run-about/);
    // A job with a single busy slot, queue paused: the notice with "Resume the queue" on the card.
    const paused = html({ status: 'asking', job: true, queue: true }, { jobs: [{ id: 'r', status: 'running', queue: true, slot: 1 }], slots: 1 }, true);
    assert.match(paused, /queue-paused-note card[\s\S]*▶ Resume the queue/);
  } finally {
    await server.close();
  }
});
