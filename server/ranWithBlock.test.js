// Run with: npm test
// A started or queued run's whole environment, said once, in one "Ran with" block ("Will run with" while it waits) at the
// top of the run, above its output, the same in the Console and on a chat's command card (web/src/RanWith.jsx, its words
// in web/src/techDetails.js): a summary line with what it ran in, its own variables in amber (the first few, then "+N
// more") and the other projects' coloured tags, and under it a fold with every variable and each other project in full.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FEW_OWN, ranWithParts, ranWithRestWords, ranWithTitle } from '../web/src/techDetails.js';
import { usedTags } from '../web/src/runDeps.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const console_ = read('Console.jsx');
const chatRun = read('ChatRun.jsx');
const block = read('RanWith.jsx');
const css = read('styles.css');

const own = (name, value, more = {}) => ({ name, value, from: 'job', ...more });
const proj = (name, value) => ({ name, value, from: 'project' });
const DEP = { path: '/w/bike-fit', name: 'bike-fit', eco: ['python'], use: 'feature/x', sha: 'abcdef1234' };

test('what the summary line shows, and whether a fold has anything more', () => {
  const ran = { env: 'conda environment “fit”', vars: [own('WANDB_MODE', 'offline', { replaced: 'project', replacedValue: 'online' }), proj('DATA_DIR', '/d')] };
  assert.deepEqual(ranWithParts(ran, [DEP]), {
    env: 'conda environment “fit”', own: 1, shown: 1, more: 0, fromProject: 1, overridden: 1, deps: 1, warned: false, fold: true, empty: false,
  });
  // An overlay says so, as the commit line's label did.
  assert.equal(ranWithParts({ env: 'uv', overlay: true, vars: [] }).env, 'uv + this branch’s own packages');
  // Many of its own: the first few, the rest in the fold.
  const many = { env: null, vars: ['A', 'B', 'C', 'D', 'E'].map((n) => own(n, '1')) };
  assert.equal(FEW_OWN, 3);
  assert.deepEqual([ranWithParts(many).shown, ranWithParts(many).more, ranWithParts(many).fold], [3, 2, true]);
  // Nothing beyond the summary line (only what it ran in and its own few variables): no fold.
  assert.equal(ranWithParts({ env: 'uv', vars: [own('A', '1'), own('B', '2')] }).fold, false);
  assert.equal(ranWithParts({ env: 'uv', vars: [] }).fold, false);
  // Another project is always worth the fold (its ecosystem, commit and any warning are only there).
  assert.equal(ranWithParts({ env: null, vars: [] }, [DEP]).fold, true);
  assert.equal(ranWithParts(null, [{ ...DEP, warning: 'its folder is on another branch now' }]).warned, true);
  // Nothing at all: nothing to show.
  assert.equal(ranWithParts(null).empty, true);
  assert.equal(ranWithParts({ env: null, vars: [] }, []).empty, true);
});

test('the words at the end of the summary line and its hover text', () => {
  assert.equal(ranWithRestWords({ fromProject: 0 }), '');
  assert.equal(ranWithRestWords({ fromProject: 1 }), '+ 1 project variable');
  assert.equal(ranWithRestWords({ fromProject: 4 }), '+ 4 project variables');
  assert.match(ranWithTitle(), /^What this ran with: .* the other projects it used\.$/);
  assert.doesNotMatch(ranWithTitle(), /Click/, 'no fold: nothing to click');
  assert.match(ranWithTitle({ fold: true, will: true }), /^What this will run with: .* will use\. Click to see every variable it will run with, the project's too, and which branch and commit of each other project\.$/);
  assert.match(ranWithTitle({ fold: true, overridden: 1 }), /the project's value is struck through and the run's follows it\.$/);
});

test('under a "Ran with" heading, another project\'s tag leaves out "used"', () => {
  assert.equal(usedTags([DEP])[0].label, 'used bike-fit · feature/x', 'unchanged elsewhere');
  assert.equal(usedTags([DEP], [], { bare: true })[0].label, 'bike-fit · feature/x');
  assert.match(usedTags([DEP], [], { will: true })[0].title, /^This will run with bike-fit: /);
});

test('the Console and the chat\'s cards use the one block, and nothing is listed twice', () => {
  // Console: in the run's head, above the output, built from the preview while it waits; no label on the commit line
  // and no fold under the output any more. A terminal tab has the same block.
  const view = console_.slice(console_.indexOf('function TabView'), console_.indexOf('export function RanIn('));
  assert.match(view, /\{queued \? <RanWith will own=\{rowsFrom\(run\.jobVars\)\} deps=\{run\.deps\} \/> : <RanWith ran=\{run\.ranWith\} deps=\{run\.deps\} \/>\}/);
  assert.ok(view.indexOf('<RanWith ') < view.indexOf('<JobOutput'), 'above the output');
  const terminal = console_.slice(console_.indexOf('function TerminalTab'), console_.indexOf('function TerminalCommands'));
  assert.match(terminal, /<RanWith ran=\{run\.ranWith\} deps=\{run\.deps\} label=\{running \? 'Runs with' : null\} \/>/);
  for (const part of [view, terminal]) {
    for (const gone of ['<RanIn', '<EnvLine', '<WillEnvLine', '<UsedTags', '<RunDepsLine', '<RunDetails']) assert.ok(!part.includes(gone), `${gone} gone`);
  }
  assert.doesNotMatch(console_, /function RunDetails|console-tech/);
  // The next run's draft keeps its own setup (not part of this block).
  assert.match(console_, /<RanIn run=\{latest\} queued \/>/);
  // Chat: a card approved or waiting in the queue says what it will run with, one that ran what it ran with.
  assert.match(chatRun, /<RanWith will own=\{rowsFrom\(m\.jobVars \?\? job\?\.jobVars\)\} deps=\{m\.deps \?\? job\?\.deps\} \/>/);
  assert.equal((chatRun.match(/<RanWith ran=\{job\?\.ranWith \?\? m\.ranWith\} deps=\{job\?\.deps \?\? m\.deps\} \/>/g) ?? []).length, 2, 'a command\'s card and a later card');
  assert.doesNotMatch(chatRun, /<UsedTags|<EnvLine|<WillEnvLine|<RanWithLine|<WillRunWith/);
  // Only a card waiting for the person keeps its own editor and the other projects' pickers.
  assert.match(chatRun, /\{asking \? <CardVars rows=\{ownVars\}/);
  assert.match(chatRun, /\{asking && \(\n\s+<RunDepsLine deps=\{m\.deps \?\? job\?\.deps\} branch=\{on\}/);
  // The fold is remembered open or closed for every run, as before.
  assert.match(block, /useState\(\(\) => techOpenAtFirst\(\) \|\| parts\.warned\)/);
  assert.match(block, /rememberTechOpen\(now\);/);
  // A small card, as the branch panel's, its colours in CSS variables.
  assert.match(css, /\.ran-with-block \{ [^}]*background: var\(--c-ran-with-bg\);/);
  assert.match(css, /--c-ran-with-bg: var\(--c-card-bg\);/);
  assert.match(css, /\.ran-with-more \{ [^}]*color: var\(--c-ran-with-more\);/);
});

test('drawn: the block\'s summary line and its fold', async (t) => {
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
  const kept = new Map();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) } });
  try {
    const { RanWith } = await server.ssrLoadModule('/web/src/RanWith.jsx');
    const { RunMessage, LaterMessage } = await server.ssrLoadModule('/web/src/ChatRun.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (props) => renderToStaticMarkup(createElement(RanWith, props));
    const text = (h) => h.replace(/<[^>]+>/g, '');

    const ran = { env: 'conda environment “fit”', vars: [proj('DATA_DIR', '/d'), own('WANDB_MODE', 'offline', { replaced: 'project', replacedValue: 'online' })] };
    // Folded (as the person left it): one summary line, in order, and no list.
    const folded = html({ ran, deps: [DEP] });
    assert.match(folded, /^<details class="ran-with-block small"><summary class="ran-with-line" title="[^"]+"><span class="ran-with-head">Ran with<\/span><span class="ran-with-env">conda environment “fit”<\/span><span class="run-env-var"><code>WANDB_MODE=offline<\/code><span class="run-env-note muted">\(instead of the project’s “online”\)<\/span><\/span><span class="used-tags"><span class="used-tag"[^>]*>bike-fit · feature\/x<\/span><\/span><span class="ran-with-rest muted">\+ 1 project variable<\/span><\/summary><\/details>$/);
    assert.doesNotMatch(folded, /DATA_DIR|ran-with-all/, 'the project\'s own only in the fold');
    // Open: every variable merged in one list (the replaced value struck through), then the other project in full.
    kept.set('branch-space-console-tech-open', '1');
    const open = html({ ran, deps: [DEP] });
    assert.match(open, /<details class="ran-with-block small" open="">/);
    assert.match(open, /<div class="ran-with-all"><ul class="ran-with-list"><li><code>DATA_DIR<\/code> = <span class="ran-with-value">\/d<\/span><\/li><li><code>WANDB_MODE<\/code> = <span class="ran-with-was"[^>]*>online<\/span>/);
    assert.match(text(open), /Ran with bike-fit \(Python\): branch feature\/x \(abcdef1\)/);
    kept.clear();
    // A warning about another project opens the fold at first, so it isn't missed.
    const warned = html({ ran: null, deps: [{ ...DEP, warning: 'bike-fit’s folder is on another branch now' }] });
    assert.match(warned, /open=""/);
    assert.match(warned, /bike-fit’s folder is on another branch now/);

    // Many of its own: the first three, then "+2 more"; all five in the fold.
    const many = html({ ran: { env: null, vars: ['A', 'B', 'C', 'D', 'E'].map((n) => own(n, '1')) } });
    assert.deepEqual([...many.matchAll(/<code>([A-E])=1<\/code>/g)].map((m) => m[1]), ['A', 'B', 'C']);
    assert.match(many, /<span class="ran-with-more">\+2 more<\/span>/);
    // Nothing beyond the summary line: no fold, no marker to click.
    const plain = html({ ran: { env: 'uv', overlay: true, vars: [own('SEED', '3')] } });
    assert.match(plain, /^<div class="ran-with-block small"><div class="ran-with-line" title="[^"]+"><span class="ran-with-head">Ran with<\/span><span class="ran-with-env">uv \+ this branch’s own packages<\/span><span class="run-env-var"><code>SEED=3<\/code><\/span><\/div><\/div>$/);
    assert.equal(html({ ran: { env: null, vars: [] }, deps: [] }), '', 'nothing to say: nothing drawn');
    // Queued: "Will run with", from its own rows (and the project's setup once known).
    const will = html({ will: true, own: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }] });
    assert.match(will, /<span class="ran-with-head">Will run with<\/span><span class="run-env-var"><code>CUDA_VISIBLE_DEVICES=<\/code><span class="run-env-note muted">\(empty\)<\/span>/);
    assert.match(html({ ran, label: 'Runs with' }), /<span class="ran-with-head">Runs with<\/span>/);

    // The chat's cards: the block right under the command, once, waiting in the queue or after it ran.
    const card = (m, C = RunMessage) => renderToStaticMarkup(createElement(C, { m: { id: 'm1', role: 'run', command: 'python train.py', branch: 'main', ...m }, branch: 'main', defaultBranch: 'main', onRun: () => {}, onKeep: () => {} }));
    const queued = card({ status: 'queued', jobId: 'j1', job: true, jobVars: [{ name: 'MODE', value: 'fast', secret: false }], deps: [DEP] });
    assert.match(queued, /python train\.py<\/code><\/div><details class="ran-with-block small"><summary[^>]*><span class="ran-with-head">Will run with<\/span><span class="run-env-var"><code>MODE=fast<\/code><\/span><span class="used-tags">/);
    assert.equal((text(queued).match(/bike-fit/g) ?? []).length, 1, 'the other project once');
    assert.doesNotMatch(queued, /run-deps|run-env-label|Runs in:/);
    const done = card({ status: 'done', jobId: 'j1', ranWith: ran, deps: [DEP] });
    assert.match(done, /<span class="ran-with-head">Ran with<\/span><span class="ran-with-env">conda environment “fit”<\/span>/);
    assert.equal((text(done).match(/WANDB_MODE/g) ?? []).length, 1);
    assert.doesNotMatch(done, /used bike-fit|run-deps|run-env-label|Ran in:/);
    const later = card({ status: 'done', jobId: 'j2', ranWith: ran, deps: [DEP] }, LaterMessage);
    assert.match(later, /<span class="ran-with-head">Ran with<\/span>/);
    assert.doesNotMatch(later, /used bike-fit|run-deps|run-env-label|Ran in:/);
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else delete globalThis.localStorage;
    await server.close();
  }
});
