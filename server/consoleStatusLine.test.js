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
import { busyCpu, gbText, lowGpu, statusParts } from '../web/src/resources.js';
import { changeEnvTitle, runsInBrief, runsTitle } from '../web/src/environment.js';

const read = (name) => readFileSync(new URL(`../web/src/${name}`, import.meta.url), 'utf8');
const console_ = read('Console.jsx');
const window_ = read('ConsoleWindow.jsx');
const css = read('styles.css');

const GB = 1024 ** 3;
const r = (extra = {}) => ({ memory: { total: 15.2 * GB, available: 11.6 * GB }, cpu: { busy: 2, cores: 8 }, gpus: [{ name: 'RTX', used: 0.6 * GB, total: 8 * GB, busy: 8 }], ...extra });
const texts = (parts) => parts.map((p) => p.text).join(' · ');

test('the status line\'s words: used/total, one decimal, no GPU utilization, shorter on a phone', () => {
  assert.equal(texts(statusParts(r())), 'RAM 3.6/15.2 GB · CPU 2% · VRAM 0.6/8.0 GB');
  assert.equal(texts(statusParts(r(), { short: true })), 'RAM 3.6/15.2 GB · CPU 2% · VRAM 0.6/8.0 GB', 'the totals stay when they fit');
  // No graphics card: no VRAM part. Several: numbered, and a phone drops the totals when the line would be too long.
  assert.equal(texts(statusParts(r({ gpus: [] }))), 'RAM 3.6/15.2 GB · CPU 2%');
  const two = r({ gpus: [{ used: GB, total: 8 * GB, busy: null }, { used: 2 * GB, total: 8 * GB, busy: 50 }] });
  assert.equal(texts(statusParts(two)), 'RAM 3.6/15.2 GB · CPU 2% · VRAM 1 1.0/8.0 GB · VRAM 2 2.0/8.0 GB');
  assert.equal(texts(statusParts(two, { short: true })), 'RAM 3.6 GB · CPU 2% · VRAM 1 1.0 GB · VRAM 2 2.0 GB');
  // Whole numbers keep their decimal; used is never wider than the total.
  assert.equal(texts(statusParts(r({ memory: { total: 16 * GB, available: 13 * GB }, gpus: [] }))), 'RAM 3.0/16.0 GB · CPU 2%');
  // CPU not measured yet: left out. Nothing known yet: nothing.
  assert.equal(texts(statusParts(r({ cpu: { busy: null, cores: 8 }, gpus: [] }))), 'RAM 3.6/15.2 GB');
  assert.deepEqual(statusParts(null), []);
  // The used number's box is as wide as the total's text; CPU has room for 100.
  const [ram, cpu, vram] = statusParts(r());
  assert.deepEqual([ram.width, cpu.width, vram.width], [4, 3, 3]);
  assert.equal(statusParts(r({ memory: { total: 100 * GB, available: 50 * GB } }))[0].width, 5);
  assert.equal(gbText(3 * GB), '3');
  assert.equal(gbText(3 * GB, { fixed: true }), '3.0');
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
  const py = 'Python for jobs:';
  assert.deepEqual(runsInBrief(null), { label: py, text: 'none picked', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'conda', name: 'fit', found: true, prefix: '/c/envs/fit' } }), { label: py, text: 'conda environment “fit”', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'conda', name: 'fit', found: true } }, { short: true }), { label: 'Python:', text: 'conda “fit”', warn: false });
  assert.deepEqual(runsInBrief({ effective: { kind: 'venv', folder: '.venv', found: false } }), { label: py, text: 'virtual environment “.venv”, not found', warn: true });
  assert.deepEqual(runsInBrief({ effective: { kind: 'uv', guessed: true } }), { label: py, text: 'uv (a guess)', warn: false });
});

const notPy = (tools) => ({ effective: null, python: false, saved: null, guess: { kind: 'none' }, tools });

test('a project that is not Python never says "Python: none": it shows its own toolchain, or no line', () => {
  const cases = [
    [{ label: 'Node (npm)' }, 'Node (npm)'],
    [{ label: 'Node (pnpm)' }, 'Node (pnpm)'],
    [{ label: 'Rust (Cargo)' }, 'Rust (Cargo)'],
    [{ label: 'Go' }, 'Go'],
    [{ label: 'C/C++ (CMake, vcpkg)' }, 'C/C++ (CMake, vcpkg)'],
  ];
  for (const [tool, text] of cases) {
    assert.deepEqual(runsInBrief(notPy([tool])), { label: 'Runs with:', text, warn: false });
    assert.deepEqual(runsInBrief(notPy([tool]), { short: true }), { label: 'Runs:', text, warn: false });
    assert.doesNotMatch(runsTitle(notPy([tool])), /Python environment/);
  }
  assert.equal(runsInBrief(notPy([{ label: 'Node (npm)' }, { label: 'Rust (Cargo) in native/' }])).text, 'Node (npm), Rust (Cargo) in native/');
  assert.equal(runsInBrief(notPy([{ label: 'Rust (Cargo) in native/' }]), { short: true }).text, 'Rust (Cargo)', 'a phone drops the folder');
  assert.equal(runsInBrief(notPy([])), null, 'nothing known: no line');
  assert.equal(runsInBrief(notPy(undefined)), null);
  assert.match(runsTitle(notPy([{ label: 'Node (npm)' }])), /isn't Python.*Node \(npm\)/);
  // Python files but nothing picked: still "none picked".
  assert.deepEqual(runsInBrief({ ...notPy([]), python: true }), { label: 'Python for jobs:', text: 'none picked', warn: false });
  // "Change" opens a window with only the variables there, and its hover text says so.
  assert.match(changeEnvTitle(notPy([])), /^Set the variables .*no Python environment to pick/);
  assert.match(changeEnvTitle({ ...notPy([]), python: true }), /^Pick which Python environment/);
  assert.match(changeEnvTitle(null), /^Pick which Python environment/, 'still loading: the usual words');
});

test('a project with Python and another toolchain shows both, as what jobs run with', () => {
  const mixed = { effective: { kind: 'uv' }, python: true, tools: [{ label: 'Node (npm) in web/' }] };
  assert.deepEqual(runsInBrief(mixed), { label: 'Runs with:', text: 'Python (uv), Node (npm) in web/', warn: false });
  assert.deepEqual(runsInBrief(mixed, { short: true }), { label: 'Runs:', text: 'Python (uv), Node (npm)', warn: false });
  assert.equal(runsInBrief({ ...mixed, effective: { kind: 'conda', name: 'x', found: false } }).warn, true);
  assert.equal(runsInBrief({ ...mixed, effective: null }).text, 'Python (none picked), Node (npm) in web/');
  assert.match(runsTitle(mixed), /Python environment.*: uv\. Its other tools: Node \(npm\) in web\//);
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
  assert.match(css, /\.console-status-num \{ display: inline-block; text-align: right; \}/);
  assert.match(css, /\.console-status-load \{ font-variant-numeric: tabular-nums;/);
  assert.match(css, /\.console-status\.short \{ gap: 0 10px; font-size: 11\.5px; \}/);
  assert.match(css, /\.console-status\.short > \* \{ max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(css, /:is\(\.console-win-intro, \.console-status:not\(\.low\),/, 'it makes way while a new job is typed on a phone');
});

test('a run\'s own variables are with its command, not on its row of buttons', () => {
  const top = console_.slice(console_.indexOf('className="console-run-top"'), console_.indexOf('</div>\n      {error && <span className="error small">', console_.indexOf('className="console-run-top"')));
  assert.doesNotMatch(top, /EnvLine|RanIn|ownEnv/);
  const head = console_.slice(console_.indexOf('<div className="console-run-head">'), console_.indexOf('<JobOutput'));
  assert.match(head, /<RanWith ran=\{run\.ranWith\} deps=\{run\.deps\} \/>/, '"Ran with" once it started');
  assert.match(head, /<RanWith will own=\{rowsFrom\(run\.jobVars\)\} deps=\{run\.deps\} \/>/, '"Will run with" while it waits');
  assert.doesNotMatch(head, /<RanIn /, 'what it ran in is in that block, not on the commit line');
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
    assert.match(text(full), /RAM 3\.6\/15\.2 GB · CPU 2% · VRAM 0\.6\/8\.0 GB/);
    assert.doesNotMatch(full, /class="low"|⚠/);
    const short = html({ resources: r(), short: true });
    assert.match(short, /^<div class="console-status small short"/);
    assert.match(text(short), /RAM 3\.6\/15\.2 GB · CPU 2% · VRAM 0\.6\/8\.0 GB/);
    const low = html({ resources: r({ memory: { total: 16 * GB, available: 0.5 * GB } }) });
    assert.match(low, /^<div class="console-status small low"/);
    assert.match(low, /<span class="low" title="Your computer is running low on memory[^"]*">RAM <span class="console-status-num" style="min-width:4ch">15\.5<\/span>\/16\.0 GB<\/span>/);
    assert.match(full, /<span class="console-status-num" style="min-width:3ch">2<\/span>%/);
    // Nothing known yet (before the first numbers and the environment arrive): nothing drawn.
    assert.equal(html({ resources: null }), '');

    // The run's own variables, on the amber line the chat's cards use.
    const vars = renderToStaticMarkup(createElement(EnvLine, { ran: { env: 'conda environment “fit”', vars: [{ name: 'WANDB_MODE', value: 'offline', from: 'job' }, { name: 'DATA', value: '/d', from: 'project' }] } }));
    assert.match(vars, /class="run-env small"/);
    assert.match(vars, /<span class="run-env-label">Variables<\/span>/);
    assert.match(vars, /WANDB_MODE=offline/);
    assert.doesNotMatch(vars, /DATA=/, 'only its own');

    // What the next run will run in, as a small label beside the branch in its draft; nothing when the project has none set.
    const { RanIn } = await server.ssrLoadModule('/web/src/Console.jsx');
    const ranIn = renderToStaticMarkup(createElement(RanIn, { run: { ranWith: { env: 'conda environment “fit”', vars: [] } } }));
    assert.equal(ranIn, '<span class="console-ran-in" title="It ran in the project&#x27;s Python environment: conda environment “fit”">conda environment “fit”</span>');
    assert.equal(renderToStaticMarkup(createElement(RanIn, { run: { ranWith: { env: null, vars: [] } } })), '');
  } finally {
    await server.close();
  }
});
