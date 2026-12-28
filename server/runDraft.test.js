// Run with: npm test
// A Console job's next run, set up in a draft "Run N+1 (new)" tab (web/src/runDraft.js, RunDraft and TabView in
// web/src/Console.jsx): picking "Run again on another branch…", "Edit and run again…", or "Run again" when it asks for
// a slot first, adds the draft tab to the row of runs and shows only the setup, in a card, in place of the old output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DRAFT, DROPPED_FOR, draftLabel, draftRunnable, dropDraft, droppedWords, openDraft, undoDraft } from '../web/src/runDraft.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const console_ = read('Console.jsx');
const css = read('styles.css');
const tabView = console_.slice(console_.indexOf('function TabView('), console_.indexOf('export function RanIn('));

test('a way to run it again opens a draft that remembers the run on show before, for Cancel', () => {
  const d = openDraft(null, { way: 'other' }, 'job-1');
  assert.deepEqual(d, { way: 'other', branch: null, back: 'job-1', key: 1 });
  // The latest run on show (null) comes back as the latest.
  assert.equal(openDraft(null, { way: 'edit' }, null).back, null);
  // The same way again keeps the draft as it is, with what was typed or picked in it.
  const picked = { ...d, branch: 'fix/x' };
  assert.equal(openDraft(picked, { way: 'other' }, DRAFT), picked);
  // Another way starts afresh (a new key, so the form is new) but still goes back to the run on show at first.
  const edit = openDraft(picked, { way: 'edit' }, 'job-2');
  assert.deepEqual(edit, { way: 'edit', branch: null, back: 'job-1', key: 2 });
  // "Run again" asking for a slot: the same branch again shows the same draft, another branch a new one.
  const slots = openDraft(null, { way: 'slots', branch: 'main' }, DRAFT);
  assert.equal(slots.back, null, 'never goes back to the draft itself');
  assert.equal(openDraft(slots, { way: 'slots', branch: 'main' }, DRAFT), slots);
  assert.notEqual(openDraft(slots, { way: 'slots', branch: 'dev' }, DRAFT), slots);
});

test('the draft tab is called after the runs before it, and Run waits for a branch', () => {
  assert.equal(draftLabel(1), 'Run 2 (new)');
  assert.equal(draftLabel(4), 'Run 5 (new)');
  assert.equal(draftRunnable({ way: 'other', branch: null }, false), false, 'no branch picked yet');
  assert.equal(draftRunnable({ way: 'other', branch: 'fix/x' }, false), true);
  assert.equal(draftRunnable({ way: 'other', branch: 'fix/x' }, true), false, 'with several slots the slot rows start it');
  assert.equal(draftRunnable(null, false), false);
});

test('TabView: the draft tab joins the row of runs, hides the old run, and goes once the new run appears', () => {
  // Picking a way sets the draft up and puts it on show; plain "Run again" with one slot still runs at once.
  assert.match(tabView, /const runAgain = \(branch\) => \{[\s\S]*?return pickSlot \? setUp\('slots', branch\) : rerunPicked\(\{ branch \}\);/);
  // (Unless a branch of another project it would use is gone: then the picker shows first, see useRerunPlan.)
  assert.match(tabView, /if \(missing\) \{\n\s+setFixing\(true\);/);
  assert.match(tabView, /onPick=\{\(way\) => \(way === 'same' \? runAgain\(latest\.branch\) : setUp\(way\)\)\}/);
  assert.match(tabView, /setDraft\(\(d\) => openDraft\(d, \{ way, branch \}, picked\)\);\n\s+setPicked\(DRAFT\);/);
  // The row of runs shows with the draft tab even when the job has run once.
  assert.match(tabView, /\{!expanded && \(runs\.length > 1 \|\| drafting\) && \(/);
  assert.match(tabView, /className=\{`console-run-pick draft\$\{onDraft \? ' active' : ''\}`\}\s+onClick=\{\(\) => setPicked\(DRAFT\)\}/);
  // While the draft is on show, none of the old run's head, output or details.
  assert.match(tabView, /\{!expanded && !onDraft && \(\n\s+<div className="console-run-head">/);
  assert.match(tabView, /\{onDraft \? null : queued \? \(/);
  assert.match(tabView, /<div className="console-run-head">[\s\S]*?<RanWith ran=\{run\.ranWith\}[\s\S]*?<\/div>\n\s+\)\}\n\s+\{onDraft \? null/, 'its "Ran with" block is in the head');
  assert.doesNotMatch(tabView, /RunDetails/);
  // The draft is kept (only hidden) while an older run is on show, so edits stay.
  assert.match(tabView, /<RunDraft key=\{draft\.key\} draft=\{draft\} shown=\{onDraft\}/);
  assert.match(css, /\.console-draft\[hidden\] \{ display: none; \}/);
  // Cancel goes back to the run on show before; a new run takes the draft's place.
  assert.match(tabView, /const cancelDraft = \(\) => \{\n\s+setPicked\(draft\?\.back \?\? null\);\n\s+setDraft\(dropDraft\);/);
  assert.match(tabView, /if \(count > seen\.current\) \{\n\s+setPicked\(null\);\n\s+setDraft\(null\);/);
  // Nothing of the old inline pickers is left between the top bar and the run.
  assert.doesNotMatch(console_, /otherBranch|setChoosing|setEditing|console-rerun-pick|console-slot-pick/);
  assert.doesNotMatch(css, /\.console-rerun-pick/);
});

test('Cancel drops the setup but says so, with Undo that brings it back as it was left', () => {
  const d = openDraft(null, { way: 'edit' }, 'job-1');
  const dropped = dropDraft(d);
  assert.deepEqual(dropped, { ...d, dropped: true });
  assert.equal(dropDraft(null), null);
  // Undo: the very same draft (same key, so its form keeps what was typed), no longer dropped.
  assert.deepEqual(undoDraft(dropped), d);
  assert.equal(undoDraft(d), d, 'a draft that is not dropped is left alone');
  // Picking a way again after a Cancel starts a fresh setup (a new key), going back to the run on show.
  const fresh = openDraft(dropped, { way: 'edit' }, 'job-2');
  assert.deepEqual(fresh, { way: 'edit', branch: null, back: 'job-2', key: d.key + 1 });
  assert.equal(droppedWords(1), 'Setup for Run 2 dropped, nothing was started.');
  assert.ok(DROPPED_FOR >= 5000, 'the line stays long enough to be read and undone');
  // In the tab: the dropped draft is no tab of the row of runs, but is kept (hidden) and a line says so, with Undo.
  assert.match(tabView, /const drafting = !!draft && !draft\.dropped && !running;/);
  assert.match(tabView, /\{dropped && !expanded && <DroppedDraft count=\{count\} onUndo=\{undoCancel\} onGone=\{\(\) => setDraft\(null\)\} \/>\}/);
  assert.match(tabView, /\{\(drafting \|\| dropped\) && \(\n\s+<RunDraft key=\{draft\.key\}/);
  assert.match(tabView, /const undoCancel = \(\) => \{\n\s+setDraft\(undoDraft\);\n\s+setPicked\(DRAFT\);/);
  assert.match(console_, /<div className="console-dropped small muted" role="status">[\s\S]*?>Undo<\/button>/);
  assert.match(css, /\.console-dropped \{/);
});

test('in a split Console each half names the job and run it shows (a terminal too)', () => {
  assert.match(tabView, /\{half && <HalfTitle title=\{halfTitle\(tab, jobs, \{ run, draft: onDraft \? draftLabel\(count\) : null \}\)\} \/>\}/);
  const terminal = console_.slice(console_.indexOf('function TerminalTab('), console_.indexOf('function TerminalCommands') > 0 ? console_.indexOf('function TerminalCommands') : undefined);
  assert.match(terminal, /\{half && <HalfTitle title=\{tabTitle\(tab, \[run\]\)\} \/>\}/);
  assert.match(css, /\.console-half-title \{/);
});

test('the draft card: a faint card with a small heading, its colours in variables', () => {
  const rule = css.match(/^\.console-draft \{[^}]*\}/m)[0];
  assert.match(rule, /background: var\(--c-card-bg\)/);
  assert.match(css, /\.console-run-pick\.draft \{[^}]*var\(--c-console-run-draft\)/);
  assert.match(css, /--c-console-run-draft: [^;]+;/);
});

test('drawn: the draft card for each way, with the command, branch, own variables, picker or slot rows', async (t) => {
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
    const { RunDraft } = await server.ssrLoadModule('/web/src/Console.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const latest = { id: 'j1', command: 'python train.py', branch: 'main', status: 'done', jobVars: [{ name: 'WANDB_MODE', value: 'offline', secret: false }] };
    const branches = [{ name: 'main' }, { name: 'fix/x' }];
    const base = { latest, gone: false, branches, defaultBranch: 'main', jobs: [], slots: 1, tabs: [], resources: null, backTo: null, busy: null, startingIn: null, onStartIn() {}, label: 'Run 2 (new)', onBranch() {}, onStart() {}, onCancel() {} };
    const html = (props) => renderToStaticMarkup(createElement(RunDraft, { ...base, ...props }));
    const text = (h) => h.replace(/<[^>]+>/g, '');

    // "Run again on another branch…": the command, the branch picker (only other branches), its own variables, Run and Cancel.
    const other = html({ draft: { way: 'other', branch: null, key: 1 }, shown: true, pickSlot: false });
    assert.match(other, /^<section class="console-draft" aria-label="Run 2 \(new\): set up">/);
    assert.match(other, /<h3>Run again on another branch<\/h3>/);
    assert.match(other, /<code class="msg-run-command">python train\.py<\/code>/);
    assert.match(other, /<select class="console-rerun-on"/);
    assert.match(other, /<option value="fix\/x">/);
    assert.doesNotMatch(other, /<option value="main">/, 'not its own branch');
    assert.match(text(other), /WANDB_MODE=offline/);
    assert.match(other, /<button type="button" class="msg-build primary" disabled=""[^>]*>Run<\/button>/, 'Run waits for a branch');
    assert.match(text(other), /Cancel/);
    // With one slot the Run button is the next step: no hint about slots.
    assert.doesNotMatch(text(other), /then the slot/);
    // Once picked it can run.
    assert.match(html({ draft: { way: 'other', branch: 'fix/x', key: 1 }, shown: true, pickSlot: false }), /<button type="button" class="msg-build primary" title="Run python train\.py on the latest commit of fix\/x">Run<\/button>/);
    // Hidden while an older run is on show.
    assert.match(html({ draft: { way: 'other', branch: null, key: 1 }, shown: false, pickSlot: false }), /^<section class="console-draft" hidden=""/);

    // "Run again on another branch…" with several slots has no Run button: before a branch is picked it says what comes
    // next; once it is, the slot rows start it (and the hint goes).
    const severalOther = html({ draft: { way: 'other', branch: null, key: 1 }, shown: true, pickSlot: true, slots: 2 });
    assert.match(severalOther, /<p class="console-draft-hint muted small">Pick a branch, then the slot to run it in\.<\/p>/);
    assert.match(severalOther, /<select class="console-rerun-on"[^>]*title="[^"]*Pick a branch, then the slot to run it in\./);
    assert.doesNotMatch(severalOther, />Run<\/button>/);
    assert.doesNotMatch(text(html({ draft: { way: 'other', branch: 'fix/x', key: 1 }, shown: true, pickSlot: true, slots: 2 })), /Pick a branch, then the slot/);

    // "Run again" with several slots: its own branch, the slot rows, no Run button.
    const slots = html({ draft: { way: 'slots', branch: 'main', key: 1 }, shown: true, pickSlot: true, slots: 2 });
    assert.match(text(slots), /Will run on main, on its latest commit/);
    assert.match(slots, /class="slot-choice"/);
    assert.doesNotMatch(slots, />Run<\/button>/);

    // "Edit and run again…": the whole form, its command and variables editable.
    const edit = html({ draft: { way: 'edit', branch: null, key: 1 }, shown: true, pickSlot: false });
    assert.match(edit, /<h3>Edit and run again<\/h3>/);
    assert.match(edit, /<textarea[^>]*class="msg-run-command-edit"[^>]*>python train\.py<\/textarea>/);
    assert.match(edit, /value="WANDB_MODE"/);

    // Its branch removed: still only other branches, and the edit form starts on the main line.
    const gone = { ...latest, branch: 'feature/old' };
    const goneOther = html({ latest: gone, gone: true, draft: { way: 'other', branch: null, key: 1 }, shown: true, pickSlot: false });
    assert.match(goneOther, /<option value="main">/);
    assert.doesNotMatch(goneOther, /<option value="feature\/old">/);
    const goneEdit = html({ latest: gone, gone: true, draft: { way: 'edit', branch: null, key: 1 }, shown: true, pickSlot: false });
    assert.match(goneEdit, /<option value="main" selected="">/);
  } finally {
    await server.close();
  }
});
