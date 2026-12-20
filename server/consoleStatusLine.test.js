// Run with: npm test
// The Console's status line (web/src/ConsoleStatus.jsx, resources.js, environment.js): one thin line under the row of
// tabs, there whatever tab is on show (also when the Console is empty), with the computer's memory, CPU and graphics card
// right now, each part in the warning colour when it runs low, and the Python environment jobs run in, with Change; a
// shorter one on a phone. And a run's own variables and what it ran in, shown with its command (Console.jsx), not on the
// row of buttons and not in a fold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { busyCpu, lowGpu, statusParts } from '../web/src/resources.js';
import { changeEnvTitle, runsInBrief } from '../web/src/environment.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const console_ = read('Console.jsx');
const window_ = read('ConsoleWindow.jsx');
const css = read('styles.css');

const GB = 1024 ** 3;
const r = (extra = {}) => ({ memory: { total: 15.2 * GB, available: 11.6 * GB }, cpu: { busy: 2, cores: 8 }, gpus: [{ name: 'RTX', used: 0.6 * GB, total: 8 * GB, busy: 8 }], ...extra });
const texts = (parts) => parts.map((p) => p.text).join(' · ');

test('the status line\'s words: free memory, CPU and graphics card, shorter on a phone', () => {
  assert.equal(texts(statusParts(r())), 'Memory 11.6/15.2 GB free · CPU 2% · GPU 7.4/8 GB free, 8%');
  assert.equal(texts(statusParts(r(), { short: true })), 'Memory 11.6 GB free · CPU 2% · GPU 7.4 GB free');
  // No graphics card: no GPU part. Several: numbered.
  assert.equal(texts(statusParts(r({ gpus: [] }))), 'Memory 11.6/15.2 GB free · CPU 2%');
  const two = r({ gpus: [{ used: GB, total: 8 * GB, busy: null }, { used: 2 * GB, total: 8 * GB, busy: 50 }] });
  assert.equal(texts(statusParts(two)), 'Memory 11.6/15.2 GB free · CPU 2% · GPU 1 7/8 GB free · GPU 2 6/8 GB free, 50%');
  // CPU not measured yet: left out. Nothing known yet: nothing.
  assert.equal(texts(statusParts(r({ cpu: { busy: null, cores: 8 }, gpus: [] }))), 'Memory 11.6/15.2 GB free');
  assert.deepEqual(statusParts(null), []);
});

test('each part turns to the warning colour when it runs low, saying why', () => {
  assert.ok(statusParts(r()).every((p) => !p.low && !p.title));
  const low = statusParts(r({ memory: { total: 16 * GB, available: 0.8 * GB }, cpu: { busy: 95, cores: 8 }, gpus: [{ used: 7.5 * GB, total: 8 * GB, busy: 99 }] }));
  assert.deepEqual(low.map((p) => [p.key, p.low]), [['memory', true], ['cpu', true], ['gpu0', true]]);
  assert.match(low[0].title, /low on memory/);
  assert.match(low[1].title, /CPU is nearly fully busy/);
  assert.match(low[2].title, /graphics card is nearly out of memory/);
  assert.equal(busyCpu({ cpu: { busy: 89 } }), false);
  assert.equal(busyCpu({ cpu: { busy: 90 } }), true);
  assert.equal(busyCpu({ cpu: { busy: null } }), false);
  assert.equal(lowGpu({ used: 7 * GB, total: 8 * GB }), false);
  assert.equal(lowGpu({ used: 7.3 * GB, total: 8 * GB }), true);
  assert.equal(lowGpu(null), false);
});

test('what jobs run in, in a few words', () => {
  assert.deepEqual(runsInBrief(null), { text: 'none picked', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'conda', name: 'fit', found: true, prefix: '/c/envs/fit' } }), { text: 'conda environment “fit”', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'conda', name: 'fit', found: true } }, { short: true }), { text: 'conda “fit”', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'venv', folder: '.venv', found: false } }), { text: 'virtual environment “.venv”, not found', warn: true });
  assert.deepEqual(runsInBrief({ effective: { kind: 'uv', guessed: true } }), { text: 'uv (a guess)', warn: false });
});

test('a project that is not Python says so on the status line, instead of "none picked" as if one were missing', () => {
  const node = { effective: null, python: false, saved: null, guess: { kind: 'none' } };
  assert.deepEqual(runsInBrief(node), { text: 'none (not a Python project)', warn: false });
  assert.deepEqual(runsInBrief(node, { short: true }), { text: 'none', warn: false });
  // Python files but nothing picked: still "none picked".
  assert.deepEqual(runsInBrief({ ...node, python: true }), { text: 'none picked', warn: false });
  // "Change" opens a window with only the variables there, and its hover text says so.
  assert.match(changeEnvTitle(node), /^Set the variables .*no Python environment to pick/);
  assert.match(changeEnvTitle({ ...node, python: true }), /^Pick which Python environment/);
  assert.match(changeEnvTitle(null), /^Pick which Python environment/, 'still loading: the usual words');
});

test('the status line sits right under the row of tabs, whatever tab is on show, and nowhere else', () => {
  const body = console_.slice(console_.indexOf('<div className="console-body">'));
  const bar = body.indexOf('<div className="term-bar">');
  const status = body.indexOf('<ConsoleStatus ');
  const view = body.indexOf('<div className="console-view">');
  assert.ok(bar >= 0 && status > bar && view > status, 'between the tab bar and the view');
  // Not inside a half (so the empty Console has it too), and the empty Console's own text has nothing more.
  const empty = console_.slice(console_.indexOf('Nothing in the Console yet.'), console_.indexOf("{h.view === 'tab' && !shown && isSplit(state)"));
  assert.doesNotMatch(empty, /TechDetails|RunDetails|Resources|RunsIn|ConsoleStatus/);
  // Not in "Technical details" (gone) nor the phone's "Queue and settings".
  assert.doesNotMatch(console_, /TechDetails|Technical details/);
  assert.doesNotMatch(window_.slice(window_.indexOf('function QueueAndSettings')), /<Resources |<RunsIn/);
  // Colours in CSS variables; a phone keeps each part to one short line so the job stays in view.
  assert.match(css, /--c-console-status-low: var\(--c-resources-low\);/);
  assert.match(css, /\.console-status \.low, \.console-status-warn \{ color: var\(--c-console-status-low\);/);
  assert.match(css, /\.console-status\.short \{ gap: 0 10px; font-size: 11\.5px; \}/);
  assert.match(css, /\.console-status\.short > \* \{ max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(css, /:is\(\.console-win-intro, \.console-status:not\(\.low\),/, 'it makes way while a new job is typed on a phone');
});

test('a run\'s own variables are with its command, not on its row of buttons', () => {
  const top = console_.slice(console_.indexOf('className="console-run-top"'), console_.indexOf('</div>\n      {error && <span className="error small">', console_.indexOf('className="console-run-top"')));
  assert.doesNotMatch(top, /EnvLine|RanIn|ownEnv/);
  const head = console_.slice(console_.indexOf('<div className="console-run-head">'), console_.indexOf('{queued ? (\n        <p className="console-empty'));
  assert.match(head, /<EnvLine ran=\{run\.ranWith\} \/>/, '"ran with" once it started');
  assert.match(head, /<WillEnvLine own=\{rowsFrom\(run\.jobVars\)\} \/>/, '"will run with" while it waits');
  assert.match(head, /<RanIn run=\{run\} queued=\{queued\} \/>/);
});

test('drawn: the status line, full and short, warning when low, with the Python environment', async (t) => {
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
    const { ConsoleStatus } = await server.ssrLoadModule('/web/src/ConsoleStatus.jsx');
    const { EnvLine } = await server.ssrLoadModule('/web/src/RunVars.jsx');
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = (props) => renderToStaticMarkup(createElement(ConsoleStatus, props));
    const text = (h) => h.replace(/<[^>]+>/g, '');

    const full = html({ resources: r() });
    assert.match(full, /^<div class="console-status small"/);
    assert.match(text(full), /Memory 11\.6\/15\.2 GB free · CPU 2% · GPU 7\.4\/8 GB free, 8%/);
    assert.doesNotMatch(full, /class="low"|⚠/);
    const short = html({ resources: r(), short: true });
    assert.match(short, /^<div class="console-status small short"/);
    assert.match(text(short), /Memory 11\.6 GB free · CPU 2% · GPU 7\.4 GB free/);
    const low = html({ resources: r({ memory: { total: 16 * GB, available: 0.5 * GB } }) });
    assert.match(low, /^<div class="console-status small low"/);
    assert.match(low, /<span class="low" title="Your computer is running low on memory[^"]*">Memory 0\.5\/16 GB free<\/span>/);
    // Nothing known yet (before the first numbers and the environment arrive): nothing drawn.
    assert.equal(html({ resources: null }), '');

    // The run's own variables, on the amber line the chat's cards use.
    const vars = renderToStaticMarkup(createElement(EnvLine, { ran: { env: 'conda environment “fit”', vars: [{ name: 'WANDB_MODE', value: 'offline', from: 'job' }, { name: 'DATA', value: '/d', from: 'project' }] } }));
    assert.match(vars, /class="run-env small"/);
    assert.match(vars, /<span class="run-env-label">Variables<\/span>/);
    assert.match(vars, /WANDB_MODE=offline/);
    assert.doesNotMatch(vars, /DATA=/, 'only its own');

    // What it ran in, as a small label beside its version; nothing when the project has none set.
    const { RanIn } = await server.ssrLoadModule('/web/src/Console.jsx');
    const ranIn = renderToStaticMarkup(createElement(RanIn, { run: { ranWith: { env: 'conda environment “fit”', vars: [] } } }));
    assert.equal(ranIn, '<span class="console-ran-in" title="It ran in the project&#x27;s Python environment: conda environment “fit”">conda environment “fit”</span>');
    assert.equal(renderToStaticMarkup(createElement(RanIn, { run: { ranWith: { env: null, vars: [] } } })), '');
  } finally {
    await server.close();
  }
});
