// Run with: npm test — the phone tour's newer parts (scripts/phone-tour.mjs and its helpers): which screenshots it
// takes (phone and desktop sizes, the keyboard-open shots), its in-page layout checks (scripts/tour-measure.mjs, run
// in a real headless browser on test pages with problems made on purpose, when Chrome or Chromium is there), the
// comparison with an earlier run (scripts/tour-images.mjs), Claude's look (scripts/tour-look.mjs) and the report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseTourArgs, tourJobs, shotFile, SCREENS, STACK_OK, WRAP_OK, report, gallery, findings, lastRun, rememberRun, KEYBOARD_HEIGHT, steadyLive,
  failingChecks, verdict, shortStatus,
} from '../scripts/phone-tour.mjs';
import { measureScript, PROBLEM_KINDS, FAILING_KINDS } from '../scripts/tour-measure.mjs';
import { decodePng, encodePng, comparePictures, compareRuns, describeChange } from '../scripts/tour-images.mjs';
import { lookBatches, lookPrompt, parseLook, lookArgs, lookEnv, LOOK_TOOLS } from '../scripts/tour-look.mjs';
import { screenshot, findBrowser } from '../scripts/screenshot.mjs';
import { stylesScript, compareStyles, compareStyleFolders, STYLE_PROPS } from '../scripts/tour-styles.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `tour-test-${name}-`));

test('the tour takes desktop sizes by default, and only phone sizes with --phone-only', () => {
  const o = parseTourArgs([]);
  assert.deepEqual(o.desktopSizes, [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }]);
  assert.equal(o.phoneOnly, false);
  const screens = [{ name: 'a', steps: [] }, { name: 'b', steps: [], only: 'desktop' }, { name: 'c', steps: [], only: 'phone', typing: { input: 'css:textarea' } }];
  const jobs = tourJobs(screens, o);
  const names = jobs.map((j) => shotFile(j.screen, j.size));
  assert.deepEqual(names, [
    'a-390x844.png', 'c-390x844.png', 'a-360x740.png', 'c-360x740.png',
    'a-1280x800.png', 'b-1280x800.png', 'a-1920x1080.png', 'b-1920x1080.png',
    'c-keyboard-390x844.png', 'c-keyboard-360x740.png',
  ]);
  // Desktop sizes are taken with a mouse, phone sizes with a touch screen.
  assert.ok(jobs.filter((j) => j.size.phone).every((j) => j.size.touch));
  assert.ok(jobs.filter((j) => !j.size.phone).every((j) => !j.size.touch));
  const quick = tourJobs(screens, parseTourArgs(['--phone-only']));
  assert.ok(quick.every((j) => j.size.phone));
  assert.equal(KEYBOARD_HEIGHT, 300);
  // The older --desktop still works (it is the default now); and the new options.
  assert.doesNotThrow(() => parseTourArgs(['--desktop']));
  const p = parseTourArgs(['--desktop-sizes', '1024x768', '--compare', 'old', '--look', '--look-model', 'sonnet']);
  assert.deepEqual(p.desktopSizes, [{ width: 1024, height: 768 }]);
  assert.equal(p.compare, path.resolve('old'));
  assert.equal(p.look, true);
  assert.equal(p.lookModel, 'sonnet');
  assert.throws(() => parseTourArgs(['--compare', 'x', '--no-compare']), /against each other/);
});

test('every screen says what it should show, screens where people type say where, and desktop-only screens exist', () => {
  for (const s of SCREENS) assert.ok(s.shows?.length, `${s.name} says what it should show`);
  const typing = SCREENS.filter((s) => s.typing).map((s) => s.name);
  for (const want of ['chat', 'new-task', 'task-edit', 'console-new-job']) assert.ok(typing.includes(want), `${want} is also taken with the keyboard open`);
  assert.ok(SCREENS.some((s) => s.only === 'desktop' && s.name === 'chat-console'), 'the Console beside the chat, on a desktop');
  assert.ok(STACK_OK.every((sel) => typeof sel === 'string' && sel.length));
  assert.ok(Array.isArray(WRAP_OK) && WRAP_OK.every((sel) => typeof sel === 'string' && sel.length));
});

test('the accounts window is toured as cards: the list, an account waiting for its sign-in, and adding one', () => {
  const screen = (name) => SCREENS.find((s) => s.name === name);
  const window = fs.readFileSync(new URL('../web/src/Accounts.jsx', import.meta.url), 'utf8');
  // What the tour looks for is what the window says (its one-line intro).
  const intro = screen('launcher-accounts')?.shows?.find((t) => !t.startsWith('css:'));
  assert.ok(intro && window.includes(intro), `the accounts window says "${intro}"`);
  assert.ok(screen('launcher-accounts').shows.includes('css:.account-card'));
  assert.ok(screen('launcher-accounts-signin')?.shows.includes('Sign-in not finished'));
  assert.ok(screen('launcher-accounts-signin').situation);
  // The wording and order: a pointer to where a project's account is chosen, a retry for "Couldn't check", a clear
  // name for dropping an unfinished account, those buttons after the steps, and what Done does to a half-set-up one.
  assert.ok(window.includes('Settings → Claude account'), 'it says where a project’s account is chosen');
  assert.ok(window.includes('signedIn === null') && window.includes('Check again'), 'a account that couldn’t be checked can be checked again');
  assert.ok(window.includes('Discard this account') && !window.includes('Don’t add'), 'dropping an unfinished account says what it does');
  assert.ok(window.indexOf('<SignInSteps account={a} />') < window.indexOf('account-after-steps'), 'Check again and Discard come after the steps');
  assert.ok(window.includes('closing the window drops it'), 'Done says what happens to an account not signed in yet');
  assert.ok(screen('launcher-accounts-add')?.typing, 'the new account\'s name is also taken with the keyboard open');
});

test('the tour remembers its last run in its own temporary folder', () => {
  const state = tmp('state');
  const run = tmp('run');
  try {
    assert.equal(lastRun(state), null);
    rememberRun(run, state);
    assert.equal(lastRun(state), run);
    fs.rmSync(run, { recursive: true, force: true });
    assert.equal(lastRun(state), null, 'a folder that is gone is not compared with');
    // A run in another theme is remembered apart, so a light run is never compared with a dark one.
    const light = tmp('run-light');
    rememberRun(light, state, 'circuit-light');
    assert.equal(lastRun(state, 'circuit-light'), light);
    assert.equal(lastRun(state), null);
    rememberRun(run, state, 'space');
    fs.mkdirSync(run, { recursive: true });
    assert.equal(lastRun(state, null), run, 'the default theme named is the same as none');
    assert.equal(lastRun(state, 'circuit-light'), light);
    fs.rmSync(light, { recursive: true, force: true });
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
});

const picture = (width, height, paint) => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set([...paint(x, y), 255], (y * width + x) * 4);
  return { width, height, data };
};

test('pictures are read back as written, and changes are found where they are', () => {
  const a = picture(40, 30, (x, y) => [x * 6, y * 8, 100]);
  const back = decodePng(encodePng(a));
  assert.equal(back.width, 40);
  assert.deepEqual([...back.data], [...a.data]);
  const same = comparePictures(a, back);
  assert.equal(same.share, 0);
  assert.equal(same.box, null);
  // A small box painted over: found, with where it is.
  const b = picture(40, 30, (x, y) => (x >= 10 && x < 20 && y >= 5 && y < 10 ? [255, 255, 255] : [x * 6, y * 8, 100]));
  const c = comparePictures(a, b);
  assert.equal(c.changed, 50);
  assert.deepEqual(c.box, { left: 10, top: 5, right: 20, bottom: 10 });
  // Tiny smoothing differences are not changes.
  const d = comparePictures(a, picture(40, 30, (x, y) => [x * 6 + 3, y * 8, 100]));
  assert.equal(d.changed, 0);
  assert.equal(comparePictures(a, picture(20, 30, () => [0, 0, 0])).sameSize, false);
  assert.match(describeChange({ status: 'changed', share: 0.034, box: { left: 0, top: 600, right: 390, bottom: 844 } }), /about 3% of the picture changed, around 0–390 × 600–844/);
});

test('a run is compared with an earlier one: changed pictures are kept side by side, the same ones are not', () => {
  const earlier = tmp('earlier');
  const out = tmp('out');
  try {
    const base = picture(50, 50, () => [20, 20, 40]);
    fs.writeFileSync(path.join(earlier, 'same-390x844.png'), encodePng(base));
    fs.writeFileSync(path.join(earlier, 'moved-390x844.png'), encodePng(base));
    fs.writeFileSync(path.join(earlier, 'gone-390x844.png'), encodePng(base));
    fs.writeFileSync(path.join(out, 'same-390x844.png'), encodePng(base));
    fs.writeFileSync(path.join(out, 'moved-390x844.png'), encodePng(picture(50, 50, (x) => (x < 25 ? [200, 50, 50] : [20, 20, 40]))));
    fs.writeFileSync(path.join(out, 'new-390x844.png'), encodePng(base));
    const rows = ['same', 'moved', 'new'].map((n) => ({ screen: n, size: '390x844', file: `${n}-390x844.png`, shot: true }));
    const gone = compareRuns(rows, { out, earlier });
    assert.deepEqual(gone, ['gone-390x844.png']);
    assert.equal(rows[0].change.status, 'same');
    assert.equal(rows[1].change.status, 'changed');
    assert.ok(Math.abs(rows[1].change.share - 0.5) < 0.01);
    assert.ok(fs.existsSync(path.join(out, rows[1].change.before)), 'the earlier picture is kept next to the new one');
    assert.ok(fs.existsSync(path.join(out, rows[1].change.marks)), 'and one with the changes marked');
    assert.ok(!fs.existsSync(path.join(out, 'before', 'same-390x844.png')));
    assert.equal(rows[2].change.status, 'new');
    const page = gallery(rows, { earlier, gone });
    assert.match(page, /src="before\/moved-390x844\.png"/);
    assert.match(page, /src="changes\/moved-390x844\.png"/);
    assert.match(report(rows, { earlier, gone }), /Changed since the earlier run\*\*: 1 \(moved 390x844\)/);
  } finally {
    fs.rmSync(earlier, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('Claude looks at the screenshots read-only, a few screens at a time, and its answer is read per picture', () => {
  const rows = [];
  for (const screen of ['a', 'b', 'c']) for (const size of ['390x844', '360x740', '1280x800', '1920x1080']) rows.push({ screen, size, file: `${screen}-${size}.png`, touch: size.startsWith('3') });
  rows.push({ screen: 'd', size: '390x844', error: 'Nothing to click' });
  const batches = lookBatches(rows, 10);
  assert.equal(batches.length, 2, 'two screens (8 pictures) fit in one group, the third goes in the next');
  assert.ok(batches.flat().every((r) => !r.error), 'screens that were not reached are not looked at');
  const prompt = lookPrompt(batches[1]);
  assert.match(prompt, /c-1920x1080\.png: the screen "c" at 1920x1080 \(a computer, with a mouse\)/);
  assert.match(prompt, /Answer with only a JSON object/);
  const found = parseLook('Here you go:\n{"a-390x844.png": ["The Send button covers the text box."], "a-360x740.png": [], "other.png": ["x"]}', ['a-390x844.png', 'a-360x740.png', 'a-1280x800.png']);
  assert.deepEqual(found, { 'a-390x844.png': ['The Send button covers the text box.'], 'a-360x740.png': [], 'a-1280x800.png': null });
  assert.throws(() => parseLook('I could not open the files.', ['a.png']), /did not answer/);
  // Read-only: it may read files and nothing else, without MCP servers, and never with an API key.
  const args = lookArgs('sonnet');
  assert.deepEqual(args.slice(0, 1), ['-p']);
  assert.equal(args[args.indexOf('--allowedTools') + 1], LOOK_TOOLS);
  assert.match(args[args.indexOf('--disallowedTools') + 1], /Bash.*Edit.*Write/);
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(args.slice(-2), ['--model', 'sonnet']);
  const env = lookEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', BRANCH_SPACE_HOME: '/x', HOME: '/home/me' });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.BRANCH_SPACE_HOME, undefined);
  assert.equal(env.HOME, '/home/me', "the person's own login is used");
});

test('the report lists each kind of problem per screenshot, and what Claude saw', () => {
  const rows = [
    { screen: 'chat', size: '390x844', file: 'chat-390x844.png', shot: true, phone: true, off: [], small: ['Edit 25×44'], wrapped: ['“Save changes” 2 lines, 60px wide'], rows: [], overlaps: [], clipped: [], below: [], keyboard: [], look: ['The Send button is squeezed.'] },
    { screen: 'chat', size: '390x844', keyboardOpen: true, file: 'chat-keyboard-390x844.png', shot: true, phone: true, keyboard: ['Its button “Send” is wholly hidden'] },
    { screen: 'chat', size: '1920x1080', file: 'chat-1920x1080.png', shot: true, phone: false },
    { screen: 'queue', size: '360x740', error: "it didn't show what it should (no “The queue” on screen)", shot: true, file: 'queue-360x740.png' },
  ];
  const md = report(rows, {});
  assert.match(md, /- \*\*Didn't reach it\*\*: 1 \(queue 360x740\)/);
  assert.match(md, /- \*\*Too small to tap\*\*: 1 \(chat 390x844\)/);
  assert.match(md, /### chat\n\n- \*\*390x844\*\* · chat-390x844\.png · \*\*fails\*\*\n {2}- Button labels on two lines: “Save changes” 2 lines, 60px wide\n {2}- Too small to tap: Edit 25×44\n {2}- Claude saw: The Send button is squeezed\./);
  assert.match(md, /- \*\*390x844, keyboard open\*\* · chat-keyboard-390x844\.png\n {2}- With the keyboard open: Its button “Send” is wholly hidden/);
  assert.match(md, /- \*\*1920x1080 \(desktop\)\*\* · chat-1920x1080\.png: ok/);
  assert.match(md, /- \*\*360x740\*\* · queue-360x740\.png\n {2}- Didn't reach it: it didn't show what it should/);
  assert.deepEqual(findings(rows[2]), []);
  const page = gallery(rows, {});
  assert.match(page, /<h2>chat<\/h2>/);
  assert.match(page, /Claude saw:<\/b> The Send button is squeezed\./);
  assert.match(page, /Only show pictures with something to look at/);
  for (const [, label] of PROBLEM_KINDS) assert.ok(label && !/[<>]/.test(label));
});

test('button rows broken in two and labels on two lines fail the tour, loudly; the other findings and "…" do not', () => {
  assert.deepEqual(FAILING_KINDS, ['wrapped', 'rows', 'grids']);
  const rows = [
    { screen: 'tasks', size: '360x740', file: 'tasks-360x740.png', shot: true, phone: true, rows: ['3 buttons (“＋ New task”, “✦ Plan tasks”, “▶ Autopilot…”) in 2 rows, 328px wide'], wrapped: [], ellipsis: ['“Job 7 · echo…”'] },
    { screen: 'report-issue', size: '1280x800', file: 'report-issue-1280x800.png', shot: true, phone: false, wrapped: ['“Something went wrong” 2 lines, 244px wide'] },
    { screen: 'chat', size: '390x844', file: 'chat-390x844.png', shot: true, phone: true, ellipsis: ['“A long chat title…”'], small: ['Edit 25×44'], clipped: ['“x” cut off by its box'] },
    { screen: 'queue', size: '390x844', error: 'Nothing to click' },
  ];
  const failing = failingChecks(rows);
  assert.deepEqual(failing.map((f) => `${f.screen} ${f.size} ${f.kind}`), ['tasks 360x740 rows', 'report-issue 1280x800 wrapped', 'queue 390x844 unreached']);
  assert.match(verdict(rows), /^Phone tour FAILED: 3 failing checks on 3 screenshots/);
  // A screen that could not be reached fails the tour on its own.
  assert.match(verdict([rows[3]]), /^Phone tour FAILED: 1 failing check on 1 screenshot /);
  assert.match(verdict(rows), /1 screenshot could not be reached, so it was not checked/);
  assert.match(shortStatus(rows[0]), /^FAILS: .*1 rows/);
  assert.doesNotMatch(shortStatus(rows[2]), /FAILS/, 'cut-short text, small buttons and clipped text are findings, not failures');
  const md = report(rows, {});
  // The failing checks come first, above the summary, each with where it is.
  assert.ok(md.indexOf('## Failing checks') < md.indexOf('## Summary'));
  assert.match(md, /\*\*Phone tour FAILED: 3 failing checks/);
  assert.match(md, /## Failing checks\n\n- tasks 360x740 · Button rows broken in two: 3 buttons/);
  assert.match(md, /- report-issue 1280x800 \(desktop\) · Button labels on two lines: “Something went wrong” 2 lines/);
  assert.match(md, /- \*\*360x740\*\* · tasks-360x740\.png · \*\*fails\*\*/);
  assert.match(md, /- \*\*390x844\*\* · chat-390x844\.png\n/, 'a shot with only findings is not marked as failing');
  assert.match(gallery(rows, {}), /<p class="verdict failed">Phone tour FAILED/);
  // Only findings (and "…"): it passes.
  const tidy = [rows[2], { screen: 'tasks', size: '390x844', file: 't.png', shot: true, phone: true, rows: [], wrapped: [] }];
  assert.deepEqual(failingChecks(tidy), []);
  assert.match(verdict(tidy), /^Phone tour passed/);
  assert.match(report(tidy, {}), /## Failing checks\n\n- None\./);
  assert.match(gallery(tidy, {}), /<p class="verdict">Phone tour passed/);
});

// ---- the in-page checks, in a real browser ----------------------------------------------------------------------------

const browser = findBrowser();

async function measure(html, opts, { width = 400, height = 600, steps = [] } = {}) {
  const dir = tmp('page');
  try {
    fs.writeFileSync(path.join(dir, 'page.html'), `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:16px/1.25 sans-serif}button{font:16px sans-serif;padding:4px 8px;margin:0}</style>${html}`);
    let found = null;
    await screenshot({ url: pathToFileURL(path.join(dir, 'page.html')).href, out: path.join(dir, 'shot.png'), width, height, wait: 100, timeout: 30000, touch: opts.touch ?? false, steps, measure: measureScript(opts) }, { log: () => {}, onMeasure: (v) => (found = v) });
    return found;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the checks find each kind of layout problem on a page made with them', { skip: !browser && 'no Chrome or Chromium here' }, async () => {
  const html = `<body style="overflow:hidden">
    <div style="position:absolute;top:0;left:0;width:70px"><button>Save the changes</button></div>
    <div style="position:absolute;top:60px;left:0;width:210px;display:flex;flex-wrap:wrap;gap:4px"><button>First one</button><button>Second one</button><button>Third one</button></div>
    <div data-tour-stack style="position:absolute;top:140px;left:0;width:210px;display:flex;flex-wrap:wrap;gap:4px"><button>Alpha one</button><button>Beta one</button><button>Gamma one</button></div>
    <div style="position:absolute;top:220px;left:0"><p style="margin:0">Hello overlapping words</p><p style="margin:-14px 0 0">Another line of text</p></div>
    <div style="position:absolute;top:270px;left:0;width:60px;overflow:hidden;white-space:nowrap">Cut off text inside</div>
    <div style="position:absolute;top:300px;left:0;width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Shortened text inside</div>
    <div style="position:absolute;top:400px;left:0">Text under the bar</div>
    <div style="position:fixed;left:0;right:0;top:390px;height:40px;background:#000;color:#fff"><button>Bar</button></div>
    <div style="position:fixed;left:200px;bottom:-20px;height:40px">Half below</div>
    <textarea id="box" style="position:absolute;top:700px;left:0"></textarea>
  </body>`;
  const found = await measure(html, { touch: false, shows: ['Hello overlapping', 'css:#nothing-like-this'], typing: { input: 'css:#box', button: 'Send' } });
  // On the allowed list (wrapOk), the same two-line label is left out.
  const allowed = await measure(html, { touch: false, wrapOk: ['div[style*="width:70px"]'] });
  assert.ok(!allowed.wrapped.some((w) => /Save the changes/.test(w)), `wrapped with wrapOk: ${allowed.wrapped}`);
  const stacked = await measure(html, { touch: false, stackOk: ['div[style*="top:60px"]'] });
  assert.equal(stacked.rows.length, 0, `rows with stackOk: ${stacked.rows}`);
  assert.ok(found.wrapped.some((w) => /Save the changes/.test(w) && /[2-9] lines, \d+px wide/.test(w)), `wrapped: ${found.wrapped}`);
  assert.equal(found.rows.length, 1, `rows: ${found.rows}`);
  assert.match(found.rows[0], /3 buttons .*First one.* in 2 rows, 210px wide/);
  assert.ok(found.overlaps.some((o) => /Hello overlapping words/.test(o) && /Another line of text/.test(o)), `overlaps: ${found.overlaps}`);
  assert.ok(found.overlaps.some((o) => /Text under the bar/.test(o)), 'text hidden under a bar that does not scroll away');
  assert.ok(found.clipped.some((c) => /Cut off text inside/.test(c)), `clipped: ${found.clipped}`);
  assert.ok(found.ellipsis.some((c) => /Shortened text inside/.test(c)), `ellipsis: ${found.ellipsis}`);
  assert.ok(found.below.some((b) => /Half below/.test(b)), `below: ${found.below}`);
  assert.deepEqual(found.missing, ['nothing on screen matches #nothing-like-this']);
  assert.ok(found.keyboard.some((k) => /The input .* hidden/.test(k)), `keyboard: ${found.keyboard}`);
  assert.ok(found.keyboard.some((k) => /Its button \(Send\) isn't there/.test(k)));
  assert.deepEqual(found.small, [], 'no small-tap check with a mouse');
});

test('a button too wide for its grid cell fails; a grid whose buttons fit does not', { skip: !browser && 'no Chrome or Chromium here' }, async () => {
  const html = `<div style="position:absolute;top:0;left:0;width:200px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px"><button style="white-space:nowrap;width:120px">Squeezed button</button><button>B</button><button>C</button></div>
    <div style="position:absolute;top:80px;left:0;width:300px;display:grid;grid-template-columns:1fr 1fr;gap:4px"><button>Fits</button><button>Also fits</button></div>
    <div data-tour-grid-ok style="position:absolute;top:140px;left:0;width:200px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px"><button style="white-space:nowrap;width:120px">Allowed wide</button><button>B</button><button>C</button></div>`;
  const found = await measure(html, { touch: false });
  assert.equal(found.grids.length, 1, `grids: ${found.grids}`);
  assert.match(found.grids[0], /Squeezed button/);
  assert.ok(PROBLEM_KINDS.some(([k]) => k === 'grids'));
});

test('the checks stay quiet on a tidy page, also under a dialog and with a menu open', { skip: !browser && 'no Chrome or Chromium here' }, async () => {
  const html = `<header style="position:sticky;top:0;background:#123;color:#fff;padding:8px;display:flex;gap:8px"><button>Chat</button><button>Console</button>
      <div class="menu" style="position:absolute;top:44px;left:8px;z-index:5;background:#333;color:#fff;padding:8px"><button>Settings</button></div></header>
    <main style="padding:8px"><h1 style="margin:0 0 8px">A tidy page</h1><p>Some text that wraps onto several lines in its paragraph, which is fine for text.</p>
      <div style="display:flex;gap:8px"><button>Save</button><button>Cancel</button></div>
      <div style="display:flex;flex-direction:column;gap:4px;width:200px"><button>One under</button><button>The other</button></div>
      <p style="width:300px">Its line in the picture: <button style="display:inline;border:0;background:none;padding:0;font:inherit">Hide it</button><br>or <button style="display:inline;border:0;background:none;padding:0;font:inherit">Hide all</button></p>
      <details><summary>More about it</summary><p>Folded away text that sits where other things are.</p></details><p>After the fold.</p>
      <textarea id="box" style="width:300px"></textarea><button id="send">Send</button></main>
    <div style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9;display:flex;align-items:center;justify-content:center">
      <div role="dialog" style="background:#fff;padding:16px;width:280px"><p style="margin:0 0 8px">A dialog over the page.</p><button>Close it</button></div></div>`;
  const found = await measure(html, { touch: false, shows: ['A dialog over the page'], typing: { input: 'css:#box', button: 'css:#send' } }, { steps: [{ eval: "document.getElementById('box').focus()" }] });
  for (const kind of ['off', 'below', 'wrapped', 'rows', 'overlaps', 'clipped', 'ellipsis', 'missing']) assert.deepEqual(found[kind], [], `${kind}: ${found[kind]}`);
  assert.equal(found.sideways, false);
  // Under the dialog the text box is covered: with the keyboard open that is reported, as it can't be typed in.
  assert.ok(found.keyboard.some((k) => /covered/.test(k)));
});

test("the computer's live memory and CPU use are written the same way every time, so they don't count as changes", { skip: !browser && 'no Chrome or Chromium here' }, async () => {
  const dir = tmp('steady');
  try {
    fs.writeFileSync(path.join(dir, 'page.html'), '<!doctype html><p>Memory 12.7 of 15.2 GB used · CPU 64% · GPU 3.1 of 8 GB</p><p>RTX: 3.1 of 8 GB used, 40% busy</p><p>Job 12 · 4.5 s</p>');
    let text = null;
    await screenshot({ url: pathToFileURL(path.join(dir, 'page.html')).href, out: path.join(dir, 'shot.png'), width: 400, height: 300, wait: 50, timeout: 30000, steps: [], measure: `(() => { ${steadyLive}; return document.body.innerText; })()` }, { log: () => {}, onMeasure: (v) => (text = v) });
    assert.match(text, /Memory 5\.0 of 15\.2 GB used · CPU 25% · GPU 0\.4 of 8 GB/);
    assert.match(text, /RTX: 0\.4 of 8 GB used, 25% busy/);
    assert.match(text, /Job 12 · 4\.5 s/, 'other numbers are left alone');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a partial run says which screens were not re-run', async () => {
  const { report, gallery, partialNote } = await import('../scripts/phone-tour.mjs');
  const rows = [{ screen: 'chat', size: '390x844', file: 'chat-390x844.png', shot: true, sideways: false, off: [], small: [] }];
  const meta = { skipped: ['queue', 'settings'], phoneOnly: true };
  assert.match(partialNote(rows, meta), /2 were NOT re-run.*queue, settings.*Desktop sizes were not run/);
  assert.match(report(rows, meta), /PARTIAL RUN.*queue, settings/);
  assert.match(gallery(rows, meta), /class="partial">PARTIAL RUN.*queue, settings/);
  assert.equal(partialNote(rows, {}), null);
  assert.doesNotMatch(report(rows, {}), /PARTIAL RUN/);
});

test('--theme takes a theme that exists; --styles saves the computed colours to compare', () => {
  assert.equal(parseTourArgs([]).theme, null);
  assert.equal(parseTourArgs(['--theme', 'circuit-light']).theme, 'circuit-light');
  assert.throws(() => parseTourArgs(['--theme', 'neon']), /no theme "neon".*circuit-light/);
  assert.throws(() => parseTourArgs(['--theme']), /needs a value/);
  assert.equal(parseTourArgs(['--styles']).styles, true);
  assert.equal(parseTourArgs([]).styles, false);
});

test('the colour check compares two runs element by element', () => {
  const before = { 'a': 'color=rgb(1, 2, 3);fill=none', 'b': 'color=rgb(0, 0, 0)', 'gone': 'color=red' };
  const after = { 'a': 'color=rgb(1, 2, 3);fill=rgb(9, 9, 9)', 'b': 'color=rgb(0, 0, 0)', 'new': 'color=blue' };
  assert.deepEqual(compareStyles(before, before), []);
  const d = compareStyles(before, after);
  assert.deepEqual(d.find((x) => x.key === 'a'), { key: 'a', before: 'fill=none', after: 'fill=rgb(9, 9, 9)' });
  assert.deepEqual(d.find((x) => x.key === 'gone'), { key: 'gone', before: 'color=red', after: null });
  assert.deepEqual(d.find((x) => x.key === 'new'), { key: 'new', before: null, after: 'color=blue' });
  assert.equal(d.length, 3);
  const one = tmp('styles-a');
  const two = tmp('styles-b');
  try {
    fs.mkdirSync(path.join(one, 'styles'));
    fs.writeFileSync(path.join(one, 'styles', 'main-390x844.json'), JSON.stringify(before));
    fs.writeFileSync(path.join(one, 'styles', 'chat-390x844.json'), JSON.stringify(before));
    fs.writeFileSync(path.join(two, 'main-390x844.json'), JSON.stringify(before));
    const r = compareStyleFolders(one, two);
    assert.equal(r.compared, 1);
    assert.deepEqual(r.differing, []);
    assert.deepEqual(r.missing, ['chat-390x844.json']);
    fs.writeFileSync(path.join(two, 'main-390x844.json'), JSON.stringify(after));
    assert.equal(compareStyleFolders(one, two).differing[0].file, 'main-390x844.json');
  } finally {
    fs.rmSync(one, { recursive: true, force: true });
    fs.rmSync(two, { recursive: true, force: true });
  }
  assert.ok(STYLE_PROPS.includes('background-color') && STYLE_PROPS.includes('fill'));
  assert.doesNotThrow(() => new Function(`return ${stylesScript()}`), 'the page script is valid JavaScript');
});
