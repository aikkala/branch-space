// Run with: npm test
// The Console on a phone puts the jobs first (web/src/ConsoleWindow.jsx, Console.jsx, Slots.jsx, RunVars.jsx,
// ChatRun.jsx, JobTerminal.jsx): the row of tabs and the job on show come right under the title, and the queue's slots,
// "Pause the queue" and the text size go in a "Queue and settings" section at the bottom, folded away at first (the
// computer's load and what jobs run in are in the Console's short status line at the top, see consoleStatusLine.test.js); the offer to move a waiting job to a free slot shows only where the queue is; the
// "+ Terminal" picker is a view of its own; a terminal tab says it is the person's own terminal; the files a job made
// keep their size and buttons with them; and a job's own variables show once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { queueSummary, queueSummaryWhy, slotLegend, slotLines, slotOffers } from '../web/src/runQueue.js';
import { fromProject, overriddenCount, previewRanWith, ranWithList, ranWithWords, withoutOwn } from '../web/src/runVars.js';
import { envSummary, runsInBrief, runsInWords, runsTitle } from '../web/src/environment.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const window_ = read('ConsoleWindow.jsx');
const console_ = read('Console.jsx');
const slots = read('Slots.jsx');
const runVars = read('RunVars.jsx');
const chatRun = read('ChatRun.jsx');
const terminal = read('JobTerminal.jsx');
const css = read('styles.css');

// (A job that came through the queue: one running there has `queue`.)
const job = (id, status, slot, extra = {}) => ({ id, status, slot, command: id, queue: true, queuedAt: 1, ...extra });

test('the queue in a few words, for the folded section\'s button', () => {
  assert.equal(queueSummary([], 1), 'empty');
  assert.equal(queueSummary([], 1, true), 'paused');
  const jobs = [job('a', 'running', 1), job('b', 'queued', 1, { queuedAt: 2 }), job('c', 'queued', 2, { queuedAt: 3 })];
  assert.equal(queueSummary(jobs, 2), '1 running, 2 waiting');
  assert.equal(queueSummary(jobs, 2, true), '1 running, 2 waiting (paused)');
  assert.equal(queueSummary([job('b', 'queued', 1)], 1), '1 waiting');
});

test('a waiting job while a slot is free: the few words say it waits for its slot, and the hover text says why', () => {
  // As in the tour: slots 1, 2 and 4 (temporary) run, one waits in slot 1 behind its running job, slot 3 is free.
  const jobs = [job('a', 'running', 1), job('w', 'queued', 1, { queuedAt: 2 }), job('b', 'running', 2), job('t', 'running', 4)];
  assert.equal(queueSummary(jobs, 3), '3 running, 1 waiting for its slot');
  assert.equal(queueSummaryWhy(jobs, 3), 'A job waiting in slot 1 waits for the job before it in its own slot to end, so it can use its results: it never moves to a free slot by itself. Slot 3 is free: press its chip to move a waiting job there.');
  assert.equal(queueSummary(jobs, 3, true), '3 running, 1 waiting (paused)', 'paused is reason enough');
  assert.match(queueSummaryWhy(jobs, 3, true), /^The queue is paused/);
  // Every slot busy: nothing to puzzle over in the few words.
  const full = [job('a', 'running', 1), job('w', 'queued', 1, { queuedAt: 2 }), job('b', 'running', 2)];
  assert.equal(queueSummary(full, 2), '2 running, 1 waiting');
  assert.match(queueSummaryWhy(full, 2), /^Every slot is busy/);
  assert.equal(queueSummaryWhy([job('a', 'running', 1)], 2), '');
});

test('the dots and rings on slot chips and rows are explained in their hover text, and "temporary" says it goes away once empty', () => {
  const lines = slotLines([job('a', 'running', 1), job('w', 'queued', 1, { queuedAt: 2 }), job('t', 'running', 3)], 2);
  assert.equal(slotLegend(lines[0]), 'Filled dot: a job running here. Ring: a job waiting here.');
  assert.equal(slotLegend(lines[0], { paused: true, chip: true }), "Filled dot: a job running here (the slot's name is in colour while one runs). Ring: a job waiting here, brown while the queue is paused.");
  assert.equal(slotLegend(lines[1], { offer: true, chip: true }), 'Dashed ring: free, nothing runs or waits here. Outlined and marked “free”: a job waiting in another slot could move here.');
  assert.match(slotLegend(lines[2], { chip: true }), /“temporary” and a dashed outline: a slot added just for now, which goes away by itself once it is empty\./);
  const slotsJsx = read('Slots.jsx');
  assert.match(slotsJsx, /className="slot-row-dots" aria-hidden="true" title=\{slotLegend\(line/);
  assert.match(slotsJsx, /slotLegend\(l, \{ paused, offer, chip: true \}\)/, "the Console's chips");
  assert.match(slotsJsx, /const TEMP_TITLE = '[^']*goes away by itself once it is empty/);
  assert.match(slotsJsx, /className="slot-temp" title=\{TEMP_TITLE\}/);
});

test('on a phone the jobs come first, and the queue and settings are folded away at the bottom', () => {
  const body = window_.slice(window_.indexOf('return (\n    <Window'));
  // The tabs and the job (ConsoleContents) come before the folded section, and nothing about the queue is above them.
  const contents = body.indexOf('<ConsoleContents');
  const fold = body.indexOf('<QueueAndSettings');
  assert.ok(contents > 0 && fold > contents, 'Queue and settings under the jobs');
  const above = body.slice(0, contents);
  assert.match(above, /\{!small && \(\n\s+<>\n\s+<p className="muted small console-win-intro">[\s\S]*?\{strip\}/,
    'the intro and the slots\' strip are above the jobs only on a wide page');
  assert.doesNotMatch(above, /<Resources /, 'the computer\'s line is in the Console\'s status line, under its tabs');
  assert.match(above, /\{!small && <OutputTextControls \/>\}/, 'the text size is not in the phone\'s header');
  assert.match(body, /\{small && \(\n\s+<QueueAndSettings [^>]*>\n\s+\{strip\}\n\s+<\/QueueAndSettings>/);
  // Folded at first, with how the queue stands (and low memory) on its button.
  const section = window_.slice(window_.indexOf('function QueueAndSettings'));
  assert.match(section, /const \[open, setOpen\] = useState\(false\);/);
  assert.match(section, /aria-expanded=\{open\}/);
  assert.match(section, /Queue and settings<\/span>/);
  assert.match(section, /queueSummary\(jobs, slots, paused\)/);
  assert.match(section, /\{open && \(\n\s+<div className="console-more-body">\n\s+\{children\}\n/);
  assert.match(section, /<OutputTextControls \/>/);
  // The computer's load and what jobs run in left it for the short status line at the top, which says when memory is low.
  assert.doesNotMatch(section, /<Resources |<RunsIn|console-more-low/);
  assert.match(console_, /<ConsoleStatus resources=\{resources\} short=\{one\} onChangeEnv=\{onChangeEnv\} envTick=\{envTick\} \/>/);
  // A slot's chip there opens that slot as a sheet along the bottom (with its own ×), not a popover by the chip.
  assert.match(window_, /<SlotStrip [^>]*sheet=\{small\}/);
  // While a new job is typed, the section makes way for the form too.
  assert.match(css, /\.console-win:has\(\.console-new textarea:focus\) :is\(.*, \.console-more\) \{ display: none; \}/);
  assert.match(css, /\.console-more \{[^}]*flex: none;/);
});

test('the offer to move a waiting job shows only where the queue is: the slots\' list and the waiting job\'s own tab', () => {
  const strip = slots.slice(slots.indexOf('export function SlotStrip'), slots.indexOf('export function SlotsSection'));
  assert.doesNotMatch(strip, /<SlotOffers |SlotOfferHint/, 'not in the strip above every job, not even as a line');
  const list = slots.slice(slots.indexOf('export function SlotList'), slots.indexOf('export function SlotStrip'));
  assert.match(list, /<SlotOffers jobs=\{jobs\} slots=\{slots\} tabs=\{tabs\} toast=\{toast\} slot=\{only\} \/>/);
  assert.match(slots, /\(slot == null \|\| o\.slot === slot\)/, 'a slot\'s popover shows only the offers to move a job to that slot');
  assert.match(slots, /\(only == null \|\| o\.job\.id === only\)/, 'a tab shows only its own job\'s offer');
  assert.match(console_, /\{queued && <SlotOffers jobs=\{jobs\} slots=\{slots\} tabs=\{tabs\} only=\{run\.id\} onError=\{setError\} \/>\}/);
  // The free slot's chip is marked and says so; pressing it opens that slot's popover, where the offer is.
  assert.match(strip, /const offered = new Set\(paused \? \[\] : slotOffers\(jobs, slots\)\.map\(\(o\) => o\.slot\)\);/);
  assert.match(strip, /a waiting job could move here/);
  assert.match(strip, /onClick=\{\(\) => setAt\(here \? null : l\.slot\)\}/);
  // (The offers themselves are as before: a free slot and a job waiting behind another.)
  const jobs = [job('a', 'running', 1), job('b', 'queued', 1, { queuedAt: 2 })];
  assert.equal(slotOffers(jobs, 2)[0].job.id, 'b');
});

test('what jobs run in says what it is about: the Python environment of jobs and terminals', () => {
  const status = read('ConsoleStatus.jsx');
  assert.match(status, /\{brief\.label\}/);
  assert.match(status, /title=\{runsTitle\(env\)\}/);
  assert.equal(runsInBrief({ effective: { kind: 'uv' } }).label, 'Python for jobs:');
  assert.equal(runsInBrief({ effective: { kind: 'uv' } }, { short: true }).label, 'Python:');
  assert.match(runsTitle({ effective: { kind: 'uv' } }), /^The Python environment this project's jobs, terminals and Claude's commands run in: uv$/);
  assert.doesNotMatch(console_, />\s*Runs in: </);
  assert.equal(runsInWords(envSummary(null)), 'none picked (the computer’s usual Python)');
  assert.equal(runsInWords(envSummary({ effective: { kind: 'uv' } })), 'uv');
  // A project that isn't Python: not "the computer's usual Python", which says nothing about a Node or Rust project.
  const words = runsInWords(envSummary({ effective: null, python: false, saved: null, guess: { kind: 'none' } }));
  assert.match(words, /doesn’t look like a Python project/);
  assert.doesNotMatch(words, /usual Python/);
});

test('"+ Terminal" asks which branch in a view of its own, not inside another job\'s tab', () => {
  assert.doesNotMatch(console_, /pickingTerminal/);
  assert.match(console_, /\{h\.view === 'terminal' && \(\n\s+<section className="console-tab console-terminal-new" aria-label="New terminal">/);
  assert.match(console_, /change\(\(s\) => setView\(s, activeHalf\(s\)\.view === 'terminal' \? 'tab' : 'terminal'\)\)/);
  assert.match(console_, /className=\{`term-add term-add-terminal\$\{view === 'terminal' \? ' active' : ''\}`\}/);
  // Opening it shows the new terminal's tab in place of the picker.
  assert.match(console_, /change\(\(s, now\) => showTab\(setView\(s, 'tab', s\.active\), res\.tab\.id, now, s\.active\)\);/);
});

test('a terminal tab says it is the person\'s own terminal, a job\'s terminal still that typing goes to the job', () => {
  assert.match(terminal, /shell=\{!!job\?\.terminal\}/);
  assert.match(terminal, /\{shell \? 'This is your own terminal: what you type here runs in your shell, as in any terminal\.'\n\s+: 'What you type here goes straight to the job, as in a terminal\.'\}/);
});

test('the files a job made: plain labels, and on a phone each row\'s size and buttons stay with its file', () => {
  const list = chatRun.slice(chatRun.indexOf('export function OtherFiles'), chatRun.indexOf('function FilePreview'));
  assert.match(list, />Open this folder<\/button>/);
  assert.match(list, />Show in its folder<\/button>/);
  assert.match(list, /aria-label=\{`Download \$\{name\}`\}>Download<\/a>/);
  assert.doesNotMatch(list, />↓</);
  assert.doesNotMatch(list, />Open in folder</);
  assert.match(css, /\.also-made\.here \.also-made-name \{ flex: 1 1 0;/, 'the name shares its line with the size');
  assert.match(css, /\.also-made\.here \.also-made-size \{ flex: none; text-align: right; \}/);
  assert.match(css, /\.also-made\.here tr \{[^}]*padding-bottom: 6px;/, 'room after a row, before the next file');
});

test('a job\'s own variables show once: on its Variables line, not again in "Ran with"', () => {
  const ran = { env: null, vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job' }, { name: 'WANDB_MODE', value: 'offline', from: 'job' }] };
  assert.equal(ranWithWords(withoutOwn(ran), { fromProject: true }), null, 'only its own: nothing more to say');
  const mixed = { env: 'conda environment “fit”', vars: [...ran.vars, { name: 'DATA_DIR', value: '/d', from: 'project' }] };
  assert.equal(ranWithWords(withoutOwn(mixed), { fromProject: true }), 'Ran in: conda environment “fit” · 1 variable from the project');
  assert.deepEqual(ranWithList(withoutOwn(mixed)).map((v) => v.name), ['DATA_DIR']);
  assert.equal(ranWithWords(mixed), 'Ran in: conda environment “fit” · 3 variables', 'unchanged where no Variables line shows');
  assert.equal(withoutOwn(null), null);
  // Wherever the Variables line shows, the line under it leaves those out.
  assert.match(runVars, /const ran = apart \? withoutOwn\(all\) : all;/);
  // (In the Console the run's own are with its command, and "From the project" lists only those it got from the
  // project, an overridden one included, see the next test.)
  assert.match(console_, /const ran = fromProject\(queued \? \(setup \? previewRanWith\(setup\.env, setup\.vars, rowsFrom\(run\.jobVars\)\) : null\) : run\.ranWith\);/);
  assert.equal((chatRun.match(/<RanWithLine ran=\{job\?\.ranWith \?\? m\.ranWith\} apart \/>/g) ?? []).length, 2);
  assert.match(chatRun, /<WillRunWith own=\{rowsFrom\(m\.jobVars \?\? job\?\.jobVars\)\} apart \/>/);
  // (While a card waits, its CardVars says the variables once, with the project's own counted apart under them.)
  assert.match(runVars, /<RanWithLine ran=\{ran\} will apart \/>/);
});

test('"From the project" keeps a project variable the job overrode, struck through, with the value the job used', () => {
  const ran = { env: null, vars: [
    { name: 'DATA_DIR', value: '/d', from: 'project' },
    { name: 'WANDB_MODE', value: 'offline', from: 'job', replaced: 'project', replacedValue: 'online' },
    { name: 'CUDA_VISIBLE_DEVICES', value: '', from: 'job' },
  ] };
  const from = fromProject(ran);
  assert.deepEqual(from.vars.map((v) => v.name), ['DATA_DIR', 'WANDB_MODE'], 'its own new one stays out; the overridden one stays in');
  assert.equal(overriddenCount(from), 1);
  const [plain, over] = ranWithList(from);
  assert.equal(plain.overridden, undefined);
  assert.deepEqual(over, { name: 'WANDB_MODE', value: 'online', secret: false, note: 'overridden by this job', overridden: { by: 'offline' } });
  // Secrets stay dots on both sides; a run from before the project's value was kept shows its name only.
  const secret = ranWithList(fromProject({ vars: [{ name: 'HF_TOKEN', secret: true, from: 'job', replaced: 'project', replacedSecret: true }] }))[0];
  assert.deepEqual(secret, { name: 'HF_TOKEN', value: '••••••', secret: true, note: 'secret, overridden by this job', overridden: { by: '••••••' } });
  assert.equal(ranWithList(fromProject({ vars: [{ name: 'MODE', value: 'x', from: 'job', replaced: 'project' }] }))[0].value, null);
  assert.deepEqual(ranWithList(fromProject({ vars: [{ name: 'MODE', value: 'x', from: 'job', replaced: '.env' }] }))[0].note, 'from the .env file, overridden by this job');
  assert.equal(fromProject(null), null);
  // A queued job's preview says the same, from the project's settings now.
  const preview = fromProject(previewRanWith(null, { vars: [{ name: 'WANDB_MODE', value: 'online', secret: false }] }, [{ name: 'WANDB_MODE', value: 'offline' }]));
  assert.deepEqual(ranWithList(preview), [over]);
  // The fold still shows when the overridden one is all it has: it counts as one of its variables.
  assert.equal(preview.vars.length, 1);
  const fold = console_.slice(console_.indexOf('function RunDetails'), console_.indexOf('const TabContents'));
  assert.match(fold, /const vars = ran\?\.vars\?\.length \?\? 0;/);
  assert.match(fold, /if \(!vars && !deps\) return null;/);
  // Drawn dimmed and struck through, with the job's value in the hover text.
  assert.match(runVars, /className=\{v\.overridden \? 'ran-with-overridden' : undefined\}/);
  assert.match(runVars, /This job sets \$\{v\.name\}=\$\{v\.overridden\.by\}/);
  assert.match(css, /\.ran-with-overridden \.ran-with-value, \.ran-with-overridden \.ran-with-secret \{ text-decoration: line-through; \}/);
});
