// Run with: npm test — work Claude stopped part-way (out of usage, or unfinished), as the page shows it: the main way to
// carry on (continueMain, the main part of the "↻ Continue this task ▾" split button), the hint beside "With another
// model…", the branch panel's chip and "Into main" line (unfinished.js), which tasks can be continued
// (taskActions.js), and, rendered, the split button, the task's "This task didn't finish" window and the merge window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { accountWords, anotherModelHint, continueChoice, continueMain, limitMessageOnly, usageStopText } from '../web/src/usageStop.js';
import { unfinishedChip, unfinishedLine } from '../web/src/unfinished.js';
import { canContinueTask, unfinishedBranch } from '../web/src/taskActions.js';
import { canContinue } from '../web/src/unfinished.js';

const HOUR = 3600 * 1000;
const def = { id: 'default', name: 'Default' };
const plan = { steps: [{ text: 'Change the greeting', done: true }, { text: 'Update the test', done: false }, { text: 'Run the tests and commit', done: false }] };
// The tour's sample: out of usage on the account Default, which resets in two hours.
const limitJob = (extra = {}) => ({
  status: 'limit', kind: 'task', prompt: 'Make the greeting excited, with three exclamation marks.', summary: "You've hit your 5-hour limit",
  usageLimit: { at: Date.now() - HOUR, resetsAt: Date.now() + 2 * HOUR, account: def }, account: def, plan, ...extra,
});

test('the account is named as one, so "Default" is not read as a model', () => {
  assert.equal(accountWords(def), 'the account Default');
  assert.equal(accountWords(null), 'your Claude account');
  assert.match(usageStopText(limitJob()), /^Claude ran out of usage on the account Default · resets at \S/);
});

test('out of usage on the account still chosen: the main way is to carry on at the reset time, not another model', () => {
  const job = limitJob();
  const main = continueMain(job, def);
  assert.equal(main.kind, 'later');
  assert.equal(main.at, job.usageLimit.resetsAt);
  assert.match(main.label, /^Continue (at )?\S.* by itself$/);
  // "With another model…" says it shares the account's limit.
  assert.match(anotherModelHint(job, continueChoice(job, def)), /^Every model uses the same account's limit, so it would most likely stop again until \S/);
});

test('when the limit has reset, another account is chosen, or a time is set, the main way carries on now', () => {
  assert.deepEqual(
    [continueMain(limitJob({ usageLimit: { resetsAt: Date.now() - 1000, account: def } }), def).label,
      continueMain(limitJob(), { id: 'work', name: 'Work' }).label,
      continueMain(limitJob({ continueAt: Date.now() + HOUR }), def).label,
      continueMain({ status: 'failed', kind: 'task' }, def).label],
    ['↻ Continue this task', '↻ Continue on Work', '↻ Continue now', '↻ Continue this task'],
  );
  for (const job of [limitJob({ usageLimit: { resetsAt: Date.now() - 1000, account: def } }), { status: 'stopped' }]) {
    assert.equal(continueMain(job, def).kind, 'now');
    assert.match(anotherModelHint(job, continueChoice(job, def)), /^Pick another Claude model or reasoning level/);
  }
  // Only one model's own limit ran out: another model can carry on now, and its hint says so.
  const opus = limitJob({ limitedModel: 'opus' });
  assert.match(anotherModelHint(opus, continueChoice(opus, def)), /Only Opus's own limit ran out, so another model can carry on now\./);
});

test("Claude's short stop message is not repeated as a summary; a real summary is kept", () => {
  assert.equal(limitMessageOnly("You've hit your 5-hour limit"), true);
  assert.equal(limitMessageOnly('Changed the greeting.\n\nThe tests still need updating.'), false);
  assert.equal(limitMessageOnly(''), false);
});

test('the panel\'s chip says the work is unfinished, never "Merges cleanly into main"', () => {
  const limit = unfinishedChip(limitJob(), 'clean', 'main');
  assert.equal(limit.text, 'Out of usage');
  assert.match(limit.className, /unfinished out-of-usage/);
  assert.match(limit.title, /would merge into main without clashes, but the work isn't done/);
  assert.deepEqual(unfinishedChip({ status: 'stopped' }, 'conflict', 'main').text, 'Unfinished · has clashes');
  assert.equal(unfinishedChip({ status: 'done' }, 'clean', 'main'), null);
  assert.equal(unfinishedChip({ status: 'stopped' }, 'merged', 'main'), null, 'in main already: said as such');
});

test('"Into main" says why it stopped, which task, and how far it got', () => {
  assert.equal(unfinishedLine(limitJob()), 'Claude ran out of usage on “Make the greeting excited, with three exclamation marks”, with 1 of 3 planned steps done.');
  assert.equal(unfinishedLine({ status: 'stopped', prompt: 'x'.repeat(100) }), `Claude was stopped by you on “${'x'.repeat(59)}…”.`);
  assert.equal(unfinishedLine({ status: 'done' }), null);
});

test('a task the usage limit put back on the list can be continued from its branch, like a failed one', () => {
  const jobs = { 'feature/excited': limitJob() };
  const opts = { branches: ['main', 'feature/excited'], jobs, canContinueJob: canContinue };
  const waiting = { status: 'waiting', branch: null, resumeFrom: 'feature/excited' };
  assert.equal(unfinishedBranch(waiting), 'feature/excited');
  assert.equal(canContinueTask(waiting, opts), true);
  assert.equal(canContinueTask({ status: 'failed', branch: 'feature/excited' }, opts), true);
  assert.equal(canContinueTask({ status: 'waiting' }, opts), false, 'a task never started');
  assert.equal(canContinueTask(waiting, { ...opts, branches: ['main'] }), false, 'its branch is gone');
});

/** Elements from the page's modules rendered to HTML: `list` is [[module, name, props]]; null without the dev packages. */
async function render(list) {
  globalThis.window ??= { location: { pathname: '/', search: '', hash: '' }, innerWidth: 1280, innerHeight: 800, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} };
  let vite;
  try {
    vite = await import('vite');
  } catch {
    return null;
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
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const out = [];
    for (const [file, name, props] of list) {
      const mod = await server.ssrLoadModule(file);
      out.push(renderToStaticMarkup(createElement(mod[name], props)));
    }
    return out;
  } finally {
    await server.close();
  }
}

const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
/** The buttons of the window's bottom row, in order: their labels (the ▾ by its accessible name). */
const actionButtons = (h) => {
  const row = h.slice(h.indexOf('class="actions task-actions"'));
  return [...row.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((m) => /aria-label="([^"]+)"/.exec(m[1])?.[1] ?? text(m[2]));
};
const noop = () => {};
const taskProps = (task, extra = {}) => ({
  task, hasBranch: true, branches: ['main', 'feature/excited'], defaultBranch: 'main', onCancel: noop, onBuild: noop, onRemove: noop,
  onRetry: noop, onEdit: noop, onModel: noop, onContinue: noop, onContinueLater: noop, onShowBranch: noop, onOpenChat: noop, ...extra,
});

test('rendered: the split button, the "This task didn\'t finish" window and the merge window', async (t) => {
  const failed = { id: '5', title: 'Make it excited', prompt: 'Make the greeting excited.', status: 'failed', branch: 'feature/excited', base: 'main', note: 'You stopped this task' };
  const waiting = { id: '3', title: 'Make it excited', prompt: 'Make the greeting excited.', status: 'waiting', branch: null, resumeFrom: 'feature/excited', base: 'main', note: 'Claude ran out of usage while working on this.' };
  const html = await render([
    ['/web/src/SplitButton.jsx', 'SplitButton', { label: '↻ Continue this task', onClick: noop, items: [{ label: 'With another model…', hint: 'Pick one', onClick: noop }] }],
    ['/web/src/SplitButton.jsx', 'SplitButton', { label: 'Plain', onClick: noop }],
    ['/web/src/Dialogs.jsx', 'TaskDialog', taskProps(failed, { job: { status: 'stopped', kind: 'task' }, account: def })],
    ['/web/src/Dialogs.jsx', 'TaskDialog', taskProps(waiting, { job: limitJob(), account: def })],
    ['/web/src/Dialogs.jsx', 'MergeHereDialog', {
      source: 'feature/excited', target: 'main', advice: { kind: 'create' }, join: 'merge', job: limitJob(),
      unfinished: { reason: 'limit', long: 'Claude ran out of usage.' }, finish: { label: 'Continue at 20:24 by itself', title: 'Claude carries on then', run: noop },
      onCancel: noop, onCreatePr: noop, onMergeHere: noop,
    }],
  ]);
  if (!html) return t.skip('the development packages are not installed');
  const [split, plain, failedWin, limitWin, merge] = html;
  // [↻ Continue this task | ▾], the ▾ opening the menu; without other ways, one plain button.
  assert.match(split, /<span class="choice-button split-button"><button[^>]*class="primary split-main"[^>]*>↻ Continue this task<\/button><button[^>]*class="primary split-arrow"[^>]*aria-haspopup="menu"/);
  assert.doesNotMatch(plain, /split-arrow/);
  // A failed task: no "Show its branch" button (its name in the text is the link), and one row with Continue last.
  assert.doesNotMatch(failedWin, /Show its branch/);
  assert.match(text(failedWin), /This task didn't finish Make it excited #5/);
  assert.match(failedWin, /What it did so far is on <button type="button" class="link branch-link"[^>]*>feature\/excited<\/button>/);
  // (Remove task at the far left of the same row, like the other task windows.)
  // ("Put back to continue": back on the list to carry on from its branch's work, rather than start over.)
  assert.deepEqual(actionButtons(failedWin), ['Remove task', 'Cancel', 'Put back in the list', 'Put back to continue', '↻ Continue this task', 'Other ways to carry on']);
  assert.match(failedWin, /title="Puts it back on the list to carry on from the work on feature\/excited \(not start over\)[^"]*"[^>]*>Put back to continue/);
  assert.match(failedWin, /<div class="actions task-actions"[^>]*><button class="danger"[^>]*>Remove task<\/button><span class="spacer"><\/span>/);
  assert.doesNotMatch(failedWin, /task-remove-row/);
  assert.match(failedWin, /title="Starts the task over, fresh, on a new branch, when its turn comes[^"]*"[^>]*>Put back in the list/);
  // Stopped by the usage limit (back on the list): the same window, leading with what works.
  assert.match(text(limitWin), /This task didn't finish Make it excited #3 Claude ran out of usage on the account Default · resets at \S.*\. What it did so far is on feature\/excited ?\./);
  const limitButtons = actionButtons(limitWin);
  assert.equal(limitButtons[0], 'Remove task');
  assert.equal(limitButtons[1], 'Cancel');
  assert.match(limitButtons[2], /^Continue (at )?\S.* by itself$/);
  assert.equal(limitButtons[3], 'Other ways to carry on');
  // The merge window: letting Claude finish is a button, the plan is in to-dos, and the opt-out says what it turns off.
  assert.match(merge, /<div class="unfinished-finish"><button class="primary"[^>]*>Continue at 20:24 by itself<\/button>/);
  assert.match(text(merge), /Done · 1 of 3 to-dos on Claude's plan/);
  assert.match(text(merge), /Stop suggesting a PR when I merge into main here \(this project\)/);
  assert.match(merge, /title="Turns off only this question about GitHub, in this project\. Merging work Claude didn(?:'|&#x27;)t finish is still asked about every time\."/);
  assert.match(text(merge), /Merge here anyway ▾/);
  assert.doesNotMatch(merge, /join-switch/);
});

test('the Continue-later button says the reset time short: the time within a day, else the weekday and time', async () => {
  const { buttonWhen } = await import('../web/src/usageStop.js');
  const now = new Date(2026, 11, 23, 23, 50).getTime();
  const time = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const today = new Date(2026, 11, 23, 23, 58);
  const tomorrow = new Date(2026, 11, 24, 1, 2);
  const later = new Date(2026, 11, 26, 9, 0);
  assert.equal(buttonWhen(today, now), `at ${time(today)}`);
  assert.equal(buttonWhen(tomorrow, now), `at ${time(tomorrow)}`, 'past midnight but within a day: the time is enough');
  assert.equal(buttonWhen(later, now), `${later.toLocaleDateString([], { weekday: 'short' })} ${time(later)}`);
  assert.doesNotMatch(buttonWhen(tomorrow, now), /Dec|24/, 'no full date on the button');
});
