#!/usr/bin/env node
// The phone tour: start a sealed-off test copy of Branch Space with a demo project, take screenshots of every screen
// and panel it can reach at phone and desktop sizes, check each for layout problems, and shut everything down again.
//
//   node scripts/phone-tour.mjs [--out <folder>] [--sizes 390x844,360x740] [--desktop-sizes 1280x800,1920x1080]
//                               [--phone-only | --desktop-only] [--only <name,…>] [--mouse]
//                               [--compare <folder> | --no-compare]
//                               [--look [--look-model <model>]] [--sense [--sense-model <model>]] [--serve] [--list]
//                               [--app <folder>] [--theme <id>] [--styles]
//
// --out           where the screenshots, report.md and index.html go (default: phone-tour-<date> in the system's
//                 temporary folder)
// --sizes         the phone sizes, width x height, taken as a phone's touch screen (default 390x844 and 360x740)
// --desktop-sizes the desktop sizes, taken with a mouse (default 1280x800 and 1920x1080)
// --phone-only    only the phone sizes (a quicker run)
// --desktop-only  only the desktop sizes, for example `--sense --desktop-only` to judge the desktop screens without
//                 redoing the phones (the earlier run's phone verdicts, if it had --sense, are shown beside them)
// --only          just the screens whose names start with one of these (see --list); the picked names are printed first,
//                   and a prefix that matches no screen stops the run
// --mouse         take the phone sizes with a mouse instead of a touch screen
// --compare       compare each screenshot with the same one in an earlier run's folder, and show what changed. By
//                 default the tour compares with its own last run (remembered in its folder in the system's temporary
//                 folder, never in a project); --no-compare skips that
// --look          afterwards, have Claude (the real `claude -p`, read-only) look at every screenshot and say what
//                 looks wrong; this uses your Claude usage, so it is off unless asked for. --look-model picks the model
// --sense         afterwards, have Claude (the real `claude -p`, read-only, see tour-sense.mjs) judge whether each screen
//                 with a `situation` makes sense for it: one phone screenshot each and, when desktop sizes are taken, one
//                 desktop screenshot (the first desktop size), each with the headings and buttons on it top to bottom.
//                 Phone and desktop verdicts are shown apart ("phone: confusing · desktop: mostly clear") and compared
//                 apart with the earlier run's. Also uses your Claude usage, so it is off unless asked for.
//                 --sense-model picks the model
// --serve         start the test copy, fill it with the sample data and wait (Ctrl-C ends it), to look around by hand
// --list          print the screens' names and stop
// --app           run the server and page of another copy of Branch Space (for example an export of main, with its page
//                 built), to compare before and after a change; by default this copy
// --theme         take every screenshot in this theme (an id from web/src/themes.js, e.g. circuit-light), set in each
//                 screenshot's fresh browser profile as if chosen in Settings. Runs in a theme other than the default
//                 are remembered (and compared) apart from the default theme's runs
// --styles        also save each screen's computed colours (styles/<picture>.json, see tour-styles.mjs), to check that a
//                 change to the colours left a theme exactly as it was: `node scripts/tour-styles.mjs <before> <after>`
//
// Each screenshot is checked in the page just before it is taken (see tour-measure.mjs): sideways scrolling, things
// sticking out of the screen at the sides or the bottom, things on top of each other, text cut off, button labels on
// two lines, rows of buttons broken in two, buttons too small for a finger (phone sizes only), and whether the screen
// shows what it should (else it is reported as not reached). Screens where people type are also taken at the phone
// sizes with the screen 300px shorter, as with the on-screen keyboard open, and the input and its button must still
// show. A row of buttons that is meant to stack can be marked with a data-tour-stack attribute (or added to STACK_OK),
// and a button whose label may take two lines with data-tour-wrap-ok (or WRAP_OK).
//
// Failing checks: a row of buttons broken in two and a button label on two lines fail the tour (it ends with exit code
// 1, says so last in its output and at the top of report.md), unless that row or button is on the allowed lists. The
// rest (text shortened with "…", things too small to tap, a screen not reached…) are findings to look at.
//
// The page is served from dist/: run `npx vite build` first (the tour builds it when dist/ is missing).
//
// Safety (see CLAUDE.md): the test copy gets a fresh temporary folder for everything it saves (BRANCH_SPACE_HOME, as
// with `branch-space --home`), a temporary home folder of its own (so ~/.branch-space, ~/.claude and the person's
// GitHub sign-in are out of its reach), stand-ins for `claude` and `gh` that never do anything, a port the system
// picks (never 3001), and only the demo project made by scripts/make-demo-repo.sh. Before any screenshot, the tour
// asks the test copy which folder it uses and which projects it has open, and stops if that isn't exactly its own
// temporary folder and the demo project. Only after that check does it open a second small project ("notes", another
// demo made in the same temporary folder), for the screens of a project with its own queue, and a third
// ("solo", with a queue of one slot, for a job's card with a single slot). Screenshots
// are taken with scripts/screenshot.mjs (a headless browser of its own). At the end the server and everything it
// started are stopped and the temporary folders removed. Only --look and --sense use the real `claude`, after the test
// copy has stopped, on the screenshot folder alone.

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlayDir } from '../server/branchEnvs.js';
import { branchSlug } from '../server/branchFolder.js';
import { ensureToken, withToken } from '../server/loginToken.js';
import { screenshot } from './screenshot.mjs';
import { measureScript, PROBLEM_KINDS, FAILING_KINDS } from './tour-measure.mjs';
import { compareRuns, describeChange } from './tour-images.mjs';
import { lookAtScreenshots } from './tour-look.mjs';
import { stylesScript } from './tour-styles.mjs';
import { THEMES, DEFAULT_THEME } from '../web/src/themes.js';
import { outlineScript, senseOfScreens, compareSense, earlierSense, senseScreens, verdictLine, verdictWords, senseCounts, senseKind } from './tour-sense.mjs';

const ownAppDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL_HOME = os.homedir();

export const PHONE_SIZES = [{ width: 390, height: 844 }, { width: 360, height: 740 }];
export const DESKTOP_SIZES = [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }];
// How much shorter the screen is with the on-screen keyboard open.
export const KEYBOARD_HEIGHT = 300;

const parseSizes = (text) => text.split(',').map((s) => {
  const m = /^(\d+)x(\d+)$/.exec(s.trim());
  if (!m) throw new Error(`A size looks like 390x844, got "${s}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
});

/**
 * The command line as { out, sizes, desktopSizes, phoneOnly, desktopOnly, only, mouse, compare, noCompare, look,
 * lookModel, sense, senseModel, serve, list, app, theme, styles }; throws on mistakes.
 */
export function parseTourArgs(argv) {
  const opts = {
    out: null, sizes: PHONE_SIZES, desktopSizes: DESKTOP_SIZES, phoneOnly: false, desktopOnly: false, only: [], mouse: false,
    compare: null, noCompare: false, look: false, lookModel: null, sense: false, senseModel: null, serve: false, list: false,
    app: ownAppDir, theme: null, styles: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--out') opts.out = value();
    else if (a === '--sizes') opts.sizes = parseSizes(value());
    else if (a === '--desktop-sizes') opts.desktopSizes = parseSizes(value());
    else if (a === '--phone-only') opts.phoneOnly = true;
    else if (a === '--desktop-only') opts.desktopOnly = true;
    else if (a === '--desktop') { /* desktop sizes are taken by default now; kept so older command lines still work */ }
    else if (a === '--only') opts.only = value().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--mouse') opts.mouse = true;
    else if (a === '--compare') opts.compare = path.resolve(value());
    else if (a === '--no-compare') opts.noCompare = true;
    else if (a === '--look') opts.look = true;
    else if (a === '--look-model') { opts.look = true; opts.lookModel = value(); }
    else if (a === '--sense') opts.sense = true;
    else if (a === '--sense-model') { opts.sense = true; opts.senseModel = value(); }
    else if (a === '--serve') opts.serve = true;
    else if (a === '--list') opts.list = true;
    else if (a === '--app') opts.app = path.resolve(value());
    else if (a === '--theme') {
      opts.theme = value();
      if (!THEMES.some((t) => t.id === opts.theme)) throw new Error(`There is no theme "${opts.theme}" (the themes are ${THEMES.map((t) => t.id).join(', ')}).`);
    } else if (a === '--styles') opts.styles = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (opts.compare && opts.noCompare) throw new Error('--compare and --no-compare go against each other');
  if (opts.phoneOnly && opts.desktopOnly) throw new Error('--phone-only and --desktop-only go against each other');
  return opts;
}

/**
 * The one line printed at the start of a full run (no --only), pointing at the quicker partial run; null otherwise.
 */
export function tourTip(opts) {
  return opts.only.length ? null : 'Tip: this full run takes about 18 minutes. For a change, run just its screens: --only <screens> --phone-only (see --list).';
}

/**
 * The screens `--only` picks: those whose names start with one of the prefixes (all of them when there are none).
 * Throws, naming the prefix, when a prefix matches no screen, so a typo never passes as an empty run.
 */
export function screensFor(screens, only) {
  if (!only.length) return screens;
  const unmatched = only.filter((o) => !screens.some((s) => s.name.startsWith(o)));
  if (unmatched.length) {
    throw new Error(`No screen starts with ${unmatched.map((o) => `"${o}"`).join(', ')} (see --list).`);
  }
  return screens.filter((s) => only.some((o) => s.name.startsWith(o)));
}

/** The line printed at the start of a partial run: which screens the --only prefixes picked. */
export function onlyLine(only, screens) {
  const names = screens.map((s) => s.name);
  return `--only ${only.join(', ')} picks ${names.length} screen${names.length === 1 ? '' : 's'}: ${names.join(', ')}`;
}

/**
 * Every screenshot to take: each screen at each size ({ screen, size: { width, height, touch, phone, keyboard } }),
 * leaving out screens that only exist on the other kind of screen, plus the screens where people type once more at
 * each phone size with the on-screen keyboard open. --phone-only leaves out the desktop sizes, --desktop-only the
 * phone sizes (and so the keyboard shots).
 */
export function tourJobs(screens, opts) {
  const sizes = [
    ...(opts.desktopOnly ? [] : opts.sizes.map((s) => ({ ...s, touch: !opts.mouse, phone: true }))),
    ...(opts.phoneOnly ? [] : opts.desktopSizes.map((s) => ({ ...s, touch: false, phone: false }))),
  ];
  const fits = (screen, size) => !screen.only || (screen.only === 'phone') === size.phone;
  const jobs = sizes.flatMap((size) => screens.filter((s) => fits(s, size)).map((screen) => ({ screen, size })));
  const keyboard = sizes.filter((s) => s.phone).flatMap((size) => screens.filter((s) => s.typing && fits(s, size))
    .map((screen) => ({ screen, size: { ...size, keyboard: true } })));
  return [...jobs, ...keyboard];
}

/** The picture's file name for a job: <screen>-<width>x<height>.png, with "-keyboard" for the keyboard-open shots. */
export function shotFile(screen, size) {
  return `${screen.name}${size.keyboard ? '-keyboard' : ''}-${size.width}x${size.height}.png`;
}

// The tour's own folder in the system's temporary folder: it remembers the last run's pictures there (never in a project).
export const TOUR_STATE = path.join(os.tmpdir(), 'branch-space-phone-tour');

/** The folder of the last run (to compare with), or null when there was none or it is gone. */
export function lastRun(stateDir = TOUR_STATE, theme = null) {
  try {
    const { out } = JSON.parse(fs.readFileSync(path.join(stateDir, runFile(theme)), 'utf8'));
    return out && fs.existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

/** Remember `out` as the last run's folder. */
export function rememberRun(out, stateDir = TOUR_STATE, theme = null) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, runFile(theme)), JSON.stringify({ out, at: new Date().toISOString() }));
}

// Where the last full run is remembered: the default theme's in last-run.json, another theme's apart (a light theme's
// pictures compared with a dark one's would all count as changed).
const runFile = (theme) => (!theme || theme === DEFAULT_THEME ? 'last-run.json' : `last-run-${theme}.json`);

/** Branch Space's id for the project in `repoPath` (the same as projectId in server/project.js). */
export function tourProjectId(repoPath) {
  return `${path.basename(repoPath)}-${createHash('sha1').update(repoPath).digest('hex').slice(0, 8)}`;
}

/**
 * Whether the running test copy's /api/hello answer shows it is sealed off: it keeps everything in `home` (the tour's
 * own temporary folder), calls itself a test copy, and has only the demo project (`demoPath`) open. Returns the
 * problems found (empty when all is well).
 */
export function isolationProblems(hello, { home, demoPath, realHome = REAL_HOME }) {
  const problems = [];
  if (hello?.app !== 'branch-space') problems.push('Something other than Branch Space answered on the port.');
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (!hello?.home || real(hello.home) !== real(home)) problems.push(`It keeps its things in ${hello?.home ?? '(unknown)'}, not in the tour's own folder ${home}.`);
  if (hello?.home && real(hello.home) === real(path.join(realHome, '.branch-space'))) problems.push('It uses the real ~/.branch-space folder.');
  if (!hello?.testCopy) problems.push('It does not call itself a test copy.');
  const open = (hello?.projects ?? []).map((p) => p.path);
  if (open.length !== 1 || real(open[0]) !== real(demoPath)) problems.push(`It has these projects open, not just the demo: ${open.join(', ') || '(none)'}.`);
  return problems;
}

// ---- the screens --------------------------------------------------------------------------------------------------

const click = (text) => ({ click: text });
const js = (code) => ({ eval: code });
// Press the first visible element matching a CSS selector (for buttons that only have an icon).
// Press the button matching `selector` whose label is exactly `label` (where tap would find a same-named button elsewhere first).
const pressText = (selector, label) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length && e.innerText.trim() === ${JSON.stringify(label)}); if (!el) throw new Error('No ${label.replace(/'/g, '')} button in ${selector.replace(/'/g, '')}'); el.scrollIntoView({ block: 'center' }); el.click(); })()`);
const press = (selector) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length); if (!el) throw new Error('Nothing matches ${selector.replace(/'/g, '')}'); if (el.click) { el.scrollIntoView({ block: 'center' }); el.click(); } else el.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
// Press the first visible button whose text contains `text` (for labels with icons or counts around them), looking first
// inside the topmost open dialog (backdrop) or window, so a same-named button hidden behind it is not pressed by mistake.
const tap = (text) => js(`(async () => { const want = ${JSON.stringify(text.toLowerCase())}; const text = (e) => (e.innerText || e.getAttribute('aria-label') || '').replace(/^[^a-z0-9]+/i, '').toLowerCase(); const sel = 'button, a, summary, [role=button], [role=tab], [role=menuitem], label'; const z = (e) => parseInt(getComputedStyle(e).zIndex, 10) || 0; const top = () => { const open = [...document.querySelectorAll('.backdrop:not(.minimised), .win:not(.minimised)')].filter((e) => e.getClientRects().length); const back = open.filter((e) => e.classList.contains('backdrop')); const pool = back.length ? back : open; return pool.reduce((a, b) => (a && z(a) > z(b) ? a : b), null); }; const pick = (all) => all.find((e) => text(e).startsWith(want)) || all.find((e) => text(e).includes(want)); const find = () => { const scope = top(); const inScope = scope ? pick([...scope.querySelectorAll(sel)].filter((e) => e.getClientRects().length)) : null; return inScope || pick([...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length)); }; let el = find(); for (let i = 0; !el && i < 80; i++) { await new Promise((r) => setTimeout(r, 100)); el = find(); } if (!el) throw new Error('Nothing to press with ' + want); el.scrollIntoView({ block: 'center' }); el.click(); })()`);
// Pick one of the start screen's three ways to start (its tile shows a short title on a phone, the full one elsewhere).
const chooseStart = (id) => js(`(() => { const b = document.querySelector('button.choice-tile.choice-${id}'); if (!b) throw new Error('No ${id} tile on the start screen'); b.scrollIntoView({ block: 'center' }); b.click(); })()`);
// Open the Console's folded "Queue and settings" section, on a phone or narrow page (elsewhere its contents are always shown).
const openQueue = js(`(() => { const b = document.querySelector('.console-more-toggle[aria-expanded="false"]'); if (b) b.click(); })()`);
// Open the "More ▾" menu of the top bar, when there is one (on a wide screen everything may fit in the bar itself).
const more = js(`(() => { const b = [...document.querySelectorAll('button')].find((e) => e.getClientRects().length && /^more\\b/i.test((e.innerText || '').trim())); if (b) b.click(); })()`);
// Write the test copy's temporary folder (a new random name each run) the same way every time, keeping its length, so
// the comparison with an earlier run doesn't count it as a change. Runs in the page just before the checks.
export const steadyNames = (from, to) => `(() => { const from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)}; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.includes(from)) n.nodeValue = n.nodeValue.split(from).join(to); document.querySelectorAll('input, textarea').forEach((el) => { if (el.value.includes(from)) el.value = el.value.split(from).join(to); }); })()`;
// Write the computer's live memory, CPU and GPU use (which change from moment to moment, and with them where a line
// wraps) the same way every time, so the comparison with an earlier run doesn't count them as changes.
export const steadyLive = `(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const v = n.nodeValue.replace(/Memory [\\d.]+ of/g, 'Memory 5.0 of').replace(/CPU \\d+%/g, 'CPU 25%').replace(/GPU [\\d.]+ of/g, 'GPU 0.4 of').replace(/: [\\d.]+ of ([\\d.]+ GB used), \\d+% busy/g, ': 0.4 of $1, 25% busy'); if (v !== n.nodeValue) n.nodeValue = v; } })()`;
// Give the text box the focus, as tapping it does (for the shots with the on-screen keyboard open).
export const focusInput = (selector) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector.replace(/^css:/, ''))})].find((e) => e.getClientRects().length); if (!el) throw new Error('No text box to type in'); el.focus(); el.scrollIntoView({ block: 'nearest' }); })()`);
// Scroll every scrolling part of the page to its end (to see the bottom of a long sheet).
// Like press, on the last matching element (a different one from press's first).
const pressLast = (selector) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.getClientRects().length).pop(); if (!el) throw new Error('Nothing matches ${selector.replace(/'/g, '')}'); el.scrollIntoView({ block: 'center' }); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
const scrollEnd = js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; })`);
// Scroll every scrolling part of the page to its start.
const scrollTop = js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0; })`);
// Click a branch's name in the picture, waiting up to 8 s for the picture to be drawn (a screen with a short `wait`
// runs its first step before the page has drawn it).
const branch = (name) => js(`(async () => { const find = () => [...document.querySelectorAll('svg g.label text')].find((t) => (t.firstChild?.textContent ?? '').trim() === ${JSON.stringify(name)}); let el = find(); for (let i = 0; !el && i < 80; i++) { await new Promise((r) => setTimeout(r, 100)); el = find(); } if (!el) throw new Error('No branch ${name} in the picture'); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
const settings = (tab) => [more, tap('Settings'), ...(tab ? [click(tab)] : [])];
/**
 * A screen's `init`: put sample state into the page's answers from the server (each /api/…/state), before the page's
 * own scripts run (see --init in screenshot.mjs). For what a sealed-off test copy can't be in for real, such as the app
 * itself trying a branch (a test copy never switches the app's version or tries a branch).
 */
const sampleState = (patch) => `(() => { const patch = ${JSON.stringify(patch)}; const real = window.fetch; ` +
  'window.fetch = async (...args) => { const res = await real(...args); const url = String(args[0]?.url ?? args[0]); ' +
  'if (!/\\/api\\/(p\\/[^/]+\\/)?state(\\?|$)/.test(url)) return res; const data = await res.clone().json().catch(() => null); ' +
  'return data ? new Response(JSON.stringify({ ...data, ...patch }), { status: res.status, headers: res.headers }) : res; }; })()';
/** The installed app trying a branch of the person's customised copy, with a long name (see TryingChip in MyVersion.jsx). */
export const TRYING_SAMPLE = sampleState({
  myVersion: { running: true, newer: 0, accepted: false, clash: false, blocked: { switch: null, back: null },
    trying: { branch: 'feature/greet-people-in-more-languages', from: 'mine', merged: false, gone: false, newer: 0 } },
  customisation: { isCustomisation: false, suggestions: [] },
});
/**
 * A screen's `init` for the start screen: put sample answers into the page's requests for the launcher's list
 * (`customisation`) and for whether the app runs a customised version (`myVersion`), before its own scripts run. A test
 * copy can be neither customising nor running a customised version for real (it never makes a copy of the app or
 * switches its version), so the start screen's customisation card, which it then hides, shows nothing there otherwise.
 */
const launcherSample = ({ customisation, myVersion = null }) => `(() => { const sample = ${JSON.stringify({ customisation, myVersion })}; const real = window.fetch; ` +
  'window.fetch = async (...args) => { const res = await real(...args); const url = String(args[0]?.url ?? args[0]); ' +
  'const launcher = /\\/api\\/launcher(\\?|$)/.test(url); const mine = /\\/api\\/update\\/my-version(\\?|$)/.test(url); if (!launcher && !mine) return res; ' +
  'const data = await res.clone().json().catch(() => null); if (!data) return res; ' +
  'const patch = launcher ? { customisation: sample.customisation } : { myVersion: sample.myVersion }; ' +
  'return new Response(JSON.stringify({ ...data, ...patch }), { status: res.status, headers: res.headers }); }; })()';
// The sample customised copy: a made-up folder (never a real project's), started on a fixed day.
const SAMPLE_COPY = { inProgress: true, name: 'branch-space-customised', path: '/tmp/branch-space-tour-sample/branch-space-customised', startedAt: '2026-12-01T10:00:00Z', openId: null, running: false };
const SAMPLE_BACK = { switch: null, back: null };
const sampleSuggestion = (state, extra = {}) => ({ number: 41, url: 'https://github.com/example/branch-space/pull/41', title: 'Greet people in more languages', branch: null, state, sentSha: 'abc123', mine: true, included: null, ...extra });
/** Start screen: not customising (the intro and the button to start). */
export const CUSTOMISE_START_SAMPLE = launcherSample({ customisation: { inProgress: false } });
/** A customisation in progress, on the official version (carry on, discard). */
export const CUSTOMISE_ACTIVE_SAMPLE = launcherSample({ customisation: SAMPLE_COPY, myVersion: { running: false, newer: 0, accepted: false, clash: false, blocked: SAMPLE_BACK, trying: null } });
/** A customisation in progress with a suggestion waiting for review and one waiting for a branch of it. */
export const CUSTOMISE_WAITING_SAMPLE = launcherSample({
  customisation: { ...SAMPLE_COPY, suggestion: sampleSuggestion('waiting'), suggestions: [sampleSuggestion('waiting'), sampleSuggestion('waiting', { number: 42, branch: 'feature/greet-people-in-more-languages', title: 'Greet people in more languages' })] },
  myVersion: { running: false, newer: 0, accepted: false, clash: false, blocked: SAMPLE_BACK, trying: null },
});
/** The app runs the person's own version (carry on, go back, discard shown as not possible now). */
export const CUSTOMISE_RUNNING_SAMPLE = launcherSample({
  customisation: { ...SAMPLE_COPY, running: true },
  myVersion: { running: true, newer: 0, accepted: false, clash: false, blocked: SAMPLE_BACK, trying: null },
});
/** The app runs the person's own version, but the customised copy is gone: only the way back. */
export const CUSTOMISE_RUNNING_GONE_SAMPLE = launcherSample({
  customisation: { inProgress: false },
  myVersion: { running: true, newer: 0, accepted: false, clash: false, blocked: SAMPLE_BACK, trying: null },
});
/** The app tries a branch of the customised copy (a long name). */
export const CUSTOMISE_TRYING_SAMPLE = launcherSample({
  customisation: { ...SAMPLE_COPY, running: true },
  myVersion: { running: true, newer: 0, accepted: false, clash: false, blocked: SAMPLE_BACK,
    trying: { branch: 'feature/greet-people-in-more-languages', from: 'mine', merged: false, gone: false, newer: 0 } },
});
/** A suggestion was accepted while the app still runs the customised version; the copy is still there. */
export const CUSTOMISE_ACCEPTED_SAMPLE = launcherSample({
  customisation: { ...SAMPLE_COPY, running: true, suggestion: sampleSuggestion('accepted', { included: 'running' }) },
  myVersion: { running: true, newer: 0, accepted: true, clash: false, blocked: SAMPLE_BACK, trying: null },
});
/** Accepted, and the finished copy is gone: the way back and starting a new customisation. */
export const CUSTOMISE_ACCEPTED_NEW_SAMPLE = launcherSample({
  customisation: { inProgress: false, suggestion: sampleSuggestion('accepted', { included: 'running' }) },
  myVersion: { running: true, newer: 0, accepted: true, clash: false, blocked: SAMPLE_BACK, trying: null },
});
/** The self-hosted app ("npm run self-host") trying a PR. */
export const SELF_TRYING_SAMPLE = sampleState({ update: { canSwitch: true, tried: { kind: 'pr', label: 'PR #7', branch: null, number: 7, prState: 'open' } } });
// (Settings → App: scrolled to the top of "Log in another device".)
const deviceSection = js(`(() => { const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === 'Log in another device'); if (!h) throw new Error('No "Log in another device" section'); h.scrollIntoView({ block: 'start' }); })()`);
// Drag the "Your project folder" pin onto the commit farthest from it (the demo folder has uncommitted changes, so this opens
// the "uncommitted changes" window).
const dragPin = js(`(() => {
  const ring = document.querySelector('g.here-pin circle.ring');
  if (!ring) throw new Error('No project folder pin in the picture');
  const mid = (el) => { const b = el.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const from = mid(ring);
  const to = [...document.querySelectorAll('svg circle.commit')].filter((c) => c.getClientRects().length).map(mid)
    .sort((a, b) => Math.hypot(b.x - from.x, b.y - from.y) - Math.hypot(a.x - from.x, a.y - from.y))[0];
  if (!to) throw new Error('No commit to drag the pin onto');
  const send = (target, type, p) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  send(ring, 'pointerdown', from);
  send(window, 'pointermove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  send(window, 'pointermove', to);
  send(window, 'pointerup', to);
})()`);

// Click the pin's "uncommitted changes in N files" note (the demo folder has uncommitted changes): the window opens to look only.
const pinNote = js(`(() => {
  const el = document.querySelector('g.here-pin g.note-link');
  if (!el) throw new Error('No "uncommitted changes" note on the project folder pin');
  // A whole click, pointer down and up first: the note must not start a drag of the pin (or select its commit).
  const b = el.getBoundingClientRect();
  const p = { bubbles: true, cancelable: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  el.dispatchEvent(new PointerEvent('pointerdown', p));
  if (document.querySelector('g.here-pin.dragging')) throw new Error('Pressing the note started dragging the pin');
  window.dispatchEvent(new PointerEvent('pointerup', p));
  el.dispatchEvent(new MouseEvent('click', p));
})()`);

/** Opens the sample PR's (#7) review window: the PRs list, then "Review" on that PR (the list has two). */
function prReview() {
  return [more, tap(TOUR_PR_COUNT), js(`(() => { const li = [...document.querySelectorAll('li.gh-item')].find((e) => e.innerText.includes('#7')); const b = li && [...li.querySelectorAll('button')].find((x) => x.innerText.trim().toLowerCase().startsWith('review')); if (!b) throw new Error('No Review button on PR #7'); b.click(); })()`)];
}

/** The demo branch Claude is still building (see seedWorkingJob), made in the demo by addWorkingBranch. */
export const WORKING_BRANCH = 'feature/time-of-day';

/** The demo branch whose job the person stopped, with a failed task that can be continued (see addStoppedBranch). */
export const STOPPED_BRANCH = 'feature/shout';

/**
 * More made-up PRs from the demo's own branches, so the picture shows both shapes of a PR line on both sides of main:
 * feature/shout's newest commit is newer than main's, so its line curves off that commit onto main a column later;
 * main went on past feature/formal (above main) and feature/farewell (below), so theirs run past the name and curve
 * into main's end (see prRoute in web/src/layout.js).
 */
export const TOUR_MORE_PRS = [
  { number: 9, branch: STOPPED_BRANCH, title: 'Add shout()' },
  { number: 10, branch: 'feature/formal', title: 'Use a formal greeting' },
];
/** What the top bar says about the GitHub PRs: the one from someone else's fork, PR #6 and TOUR_MORE_PRS. */
export const TOUR_PR_COUNT = `${2 + TOUR_MORE_PRS.length} PRs`;

// Where people type: the text box and its send or save button, for the shots with the on-screen keyboard open.
const CHAT_BOX = { input: 'css:.chat-input textarea', button: 'css:.chat-send' };
const DIALOG_BOX = { input: 'css:.backdrop textarea', button: 'css:.backdrop form button[type=submit]' };

/**
 * Every screen the tour takes: { name, page: 'launcher' | 'project' | 'notes' | 'solo' | 'stuck' | 'autopilot' | 'fresh' | 'login', situation, steps, wait, shows, typing, only }.
 * `situation`: in plain words, where the person is and what they most want there; --sense asks Claude whether the
 * screen makes sense for it (screens without one are skipped by --sense).
 * `shows`: texts (or 'css:<selector>') that must be on the screen once the steps ran, else it is reported as not
 * reached. `typing`: { input, button } where people type there, so it is also taken with the on-screen keyboard open.
 * `only`: 'phone' or 'desktop' for screens that only exist on one of them.
 */
/** A made-up record of where a task's time went (see server/buildTime.js), about 20 minutes times `scale`. */
function tourTime(scale = 1) {
  const m = (ms) => Math.round(ms * scale);
  const totals = { setup: m(45000), thinking: m(420000), reading: m(150000), editing: m(90000), install: 95000, tests: m(260000), build: m(80000), screens: m(60000) };
  return {
    ms: Object.values(totals).reduce((a, b) => a + b, 0),
    totals,
    slowest: [
      { command: 'npm test 2>&1 | tee .branch-space-run/tests.log', key: 'npm test', kind: 'tests', ms: m(110000) },
      { command: 'npm install', key: 'npm install', kind: 'install', ms: 95000 },
      { command: 'npm test', key: 'npm test', kind: 'tests', ms: m(90000) },
      { command: 'npm run phone-tour -- --out /tmp/tour', key: 'npm run phone-tour -- --out /tmp/tour', kind: 'screens', ms: m(60000) },
      { command: 'npx vite build', key: 'npx vite build', kind: 'build', ms: m(50000) },
    ],
    commands: {
      'npm test': { n: 3, ms: m(260000), kind: 'tests' },
      'npm install': { n: 1, ms: 95000, kind: 'install' },
      'npx vite build': { n: 2, ms: m(80000), kind: 'build' },
      'npm run phone-tour -- --out /tmp/tour': { n: 1, ms: m(60000), kind: 'screens' },
      'git status': { n: 6, ms: 1800, kind: 'commands' },
    },
  };
}

// ("Copy to…" screens: a row of the Console's "Other files" list by its name, once it shows.)
const madeRows = "const rows = () => [...document.querySelectorAll('.console-tab .also-made tr')]; const wait = async (t, sel) => { let r; for (let i = 0; i < 50; i++) { r = rows().find((x) => x.querySelector(sel)?.innerText.includes(t)); if (r) return r; await new Promise((ok) => setTimeout(ok, 100)); } throw new Error('No row ' + t); };";
// (Notice screens: a burst of notices sent the way any part of the page can (TOAST_EVENT in web/src/copyTo.js).)
const toastBurst = `(() => { const say = (text, kind) => window.dispatchEvent(new CustomEvent('branch-space:toast', { detail: { text, kind } })); say("Couldn't reach GitHub to check for a newer version. Try again later.", 'error'); for (let i = 0; i < 3; i++) say('Copied notes.txt to ~/Documents', 'ok'); say('Added to the task list', 'ok'); say('Claude started on feature/excited', 'ok'); say('You have the latest version.', 'info'); })()`;
export const SCREENS = [
  { name: 'launcher', page: 'launcher', situation: 'The person just opened Branch Space and wants to pick the project to work on, or start a new one.', steps: [], shows: ['Choose a project to work on', 'css:.launcher-computer', 'Status', 'Recent projects', 'Claude accounts…'] },
  { name: 'launcher-end', page: 'launcher', situation: 'The person scrolled down the start screen looking for other ways to start: download a project or make a new one.', steps: [scrollEnd], shows: ['css:.choice-new'] },
  // The start screen's one customisation card in each state (sample answers, see launcherSample): the card is at the bottom.
  { name: 'customise-start', page: 'launcher', situation: 'The person has not customised Branch Space and wants to know what that is and how to start.', init: CUSTOMISE_START_SAMPLE, steps: [scrollEnd], shows: ['Help make Branch Space better', 'Customise Branch Space…'] },
  { name: 'customise-active', page: 'launcher', situation: 'The person has a customisation in progress and wants to carry on with it, or throw it away.', init: CUSTOMISE_ACTIVE_SAMPLE, steps: [scrollEnd], shows: ['You are customising Branch Space', 'Continue customising Branch Space', 'Discard this customisation'] },
  { name: 'customise-waiting', page: 'launcher', situation: 'The person suggested their changes to the official Branch Space and wants to see how the suggestions stand, and carry on with the customisation.', init: CUSTOMISE_WAITING_SAMPLE, steps: [scrollEnd], shows: ['Your suggestion is waiting for review', 'Starting another customisation now isn\'t recommended.', 'Suggestion: 1 waiting'] },
  { name: 'customise-running', page: 'launcher', situation: 'Branch Space is running the person\'s own version; they want to know that, and to carry on customising or go back to the official version.', init: CUSTOMISE_RUNNING_SAMPLE, steps: [scrollEnd], shows: ['You are running your own version of Branch Space', 'Go back to the official version', 'Discard this customisation'] },
  { name: 'customise-back', page: 'launcher', situation: 'The person pressed "Go back to the official version" and wants to know what happens to their changes before confirming.', init: CUSTOMISE_RUNNING_SAMPLE, steps: [scrollEnd, tap('Go back to the official version')], wait: 600, shows: ['Go back to the official version?', 'Not now'] },
  { name: 'customise-running-gone', page: 'launcher', situation: 'Branch Space is running the person\'s own version but their customised copy is gone; they want the way back to the official version.', init: CUSTOMISE_RUNNING_GONE_SAMPLE, steps: [scrollEnd], shows: ['You are running your own version of Branch Space', 'Go back to the official version'] },
  { name: 'customise-trying', page: 'launcher', situation: 'Branch Space is trying one branch of the person\'s customised copy; they want to see that and get back to their version or the official one.', init: CUSTOMISE_TRYING_SAMPLE, steps: [scrollEnd], shows: ['Branch Space is trying the branch feature/greet-people-in-more-languages', 'Open your customised copy', 'Go back to the official version'] },
  { name: 'customise-accepted', page: 'launcher', situation: 'The official Branch Space accepted the person\'s suggestion; they want to switch to the official version and keep their changes.', init: CUSTOMISE_ACCEPTED_SAMPLE, steps: [scrollEnd], shows: ['Your changes are now part of the official Branch Space', 'Switch to the official version', 'Your suggestion was accepted'] },
  { name: 'customise-accepted-new', page: 'launcher', situation: 'The official Branch Space accepted the person\'s suggestion and their finished copy is gone; they want to switch to the official version, or start a new customisation.', init: CUSTOMISE_ACCEPTED_NEW_SAMPLE, steps: [scrollEnd], shows: ['Your changes are now part of the official Branch Space', 'Switch to the official version', 'Customise Branch Space…'] },
  // A project opened for the first time: the "Set up this project" card over the picture (see SetupCard.jsx).
  { name: 'setup-card', page: 'fresh', situation: 'The person just opened this project for the first time; they want to check the few choices that matter (which Claude model builds branches, autopilot) and get on with it, or skip that.', steps: [], wait: 1000, shows: ['Set up this project', 'Building branches', 'Autopilot carries on after a usage limit', 'Looks good', 'Open Settings'] },
  { name: 'main', page: 'project', situation: 'The person opened their project and wants to see at a glance how its branches stand and what Claude is doing.', steps: [], shows: ['css:svg.graph'] },
  // Notices at the bottom (Toast in App.jsx, toastQueue.js): an error goes first, a repeat shows "×3", and the rest wait
  // in line behind the "+N" badge (one at a time on a phone, three on a desktop); pressing it shows the next one.
  { name: 'notices', page: 'project', situation: 'Several things just happened at once: the person wants to read the error first and see that more notices wait, without them covering the picture.', steps: [js(toastBurst)], wait: 600, shows: ['css:.toast-more', "Couldn't reach GitHub"] },
  { name: 'notices-next', page: 'project', situation: 'The person pressed the "+N" badge on a notice to see the next notice waiting in line.', steps: [js(toastBurst), press('.toast-more')], wait: 600, shows: ['×3', 'css:.toast-more'] },
  // Closing a notice: it is marked leaving at once (the next in line shows), folds and fades, ignores a second close, then goes.
  { name: 'notices-close', page: 'project', situation: 'The person closed an error notice and expects it to fade away smoothly, with the next notice taking its place.', steps: [js(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const fail = (m) => { throw new Error('Closing a notice: ' + m); }; const say = (text, kind) => window.dispatchEvent(new CustomEvent('branch-space:toast', { detail: { text, kind } })); say('Something went wrong (closing check)', 'error'); say('Next notice (closing check)', 'ok'); await wait(400); const slot = [...document.querySelectorAll('.toast-slot')].find((s) => s.innerText.includes('closing check') && s.querySelector('.toast.error')); if (!slot) fail('the error did not show'); const h = slot.getBoundingClientRect().height; const x = slot.querySelector('.toast-close'); x.click(); await wait(0); if (!slot.classList.contains('leaving')) fail('not marked leaving'); if (![...document.querySelectorAll('.toast-slot:not(.leaving)')].some((s) => s.innerText.includes('Next notice'))) fail('the next notice did not show at once'); await wait(110); const mid = slot.getBoundingClientRect().height; const o = parseFloat(getComputedStyle(slot.querySelector('.toast')).opacity); if (!(mid < h - 2)) fail('its place did not fold (' + h + ' -> ' + mid + ')'); if (!(o < 0.95)) fail('it did not fade (opacity ' + o + ')'); x.click(); await wait(0); if (document.querySelectorAll('.toast-slot.leaving').length !== 1) fail('a second close closed another notice'); await wait(300); if (slot.isConnected) fail('still there after its fade'); document.body.dataset.noticeCheck = 'ok'; })()`)], wait: 200, shows: ['css:body[data-notice-check="ok"]', 'css:.toast.ok'] },
  // The "More ▾" menu of the top bar (on a desktop everything fits in the bar itself).
  { name: 'more', page: 'project', situation: "On a phone, the person opened the top bar's extra menu to find something that doesn't fit in the bar.", steps: [more], shows: ['Check GitHub now', `GitHub: ${TOUR_PR_COUNT}`, 'Job queue: 1 queued', 'Explore the code'], only: 'phone' },
  // The "Trying … ▾" chip by the logo while the app tries a branch (sample state, see TRYING_SAMPLE), its menu open.
  { name: 'trying-chip', page: 'project', situation: 'Branch Space itself is running a branch of the person\'s customised copy to try it; they want to see that and go back to their own version, or suggest the branch.', init: TRYING_SAMPLE, steps: [press('.trying-chip')], wait: 600, shows: ['Back to my version', 'Back to the official version', 'Suggest feature/greet-people-in-more-languages to Branch Space'] },
  { name: 'trying-chip-self', page: 'project', situation: 'The self-hosted Branch Space is running a PR to try it; the person wants to go back to the main line.', init: SELF_TRYING_SAMPLE, steps: [press('.trying-chip')], wait: 600, shows: ['Trying PR #7', 'Back to main'], only: 'desktop' },
  { name: 'project-menu', page: 'project', situation: "The person tapped the project's name to switch projects or change something about this project.", steps: [click('demo')], shows: ['Open another project', 'Open another project in a new tab'] },
  // On "notes": the demo itself has a (stand-in) GitHub address now, so it no longer offers this.
  { name: 'project-put-on-github', page: 'notes', situation: 'The person wants to put this project on GitHub for the first time, so it is backed up and can be shared.', steps: [click('notes'), tap('Put it on GitHub')], shows: ['Put the project “notes” on GitHub', 'Sign in to GitHub'] },
  // "Sign in to GitHub" pressed: the one-time code and the address to enter it at (the gh stand-in's made-up code; it
  // gives up after 20 seconds and never signs in, so the other screens still show the button).
  { name: 'github-sign-in', page: 'notes', situation: 'The person is not signed in to GitHub on this computer, pressed "Sign in to GitHub" and wants to know what to do next.', steps: [click('notes'), tap('Put it on GitHub'), tap('Sign in to GitHub')], wait: 1500, shows: ['TOUR-1234', 'github.com/login/device'] },
  { name: 'branch-done', page: 'project', situation: 'Claude has finished building this branch; the person wants to know what was done and whether it is ready to merge.', steps: [branch('feature/farewell')], shows: ['feature/farewell', 'Add farewell(name) next to greet(name)'] },
  // Claude's log on the finished branch: folded under its summary, here unfolded.
  { name: 'branch-done-steps', page: 'project', situation: "The person wants to see Claude's log of building this finished branch: the commands it ran and what it changed.", steps: [branch('feature/farewell'), tap("Claude's log"), js(`document.querySelector('.side-task .summary')?.scrollIntoView({ block: 'start' })`)], shows: ["Claude's log", 'npm test'] },
  { name: 'branch-done-end', page: 'project', situation: "The person scrolled to the end of a finished branch's panel to see what else they can do with it, or to remove it.", steps: [branch('feature/farewell'), scrollEnd], shows: ['Remove branch', 'New task on this branch'] },
  // What the finished branch changed: its commits since main at the top of "Check the work", with "Review this work ▾" (the
  // review from the top, or straight at its line-by-line step), under Try it, then Code Space and Chat.
  { name: 'branch-changes', page: 'project', situation: 'The person wants to see what this finished branch changed, commit by commit, open its diff, and check the work.', steps: [branch('feature/farewell'), js(`document.querySelector('.side-check')?.scrollIntoView({ block: 'center' })`)], shows: ['Changes since main', 'Review this work', 'View in Code Space'] },
  { name: 'branch-diff', page: 'project', situation: "The person chose \"Go straight to the diff\" from \"Review this work\" in a branch's panel and wants to see every changed file and open its changed lines.", steps: [branch('feature/farewell'), js(`document.querySelector('.side-check .split-arrow')?.click()`), tap('Go straight to the diff')], wait: 2500, shows: ['The changes, line by line', 'See changes'] },
  { name: 'branch-own-packages', page: 'project', situation: "This branch added Python packages; the person wants to see which ones it has in its own environment, and rebuild that if something seems off.", steps: [branch('feature/farewell'), js(`document.querySelector('.branch-env')?.scrollIntoView({ block: 'center' })`)], shows: ['Own packages:', 'rich==13.7.1', 'Rebuild'] },
  { name: 'branch-kept-files', page: 'project', situation: "Claude's run on this finished branch left files git doesn't track; the person wants to see which, and move them into the project or delete them.", steps: [branch('feature/farewell'), js(`document.querySelector('.kept-outputs')?.scrollIntoView({ block: 'center' })`)], shows: ["Untracked files from Claude's copy", 'Move all to project folder', 'Delete…'] },
  // The finished branch's own line on how its work held up (from the sample records, see seedOutcomes).
  { name: 'branch-done-outcome', page: 'project', situation: "The person wants to know how the work on this finished branch held up since: whether it needed follow-up fixes and how much of it is still there.", steps: [branch('feature/farewell'), js(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.branch-outcome'); i++) await new Promise((r) => setTimeout(r, 100)); const p = document.querySelector('.branch-outcome'); if (!p) throw new Error('No line on how the work held up'); p.scrollIntoView({ block: 'center' }); })()`)], wait: 300, shows: ['1 follow-up fix', '82% of lines kept after 14 days'] },
  { name: 'branch-done-time', page: 'project', situation: "The person wonders why Claude's work on this branch took as long as it did.", steps: [branch('feature/farewell'), tap('Where the time went'), js(`document.querySelector('.side-time')?.scrollIntoView({ block: 'start' })`)], shows: ['Running tests', 'Slowest commands'] },
  { name: 'branch-failed', page: 'project', situation: 'Claude stopped partway on this branch because it ran out of usage; the person wants to know what happened and how to carry on.', steps: [branch('feature/excited')], shows: ['feature/excited', 'Make the greeting excited', 'Claude ran out of usage on the account Default'] },
  { name: 'branch-failed-end', page: 'project', situation: "The person scrolled to the end of an unfinished branch's panel, to see what they can do with it, or to remove it.", steps: [branch('feature/excited'), scrollEnd], shows: ['Remove branch'] },
  // The branch Claude is still building (the tour's sample, see seedWorkingJob): its task as one line, its plan's
  // progress bar, what it is doing now (which opens Claude's log, folded at first), the task's details as a small line,
  // and last Chat and "Stop Claude" side by side; further down, "Remove branch…".
  { name: 'branch-working', page: 'project', situation: 'Claude is halfway through building this branch; the person mainly wants to follow along, see what it was asked and how far it has got, or stop it.', steps: [branch(WORKING_BRANCH)], shows: [WORKING_BRANCH, 'Greet people by the time of day', '3 of 5 steps done', 'Running the tests again', 'Stop'] },
  // The same with Claude's log opened from its activity line: the log right under it (Chat and Stop follow below it).
  { name: 'branch-working-log', page: 'project', situation: "Claude is building this branch and the person opened its log from the activity line to follow the commands it runs and the files it changes.", steps: [branch(WORKING_BRANCH), tap('Running the tests again')], shows: ['Running the tests again', 'npm test'] },
  { name: 'branch-working-end', page: 'project', situation: "Claude is still building this branch; the person scrolled down to see what else they can do, such as removing the branch.", steps: [branch(WORKING_BRANCH), scrollEnd], shows: ['Remove branch'] },
  { name: 'branch-plain', page: 'project', situation: 'A branch nobody asked Claude to build; the person wants to see what is on it and decide what to do with it.', steps: [branch('feature/formal')], shows: ['feature/formal', 'Changes since main', 'Into main'] },
  // A branch whose work is already in main (feature/license, see make-demo-repo.sh): no "Into main" card, and the
  // "Remove branch…" button says in its hover text that removing it loses nothing.
  { name: 'branch-merged', page: 'project', situation: 'A branch whose work is already in main; the person wants to see that, and tidy it away.', steps: [branch('feature/license'), js(`(async () => { await new Promise((r) => setTimeout(r, 400)); if ([...document.querySelectorAll('.panel h3')].some((h) => /Into main/.test(h.innerText))) throw new Error('An already-merged branch still shows the "Into main" card'); document.body.dataset.noIntoMain = 'ok'; })()`)], shows: ['Changes since main', 'Remove branch', 'css:body[data-no-into-main="ok"]'] },
  { name: 'branch-merged-end', page: 'project', situation: "The person scrolled to the end of an already-merged branch's panel to remove it, and wants to know that removing it loses nothing.", steps: [branch('feature/license'), scrollEnd, js(`const b = [...document.querySelectorAll('.panel button')].find((x) => /Remove branch/.test(x.innerText)); if (!/already in main, so removing it loses nothing/.test(b?.title ?? '')) throw new Error('Remove branch… has no "already merged" hover text'); document.body.dataset.mergedHint = 'ok'`)], shows: ['Remove branch', 'css:body[data-merged-hint="ok"]'] },
  { name: 'branch-main', page: 'project', situation: 'The person tapped the main line and wants to see where the project stands and start something new from it.', steps: [branch('main'), js(`(() => { const b = [...document.querySelectorAll('.panel button')].find((x) => /New branch from here/.test(x.innerText)); if (!b) throw new Error('No "New branch from here" button in the panel'); b.scrollIntoView({ block: 'center' }); })()`)], shows: ['css:aside.panel', 'New branch from here'] },
  { name: 'review', page: 'project', situation: 'Claude finished a branch and the person wants to go through what it changed, step by step, before merging it.', steps: [branch('feature/farewell'), tap('Review this work')], wait: 2500, shows: ['What was asked'] },
  { name: 'review-end', page: 'project', situation: "The person reached the end of a branch's review and wants to decide whether it is good to merge.", steps: [branch('feature/farewell'), tap('Review this work'), scrollEnd], wait: 2500, shows: ['What next', 'Accept it through PR #6'] },
  // The sample PR (#7, from someone else's fork; its clash and Claude's review are made up for the tour, see githubStandIn).
  { name: 'github-prs', page: 'project', situation: 'The person wants to see which proposed changes (PRs) on GitHub are waiting for them.', steps: [more, tap(`GitHub: ${TOUR_PR_COUNT}`)], shows: ['Waiting on GitHub'] },
  // The second sample PR (#6) from the demo's own branch: its dashed line, badge and Claude mark in the picture.
  { name: 'pr-line-picture', page: 'project', situation: 'The person looks at the picture and wants to tell which branch has an open PR on GitHub.', steps: [], wait: 1500, shows: ['css:svg g.pr-link'] },
  { name: 'pr-line-badge', page: 'project', situation: 'The person selected a branch that has an open PR on GitHub and wants to see how that PR stands.', steps: [branch('feature/farewell')], wait: 1500, shows: ['css:svg g.pr-link', 'feature/farewell'] },
  // The sample PR #7's own row in the picture (from someone else's fork) tapped: its panel, with Claude's review and GitHub.
  { name: 'fork-pr', page: 'project', situation: "Someone else proposed a change from their own fork on GitHub; the person tapped its row and wants to know what it is and how to look at it.", steps: [press('svg g.fork-head')], wait: 1000, shows: ['Look at it', 'Review with Claude', 'Details', "ada's fork"] },
  // The old branch left on GitHub (its ring on main's line, see TOUR_REMOTE_BRANCH) tapped: a branch only on the remote.
  { name: 'remote-branch', page: 'project', situation: 'The person tapped a branch as it is on GitHub and wants to see how it compares with their branches here and what they can do with it.', steps: [press('svg g.remote-mark')], wait: 1500, shows: ['Work with it', 'Compared with your branches here'] },
  { name: 'pr-review', page: 'project', situation: 'Someone else proposed a change on GitHub; the person wants to understand it and decide whether to accept it.', steps: prReview(), wait: 3000, shows: ['What people said'] },
  // Claude's review tab: its findings with tick boxes and the "Fix these with Claude" box; and what people said.
  { name: 'pr-review-claude', page: 'project', situation: "The person reads Claude's review of someone else's proposed change, to decide what to ask for before accepting it.", steps: [...prReview(), tap("Claude's review")], wait: 3000, shows: ['Needs changes first'] },
  { name: 'pr-review-claude-end', page: 'project', situation: "Having read Claude's review, the person wants Claude to fix the problems it found, or to reply to the author.", steps: [...prReview(), tap("Claude's review"), scrollEnd], wait: 3000, shows: ['Fix these with Claude'] },
  { name: 'pr-review-said', page: 'project', situation: 'The person wants to read what other people said about a proposed change on GitHub.', steps: [...prReview(), tap('What people said')], wait: 3000, shows: ['Could the list live in a separate file'] },
  { name: 'chat', page: 'project', situation: 'The person wants to ask Claude something or talk an idea over, typing at the bottom.', steps: [tap('Chat')], shows: ['css:.chat-input textarea'], typing: CHAT_BOX },
  // A reply's numbers, unfolded: how long it took and how many tokens it used (closed by default; for the curious).
  { name: 'chat-reply-details', page: 'project', situation: 'The person wondered why a reply was slow and opened its Details to see how long each part took and how many tokens it used.', steps: [tap('Chat'), js(`const d = [...document.querySelectorAll('.msg-details')].at(-1); if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); }`)], shows: ['Tokens read', 'Context 702k / 1M'] },
  { name: 'chat-top', page: 'project', situation: 'The person scrolled to the start of the chat to see how the conversation began.', steps: [tap('Chat'), scrollTop], shows: ['Can you add a farewell function'] },
  { name: 'chat-middle', page: 'project', situation: 'The person is reading back through a longer chat with Claude.', steps: [tap('Chat'), js(`document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight / 2 - el.clientHeight / 2; })`)], shows: ['css:.chat-input'] },
  // "Earlier chats": "New chat" and the chat on show at the top, then the main line's set-aside chats, and further down
  // one entry per branch with its chat and its set-aside ones dimmer under it.
  { name: 'chat-earlier', page: 'project', situation: "The person wants to go back to an earlier chat, or start a new one. The list scrolls, so this screenshot shows only its first screenful (the current chat and the first groups); the groups of chats further down, the older ones and the end of the list are on other screens (chat-earlier-branches, chat-earlier-end), so don't judge counts or what's missing below the fold.", steps: [tap('Chat'), tap('Earlier')], shows: ['Current chat', 'main (main line)', 'Chats about main (main line)', 'css:.chat-history-new'] },
  { name: 'chat-earlier-branches', page: 'project', situation: 'The person looks for a chat they had about a particular branch.', steps: [tap('Chat'), tap('Earlier'), js(`[...document.querySelectorAll('.chat-history-group-block')].find((s) => /^Chats about feature\\//.test(s.innerText))?.scrollIntoView({ block: 'start' })`)], shows: ['Chats about feature/', 'css:.chat-history-earlier'] },
  { name: 'chat-earlier-end', page: 'project', situation: 'The person scrolled to the bottom of the list of earlier chats, perhaps to tidy up old ones.', steps: [tap('Chat'), tap('Earlier'), scrollEnd], shows: ['Tidy up', 'End of the list'] },
  // On a branch's chat (picked from the list), that chat is the current one and the main line's chat heads its group.
  { name: 'chat-earlier-on-branch', page: 'project', situation: "While in a branch's chat, the person opened the list of earlier chats to switch to another one.", steps: [tap('Chat'), tap('Earlier'), tap('Farewell function and its test'), tap('Earlier')], shows: ['feature/farewell', 'Chats about main (main line)'] },
  // On a desktop the chat's introduction is always shown, so there is nothing to unfold.
  { name: 'chat-about', page: 'project', situation: 'The person wants to know what this chat is for and what Claude can do here.', steps: [tap('Chat'), tap('About this chat')], shows: ['Talk about this branch or share ideas'], only: 'phone' },
  // A job Claude asks for (a ```job block): its card offers the queue and "Start now", nothing about running on the card.
  { name: 'chat-job-card', page: 'project', situation: 'Claude suggests running a long command as a job; the person decides whether to let it run, and how.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-job-1"]')?.scrollIntoView({ block: 'start' })`)], shows: ['Claude wants to run this as a job', 'Trains the greeting model', 'Variables', 'CUDA_VISIBLE_DEVICES='] },
  // A job's card in a project with several slots, some busy, one free, and a temporary one: a row per slot, clicked to
  // add it there, then "+ New slot" for another temporary one (slot 5), with the computer's free memory under it.
  { name: 'chat-job-card-slots', page: 'project', situation: "Claude suggests a job and the project's queue has several slots; the person picks where it should run.", steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-job-1"] .slot-choice')?.scrollIntoView({ block: 'center' })`)], shows: ['Jobs in the same slot run one after another', 'Slot 3', "Claude's pick", "Claude's reason", 'Add to slot 1', 'temporary', '+ New slot', 'slot 5, just for now'] },
  // …in a project whose queue is paused (on "notes"), where Claude suggested a slot that isn't there.
  { name: 'chat-job-card-paused', page: 'notes', situation: "Claude suggests a job while the project's queue is paused; the person needs to understand when it would run.", steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-notes-job"]')?.scrollIntoView({ block: 'center' })`)], shows: ['Queue paused: added to slot 2', "which doesn't exist", 'Resume the queue', 'keep waiting', 'Always allow this job'] },
  // …and with a single slot (on "solo"), which is busy: a plain "Add to queue" beside "Start now" and "+ New slot".
  { name: 'chat-job-card-one-slot', page: 'solo', situation: 'Claude suggests a job in a project whose queue has a single, busy slot; the person decides whether to wait or start it now.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-solo-job"]')?.scrollIntoView({ block: 'center' })`)], shows: ['Add to queue', 'Start now', '+ New slot', 'Runs on'] },
  // A command Claude asked to run on another branch, still waiting from before its chat was closed and reopened.
  { name: 'chat-command-other-branch', page: 'project', situation: 'Claude asked earlier to run a command on another branch and it still waits; the person decides whether to run it.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-run-2"]')?.scrollIntoView({ block: 'center' })`)], shows: ['Runs on', 'output comes back to this chat', 'Asked in an earlier session', 'Start now', 'Runs the farewell test'] },
  // A command that waits while the project folder has another branch open than the chat's: the card names the code that runs.
  { name: 'chat-command-folder-branch', page: 'project', situation: "Claude asks to run a command, but the person's project folder has another branch open than the chat's; the person decides whether to run it on that branch, switch the folder or cancel.", steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-run-3"]')?.scrollIntoView({ block: 'center' })`)], shows: ['Runs on', 'autopilot/2026-12-27', 'the branch your project folder has open', 'Run on autopilot/2026-12-27 anyway', 'Switch the folder to main and run', 'Cancel'] },
  // A finished command's card, with "Keep as a job".
  { name: 'chat-command-done', page: 'project', situation: 'A command Claude ran from the chat has finished; the person wants to see how it went, and maybe keep it.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-run-1"]')?.scrollIntoView({ block: 'center' })`)], shows: ['Keep as a job', 'Ran with', 'NODE_ENV=test'] },
  // (Its status line under the tabs: the computer's load and what jobs run in, whatever tab is on show.)
  { name: 'console', page: 'project', situation: 'The person opened the Console to see the jobs running or finished in this project, and how loaded the computer is.', steps: [tap('Console')], shows: ['css:.term-bar', '+ New job', 'Ran:', 'css:.console-status', 'RAM', 'Runs'] },
  { name: 'console-queue-settings', page: 'project', situation: "In the Console, the person looks at the queue's slots, the computer's load and what the jobs run in.", steps: [tap('Console'), openQueue, js(`document.querySelector('.console-more, .slot-strip')?.scrollIntoView({ block: 'end' })`)], wait: 300, shows: ['Pause all slots', 'css:.console-status', 'css:.slot-chip.offer'] },
  // ("Ask Claude" on a job's tab: the chat opens with the run on show as a chip in its message box, see AskClaude.jsx.)
  { name: 'console-ask-claude', page: 'project', situation: 'The person wants to ask Claude about one run of a job in the Console: the chat opens with that run attached to the message box, ready for their question.', steps: [tap('Console'), tap('Lint'), press('.console-tab .console-ask')], wait: 600, shows: ['css:.chat-input .ask-chip', 'Lint · run 1 · finished OK'] },
  { name: 'console-output', page: 'project', situation: 'The person wants to read the output of a finished job.', steps: [tap('Console'), tap('Long output')], shows: ['of a long output'] },
  // (Its whole environment once, in the "Ran with" block above its output: its own variables on the summary line, the
  // one it set in place of the project's saying so; every variable, the project's too, in the block's fold, the one it
  // overrode with the project's value struck through.)
  { name: 'console-job-environment', page: 'project', situation: 'The person checks which settings a job ran with.', steps: [tap('Console'), tap('Long output'), js(`document.querySelector('.console-tab .ran-with-block')?.scrollIntoView({ block: 'center' })`)], wait: 500, shows: ['Ran with', 'WANDB_MODE=offline', 'instead of the project’s “online”', '+ 1 project variable'] },
  { name: 'console-run-details', page: 'project', situation: 'The person checks which variables from the project settings a finished job got.', steps: [tap('Console'), tap('Long output'), press('.console-tab summary.ran-with-line'), js(`document.querySelector('.console-tab .ran-with-all')?.scrollIntoView({ block: 'end' })`)], wait: 500, shows: ['css:.ran-with-all', 'DATA_DIR', 'WANDB_MODE', 'CUDA_VISIBLE_DEVICES', 'for this one only'] },
  // "Run again" with its menu open: each way to run it again, with a hint saying how it differs.
  { name: 'console-run-again', page: 'project', situation: 'The person wants to run a finished job again and wonders how the ways to do so differ.', steps: [tap('Console'), tap('Long output'), press('.rerun-more')], wait: 400, shows: ['Run again on another branch…', 'The same command, on the latest commit', 'Edit and run again…'] },
  // Each way to run it again sets the next run up in a draft "Run 2 (new)" tab of its own, in place of the old run's
  // output: its command, where it will run, its own variables, and the branch picker, the slot rows or the whole form.
  { name: 'console-run-again-other', page: 'project', situation: 'The person picked "Run again on another branch…" and sets up the next run: which branch, with what command and variables.', steps: [tap('Console'), tap('Long output'), press('.rerun-more'), tap('Run again on another branch')], wait: 400, shows: ['css:.console-run-pick.draft.active', 'Run 2 (new)', 'Run again on another branch', 'Will run on', 'css:.console-draft select.console-rerun-on', 'WANDB_MODE=offline', 'Pick a branch, then the slot to run it in', 'Cancel'] },
  { name: 'console-run-again-slot', page: 'project', situation: 'The person pressed "Run again" in a project with several slots and must pick the slot the next run goes into.', steps: [tap('Console'), tap('Long output'), press('.rerun-main')], wait: 400, shows: ['css:.console-run-pick.draft.active', 'Run 2 (new)', 'css:.console-draft .slot-choice', 'WANDB_MODE=offline'] },
  { name: 'console-edit-run-again', page: 'project', situation: 'The person picked "Edit and run again…" to change the command or its variables before running it again.', steps: [tap('Console'), tap('Long output'), press('.rerun-more'), tap('Edit and run again')], wait: 400, shows: ['css:.console-run-pick.draft.active', 'Run 2 (new)', 'Edit and run again', 'css:.console-draft textarea.msg-run-command-edit', 'WANDB_MODE'] },
  // The draft tab kept while the old run is looked at: what was typed stays, and Cancel takes the draft tab away again.
  { name: 'console-run-again-draft-check', page: 'project', situation: 'While setting up the next run, the person looks back at the old run, returns to the setup, and then cancels it.', steps: [tap('Console'), tap('Long output'), press('.rerun-more'), tap('Edit and run again'), js(`(async () => { const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms)); const fail = (m) => { throw new Error('Draft tab: ' + m); }; const seen = (el) => !!el && el.getClientRects().length > 0; const q = (sel) => document.querySelector('.console-tab ' + sel); await wait(); if (!seen(q('.console-run-pick.draft.active'))) fail('no draft tab on show'); if (seen(q('.console-job'))) fail('the old run\\'s output still shows'); const box = q('.console-draft textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(box, box.value + ' --again'); box.dispatchEvent(new Event('input', { bubbles: true })); await wait(); [...document.querySelectorAll('.console-tab .console-run-pick')].find((b) => b.innerText.trim().startsWith('Run 1')).click(); await wait(); if (seen(q('.console-draft'))) fail('the setup still shows over run 1'); if (!seen(q('.console-job'))) fail('run 1\\'s output did not show'); if (!seen(q('.console-run-pick.draft'))) fail('the draft tab went'); q('.console-run-pick.draft').click(); await wait(); if (!q('.console-draft textarea').value.endsWith(' --again')) fail('what was typed was lost'); [...q('.console-draft').querySelectorAll('button')].find((b) => b.innerText.trim() === 'Cancel').click(); await wait(); if (seen(q('.console-run-pick.draft')) || seen(q('.console-draft'))) fail('Cancel left the draft'); if (!seen(q('.console-job'))) fail('Cancel did not bring the run back'); if (!seen(q('.console-dropped'))) fail('Cancel said nothing about the dropped setup'); [...q('.console-dropped').querySelectorAll('button')].find((b) => b.innerText.trim() === 'Undo').click(); await wait(); if (!seen(q('.console-run-pick.draft.active'))) fail('Undo did not bring the draft tab back'); if (!q('.console-draft textarea').value.endsWith(' --again')) fail('Undo lost what was typed'); [...q('.console-draft').querySelectorAll('button')].find((b) => b.innerText.trim() === 'Cancel').click(); await wait(); if (!seen(q('.console-dropped'))) fail('The second Cancel said nothing'); document.body.dataset.draftCheck = 'ok'; })()`)], wait: 300, shows: ['css:body[data-draft-check="ok"]', 'of a long output', 'Setup for Run 2 dropped, nothing was started.', 'Undo'] },
  // A job whose branch was removed: only another branch can be picked in its draft tab.
  { name: 'console-branch-removed-run-again', page: 'project', situation: "The person wants to run a job again whose branch was removed, so it must go on another branch.", steps: [tap('Console'), tap('python plot_greetings'), press('.rerun-more'), tap('Run again on another branch')], wait: 400, shows: ['css:.console-run-pick.draft.active', 'Its branch was removed', 'css:.console-draft select.console-rerun-on'] },
  // …and in one half of a split Console.
  { name: 'console-split-run-again', page: 'project', situation: 'With the Console split in two, the person sets up the next run of the job in one half while watching the other.', steps: [tap('Console'), press('.term-split'), tap('Side by side'), tap('Long output'), press('.console-half.active .rerun-more'), tap('Edit and run again')], wait: 400, shows: ['css:.console-half .console-run-pick.draft.active', 'css:.console-half .console-draft textarea.msg-run-command-edit', 'css:.console-half .console-half-title', 'Run 2 (new)'], only: 'desktop' },
  // A finished job's files section (heading, where, a lone "Other files" list with no sub-label), grouped by folder: closed, then with a folder and its long list of files open.
  { name: 'console-made-files', page: 'project', situation: 'A job made files; the person wants to see what it made, and where.', steps: [tap('Console'), tap('Made files'), js(`document.querySelector('.console-tab .also-made')?.scrollIntoView({ block: 'center' })`)], shows: ['Files made or changed by this run', 'in the project folder', 'results/', 'summary.csv'] },
  { name: 'console-made-pictures', page: 'project', situation: 'A job made several plots with long paths; the person wants to see them side by side and open, show or download one.', steps: [tap('Console'), tap('Many pictures'), js(`(async () => { let n = document.querySelector('.console-tab .msg-made-tile'); for (let i = 0; !n && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); n = document.querySelector('.console-tab .msg-made-tile'); } if (!n) throw new Error('No picture tile'); n.scrollIntoView({ block: 'center' }); })()`)], shows: ['Files made or changed by this run', 'validation-loss'] },
  { name: 'console-made-picture-single', page: 'project', situation: 'A job made one plot; the person wants to see it large, not shrunk.', steps: [tap('Console'), tap('One picture'), js(`(async () => { let n = document.querySelector('.console-tab .msg-made-tile'); for (let i = 0; !n && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); n = document.querySelector('.console-tab .msg-made-tile'); } if (!n) throw new Error('No picture tile'); n.scrollIntoView({ block: 'center' }); })()`)], shows: ['Files made or changed by this run', 'loss-curve'] },
  { name: 'console-made-removed', page: 'project', situation: 'Some files a job made were deleted since (its branch\'s folder was tidied up); the person wants to see which are gone rather than broken pictures and dead links.', steps: [tap('Console'), tap('Removed files'), js(`(async () => { let n = document.querySelector('.console-tab .msg-made-tile.gone'); for (let i = 0; !n && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); n = document.querySelector('.console-tab .msg-made-tile.gone'); } if (!n) throw new Error('No removed picture tile'); n.scrollIntoView({ block: 'start' }); })()`)], shows: ['css:.msg-made-tile.gone', '(removed)'] },
  { name: 'console-made-removed-list', page: 'project', situation: 'Some files a job made were deleted since; the person wants to see that its page and other files are gone, and which are still there.', steps: [tap('Console'), tap('Removed files'), js(`(async () => { let n = document.querySelector('.console-tab .msg-made-gone-page'); for (let i = 0; !n && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); n = document.querySelector('.console-tab .msg-made-gone-page'); } if (!n) throw new Error('No removed page'); n.scrollIntoView({ block: 'start' }); })()`)], shows: ['css:.msg-made-gone-page', 'css:.also-made-folder.gone', 'notes.txt'] },
  { name: 'console-made-files-stopped', page: 'project', situation: 'A job made files in a folder too deep to look through whole; the person wants to know whether the list is complete.', steps: [tap('Console'), tap('Made files'), js(`(async () => { let n = document.querySelector('.console-tab .msg-made-stopped'); for (let i = 0; !n && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); n = document.querySelector('.console-tab .msg-made-stopped'); } if (!n) throw new Error('No stopped-early note'); n.scrollIntoView({ block: 'center' }); })()`)], shows: ['Stopped looking early, so this list may be incomplete'] },
  { name: 'console-made-files-open', page: 'project', situation: 'The person looks through the many files a job made, folder by folder.', steps: [tap('Console'), tap('Made files'), js(`(async () => { const find = (t) => [...document.querySelectorAll('.console-tab .also-made-toggle')].find((b) => b.innerText.includes(t)); const wait = async (t) => { let b = find(t); for (let i = 0; !b && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); b = find(t); } if (!b) throw new Error('No folder ' + t); return b; }; (await wait('logs/')).click(); (await wait('results/')).click(); (await wait('run1/')).click(); await new Promise((r) => setTimeout(r, 200)); document.querySelector('.console-tab .also-made-all')?.scrollIntoView({ block: 'start' }); })()`)], shows: ['Show all 8', 'results/'] },
  { name: 'console-made-files-run', page: 'project', situation: 'The person looks for one particular result among the files a job made.', steps: [tap('Console'), tap('Made files'), js(`(async () => { const find = (t) => [...document.querySelectorAll('.console-tab .also-made-toggle')].find((b) => b.innerText.includes(t)); const wait = async (t) => { let b = find(t); for (let i = 0; !b && i < 50; i++) { await new Promise((r) => setTimeout(r, 100)); b = find(t); } if (!b) throw new Error('No folder ' + t); return b; }; (await wait('logs/')).click(); (await wait('results/')).click(); (await wait('run1/')).click(); await new Promise((r) => setTimeout(r, 200)); [...document.querySelectorAll('.console-tab .also-made-toggle')].find((b) => b.innerText.includes('run1/'))?.scrollIntoView({ block: 'start' }); })()`)], shows: ['run1/', 'model.pt'] },
  // "Copy to…" on a folder of the list: the window starts in the last folder used (~/results/), suggesting its subfolders.
  { name: 'console-made-files-copy', page: 'project', situation: 'The person wants to keep one run\'s results by copying its folder somewhere of their own.', steps: [tap('Console'), tap('Made files'), js(`(async () => { ${madeRows} (await wait('results/', '.also-made-toggle')).querySelector('.also-made-toggle').click(); (await wait('run1/', '.also-made-toggle')).querySelector('.also-made-copy').click(); })()`)], wait: 800, shows: ['css:.modal.copy-to', 'To the folder', 'paper-figures/', '~/results/run1/', 'Copy'] },
  // …and on a file already in that folder: it says so and offers Replace instead of Copy.
  { name: 'console-made-files-copy-replace', page: 'project', situation: 'The person copies a file to a folder that already has a file of that name, and must decide whether to replace it.', steps: [tap('Console'), tap('Made files'), js(`(async () => { ${madeRows} (await wait('summary.csv', '.also-made-name')).querySelector('.also-made-copy').click(); })()`)], wait: 800, shows: ['css:.modal.copy-to', '~/results/summary.csv', 'is there already', 'Replace'] },
  { name: 'console-running', page: 'project', situation: 'A job is still running; the person wants to see that it is going and what it prints.', steps: [tap('Console'), tap('Slow job'), js(`document.querySelector('.console-tab .msg-run-command')?.scrollIntoView({ block: 'center' })`)], shows: ['sleep 600'] },
  // A running job in its Terminal view: a live terminal screen (xterm.js) of a full-screen program (less), typed to
  // directly. (The sizes are taken at the same time, each with a view of its own: the job's terminal has the size of the
  // one that opened last, as with several windows on one terminal, so a big screen may show less drawn for a phone.)
  // (The tab's own Log | Terminal switch: "+ Terminal" and a terminal's tab start with that word too.)
  { name: 'console-terminal', page: 'project', situation: 'A running program shows a live screen; the person wants to watch it or type to it.', steps: [tap('Console'), tap('Live screen'), js(`(() => { const b = [...document.querySelectorAll('.console-tab .job-view-switch button')].find((x) => x.innerText.trim() === 'Live screen'); if (!b) throw new Error('No Live screen switch on the tab'); b.click(); })()`), js(`document.querySelector('.job-terminal-wrap')?.scrollIntoView({ block: 'end' })`)], wait: 1500, shows: ['css:.job-terminal .xterm-screen', 'What you type here goes straight to the job'] },
  // "+ Terminal" first asks which branch's folder to open the terminal in, starting on the chat's branch (else the main line).
  { name: 'console-terminal-pick', page: 'project', situation: "The person wants to open a terminal and must pick which branch's folder it opens in.", steps: [tap('Console'), press('.term-add-terminal')], wait: 300, shows: ['New terminal', 'Open a terminal in the folder of', 'css:.terminal-pick select', 'css:.terminal-pick-open'] },
  // A terminal of the person's own (their shell, "+ Terminal"), open on the main line in its Terminal view; then the commands
  // typed in it ("Pick a command to make a job from"), and the New job form filled in with one of them.
  { name: 'console-shell', page: 'project', situation: 'The person typed commands in a terminal of their own and may want to turn one into a job.', steps: [tap('Console'), tap('Terminal · main'), js(`document.querySelector('.console-terminal .job-terminal-wrap')?.scrollIntoView({ block: 'end' })`)], wait: 1500, shows: ['css:.console-terminal .job-terminal .xterm-screen', 'Pick a command', 'Close terminal', 'This is your own terminal'] },
  // …and its top bar ("Pick a command to make a job from", "Close terminal", Log | Terminal, Expand) in sight, which the
  // shot above scrolls past on a phone to show the terminal itself.
  { name: 'console-shell-top', page: 'project', situation: 'The person looks for what they can do with their terminal, such as making a job from it or closing it.', steps: [tap('Console'), tap('Terminal · main'), js(`document.querySelector('.console-terminal .console-run-top')?.scrollIntoView({ block: 'center' })`)], wait: 800, shows: ['css:.console-terminal .console-buttons', 'Make a job', 'Close terminal'] },
  { name: 'console-shell-commands', page: 'project', situation: 'The person wants to make a job from a command they typed earlier in the terminal.', steps: [tap('Console'), tap('Terminal · main'), tap('Pick a command')], wait: 800, shows: ['Pick a command you typed here', 'ready to train'] },
  { name: 'console-shell-new-job', page: 'project', situation: 'The person turns a command they typed into a job, and checks it before starting it.', steps: [tap('Console'), tap('Terminal · main'), tap('Pick a command'), js(`(async () => { const f = () => [...document.querySelectorAll('.terminal-command')].find((x) => x.innerText.includes('ready to train')); let b = f(); for (let i = 0; !b && i < 80; i++) { await new Promise((r) => setTimeout(r, 100)); b = f(); } if (!b) throw new Error('No typed command to pick'); b.click(); })()`)], wait: 500, shows: ['New job from a command typed in a terminal', 'css:textarea.msg-run-command-edit'] },
  { name: 'console-new-job', page: 'project', situation: 'The person wants to start a new job by typing a command.', steps: [tap('Console'), tap('New job')], shows: ['css:textarea.msg-run-command-edit'],
    typing: { input: 'css:textarea.msg-run-command-edit', button: 'css:.console-form button[type=submit]' } },
  // The queue's slots in the Console: a chip each; pressing one opens just that slot over the jobs (a sheet on a phone),
  // here the free slot 3 with the offer to move the job waiting in slot 1 to it, and a busy slot 1 with its waiting job.
  { name: 'console-slots', page: 'project', situation: "The person pressed a free slot's chip in the Console to see whether a waiting job could use it.", steps: [tap('Console'), openQueue, tap('Slot 3')], wait: 300, shows: ['css:.slot-pop', 'Slot 3', 'free', 'Move it to slot 3', 'All slots…'] },
  // Every way to open, switch and close a slot's popover, checked by pressing them (a step throws if one fails), and
  // left open on slot 2 over the job it opened from slot 1.
  { name: 'console-slot-close', page: 'project', situation: "The person opens one slot after another from the Console's chips and closes them again, with the job they opened still in view.", steps: [tap('Console'), js(`(async () => { const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms)); const pop = () => document.querySelector('.slot-pop'); const chip = (n) => document.querySelector('.slot-chip[data-chip="' + n + '"]'); const fail = (m) => { throw new Error('Slot popover: ' + m); }; const title = () => pop()?.querySelector('.slot-pop-title')?.innerText ?? ''; chip(1).click(); await wait(); if (!title().startsWith('Slot 1')) fail('chip 1 did not open slot 1'); if (!document.querySelector('.console-win .console-body')?.getClientRects().length) fail('the jobs are hidden'); const r = pop().getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!pop().contains(hit)) fail('something covers it'); if (r.bottom > innerHeight || r.right > innerWidth) fail('it goes off the page'); if (pop().closest('.console-win')) fail('drawn inside the Console window'); chip(1).click(); await wait(); if (pop()) fail('the same chip did not close it'); chip(1).click(); await wait(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(); if (pop()) fail('Esc did not close it'); if (!document.querySelector('.console-win')) fail('Esc closed the Console too'); chip(1).click(); await wait(); pop().querySelector('.slot-pop-close').click(); await wait(); if (pop()) fail('x did not close it'); chip(1).click(); await wait(); document.querySelector('.console-win-head h2').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await wait(); if (pop()) fail('a press outside did not close it'); chip(1).click(); await wait(); chip(3).click(); await wait(); if (!title().startsWith('Slot 3') || !pop().innerText.includes('Move it to slot 3')) fail('chip 3 did not switch it to slot 3'); if (pop().querySelector('.queue-row')) fail('the free slot 3 lists jobs of another slot'); [...pop().querySelectorAll('button')].find((b) => b.innerText.includes('All slots')).click(); await wait(300); if (pop() || !document.querySelector('.queue-list')) fail('All slots did not open the queue list'); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(); chip(1).click(); await wait(); pop().querySelector('button.queue-cmd').click(); await wait(400); if (pop()) fail('a job name did not close it'); if (!document.querySelector('.console-win')?.innerText.includes('sleep 600')) fail('a job name did not open that job'); chip(2).click(); await wait(); if (!title().startsWith('Slot 2')) fail('chip 2 did not open slot 2'); document.body.dataset.slotCheck = 'ok'; })()`)], wait: 300, shows: ['css:body[data-slot-check="ok"]', 'css:.slot-pop', 'Slot 2', 'Plots'], only: 'desktop' },
  { name: 'console-slot-busy', page: 'project', situation: "The person pressed a busy slot's chip in the Console to see what runs there and what waits behind it, and to reorder or start the waiting job.", steps: [tap('Console'), openQueue, tap('Slot 1')], wait: 300, shows: ['css:.slot-pop', 'Running', 'Slow job', 'Next in line', 'Start now', 'Remove'] },
  { name: 'console-waiting', page: 'project', situation: 'A job waits its turn in the queue; the person wants to know why, and when it will run.', steps: [tap('Console'), tap('Next in line')], shows: ['echo waited in line', 'Will run with', 'SEED=3'] },
  // On a desktop the chat and the Console sit side by side.
  { name: 'chat-console', page: 'project', situation: 'On a computer, the person chats with Claude while keeping an eye on the jobs in the Console beside it.', steps: [tap('Chat'), tap('Console')], shows: ['css:.chat-input textarea', 'Jobs from every branch'], only: 'desktop' },
  { name: 'chat-console-details', page: 'project', situation: "On a computer, the person checks which settings a job ran with while chatting with Claude.", steps: [tap('Chat'), tap('Console'), tap('Long output'), press('.console-tab summary.ran-with-line'), js(`document.querySelector('.console-tab .ran-with-all')?.scrollIntoView({ block: 'end' })`)], wait: 500, shows: ['WANDB_MODE=offline', 'Runs with', 'DATA_DIR', 'for this one only'], only: 'desktop' },
  { name: 'chat-console-output', page: 'project', situation: "On a computer, the person reads a job's output while chatting with Claude.", steps: [tap('Chat'), tap('Console'), tap('Long output')], shows: ['css:.chat-input textarea', 'of a long output'], only: 'desktop' },
  // …and the branch panel beside the chat.
  { name: 'chat-branch', page: 'project', situation: 'On a computer, the person talks with Claude while looking at a finished branch beside the chat.', steps: [tap('Chat'), branch('feature/farewell')], shows: ['css:.chat-input textarea', 'Add farewell(name) next to greet(name)'], only: 'desktop' },
  { name: 'tasks', page: 'project', situation: 'The person wants to see what is planned for Claude to build next.', steps: [tap('Tasks')], shows: ['Up next', 'In progress', 'Greet people by the time of day'] },
  { name: 'tasks-end', page: 'project', situation: 'The person scrolled to the end of the task list to see whether anything else is on it and what they can do next.', steps: [tap('Tasks'), scrollEnd], shows: ['css:.win.tasks', 'css:.task.skipped .task-row-actions', 'Retry'] },
  { name: 'task-open', page: 'project', situation: 'The person opened a task to decide whether to have Claude build it now.', steps: [tap('Tasks'), tap('Add a farewell function')], shows: ['Build this task?', 'css:.task-head-title', 'Remove task'] },
  { name: 'task-open-menu', page: 'project', situation: "In the window of a task waiting to be built, the person opened the Build button's menu to see the other way to build it.", steps: [tap('Tasks'), tap('Add a farewell function'), press('.task-details .split-arrow')], shows: ['css:.choice-menu', 'Plan and build'] },
  // (Checked by its own parts, not its heading: with the keyboard open on a small phone the heading scrolls up out of
  // view, as "Claude builds it" and the title come before the text box, as in New task.)
  { name: 'task-edit', page: 'project', situation: 'The person wants to change what a task asks for before it is built.', steps: [tap('Tasks'), tap('Add a farewell function'), pressText('.task-details .task-actions button', 'Edit')], shows: ['css:input.task-title-edit', 'Save changes', 'Model:'],
    typing: { input: 'css:textarea.task-prompt-edit, .task-prompt-edit textarea', button: 'css:.backdrop form button[type=submit]' } },
  { name: 'new-task', page: 'project', situation: 'The person wants to add something new for Claude to build later.', steps: [tap('New task')], shows: ['New branch from', 'Not ready?', 'css:.new-task-actions'], typing: DIALOG_BOX },
  { name: 'new-task-end', page: 'project', situation: 'The person writing a new task scrolled down to see its options before adding it.', steps: [tap('New task'), scrollEnd], shows: ['css:.backdrop'] },
  // A job that ignores Ctrl+C (on "stuck"): Stop was pressed, it is still running, so "Force stop" is offered.
  { name: 'console-stuck', page: 'stuck', situation: "A job was asked to stop but ignores it; the person wants to see that it is still stopping and end it with Force stop.", steps: [tap('Console'), tap('Stuck job')], shows: ['Stuck job', 'Force stop'] },
  { name: 'queue', page: 'project', situation: "The person wants to see what is running and waiting in the project's queue.", steps: [more, tap('Job queue:')], shows: ['The queue, in 4 slots (1 of them temporary)'] },
  // A paused queue (on "notes", whose queue the sample data pauses): the top bar's "Queue paused" list with "Resume the
  // queue", and the Console's strip with its notice and the waiting jobs reading "waiting (queue paused)".
  { name: 'queue-paused', page: 'notes', situation: "The project's queue is paused; the person wants to understand that and start it again.", steps: [more, tap('Job queue paused')], shows: ['Resume all slots', 'Queue paused: nothing new starts'] },
  { name: 'console-queue-paused', page: 'notes', situation: "In the Console of a project whose queue is paused, the person wonders why jobs don't start.", steps: [tap('Console'), openQueue, js(`document.querySelector('.console-more, .slot-strip')?.scrollIntoView({ block: 'end' })`)], wait: 300, shows: ['Resume all slots', 'paused'] },
  { name: 'codespace', page: 'project', situation: "The person wants to explore how the project's code is organised, without reading code.", steps: [more, tap('Code Space')], wait: 3000, shows: ['css:.code-world', 'Show all'] },
  { name: 'settings', page: 'project', situation: 'The person opened Settings to change how Branch Space works.', steps: settings(), shows: ['Theme'] },
  { name: 'settings-look', page: 'project', situation: 'The person wants to change how Branch Space looks, such as its theme.', steps: settings('Look'), shows: ['Theme'] },
  { name: 'settings-project', page: 'project', situation: 'The person wants to change settings for this project only.', steps: settings('Project'), shows: ['Saved for this project'] },
  // Moved here from the project menu: the window behind each "Change…" in Settings → Project.
  { name: 'settings-project-uses', page: 'project', situation: "The person checks how this project's code runs and which other projects it uses.", steps: [...settings('Project'), js(`(() => { const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === 'How the code runs'); if (!h) throw new Error('No "How the code runs" section'); h.scrollIntoView({ block: 'start' }); })()`)], shows: ['How the code runs', 'Projects this one uses'] },
  { name: 'project-uses', page: 'project', situation: 'The person wants to change which other projects this one uses.', steps: [...settings('Project'), js(`(() => { const b = [...document.querySelectorAll('.settings-section')].find((e) => e.querySelector('h3')?.textContent.trim() === 'Projects this one uses')?.querySelector('button'); if (!b) throw new Error('No Change button for the projects this one uses'); b.scrollIntoView({ block: 'center' }); b.click(); })()`)], shows: ['Projects demo uses'] },
  // The demo project is JavaScript, so its window says there is no Python environment to pick; "solo" has a Python project file.
  { name: 'project-code-runs', page: 'project', situation: "The person opens the settings for how the project's code runs, in a project that isn't Python.", steps: [...settings('Project'), tap('Change…')], shows: ['doesn’t look like a Python project'] },
  { name: 'project-code-runs-python', page: 'solo', situation: "The person wants to tell Branch Space which Python tool the project's code runs with.", steps: [...settings('Project'), tap('Change…')], shows: ['Pick the tool this project’s Python uses', 'recommended'] },
  { name: 'settings-project-end', page: 'project', situation: "The person wants to see how much room the project's data takes and whether to clean it up.", steps: [...settings('Project'), scrollEnd], shows: ['in all', 'Clean up…'] }, // (its heading is above, out of sight on the smallest phones)
  { name: 'settings-project-time', page: 'project', situation: 'The person wants to know where the time goes when Claude builds in this project.', steps: [...settings('Project'), js(`(() => { const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === 'Where build time goes'); if (!h) throw new Error('No "Where build time goes" section'); h.scrollIntoView({ block: 'start' }); })()`)], wait: 800, shows: ['Where build time goes', 'Commands that are often slow', 'Longest tasks'] },
  { name: 'settings-project-skip-folders', page: 'project', situation: 'The person wants a folder of their own left out of (or put back into) the files listed after a run.', steps: [...settings('Project'), js(`(() => { const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === 'Folders not looked in for files a run made'); if (!h) throw new Error('No "Folders not looked in" section'); h.scrollIntoView({ block: 'start' }); })()`)], wait: 800, shows: ['Folders not looked in for files a run made', 'node_modules/'] },
  { name: 'settings-project-skip-folders-add', page: 'project', situation: 'The person adds a folder name of their own to leave out of the files listed after a run.', steps: [...settings('Project'), js(`(() => { const i = document.querySelector('input[aria-label="Name of a folder not to look in"]'); if (!i) throw new Error('No box to add a folder name'); i.scrollIntoView({ block: 'center' }); })()`)], wait: 800, shows: ['target/', 'Cargo only', 'Add'] },
  { name: 'settings-project-read-folders', page: 'project', situation: 'The person lets this project\'s chats read a folder outside the project (a dataset), or sees why one is left out.', steps: [...settings('Project'), js(`(() => { const h = [...document.querySelectorAll('.settings-section h3')].find((e) => e.textContent.trim() === 'Folders chat Claude may read'); if (!h) throw new Error('No "Folders chat Claude may read" section'); h.scrollIntoView({ block: 'start' }); })()`)], wait: 800, shows: ['Folders chat Claude may read', '~/datasets', 'left out', 'Add'] },
  { name: 'settings-claude', page: 'project', situation: 'The person wants to choose which Claude models are used.', steps: settings('Claude'), shows: ['Claude models'] },
  // Settings → Claude models → "How model picks hold up": the sample picks (see seedOutcomes), the first row opened to
  // who picked it and the shapes with enough tasks.
  { name: 'settings-claude-outcomes', page: 'project', situation: 'The person wants to know how the work built with each model and reasoning level held up in this project (rework, follow-up fixes, lines kept), to judge the model picks, and to turn that tracking off or clear it.', steps: [...settings('Claude'), js(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.outcomes-toggle'); i++) await new Promise((r) => setTimeout(r, 100)); const b = document.querySelector('.outcomes-toggle'); if (!b) throw new Error('No table of model picks'); b.click(); await new Promise((r) => setTimeout(r, 100)); document.querySelector('.outcomes-card').scrollIntoView({ block: 'start' }); })()`)], wait: 500, shows: ['How model picks hold up', 'Track how model picks hold up', 'Use in model suggestions', 'Sonnet/low', 'Follow-ups', 'Planner', 'in web/', 'Clear collected data'] },
  { name: 'settings-claude-models-allowed', page: 'project', situation: 'The person chooses which Claude models Claude may suggest for tasks: the ticks line up in one column.', steps: [...settings('Claude'), js(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.plan-models-allowed'); i++) await new Promise((r) => setTimeout(r, 100)); const f = document.querySelector('.plan-models-allowed'); if (!f) throw new Error('No "Models Claude may use" ticks'); f.scrollIntoView({ block: 'center' }); })()`)], wait: 500, shows: ['Models Claude may use'] },
  { name: 'settings-claude-end', page: 'project', situation: 'The person scrolled to the end of the Claude settings, looking for more options.', steps: [...settings('Claude'), scrollEnd], shows: ['css:.backdrop'] },
  { name: 'settings-app', page: 'project', situation: 'The person wants to change how the whole app behaves, such as its notifications.', steps: settings('App'), shows: ['Notifications'] },
  { name: 'settings-app-end', page: 'project', situation: "The person scrolled to the end of the app's settings, looking for the app log or other help.", steps: [...settings('App'), scrollEnd], shows: ['App log'] },
  // The tour's page is at 127.0.0.1, which a phone can't open: the address field opens by itself with a warning, and the code waits.
  // Settings → App → Log in another device: the code the other device shows goes in first; the QR code is below it.
  { name: 'settings-app-device', page: 'project', situation: "On the computer, the person wants to log their phone in to Branch Space: the phone's login page shows a short code, and they look for where to type it.", steps: [...settings('App'), deviceSection], wait: 500, shows: ['Log in another device', 'Enter the code shown on the other device', 'Approve…', 'Or show a QR code'] },
  { name: 'settings-app-device-pair', page: 'project', situation: "The person typed the code their phone shows and wants to be sure it is their phone before approving it.", steps: [...settings('App'), js(`(async () => { const r = await fetch('/api/login/pair', { method: 'POST' }); const { code } = await r.json(); if (!code) throw new Error('No pairing code'); const i = document.querySelector('#device-pair-code'); if (!i) throw new Error('No box for the code'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, code); i.dispatchEvent(new Event('input', { bubbles: true })); })()`), pressText('.device-pair button', 'Approve…'), js(`(async () => { for (let i = 0; i < 50; i++) { if (document.querySelector('.device-confirm')) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('No confirmation row after looking the code up'); })()`), deviceSection], wait: 500, shows: ['css:.device-confirm', 'Chrome on', 'from 127.0.0.1', 'Approve', 'Deny'] },
  { name: 'settings-app-device-address', page: 'project', situation: 'The person wants a QR code for their phone instead, but this page is at localhost: they need to say which address the phone uses.', steps: [...settings('App'), pressText('.device-start button', 'Or show a QR code'), deviceSection], wait: 500, shows: ['This page is at localhost', 'Address your phone opens Branch Space at', 'Save'] },
// (The test copy is shared by the screenshots: an earlier one may have saved the address already, so the field is
  // filled only when it opens.)
  { name: 'settings-app-device-code', page: 'project', situation: 'The person gave the address their phone uses and got a one-time login QR code: they want to scan it with the phone, or copy the link, before it runs out.', steps: [...settings('App'), js(`(() => { const real = window.fetch; window.fetch = (url, init) => (String(url).startsWith('/api/public-url') && init && init.method === 'POST' ? Promise.resolve(new Response(JSON.stringify({ url: JSON.parse(init.body).url }), { headers: { 'content-type': 'application/json' } })) : real(url, init)); })()`), pressText('.device-start button', 'Or show a QR code'), js(`(async () => { for (let n = 0; n < 80; n++) { if (document.querySelector('svg.device-qr')) return; const i = document.querySelector('.device-address input'); const save = i && [...document.querySelectorAll('.device-address button')].find((b) => b.innerText.trim() === 'Save'); if (i && save && !i.value) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'https://demo-box.tail1234.ts.net'); i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 100)); save.click(); } await new Promise((r) => setTimeout(r, 100)); } throw new Error('No QR code after asking for one'); })()`), deviceSection], wait: 800, shows: ['css:svg.device-qr', 'Good for one login', 'left', 'Copy link', 'New code', 'Opens at', 'Change'] },
  // The page a browser without the token gets (no cookie, so the tour opens it at /api/login, not with the token): it
  // asks for a pairing code itself and shows it first.
  { name: 'login-page', page: 'login', situation: 'On a phone that is not logged in yet, the person opened Branch Space and wants to know the quickest way to get in.', steps: [], wait: 1200, shows: ['Log in with this code', 'waiting for approval', 'Or:', 'Settings → App → Log in another device', 'Log in'] },
  { name: 'app-log', page: 'project', situation: 'Something went wrong with the app, and the person wants to see what it did lately.', steps: [...settings('App'), tap('Show the app log')], shows: ['What Branch Space itself did lately'] },
  { name: 'report-issue', page: 'project', situation: 'The person wants to tell the makers of Branch Space about a problem or an idea.', steps: [...settings('App'), tap('Report an issue')], shows: ['Tell the people who make Branch Space'] },
  { name: 'report-issue-write', page: 'project', situation: 'The person writes their report to the makers of Branch Space in their own words.', steps: [...settings('App'), tap('Report an issue'), tap('Write it myself')], shows: ['What happened, or what you’d like', 'Send to GitHub'],
    typing: { input: 'css:.backdrop textarea', button: 'css:.backdrop .actions.keep-in-reach button' } },
  // Windows that only open (nothing is changed until a button in them is pressed).
  { name: 'commit', page: 'project', situation: 'The person tapped a dot in the picture and wants to see what that step changed.', steps: [press('svg circle.commit')], shows: ['What it changed'] },
  // The same commit panel scrolled to its end: marking a release and rolling a branch back to this commit.
  { name: 'commit-end', page: 'project', situation: 'The person looks at an older commit and wants to mark it as a release or roll a branch back to it.', steps: [press('svg circle.commit'), scrollEnd], wait: 800, shows: ['Mark as release', 'Go back to this point'] },
  // A commit that is a release: marked here first (the demo has none; on the last dot, so commit-end's first dot stays unmarked at the later sizes), then its panel offers "Fix <name>" in "Build on it".
  { name: 'commit-release', page: 'project', situation: 'The person looks at the commit of a release and wants to make a fix to that release.', steps: [pressLast('svg circle.commit'), scrollEnd, js(`(async () => { const btn = (re) => [...document.querySelectorAll('button')].find((b) => b.getClientRects().length && re.test(b.innerText)); const wait = async (re) => { for (let i = 0; i < 80; i++) { const b = btn(re); if (b) return b; await new Promise((r) => setTimeout(r, 100)); } throw new Error('No ' + re + ' button'); }; if (btn(/Fix v/)) return; (await wait(/Mark as release/)).click(); await wait(/^Mark as v/); const i = document.querySelector('.backdrop input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'v' + (Date.now() % 1000) + '.0'); i.dispatchEvent(new Event('input', { bubbles: true })); (await wait(/^Mark as v/)).click(); for (let i = 0; i < 80 && !btn(/Fix v/); i++) { const ok = btn(/^OK$/); if (ok) ok.click(); await new Promise((r) => setTimeout(r, 100)); } })()`), js(`(async () => { for (let i = 0; i < 80; i++) { if ([...document.querySelectorAll('button')].some((b) => /Fix v/.test(b.innerText))) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error('No Fix button after marking the release'); })()`), js(`[...document.querySelectorAll('button')].find((b) => /Fix v/.test(b.innerText)).scrollIntoView({ block: 'center' })`)], wait: 800, shows: ['Build on it', 'Fix', 'New branch from this commit'] },
  // "Go to…" (GoTo.jsx), opened from "More" on a phone (from the bar on a desktop) with "fare" typed: the matching
  // branch and commit messages listed under the box. (The demo project has no releases, which would come first.)
  { name: 'go-to', page: 'project', situation: 'The person wants to jump straight to a release, branch or commit in the picture, for example to fix an earlier release, and is typing what they look for.', steps: [more, tap('Go to'), js(`(() => { const i = document.querySelector('.goto-input'); if (!i) throw new Error('No Go to box'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'fare'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`)], wait: 600, shows: ['css:.goto-pop', 'css:.goto-row', 'feature/farewell'] },
  // The commands that ran on a version: its "▶ 3" badge tapped (the sample data runs several on main's newest one).
  { name: 'commit-runs', page: 'project', situation: 'The person wants to see which jobs ran on this version of the project.', steps: [press('svg g.runs-badge')], shows: ['Jobs that ran on this commit'] },
  // The same on feature/farewell's newest version: two jobs, "Unit tests" with two runs there (and three on main, which it
  // counts) and "Lint" with one, each job a header with its buttons and its runs indented under it.
  { name: 'commit-runs-jobs', page: 'project', situation: 'The person wants to see which jobs ran on this version, and tidy away one run or a whole job.', steps: [press('svg g.runs-badge[aria-label^="2 jobs ran on this commit, 3 runs in all"]')], shows: ['Jobs that ran on this commit', 'Unit tests', 'Lint', '+3 runs on other commits', 'Run 4', 'Remove run…', 'Remove job…'] },
  // From that list: a run clicked (Unit tests' run 3) opens that very run in the Console, not the job's latest…
  { name: 'commit-runs-open-run', page: 'project', situation: 'The person picked one run of a job in a version\'s list and wants to read that run in the Console.', steps: [press('svg g.runs-badge[aria-label^="2 jobs ran on this commit, 3 runs in all"]'), press('.runs-menu .runs-job:nth-of-type(2) .runs-run:nth-of-type(2) .runs-run-open')], wait: 800, shows: ['css:.console-runs .console-run-pick.active:nth-child(3)', '12 tests passed'] },
  // In the Console, on a job tab with several runs (Unit tests, opened on its run 3): "Remove run…" in the top bar asks first.
  { name: 'console-remove-run', page: 'project', situation: 'The person looks at one old run of a job in the Console and wants to delete just that run, not the job.', steps: [press('svg g.runs-badge[aria-label^="2 jobs ran on this commit, 3 runs in all"]'), press('.runs-menu .runs-job:nth-of-type(2) .runs-run:nth-of-type(2) .runs-run-open'), press('.console-tab .console-remove-run')], wait: 800, shows: ['Remove this run?', 'Run 3 of Unit tests', 'other 4 runs stay', 'Remove run'] },
  // …"Remove run…" on Lint's only run says the job goes too…
  { name: 'commit-runs-remove-run', page: 'project', situation: 'The person wants to delete one run of a job, and checks what else goes with it.', steps: [press('svg g.runs-badge[aria-label^="2 jobs ran on this commit, 3 runs in all"]'), press('.runs-menu .runs-job:nth-of-type(1) .runs-run-action')], shows: ['Remove this run?', 'Run 1 of Lint', 'goes from the Console too', 'Remove run and job'] },
  // …and "Remove job…" on Unit tests says how many runs go in all, and how many ran on this version.
  { name: 'commit-runs-remove-job', page: 'project', situation: 'The person wants to delete a whole job from a version\'s list and checks how much goes.', steps: [press('svg g.runs-badge[aria-label^="2 jobs ran on this commit, 3 runs in all"]'), press('.runs-menu .runs-job:nth-of-type(2) .runs-actions .runs-action.danger')], shows: ['Remove this job?', 'and its 5 runs (2 on this commit)'] },
  { name: 'new-branch', page: 'project', situation: 'The person wants Claude to build something new, starting from this branch.', steps: [branch('feature/formal'), tap('New branch from here')], shows: ['What should this branch do?'], typing: DIALOG_BOX },
  { name: 'add-more-work', page: 'project', situation: 'The person wants Claude to do more work on this branch.', steps: [branch('feature/formal'), tap('New task on this branch')], shows: ['What should Claude do on this branch now?'] },
  // On a desktop a branch is merged by dragging it, so there is no button for it in the panel.
  { name: 'merge-unfinished', page: 'project', situation: "The person wants to merge a branch Claude didn't finish, and must decide whether that is wise.", steps: [branch('feature/excited'), tap('Merge into main locally')], shows: ["Claude didn't finish", 'Not done yet', 'create a PR instead?'], only: 'phone' },
  { name: 'remove-branch', page: 'project', situation: 'The person wants to remove a branch and needs to know what goes with it, and whether it can be undone.', steps: [branch('feature/formal'), tap('Remove branch')], shows: ['Remove this branch?'] },
  // While Claude still builds the branch, removing it says first that Claude stops and its work in progress is lost.
  { name: 'remove-branch-working', page: 'project', situation: 'Claude is still building this branch and the person wants to remove it; they must understand that Claude stops and its work in progress is lost.', steps: [branch(WORKING_BRANCH), tap('Remove branch')], shows: ['Remove this branch?', 'Claude is still building', 'Stop Claude and remove branch'] },
  { name: 'console-python-run', page: 'project', situation: 'The person checks which Python environment a finished job ran in and which other projects it used.', steps: [tap('Console'), tap('python plot_greetings'), js(`document.querySelector('.console-tab .ran-with-block')?.scrollIntoView({ block: 'center' })`)], wait: 500, shows: ['Ran with', 'conda environment “greetings”', 'css:.used-tag', 'greeting-data', 'name-lists'] },
  { name: 'console-branch-removed', page: 'project', situation: 'The person looks at a job that ran on a branch that has since been removed.', steps: [tap('Console'), tap('python plot_greetings')], shows: ['plot_greetings'] },
  // Its jobs in the Console, each with a tick box of its own (none ticked to start with): one ticked.
  { name: 'remove-branch-with-jobs', page: 'project', situation: 'The person removes a branch that has jobs in the Console, and picks which of them go too.', steps: [branch('feature/formal'), tap('Remove branch'), tap('Job 1 · node greet.js')], shows: ['Remove this branch?'] },
  { name: 'create-pr', page: 'project', situation: 'The person wants to send this branch to the project on GitHub as a proposed change (a PR).', steps: [branch('feature/formal'), tap('Create a PR')], shows: ['This sends feature/formal to the project on GitHub'] },
  { name: 'continue-other-model', page: 'project', situation: 'Claude stopped on this branch; the person wants another model to carry on.', steps: [branch('feature/excited'), press('.panel .split-arrow'), tap('With another model')], shows: ['css:.model-pick'] },
  { name: 'continue-menu', page: 'project', situation: "Claude ran out of usage on this branch; the person opened the Continue button's menu to see the other ways to carry on and which fits.", steps: [branch('feature/excited'), press('.panel .split-arrow')], shows: ['css:.choice-menu', 'With another model'] },
  { name: 'task-unfinished', page: 'project', situation: "The person opened a task from the list that Claude didn't finish (it ran out of usage) to decide how to carry on.", steps: [tap('Tasks'), tap('Make the greeting excited')], shows: ["This task didn't finish", 'css:.split-button'] },
  { name: 'task-failed-continue', page: 'project', situation: "The person opened a task whose job they stopped part-way (it failed), to carry on from its branch or put it back in the list to start over.", steps: [tap('Tasks'), tap('Add a shout function')], shows: ["This task didn't finish", 'Put back in the list', 'css:.split-button'] },
  { name: 'task-unfinished-menu', page: 'project', situation: "In the window of a task Claude didn't finish, the person opened the Continue button's menu to see the other ways to carry on.", steps: [tap('Tasks'), tap('Make the greeting excited'), press('.task-details .split-arrow')], shows: ['css:.choice-menu', 'With another model'] },
  { name: 'release', page: 'project', situation: 'The person wants to mark the newest version of the main line as a named release.', steps: [branch('main'), tap('Mark the newest main as release')], shows: ['Mark as release'] },
  { name: 'unsaved-changes', page: 'project', situation: 'The person moves the project folder to another version while it has uncommitted changes, and must decide what to do with them.', steps: [dragPin], wait: 2000, shows: ['has uncommitted changes'] },
  { name: 'unsaved-changes-discard', page: 'project', situation: 'The person is about to discard uncommitted changes for good, and must be sure.', steps: [dragPin, tap('Discard changes')], wait: 1000, shows: ['Discard for good'] },
  { name: 'unsaved-changes-view', page: 'project', situation: 'The person clicked the project folder pin\'s "uncommitted changes" note to see which files have uncommitted changes, and maybe commit or discard them, without moving anything.', steps: [pinNote], wait: 2000, shows: ['Uncommitted changes in your project folder'] },
  { name: 'unsaved-changes-diff', page: 'project', situation: 'The person wants to see what an uncommitted change did before deciding what to do with it.', steps: [dragPin, tap('README.md')], wait: 2000, shows: ['Changes in README.md'] },
  { name: 'diff', page: 'project', situation: 'The person looks at exactly what changed in one file on a branch.', steps: [branch('feature/farewell'), tap('Review this work'), tap('See changes')], wait: 2500, shows: ['Changes in farewell.js'] },
  // A task Claude suggests removing from the task list: the card with the task, the reason and the button that removes it.
  { name: 'chat-task-files', page: 'project', situation: 'Claude added a task from a chat with attached files; the person checks which files go along with it and unticks the ones it should not get.', steps: [tap('Chat'), js(`document.querySelector('.task-files')?.scrollIntoView({ block: 'center' })`)], shows: ['Greeting card page from the sketch', 'sketch.png', 'notes.txt'] },
  { name: 'chat-task-remove', page: 'project', situation: 'Claude suggests removing a task from the task list; the person decides whether to remove it.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-task-remove-1"]')?.scrollIntoView({ block: 'center' })`)], shows: ['suggests removing task 2', 'Task 2: Add a goodbye message', 'folded into task 1', 'Remove task', 'No thanks'] },
  // Claude asks to read a folder outside the project: one card to allow, and one for a secret folder the app refuses.
  { name: 'chat-read-folder', page: 'project', situation: 'Claude asks to read a folder outside the project for the person\'s request; the person decides whether this project\'s chats may read it, and sees why a secret folder is refused.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-read-folder-1"]')?.scrollIntoView({ block: 'center' })`)], shows: ['asks to read a folder', '/srv/datasets/greetings', 'Allow for this project', 'Not now', "can’t be allowed"] },
  // Claude asks to open a site WebFetch may not open yet: one card to allow, and one for an IP address the app refuses.
  { name: 'chat-open-site', page: 'project', situation: 'Claude asks to open a site that chat Claude may not open yet, for the person\'s request; the person decides whether chats may open it, and sees why an IP address is refused.', steps: [tap('Chat'), js(`document.querySelector('[data-msg="tour-open-site-1"]')?.scrollIntoView({ block: 'center' })`)], shows: ['asks to open a site', 'docs.greetlib.dev', 'Allow for all projects', 'Not now', "can’t be allowed"] },
  { name: 'chat-issue-check', page: 'project', situation: 'The person asked Claude to write up an issue, and checks it before it is sent.', steps: [tap('Chat'), tap('Check and send')], shows: ['The greeting is too plain', 'Send to GitHub'] },
  // "Send to GitHub" pressed while not signed in (the tour's gh is signed out): the sign-in, and GitHub's website instead.
  // (The sign-in box is scrolled into view: on a short phone the issue window's other fields push it below the fold.)
  { name: 'chat-issue-signin', page: 'project', situation: 'The person pressed Send on an issue Claude wrote, but is not signed in to GitHub on this computer; they want to get it sent.', steps: [tap('Chat'), tap('Check and send'), tap('Send to GitHub'), js(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.report-signin .report-web'); i++) await new Promise((r) => setTimeout(r, 100)); document.querySelector('.report-signin .report-web')?.scrollIntoView({ block: 'end' }); })()`)], wait: 1000, shows: ['Sign in to GitHub', 'Open it on GitHub’s website instead'] },
  { name: 'chat-output-window', page: 'project', situation: "The person wants to read a command's long output in a bigger view.", steps: [tap('Chat'), scrollTop, tap('Bigger output')], shows: ['Output of npm test'] },
  { name: 'tasks-autopilot', page: 'project', situation: 'The person wants Claude to build tasks from the list by itself, and picks which.', steps: [tap('Tasks'), tap('Autopilot')], shows: ['Which tasks should autopilot build?', 'When Claude reaches its usage limit'] },
  // Picking in the list itself: a click on a waiting task picks it (marked as picked, and counted on the start button).
  { name: 'tasks-autopilot-pick', page: 'project', situation: 'The person chose to have autopilot build only some tasks and picks them by clicking them in the list.', steps: [tap('Tasks'), tap('Autopilot'), tap('Only the tasks I pick'), tap('Add a farewell function')], wait: 300, shows: ['css:.tasks-list.picking .task.pick-picked .pick-tick', 'Start autopilot (1 task)'] },
  // Autopilot is on and building one task (the "autopilot" project, see seedAutopilotProject): the one "Stop autopilot" and
  // "Stop Claude" buttons, and the question each asks: stop the task too, or only autopilot / only Claude.
  { name: 'tasks-autopilot-building', page: 'autopilot', situation: 'Autopilot is building a task and the person looks at the task list, to see what it is doing and how to stop it.', steps: [tap('Tasks')], shows: ['Stop autopilot', 'Greet people by the time of day'] },
  { name: 'tasks-stop-autopilot', page: 'autopilot', situation: 'The person pressed Stop autopilot while it builds a task, and chooses between stopping the task too and letting it finish.', steps: [tap('Tasks'), tap('Stop autopilot')], shows: ['Autopilot is building Greet people by the time of day. Stop it too?', 'Cancel', 'Only autopilot', 'Stop both'] },
  { name: 'chat-task-autopilot', page: 'autopilot', situation: 'Autopilot is building one task and Claude added another from a chat; the person decides whether autopilot builds it too or whether to start it right now.', steps: [tap('Chat'), js(`document.querySelectorAll('.msg-task-buttons')[0]?.scrollIntoView({ block: 'center' })`)], shows: ['Add a farewell function', 'Let autopilot build it', 'Start work on this now', 'Show the task list'] },
  { name: 'chat-task-autopilot-on', page: 'autopilot', situation: 'The person already let autopilot build a task Claude added from a chat; the card says so and offers to leave it out again.', steps: [tap('Chat'), js(`document.querySelectorAll('.msg-task-buttons')[1]?.scrollIntoView({ block: 'center' })`)], shows: ['Add a goodbye message', 'Autopilot will build it', 'Leave it out'] },
  { name: 'branch-stop-autopilot', page: 'autopilot', situation: "The person pressed Stop Claude on the branch autopilot is building, and chooses between stopping autopilot too and letting it move on to the next task.", steps: [branch(WORKING_BRANCH), tap('Stop Claude')], shows: ['Autopilot is building this task. Stop autopilot too?', 'Cancel', 'Only this branch', 'Stop both'] },
  // (The model line's own "change": the closed chat keeps a "Change" link of its own for a job's variables.)
  { name: 'new-task-model', page: 'project', situation: 'The person wants to choose which Claude model builds a new task.', steps: [tap('New task'), pressText('.new-task-window .model-pick-line button', 'change')], shows: ['css:.model-pick select'] },
  // On a desktop the key and summary are always shown in Code Space.
  { name: 'codespace-info', page: 'project', situation: 'In Code Space on a phone, the person wants the key and a summary of what they are looking at.', steps: [more, tap('Code Space'), press('button[aria-label="Key and summary"]')], wait: 3000, shows: ['not described yet'], only: 'phone' },
  { name: 'launcher-accounts', page: 'launcher', situation: 'The person wants to set up which Claude account each project uses.', steps: [tap('Claude accounts')], shows: ['Each project can pick its own Claude account', 'css:.account-card'] },
  // The sample "Team" account, added but never signed in (see startTestCopy): its card with the sign-in button.
  { name: 'launcher-accounts-signin', page: 'launcher', situation: 'The person added a second Claude account (a team plan) and wants to finish signing it in so projects can use it.',
    steps: [tap('Claude accounts'), js(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.sign-in-steps'); i++) await new Promise((r) => setTimeout(r, 100)); document.querySelector('.sign-in-steps')?.closest('.account-card')?.scrollIntoView({ block: 'center' }); })()`)],
    shows: ['Sign-in not finished', 'css:.claude-sign-in button', 'Check again'] },
  { name: 'launcher-accounts-add', page: 'launcher', situation: 'The person wants to add another Claude account, for example a team plan, and is giving it a name.',
    steps: [tap('Claude accounts'), tap('Add account')], shows: ['css:.account-add input'],
    typing: { input: 'css:.account-add input', button: 'css:.account-add button[type=submit]' } },
  // (Scrolled to the folder it shows, with ↑ and ⌂ beside it: with three projects open, the list above it is long.)
  { name: 'launcher-open', page: 'launcher', situation: 'The person wants to open a project folder that is already on this computer.', steps: [chooseStart('open'), js(`document.querySelector('.browser-path')?.scrollIntoView({ block: 'center' })`)], shows: ['Pick a folder with a git project', 'css:.browser-path input'] },
  { name: 'launcher-download', page: 'launcher', situation: 'The person wants to download a project, for example from GitHub.', steps: [chooseStart('download')], shows: ['Repository address'] },
  { name: 'launcher-new', page: 'launcher', situation: 'The person wants to start a brand new, empty project.', steps: [chooseStart('new')], shows: ['on this computer for Claude to build, and open it'] },
];

// Rows of buttons that are meant to wrap onto more rows when there is no room (CSS selectors; see tour-measure.mjs).
// In the app a row can also be marked with a data-tour-stack attribute.
export const STACK_OK = [
  // A row of a command's "Other files" list in a narrow window with the Open buttons: its size and buttons go on a line
  // under its name on purpose, so the name isn't cut short (styles.css, .also-made.here).
  '.also-made.here tr',
  // A finished job's buttons in the list of jobs that ran on a version (CommitRuns.jsx): "Open in Console", "Close tab"
  // and "Remove job…" don't fit side by side on the narrowest phones, so "Remove job…" goes under them.
  '.runs-actions',
  // The Console's header on a phone: its text-size and line-wrap controls go under the title on purpose.
  '.console-win-head',
  // The queue's buttons for a waiting job: the arrows and slot on one row, "Start now" and "Remove" under them.
  '.queue-buttons',
  // The review's numbered steps: small chips that flow onto as many rows as they need.
  '.rl-steps',
  // Code Space's top bar on a phone: its buttons on two rows on purpose.
  '.cs-topbar',
  // A window's buttons at the bottom on a phone: they grow and wrap into full-width rows on purpose (styles.css).
  '.modal .actions',
  // The review's "Reviewed by" chips: one per person, flowing onto as many rows as they need.
  '.rv-by',
  // Settings → Project → bring along: the file picker takes a row of its own on purpose, the typed place and "Add" under it.
  '.bring-along-add',
  // The Console's tab bar on a narrow Console: its tabs scroll sideways on a row of their own, "+ New job", "+ Terminal"
  // (and "Split") under them, so the tabs keep the whole width (styles.css: .term-bar at a container under 460px).
  '.term-bar',
  // "Branch [New branch from | Continue] [branch ▾]" in the task windows: on a phone the label and toggle share a line
  // and the branch picker goes full width under them on purpose (styles.css, .task-from).
  '.task-from',
];

// Buttons whose label may take two lines or more (CSS selectors of the button or something around it). In the app a
// button can also be marked with a data-tour-wrap-ok attribute (as the slot rows on a job's card are: they hold a
// sentence, not a label).
export const WRAP_OK = [
  // The progress line of Claude's plan in a branch panel ("3 of 5 steps done · now: <the step it is on>"): it opens the
  // list of steps, but holds a sentence naming the current step, which may take two lines on a narrow phone.
  '.plan-progress summary',
  // The task window's build menu: "Build now with <the Settings model · reasoning>" names a model, so it may be long.
  '.task-details .choice-menu .menu-action',
  // The "Trying … ▾" chip's menu: "Suggest <the tried branch> to Branch Space" names a branch, so it may be long.
  '.trying-chip-menu',
];

/**
 * The failing checks in a run: every button row broken in two and button label on two lines that the allowed lists
 * didn't excuse, as { screen, size, keyboardOpen, phone, kind, label, item }, in the order the screenshots were taken.
 */
export function failingChecks(rows) {
  const out = [];
  for (const r of rows) {
    // A screen that couldn't be reached was not checked at all: that fails the tour too, or "passed" means nothing.
    if (r.error) out.push({ screen: r.screen, size: r.size, keyboardOpen: !!r.keyboardOpen, phone: r.phone, kind: 'unreached', label: "Didn't reach it", item: r.error });
    for (const [kind, label] of PROBLEM_KINDS) {
      if (!FAILING_KINDS.includes(kind)) continue;
      for (const item of r[kind] ?? []) out.push({ screen: r.screen, size: r.size, keyboardOpen: !!r.keyboardOpen, phone: r.phone, kind, label, item });
    }
  }
  return out;
}

/** The tour's last line: passed, or how many checks failed (and how many screens it couldn't reach, so didn't check). */
export function verdict(rows) {
  const failing = failingChecks(rows);
  const unreached = rows.filter((r) => r.error).length;
  const notChecked = unreached ? ` ${unreached} screenshot${unreached === 1 ? '' : 's'} could not be reached, so ${unreached === 1 ? 'it was' : 'they were'} not checked.` : '';
  if (!failing.length) return `Phone tour passed: no button rows broken in two, no buttons too wide for their grid cell and no button labels on two lines, apart from those on the allowed lists.`;
  const shots = new Set(failing.map((f) => `${f.screen} ${f.size}${f.keyboardOpen ? ' (keyboard)' : ''}`)).size;
  return `Phone tour FAILED: ${failing.length} failing check${failing.length === 1 ? '' : 's'} on ${shots} screenshot${shots === 1 ? '' : 's'} (screens that could not be reached, button rows broken in two, buttons too wide for their grid cell, or button labels on two lines). See "Failing checks" at the top of report.md. A row meant to wrap goes on STACK_OK in scripts/phone-tour.mjs (with a comment saying why); a grid meant to hold wide buttons gets a data-tour-grid-ok attribute.${notChecked}`;
}

/** One screenshot's outcome in a few words, for the tour's log. */
export function shortStatus(r) {
  if (r.error) return `couldn't reach it (${r.error})`;
  const parts = [r.sideways && 'SCROLLS SIDEWAYS', ...PROBLEM_KINDS.map(([k]) => r[k]?.length && `${r[k].length} ${k}`)].filter(Boolean);
  const fails = FAILING_KINDS.some((k) => r[k]?.length);
  return parts.length ? `${fails ? 'FAILS: ' : ''}${parts.join(', ')}` : 'ok';
}

// ---- the sealed-off test copy -------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => (port === 3001 ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

/**
 * Stand-ins for `claude` and `gh`: the test copy can never start Claude or reach GitHub with them. `claude` does
 * nothing. `gh` only answers reads about one made-up open PR (#7, from someone else's fork of the project), from the
 * files in `gh-data/` next to it (see githubStandIn), and shows a made-up code for "Sign in to GitHub" that never
 * signs in; everything else (making a PR, posting, accepting, `auth status`) fails, so the tour is signed out.
 */
function writeStandIns(binDir) {
  fs.mkdirSync(path.join(binDir, 'gh-data'), { recursive: true });
  const say = (name) => `#!/bin/sh\necho "This is the phone tour's stand-in for ${name}; it does nothing." >&2\nexit 1\n`;
  fs.writeFileSync(path.join(binDir, 'claude'), say('claude'), { mode: 0o755 });
  const gh = `#!/bin/sh
d="$(dirname "$0")/gh-data"
case "$1 $2" in
  "pr list") cat "$d/pr-list.json" ;;
  "pr view") if [ -f "$d/pr-view-$3.json" ]; then cat "$d/pr-view-$3.json"; else cat "$d/pr-view.json"; fi ;;
  "issue list") echo '[]' ;;
  "auth login") echo "! First copy your one-time code: TOUR-1234" >&2; echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2; sleep 20; exit 1 ;;
  "api user") echo demo ;;
  "api repos/"*) echo '[]' ;;
  *) echo "This is the phone tour's stand-in for gh; it only answers reads about the sample PRs." >&2; exit 1 ;;
esac
`;
  fs.writeFileSync(path.join(binDir, 'gh'), gh, { mode: 0o755 });
}

/** The made-up GitHub PR's number, branch and the project's name on GitHub. */
export const TOUR_PR = { number: 7, branch: 'ada/more-languages', owner: 'ada', github: 'demo/demo' };
/** A branch only on the stand-in GitHub (at main's next-to-newest commit, so already in main), see githubStandIn. */
const TOUR_REMOTE_BRANCH = 'feature/old-hello';
/** The second made-up PR: from the demo's own branch feature/farewell, so the picture draws its dashed PR line and badge. */
export const TOUR_OWN_PR = { number: 6, branch: 'feature/farewell' };

/**
 * Gives the demo a stand-in GitHub: a local folder holding the main line and PR #7's code (a change to README.md
 * that clashes with the newest change on main, as if from someone else's fork), set up so the demo's "origin" is
 * https://github.com/demo/demo.git but really reads that folder. Writes the answers the `gh` stand-in gives.
 * Resolves to the PR's newest commit.
 */
function githubStandIn({ demoPath, root, binDir, env }) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const bare = path.join(root, 'github-demo.git');
  const work = path.join(root, 'github-work');
  git(root, 'init', '--bare', '-q', '-b', 'main', bare);
  git(demoPath, 'push', '-q', bare, 'main');
  // The PR starts from the commit before main's newest one, and changes the end of README.md as main did.
  git(root, 'clone', '-q', demoPath, work);
  git(work, 'checkout', '-q', '-b', TOUR_PR.branch, 'main~1');
  fs.appendFileSync(path.join(work, 'README.md'), '\nGreets people in Finnish, Swedish and English.\n');
  fs.writeFileSync(path.join(work, 'languages.js'), "export const languages = { fi: 'Hei', sv: 'Hej', en: 'Hello' };\n");
  git(work, 'add', '-A');
  execFileSync('git', ['commit', '-q', '-m', 'Greet in more languages'], { cwd: work, env: commitTime(env, 'fork'), stdio: 'ignore' });
  const sha = git(work, 'rev-parse', 'HEAD');
  git(work, 'push', '-q', bare, `HEAD:refs/pull/${TOUR_PR.number}/head`);
  fs.rmSync(work, { recursive: true, force: true });
  git(demoPath, 'remote', 'add', 'origin', `https://github.com/${TOUR_PR.github}.git`);
  git(demoPath, 'config', `url.${bare}.insteadOf`, `https://github.com/${TOUR_PR.github}.git`);
  // An old branch left on GitHub after it went into main (TOUR_REMOTE_BRANCH), downloaded here: its ring on main's line
  // opens the panel of a branch that is only on the remote (the "remote-branch" screen).
  git(demoPath, 'push', '-q', bare, `main~1:refs/heads/${TOUR_REMOTE_BRANCH}`);
  git(demoPath, 'fetch', '-q', 'origin');
  const url = `https://github.com/${TOUR_PR.github}/pull/${TOUR_PR.number}`;
  const when = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString();
  const pr = {
    number: TOUR_PR.number, title: 'Greet people in more languages, with a long title to see how it wraps', url,
    body: 'This adds a small list of greetings (Finnish, Swedish, English) so `greet()` can answer in the visitor\'s language.\n\n- New file `languages.js`\n- A line in the README',
    author: { login: TOUR_PR.owner }, state: 'OPEN', isDraft: false, isCrossRepository: true, headRepositoryOwner: { login: TOUR_PR.owner },
    headRefName: TOUR_PR.branch, baseRefName: 'main', headRefOid: sha, reviewDecision: '', mergeable: 'CONFLICTING',
    createdAt: when(30), updatedAt: when(5), additions: 2, deletions: 0, changedFiles: 2, labels: [],
    statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }],
    comments: [{ author: { login: 'grace' }, body: 'Nice! Could the list live in a separate file so other languages are easy to add?', createdAt: when(20), url }],
    reviews: [{ author: { login: 'grace' }, state: 'CHANGES_REQUESTED', body: 'The README line clashes with a newer one on main; please bring main in.', submittedAt: when(6) }],
  };
  // PR #8 comes from the demo's own branch (not someone else's fork), so it is drawn as a line from that branch.
  const ownUrl = `https://github.com/${TOUR_PR.github}/pull/${TOUR_OWN_PR.number}`;
  const own = {
    number: TOUR_OWN_PR.number, title: 'Say goodbye as well as hello', url: ownUrl,
    body: 'Adds `farewell()` next to `greet()`.',
    author: { login: 'demo' }, state: 'OPEN', isDraft: false, isCrossRepository: false, headRepositoryOwner: { login: 'demo' },
    headRefName: TOUR_OWN_PR.branch, baseRefName: 'main', headRefOid: git(demoPath, 'rev-parse', TOUR_OWN_PR.branch), reviewDecision: '', mergeable: 'MERGEABLE',
    createdAt: when(3), updatedAt: when(1), additions: 3, deletions: 0, changedFiles: 1, labels: [],
    statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }], comments: [], reviews: [],
  };
  const extra = TOUR_MORE_PRS.map((p) => ({
    ...own, number: p.number, title: p.title, url: `https://github.com/${TOUR_PR.github}/pull/${p.number}`, body: '',
    headRefName: p.branch, headRefOid: git(demoPath, 'rev-parse', p.branch), createdAt: when(2), updatedAt: when(2),
  }));
  fs.writeFileSync(path.join(binDir, 'gh-data', 'pr-list.json'), JSON.stringify([pr, own, ...extra]));
  fs.writeFileSync(path.join(binDir, 'gh-data', 'pr-view.json'), JSON.stringify(pr));
  fs.writeFileSync(path.join(binDir, 'gh-data', `pr-view-${TOUR_OWN_PR.number}.json`), JSON.stringify(own));
  return sha;
}

/** Claude's (made-up) finished review of the sample PR, kept the way the app keeps its own, so the review window shows it. */
function seedPrReview(dataDir, sha) {
  const review = {
    summary: 'The PR adds a small table of greetings in a new file and mentions it in the README. Nothing uses the table yet.',
    fit: 'It sits next to greet.js and follows the same plain-module style, but greet() does not read the table, so the new file is unused.',
    parts: [
      { name: 'languages.js', files: ['languages.js'], change: 'A new list of greetings by language code.' },
      { name: 'README', files: ['README.md'], change: 'One line saying the greeter speaks three languages.' },
    ],
    concerns: [
      { level: 'high', title: 'The README promises something greet() does not do yet', detail: 'The README says people are greeted in three languages, but greet() still always says "Hello". Either use the table or leave the README line out.', files: ['README.md', 'greet.js'] },
      { level: 'medium', title: 'No test for the new file', detail: 'Nothing checks that every language has a greeting. A short test next to greet.test.js would catch a missing one.', files: ['languages.js'] },
      { level: 'low', title: 'Language codes are not explained', detail: 'The keys fi, sv and en are easy to guess but a short comment would help.', files: ['languages.js'] },
    ],
    questions: ['Should greet() pick the language from the name, or from a second argument?'],
    verdict: 'changes', verdictWhy: 'The README describes behaviour the code does not have yet.',
    comment: 'Thanks for this! Before it goes in: greet() does not use the new table yet, so the README line is ahead of the code. Could you hook it up (and add a small test)?',
  };
  const entry = { number: TOUR_PR.number, headSha: sha, status: 'done', startedAt: Date.now() - 600000, endedAt: Date.now() - 540000, activity: null, review, error: null };
  fs.writeFileSync(path.join(dataDir, 'reviews.json'), JSON.stringify([entry], null, 2));
}

/**
 * PR #6 as if made from feature/farewell in this copy (kept the way the app keeps its own PRs, see server/prs.js), so
 * that branch's panel shows its open PR rather than offering to make one.
 */
function seedOwnPr(dataDir, headSha) {
  const now = Date.now();
  const record = {
    url: `https://github.com/${TOUR_PR.github}/pull/${TOUR_OWN_PR.number}`, number: TOUR_OWN_PR.number, title: 'Say goodbye as well as hello',
    base: 'main', state: 'open', remote: 'origin', headSha, runApp: false, createdAt: now - 3 * 3600000, checkedAt: now - 60000,
  };
  fs.writeFileSync(path.join(dataDir, 'prs.json'), JSON.stringify({ [TOUR_OWN_PR.branch]: record }, null, 2));
}

/**
 * The demo's commits are all made within a second or so, and git lists commits with the same time either way round,
 * so which branch's newest commit is drawn right of main's end would change from run to run. The tour pins the time
 * of the commits it makes (and of main's last one) a few seconds apart, in this order, so the picture always shows
 * both shapes of PR line (see TOUR_MORE_PRS): main's end after feature/formal and feature/farewell, then
 * feature/shout and WORKING_BRANCH, then the PR from someone else's fork.
 */
const TOUR_T0 = Math.floor(Date.now() / 1000);
const TOUR_TIMES = { main: 2, shout: 4, working: 5, fork: 6 };
const commitTime = (env, which) => {
  const at = `${TOUR_T0 + TOUR_TIMES[which]} +0000`;
  return { ...env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
};

/** Gives main's last commit in the demo its pinned time (see TOUR_TIMES), after the branches made from main. */
function pinMainTime(demoPath, env) {
  execFileSync('git', ['commit', '-q', '--amend', '--no-edit', '--reset-author'], { cwd: demoPath, env: commitTime(env, 'main'), stdio: 'ignore' });
}

/** Make WORKING_BRANCH in the demo project: main plus the first step Claude committed there (`env` may pin its time, see TOUR_TIMES). */
function addWorkingBranch(demoPath, env) {
  const git = (...args) => execFileSync('git', args, { cwd: demoPath, env, stdio: 'ignore' });
  git('switch', '-q', '-c', WORKING_BRANCH, 'main');
  fs.writeFileSync(path.join(demoPath, 'timeOfDay.js'), "export function timeOfDay(hour) {\n  if (hour < 12) return 'morning';\n  return hour < 18 ? 'afternoon' : 'evening';\n}\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'Add timeOfDay() with tests');
  git('switch', '-q', 'main');
}

/** The branch of the failed, continuable task: one commit, from a job the person stopped (see seedStoppedJob and the task in seedProject). */
function addStoppedBranch(demoPath, env) {
  const git = (...args) => execFileSync('git', args, { cwd: demoPath, env, stdio: 'ignore' });
  git('switch', '-q', '-c', STOPPED_BRANCH, 'main');
  fs.writeFileSync(path.join(demoPath, 'shout.js'), "export function shout(text) {\n  return text.toUpperCase();\n}\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'Add shout()');
  git('switch', '-q', 'main');
}

/**
 * A short made-up log of the steps Claude took on the finished feature/farewell, in the test copy's data folder, for
 * "Claude's log" under its summary. Returns the log's path.
 */
function seedDoneLog(dataDir) {
  const log = path.join(dataDir, 'logs', `${branchSlug('feature/farewell')}-tour.jsonl`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const tool = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  const events = [
    said("I'll add farewell() next to greet() and test it the same way."),
    tool('tour-d1', 'Read', { file_path: 'greet.js' }), result('tour-d1', '1\texport function greet(name) {\n2\t  return `Hello, ${name}`;\n3\t}'),
    tool('tour-d2', 'Write', { file_path: 'farewell.js', content: '…' }), result('tour-d2', 'File created successfully at: farewell.js'),
    tool('tour-d3', 'Bash', { command: 'npm test', description: 'Run the tests' }),
    result('tour-d3', '> demo@ test\n> node --test\n\n✔ greets by name (0.6ms)\n✔ says goodbye (0.2ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0'),
    tool('tour-d4', 'Bash', { command: 'git add -A && git commit -m "Say goodbye as well as hello"', description: 'Commit' }),
    result('tour-d4', '[feature/farewell 8c1d2e4] Say goodbye as well as hello\n 2 files changed, 12 insertions(+)'),
    { type: 'result', subtype: 'success', result: 'Added `farewell(name)` in farewell.js. The tests pass. Nothing is left open.' },
  ];
  fs.writeFileSync(log, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return log;
}

/**
 * The job of the branch Claude is still building (WORKING_BRANCH), seeded like the finished and failed ones but saved
 * as running: marked as the tour's sample, so the test copy (started with BRANCH_SPACE_SAMPLE_JOBS=1) keeps it showing
 * as running instead of interrupted (see keepsSampleRunning in server/jobs.js). No Claude runs for it, and it has no
 * folder of its own: its steps come from a made-up log in the test copy's data folder, with the last command still
 * going and its live output; and a plan partly ticked off. (No kept files: the working layout of the panel has no place for them, see branchPanelOrder.js.)
 * `at(minutesAgo)`: a time. Returns the job's record.
 */
function seedWorkingJob(dataDir, at) {
  const slug = branchSlug(WORKING_BRANCH);
  const log = path.join(dataDir, 'logs', `${slug}-tour.jsonl`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const said = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  const tool = (id, name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  const events = [
    said("I'll start by reading how the greeting is built and how it is tested."),
    tool('tour-w1', 'Read', { file_path: 'greet.js' }), result('tour-w1', '1\texport function greet(name) {\n2\t  return `Hello, ${name}`;\n3\t}'),
    tool('tour-w2', 'Write', { file_path: 'timeOfDay.js', content: '…' }), result('tour-w2', 'File created successfully at: timeOfDay.js'),
    tool('tour-w3', 'Bash', { command: 'npm test', description: 'Run the tests' }),
    result('tour-w3', '> demo@ test\n> node --test\n\n✔ greets by name (0.6ms)\n✔ morning before noon (0.2ms)\n✔ evening after six (0.1ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0'),
    tool('tour-w4', 'Bash', { command: 'git add -A && git commit -m "Add timeOfDay() with tests"', description: 'Save the first step' }),
    result('tour-w4', '[feature/time-of-day 3f2a9c1] Add timeOfDay() with tests\n 2 files changed, 18 insertions(+)'),
    said('The helper works. Now greet() uses it: "Good morning, Ada" instead of "Hello, Ada".'),
    tool('tour-w5', 'Edit', { file_path: 'greet.js', old_string: 'Hello', new_string: 'Good ${timeOfDay(hour)}' }), result('tour-w5', 'The file greet.js has been updated.'),
    // The command it is on: no output yet (so it shows as running), and its live output so far.
    tool('tour-w6', 'Bash', { command: 'npm test 2>&1 | tee .branch-space-run/tests.log', description: 'Run the tests again' }),
    { type: 'branch-space-live', file: '.branch-space-run/tests.log', text: '> demo@ test\n> node --test\n\n✔ greets by name (0.5ms)\n✔ morning before noon (0.2ms)\n' },
  ];
  fs.writeFileSync(log, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return {
    id: 'tour-job-3', branch: WORKING_BRANCH, base: 'main', kind: 'task', sample: 'phone-tour',
    prompt: 'Greet people by the time of day: "Good morning", "Good afternoon" or "Good evening" instead of "Hello".',
    status: 'running', startedAt: at(14), activity: 'Running the tests again', log,
    plan: {
      steps: [
        { text: 'Read how the greeting is built', done: true },
        { text: 'Add a timeOfDay() helper with tests', done: true },
        { text: 'Use it in greet()', done: true },
        { text: 'Run the tests and fix what breaks', done: false },
        { text: 'Update the README and commit', done: false },
      ],
      done: 3, total: 5, updatedAt: at(2),
    },
    model: { model: 'sonnet', effort: 'medium' }, ranWith: { model: 'sonnet', effort: 'medium' }, modelUsed: 'claude-sonnet-5-5',
  };
}

/**
 * The tour's "autopilot" project: autopilot is on and is building one task, on WORKING_BRANCH with its sample job
 * running (made as the demo's, see addWorkingBranch and seedWorkingJob), for the questions "Stop autopilot" and
 * "Stop Claude" ask then. A project of its own so autopilot being on doesn't change the other screens. It doesn't
 * gather on a branch of its own (no `autopilot/…` branch to make) and has no other task to start.
 */
/**
 * A sample project counts as opened before (see server/setupCard.js), so its screens don't show the "Set up this
 * project" card: only the "fresh" project's do.
 */
function markSetUp(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'setup.json'), JSON.stringify({ done: true, why: 'history', at: Date.now() }));
}

function seedAutopilotProject(dataDir, repoPath, env) {
  addWorkingBranch(repoPath, env);
  fs.mkdirSync(dataDir, { recursive: true });
  const now = Date.now();
  const at = (minutesAgo) => now - minutesAgo * 60000;
  const job = seedWorkingJob(dataDir, at);
  fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify([job], null, 2));
  const task = { id: '1', title: 'Greet people by the time of day', prompt: job.prompt, status: 'building', branch: WORKING_BRANCH, base: 'main', deps: null, dependsOn: null, why: null, note: null, createdAt: at(15) };
  // A second task Claude added from a chat while autopilot builds only the first: waiting, and left out until switched on.
  const added = { id: '2', title: 'Add a farewell function', prompt: 'Add farewell(name) next to greet(name), with a test.', status: 'waiting', branch: null, base: 'main', deps: null, dependsOn: null, why: null, note: null, createdAt: at(5) };
  // And a third that the person already switched on for autopilot (so no screen has to press the button, which would change the others).
  const switchedOn = { id: '3', title: 'Add a goodbye message', prompt: 'Add goodbye(name) with a test.', status: 'waiting', branch: null, base: 'main', deps: null, dependsOn: null, why: null, note: null, createdAt: at(4) };
  fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify({ tasks: [task, added, switchedOn], nextId: 4, autopilot: { on: true, gather: false, since: at(15), only: ['1', '3'] } }, null, 2));
  const chat = {
    id: 'tour-autopilot-chat', branch: 'main', status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages: [
      { role: 'user', text: 'Please add a farewell function too.', branch: 'main', at: at(6) },
      { role: 'claude', text: 'I have put the farewell function on the task list.', branch: 'main', at: at(5) },
      { role: 'task', taskId: '2', title: added.title, prompt: added.prompt, text: 'Added the task "Add a farewell function" to the task list', branch: 'main', at: at(5) },
      { role: 'task', taskId: '3', title: switchedOn.title, prompt: switchedOn.prompt, text: 'Added the task "Add a goodbye message" to the task list', branch: 'main', at: at(4) },
    ],
    activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
  };
  fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify({ main: chat }, null, 2));
}

/**
 * How earlier model picks held up, for Settings → Claude models → "How model picks hold up" and the finished branch's
 * line (kept as server/modelOutcomes.js keeps them): Sonnet/low with enough tasks for percentages, Opus/high and
 * Haiku/low with too few (counts), and feature/farewell's own record. Merged long enough ago that nothing is measured
 * again, and without a tip commit, so the background round leaves them alone.
 */
function seedOutcomes(dataDir, now) {
  const day = 24 * 60 * 60 * 1000;
  const records = {};
  const add = (n, pick, extra = {}) => {
    const key = `task:tour-${n}`;
    records[key] = {
      key, taskId: `tour-${n}`, branch: `feature/tour-outcome-${n}`, title: `Sample task ${n}`, by: 'plan', model: pick[0], effort: pick[1],
      startedAt: now - (60 - n) * day, endedAt: now - (59 - n) * day, status: 'done', outcome: 'merged', mergedAt: now - (45 - n) * day,
      shape: { files: 3, lines: 120, area: 'web' }, files: ['web/src/layout.js'], targets: [], continues: 0, answers: 0, failedTests: 0,
      survival: { 14: { kept: 40, total: 50, at: now, days: 14 } },
      ...extra,
    };
  };
  const sonnet = ['sonnet', 'low'];
  add(1, sonnet, { branchFollowUps: [{ id: 'f1', title: 'Fix the layout again', at: now - 40 * day }] });
  add(2, sonnet, { by: 'person', continues: 1 });
  add(3, sonnet, { branchFollowUps: [{ id: 'f3', title: 'Tidy the toggle', at: now - 40 * day }], failedTests: 2 });
  add(4, sonnet, { outcome: 'discarded', mergedAt: null, survival: undefined });
  add(5, sonnet, { answers: 1 });
  add(6, sonnet, { by: 'person', branchFollowUps: [{ id: 'f6', title: 'Fix the spacing', at: now - 38 * day }], survival: { 14: { kept: 30, total: 50, at: now, days: 14 } } });
  add(7, sonnet, { continues: 1, shape: { files: 1, lines: 12, area: 'server' }, survival: { 14: { kept: 10, total: 10, at: now, days: 14 } } });
  const opus = ['opus', 'high'];
  add(8, opus, { by: 'person', shape: { files: 14, lines: 640, area: '*' }, survival: { 14: { kept: 45, total: 48, at: now, days: 14 }, 30: { kept: 44, total: 48, at: now, days: 30 } } });
  add(9, opus, { by: 'chat', continues: 1 });
  add(10, opus, { branch: 'feature/farewell', title: 'Add a farewell function', by: 'person', branchFollowUps: [{ id: 'f10', title: 'Say goodbye politely', at: now - 30 * day }], survival: { 14: { kept: 41, total: 50, at: now, days: 14 } } });
  add(11, ['haiku', 'low'], { rebuilt: true, outcome: null, mergedAt: null, survival: undefined });
  add(12, ['haiku', 'low'], { checkFailures: 1 });
  add(13, ['', ''], { by: 'settings', mergedAt: now - 3 * day, survival: undefined });
  fs.writeFileSync(path.join(dataDir, 'model-outcomes.json'), JSON.stringify({ settings: { track: true, suggest: true }, records }));
}

/** Files attached in the sample chat (kept as server/attachments.js keeps them): a picture and a text file. */
const TOUR_FILES = {
  sketch: { id: '5a3c1e0000000001', name: 'sketch.png', size: 0, type: 'image/png' },
  notes: { id: '5a3c1e0000000002', name: 'notes.txt', size: 0, type: 'text/plain' },
};

function seedAttachments(dataDir) {
  const put = (a, data) => {
    fs.mkdirSync(path.join(dataDir, 'attachments', a.id), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'attachments', a.id, a.name), data);
    a.size = data.length;
  };
  put(TOUR_FILES.sketch, fs.readFileSync(path.join(ownAppDir, 'web', 'public', 'icons', 'icon-192.png')));
  put(TOUR_FILES.notes, 'Big title, a picture on the left, the greeting on the right.\n');
}

/**
 * The sample branches whose jobs didn't finish: feature/excited ran out of usage, STOPPED_BRANCH was stopped by the
 * person. The tour's screens check those states; the README's picture shows them as finished (see withoutFailures).
 */
export const FAILED_SAMPLE_BRANCHES = ['feature/excited', STOPPED_BRANCH];

/**
 * The sample's jobs and tasks with FAILED_SAMPLE_BRANCHES' work finished instead: their jobs done with every plan step
 * ticked and a summary (no usage limit, nothing stopped), their tasks done on their branch. Everything else is
 * returned as it was. For the README's picture (startTestCopy's `noFailures`), so it shows no failure notes.
 */
export function withoutFailures({ jobs, tasks }) {
  const failed = new Set(FAILED_SAMPLE_BRANCHES);
  const summaries = { 'feature/excited': 'The greeting now ends with three exclamation marks. The tests pass.', [STOPPED_BRANCH]: 'Added `shout(text)` in shout.js, with a test. The tests pass.' };
  return {
    jobs: jobs.map((j) => {
      if (!failed.has(j.branch)) return j;
      const { usageLimit, account, sessionId, ...rest } = j;
      const steps = (j.plan?.steps ?? []).map((s) => ({ ...s, done: true }));
      return {
        ...rest, status: 'done', activity: 'Finished', summary: summaries[j.branch],
        ...(j.plan ? { plan: { ...j.plan, steps, done: steps.length, total: steps.length } } : {}),
      };
    }),
    tasks: tasks.map((t) => {
      const branch = t.branch ?? t.resumeFrom;
      if (!failed.has(branch)) return t;
      const { resumeFrom, ...rest } = t;
      return { ...rest, status: 'done', branch, note: null };
    }),
  };
}

/**
 * The sample history the test copy starts with: a chat, a finished, a failed and a still running piece of Claude's work.
 * `noFailures`: the failed ones finished instead (see withoutFailures), for the README's picture.
 */
export function seedProject(dataDir, { noFailures = false } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  seedAttachments(dataDir);
  const now = Date.now();
  const at = (minutesAgo) => now - minutesAgo * 60000;
  const messages = [
    { role: 'user', text: 'Can you add a farewell function next to greet, and check the tests still pass?', branch: 'main', at: at(50) },
    {
      role: 'claude', branch: 'main', at: at(49),
      text: 'Sure. Here is what I would do:\n\n1. Add `farewell(name)` in a new file, **farewell.js**.\n2. Add a test for it next to the greeting test.\n3. Run the tests.\n\n```js\nexport function farewell(name) {\n  return `Goodbye, ${name}`;\n}\n```\n\nFirst, let me run the tests as they are now, to see they pass before the change.',
    },
    { role: 'run', id: 'tour-run-1', command: 'npm test', status: 'asking', checking: false, output: '', branch: 'main', at: at(48), turn: 'tour-turn-1', canAlways: true, why: null, mismatch: null, codeWarning: null, where: 'project' },
    { role: 'claude', text: 'Training the greeting model takes a while, so I suggest it as a job: it waits its turn in the queue. Slot 1, as it needs the slow job\'s results.', branch: 'main', at: at(47) },
    { role: 'run', id: 'tour-job-1', command: 'node greet.js --train --epochs 50', status: 'asking', checking: false, output: '', branch: 'main', at: at(47), turn: 'tour-turn-2', console: 'train', job: true, toConsole: true, queue: true, slotAsked: 1, slotWhy: 'it needs the results of “Slow job”', about: 'Trains the greeting model for 50 rounds (slow, so it runs as a job)', canAlways: false, why: 'It is asked about every time in the tour.', envAsked: true, jobVars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '', secret: false }, { name: 'WANDB_MODE', value: 'offline', secret: false }], mismatch: null, codeWarning: null, where: 'project' },
    { role: 'claude', text: 'And the farewell test, on the branch where it was written:', branch: 'main', at: at(46) },
    // (Asked before the chat was closed and reopened: it still waits, and says so.)
    { role: 'run', id: 'tour-run-2', command: 'node --test farewell.test.js', about: 'Runs the farewell test on the branch where it was written', status: 'asking', checking: false, output: '', branch: 'main', runOn: 'feature/farewell', at: at(46), turn: 'tour-turn-3', canAlways: false, why: "It runs on another branch than this chat's, so it is asked about every time.", mismatch: null, codeWarning: null, where: 'copy', earlier: true },
    // (The project folder has another branch open than this chat's: the card says which code runs, and what the person can do.)
    { role: 'run', id: 'tour-run-3', command: 'node --test greet.test.js', about: 'Runs the greeting test again', status: 'asking', checking: false, output: '', branch: 'main', at: at(45), turn: 'tour-turn-4', canAlways: false, why: 'The project folder has another branch open, so it is asked about every time.', mismatch: { folderBranch: 'autopilot/2026-12-27', sha: '1234567abcdef' }, codeWarning: null, where: 'project' },
    { role: 'claude', text: 'The tests pass. I have put the farewell function on the task list so it can be built on a branch of its own.', branch: 'main', at: at(40) },
    { role: 'task', taskId: '1', title: 'Add a farewell function', prompt: 'Add farewell(name) next to greet(name), with a test.', text: 'Added the task "Add a farewell function" to the task list', branch: 'main', at: at(40) },
    // (Claude suggests removing a task that is still waiting: it goes only when the person presses "Remove task".)
    { role: 'claude', text: 'Task 2 is covered by task 1, so I suggest removing it.', branch: 'main', at: at(39) },
    { role: 'task-remove', id: 'tour-task-remove-1', status: 'asking', taskId: '2', title: 'Add a goodbye message', prompt: 'Add goodbye(name) next to greet(name), with a test, and make the message warmer for people who come back often.', why: 'folded into task 1', text: 'Asked to remove task 2 "Add a goodbye message"', branch: 'main', at: at(39) },
    // (Claude asks to read folders outside the project: one waiting for the person, one the app refuses, see chatReadFolders.js.)
    { role: 'claude', text: 'To check the greetings against real names I need the sample data, which is outside the project.', branch: 'main', at: at(35) },
    { role: 'read-folder', id: 'tour-read-folder-1', status: 'asking', folder: '/srv/datasets/greetings', asked: '/srv/datasets/greetings/', why: 'The CSV files of names the greeting is tested with are there.', text: 'Asked to read the folder /srv/datasets/greetings', branch: 'main', at: at(35) },
    { role: 'read-folder', id: 'tour-read-folder-2', status: 'refused', folder: '/home/me/.ssh', why: 'To check the deploy key.', reason: 'Not ~/.ssh: it is ~/.ssh, which may hold keys, passwords or Branch Space\'s own data.', text: 'Asked to read the folder /home/me/.ssh, which can\'t be allowed', branch: 'main', at: at(35) },
    // (Claude asks to open sites WebFetch may not open yet: one waiting for the person, one the app refuses, see siteAsk.)
    { role: 'claude', text: 'The greeting library documents its formatting options on its own site, which I can\'t open yet.', branch: 'main', at: at(34) },
    { role: 'open-site', id: 'tour-open-site-1', status: 'asking', site: 'docs.greetlib.dev', asked: 'https://docs.greetlib.dev/formatting', why: 'Its formatting page lists the placeholders the greeting can use.', text: 'Asked to open the site docs.greetlib.dev', branch: 'main', at: at(34) },
    { role: 'open-site', id: 'tour-open-site-2', status: 'refused', site: '192.168.1.20', why: 'The staging server has the latest greetings.', reason: '192.168.1.20 is an IP address, which may be a machine on your own network: add it yourself in Settings if you mean it.', text: 'Asked to open the site 192.168.1.20, which can\'t be allowed', branch: 'main', at: at(34) },
    { role: 'user', text: 'Also write up an issue about the greeting being too plain, with a really long title so we can see how it wraps on a small screen.', branch: 'main', at: at(30) },
    {
      role: 'issue', branch: 'main', at: at(29),
      title: 'The greeting is too plain for a friendly app and should say something warmer to people who come back often',
      body: '**What happens**\n\nThe greeting always says "Hello, name".\n\n**What I would like**\n\nA warmer greeting for people who come back.',
      text: 'Wrote an issue for Branch Space: "The greeting is too plain"',
    },
    // (Files attached in the chat go along with a task added from it; the person unticked the notes on its card. Task 6
    // is the waiting one put on the list with the sketch, see run.)
    { role: 'user', text: 'Make a greeting card page like this sketch. My notes are attached too.', branch: 'main', at: at(27), attachments: [TOUR_FILES.sketch, TOUR_FILES.notes] },
    { role: 'claude', text: 'I added it as a task; the sketch and your notes go along with it.', branch: 'main', at: at(26) },
    { role: 'task', taskId: '6', title: 'Greeting card page from the sketch', prompt: 'Add a greeting card page laid out like the attached sketch.', base: 'main', attachments: [TOUR_FILES.sketch, TOUR_FILES.notes], filesOff: [TOUR_FILES.notes.id], text: 'Added the task "Greeting card page from the sketch" to the task list', branch: 'main', at: at(26) },
    { role: 'claude', text: 'Here is a longer answer with a table, to see how wide content fits:\n\n| File | What changed | Lines |\n| --- | --- | --- |\n| greet.js | The greeting itself, made warmer for people coming back | 12 |\n| farewell.js | New | 3 |\n\nAnd a long word: `averyveryveryverylongfunctionnamethatdoesnotbreakanywhere_on_a_phone_screen()`.', branch: 'main', at: at(28) },
  ];
  // The latest reply's numbers (folded under "Details") and the chat's context size, long enough for the warning and
  // "Start a new chat" by the message box (see server/chatStats.js).
  const last = messages.findLast((m) => m.role === 'claude');
  last.stats = {
    at: last.at - 14200, spawnMs: 120, firstEventMs: 430, firstTextMs: 6400, totalMs: 14200, prepMs: { folder: 86, branches: 3, resolve: 2 },
    inputTokens: 10, cacheReadTokens: 1_910_400, cacheWriteTokens: 5880, outputTokens: 728, durationMs: 13900, apiMs: 12800,
    costUsd: 1.2731, steps: 3, model: 'claude-opus-5-5', contextTokens: 702_300, contextLimit: 1_000_000, resumed: true,
  };
  const chat = {
    // No folder: a chat's folder is its own scratch copy, which the app clears before Claude replies there.
    id: 'tour-chat-main', branch: 'main', status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages, activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
    context: { tokens: last.stats.contextTokens, limit: last.stats.contextLimit, model: last.stats.model, at: last.stats.at },
  };
  // Enough set-aside chats ("closed" in the code) that the list of earlier chats has to scroll: some with the short
  // topic title Claude writes for a chat (see server/chatTopic.js), some without one yet, which show the first thing
  // asked instead. Most are the main line's ("Main line" in the list); a few are branches', which sit under their
  // branch's chat in "Branches", and feature/excited has only set-aside ones.
  const archive = [];
  const topics = ['Logo, swipe notices, chat list', 'Faster tests', null, 'Greeting for people who come back', null, 'Dark mode and the settings window, with a very long title'];
  const asideOn = { 4: 'feature/farewell', 9: 'feature/formal', 13: 'feature/farewell', 17: 'feature/excited' };
  for (let i = 1; i <= 20; i += 1) {
    const branch = asideOn[i] ?? 'main';
    // The last few are two days older, so each group offers "Delete N … older than a day".
    const old = i >= 16 ? 2 * 24 * 60 : 0;
    const topic = topics[(i - 1) % topics.length];
    archive.push({
      id: `tour-chat-closed-${i}`, branch, status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
      messages: [
        { role: 'user', text: i % 3 ? `Question ${i} about an older idea: could the greeting say something different on a second visit?` : `Question ${i}`, branch, at: at(old + 61 + i * 30) },
        { role: 'claude', text: `Answer ${i}. I would keep it short. Shall I put it on the task list?`, branch, at: at(old + 60 + i * 30) },
        { role: 'user', text: 'Yes', branch, at: at(old + 60 + i * 30) },
        { role: 'claude', text: i % 2 ? 'Done: it is on the task list, ready to be built on a branch of its own.' : 'Added.', branch, at: at(old + 59 + i * 30) },
      ],
      ...(topic ? { topic, topicFrom: 4 } : {}),
      activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null, closedAt: at(old + 58 + i * 30),
    });
  }
  // Chats about other branches still going: one with a title, one without.
  const otherChat = (branch, minutesAgo, topic, asked, last) => ({
    id: `tour-chat-${branch.replace(/\W+/g, '-')}`, branch, status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages: [{ role: 'user', text: asked, branch, at: at(minutesAgo + 1) }, { role: 'claude', text: last, branch, at: at(minutesAgo) }],
    ...(topic ? { topic, topicFrom: 2 } : {}),
    activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
  });
  const others = {
    'feature/farewell': otherChat('feature/farewell', 20, 'Farewell function and its test', 'Does the farewell test cover an empty name?', 'Not yet. I can add a case for it.'),
    'feature/formal': otherChat('feature/formal', 35, null, 'Why does the formal greeting use the full name instead of the first name only?', 'Yes'),
  };
  fs.writeFileSync(path.join(dataDir, 'chat-archive.json'), JSON.stringify(archive, null, 2));
  fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify({ main: chat, ...others }, null, 2));
  let jobs = [
    {
      id: 'tour-job-1', branch: 'feature/farewell', base: 'main', kind: 'task', prompt: 'Add farewell(name) next to greet(name), with a test.',
      status: 'done', startedAt: at(120), endedAt: at(100), activity: 'Finished',
      summary: 'Added `farewell(name)` in farewell.js. The tests pass. Nothing is left open.',
      plan: { steps: [{ text: 'Add the farewell function', done: true }, { text: 'Add a test for it', done: true }, { text: 'Run the tests and commit', done: true }], done: 3, total: 3, updatedAt: at(101) },
      model: { model: 'sonnet', effort: 'medium' }, ranWith: { model: 'sonnet', effort: 'medium' }, modelUsed: 'claude-sonnet-5-5',
      costUsd: 0.42, usage: { input: 10, cacheWrite: 10000, cacheRead: 200000, output: 4000, turns: 12 },
      // Where its 20 minutes went (see server/buildTime.js), for "Where the time went" in its task card.
      time: tourTime(1),
      // Its log, folded under its summary in its panel (see claudeLogPart in branchPanelOrder.js).
      log: seedDoneLog(dataDir),
    },
    {
      id: 'tour-job-2', branch: 'feature/excited', base: 'main', kind: 'task', prompt: 'Make the greeting excited, with three exclamation marks.',
      // Stopped by Claude's usage limit (its own state, see Jobs.finish): the account it ran on and when it resets.
      status: 'limit', startedAt: at(90), endedAt: at(80), activity: 'Out of usage', sessionId: 'tour-session-2',
      summary: "You've hit your 5-hour limit",
      usageLimit: { at: at(80), resetsAt: Date.now() + 2 * 3600 * 1000, account: { id: 'default', name: 'Default' } },
      account: { id: 'default', name: 'Default' },
      plan: { steps: [{ text: 'Change the greeting', done: true }, { text: 'Update the test', done: false }, { text: 'Run the tests and commit', done: false }], done: 1, total: 3, updatedAt: at(81) },
      model: { model: 'opus', effort: 'high' }, ranWith: { model: 'opus', effort: 'high' }, modelUsed: 'claude-opus-5-5',
    },
    // Stopped by the person part-way (status 'stopped'): its task failed, and can be continued from its branch.
    {
      id: 'tour-job-3', branch: STOPPED_BRANCH, base: 'main', kind: 'task', prompt: 'Add shout(text), which returns the text in capitals.',
      status: 'stopped', startedAt: at(70), endedAt: at(65), activity: 'Stopped', sessionId: 'tour-session-3', summary: null,
      plan: { steps: [{ text: 'Add shout()', done: true }, { text: 'Add a test', done: false }], done: 1, total: 2, updatedAt: at(66) },
      model: { model: 'opus', effort: 'high' }, ranWith: { model: 'opus', effort: 'high' }, modelUsed: 'claude-opus-5-5',
    },
    seedWorkingJob(dataDir, at),
  ];
  // Finished and set-aside tasks, so the end of the task list has its "Done" and "Skipped by Claude" sections.
  const taskBase = { base: 'main', deps: null, dependsOn: null, why: null, note: null, createdAt: at(200) };
  let tasks = [
    { ...taskBase, id: '1', title: 'Add a goodbye message', prompt: 'Print a goodbye message when the program ends.', status: 'done', branch: 'feature/old-greeting' },
    { ...taskBase, id: '2', title: 'Make it better', prompt: 'Make it better.', status: 'skipped', branch: null, note: 'This is too vague to build: it does not say what should be better.' },
    // The task of feature/excited's job, which the usage limit stopped: as Tasks.jobEnded leaves it (with autopilot off),
    // back on the list, waiting, to carry on from its branch. (Its window is "This task didn't finish".)
    { ...taskBase, id: '3', title: 'Make the greeting excited', prompt: 'Make the greeting excited, with three exclamation marks.', status: 'waiting', branch: null, resumeFrom: 'feature/excited',
      model: { model: 'opus', effort: 'high', by: 'person' }, createdAt: at(95),
      note: 'Claude ran out of usage while working on this. Continue it from its branch, or start autopilot, and it carries on from where it stopped.' },
    // The task of the stopped job: failed (as Tasks.jobEnded leaves a stopped job's task), with its branch still there, so
    // its window says "This task didn't finish", with "Put back in the list" next to Continue.
    { ...taskBase, id: '4', title: 'Add a shout function', prompt: 'Add shout(text), which returns the text in capitals.', status: 'failed', branch: STOPPED_BRANCH,
      model: { model: 'opus', effort: 'high', by: 'person' }, createdAt: at(75), endedAt: at(65), note: 'You stopped Claude before it finished.' },
  ];
  if (noFailures) ({ jobs, tasks } = withoutFailures({ jobs, tasks }));
  fs.writeFileSync(path.join(dataDir, 'jobs.json'), JSON.stringify(jobs, null, 2));
  fs.writeFileSync(path.join(dataDir, 'tasks.json'), JSON.stringify({ tasks, nextId: 5 }, null, 2));
  // Untracked files kept from the finished branch's copy (see server/outputs.js), for its panel's card of them: a folder
  // of results with a subfolder, and a loose file.
  const farewellKept = path.join(dataDir, 'outputs', branchSlug('feature/farewell')); // (as outputsDir in server/outputs.js)
  fs.mkdirSync(path.join(farewellKept, 'results', 'plots'), { recursive: true });
  fs.writeFileSync(path.join(farewellKept, 'results', 'farewells.csv'), 'name,farewell\nAda,Goodbye Ada\nGrace,Goodbye Grace\n');
  fs.writeFileSync(path.join(farewellKept, 'results', 'plots', 'lengths.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>\n');
  fs.writeFileSync(path.join(farewellKept, 'run.log'), 'Tried farewell() on 2 names: both fine.\n');
  // Finished tasks' times, for Settings → Project → "Where build time goes" (see Jobs.recordTime).
  const titles = ['Add a farewell function', 'Dark mode and the settings window, with a very long title that goes on', 'Faster tests', 'Greeting for people who come back',
    'Logo on the start screen', 'Formal greeting', 'Fix the typo in the README', 'Show the date in the greeting', 'Translate the greeting', 'Plot the greetings'];
  const history = titles.map((title, i) => ({ id: `tour-time-${i}`, branch: `feature/tour-${i}`, title, endedAt: at(100 + i * 60), attempts: 1, time: tourTime(1 + (i % 4) * 0.4 + (i === 1 ? 2 : 0)) }));
  fs.writeFileSync(path.join(dataDir, 'build-times.json'), JSON.stringify(history.reverse()));
  seedOutcomes(dataDir, now);
  // A command on feature/formal's chat card and one in a Console tab, so removing that branch has something to ask about;
  // and a tab kept from a branch that was removed since, which says so.
  const commands = [
    { id: 'tour-cmd-3', branch: 'feature/old-greeting', sha: 'a1b2c3d4e5f6', command: 'python plot_greetings.py', type: 'terminal', source: 'person', tab: 'tour-tab-2', status: 'done', exitCode: 0, startedAt: at(300), endedAt: at(299),
      // (The one Python run: it ran in a conda environment and used two other projects, so its "Ran with" block shows the
      // environment label and the coloured project chips, which the JavaScript demo project can't make by itself.)
      ranWith: { env: 'conda environment “greetings”', vars: [] },
      deps: [
        { path: '/tour/other-projects/greeting-data', name: 'greeting-data', use: null, chosen: null, sha: '3f9c2ab71d04', on: 'main', unsaved: 0 },
        { path: '/tour/other-projects/name-lists', name: 'name-lists', use: 'feature/more-names', chosen: 'feature/more-names', sha: '8e1d5c0a92b7', copy: null },
      ] },
    { id: 'tour-cmd-1', chat: { id: 'tour-chat-feature-formal', branch: 'feature/formal' }, branch: 'feature/formal', command: 'npm test', type: 'terminal', source: 'chat', status: 'done', exitCode: 0, startedAt: at(34), endedAt: at(33) },
    { id: 'tour-cmd-2', branch: 'feature/formal', command: 'node greet.js --formal', type: 'terminal', source: 'person', tab: 'tour-tab-1', status: 'done', exitCode: 0, startedAt: at(32), endedAt: at(31) },
  ];
  fs.writeFileSync(path.join(dataDir, 'chat-jobs.json'), JSON.stringify({ jobs: commands }, null, 2));
  const tabs = [
    { id: 'tour-tab-1', n: 1, name: null, runs: ['tour-cmd-2'], closed: false, openedAt: at(32), closedAt: null, from: null },
    { id: 'tour-tab-2', n: 2, name: null, runs: ['tour-cmd-3'], closed: false, openedAt: at(300), closedAt: null, from: null },
  ];
  fs.writeFileSync(path.join(dataDir, 'console-tabs.json'), JSON.stringify({ lastN: 2, order: tabs.map((t) => t.id), tabs }, null, 2));
  // feature/farewell's own extra packages, as if built in its overlay environment (see server/branchEnvs.js), for the
  // branch panel's "Own packages". Nothing is built for real: only what the panel reads.
  const own = overlayDir(dataDir, 'feature/farewell');
  fs.mkdirSync(path.join(own, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(own, 'bin', 'python'), '');
  const ownPackages = [{ name: 'httpx', spec: 'httpx>=0.27' }, { name: 'rich', spec: 'rich==13.7.1' }];
  fs.writeFileSync(`${own}.json`, JSON.stringify({ branch: 'feature/farewell', base: '/tour/envs/demo', fingerprint: 'tour', packages: ownPackages, untried: [], builtAt: at(20) }, null, 2));
}

/**
 * A chat on the main line for another of the tour's projects ("notes", "solo"): Claude asking to run one job (`job`, a
 * 'run' message's own fields), saved into the project's data folder before it is opened.
 */
function seedJobChat(dataDir, job) {
  fs.mkdirSync(dataDir, { recursive: true });
  const at = Date.now() - 5 * 60000;
  const messages = [
    { role: 'user', text: 'Can you retrain the greeting model?', branch: 'main', at },
    { role: 'claude', text: 'Training takes a while, so I suggest it as a job: it waits its turn in the queue.', branch: 'main', at },
    { role: 'run', command: 'node greet.js --train --epochs 50', status: 'asking', checking: false, output: '', branch: 'main', at, turn: `${job.id}-turn`, job: true, toConsole: true, queue: true, canAlways: true, why: null, mismatch: null, codeWarning: null, where: 'project', ...job },
  ];
  const chat = {
    id: `${job.id}-chat`, branch: 'main', status: 'idle', sessionId: null, folder: null, fromBuild: false, buildUnavailable: false,
    messages, activity: null, error: null, defaultBranch: 'main', sideTurn: false, sideSessionId: null, sideFolder: null,
  };
  fs.writeFileSync(path.join(dataDir, 'chats.json'), JSON.stringify({ main: chat }, null, 2));
}

/** Records of the person's real Branch Space (to tell afterwards whether any changed while the tour ran). */
function realRecords(realHome = REAL_HOME) {
  const dir = path.join(realHome, '.branch-space');
  const out = new Map();
  const note = (file) => {
    try {
      const s = fs.statSync(file);
      out.set(file, `${s.size}:${s.mtimeMs}`);
    } catch { /* not there */ }
  };
  note(path.join(dir, 'recent.json'));
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* no real Branch Space */ }
  for (const e of entries) if (e.isDirectory()) for (const f of ['tasks.json', 'jobs.json']) note(path.join(dir, e.name, f));
  return out;
}

// The test copy's login token (see server/loginToken.js): made in its home before it starts, sent with every request.
let tourToken = null;

async function api(base, route, body) {
  const auth = tourToken ? { authorization: `Bearer ${tourToken}` } : {};
  const res = await fetch(`${base}${route}`, body === undefined ? { headers: auth } : { method: 'POST', headers: { 'content-type': 'application/json', ...auth }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${route}: ${data.error ?? res.status}`);
  return data;
}

/**
 * Start the sealed-off test copy (also used by readme-shot.mjs). Resolves to { url, projectUrl, base, root, stop, … }.
 * `noFailures`: the demo's out-of-usage and stopped branches (FAILED_SAMPLE_BRANCHES) start as finished instead, for
 * the README's picture; the tour leaves it off, as its screens check those states.
 */
export async function startTestCopy({ log, appDir = ownAppDir, noFailures = false }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-tour-')));
  const home = path.join(root, 'branch-space-home');
  const fakeHome = path.join(root, 'home');
  const binDir = path.join(root, 'bin');
  const demoPath = path.join(root, 'demo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });
  tourToken = ensureToken(home);
  // Folders in the test copy's home for "Copy to…" to suggest, with a summary.csv already in ~/results (so copying the
  // job's summary.csv there offers "Replace").
  for (const dir of ['results/paper-figures', 'results/week-51', 'Documents', 'datasets']) fs.mkdirSync(path.join(fakeHome, dir), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, 'results', 'summary.csv'), 'run,loss\n1,0.4\n');
  writeStandIns(binDir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BRANCH_SPACE_|CLAUDE_|GH_|GITHUB_|ANTHROPIC_)/.test(k) && !['REPO', 'PORT', 'DATA_DIR', 'CLONE_DIR'].includes(k)));
  Object.assign(env, {
    HOME: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), XDG_DATA_HOME: path.join(fakeHome, '.local', 'share'),
    BRANCH_SPACE_HOME: home, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, CLAUDE_BIN: path.join(binDir, 'claude'),
    GH_BIN: path.join(binDir, 'gh'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.com',
    GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.com',
    // Keeps the sample of Claude at work (WORKING_BRANCH) showing as running: only counts in a test copy like this
    // one, for a job marked as the tour's sample (see keepsSampleRunning in server/jobs.js).
    BRANCH_SPACE_SAMPLE_JOBS: '1',
  });
  execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), demoPath], { env, stdio: 'ignore' });
  pinMainTime(demoPath, env);
  addWorkingBranch(demoPath, commitTime(env, 'working'));
  addStoppedBranch(demoPath, commitTime(env, 'shout'));
  const prSha = githubStandIn({ demoPath, root, binDir, env });
  seedProject(path.join(home, tourProjectId(demoPath)), { noFailures });
  // Settings → Project → Folders chat Claude may read: ~/datasets, and a folder since removed (shown as left out).
  fs.writeFileSync(path.join(home, tourProjectId(demoPath), 'chat-read-folders.json'), JSON.stringify({ folders: [path.join(fakeHome, 'datasets'), path.join(fakeHome, 'old-checkout')] }));
  // Settings → Claude → Chats and Console: "Show reply details" on (it is off by default), so chat-reply-details has a
  // reply's Details to open (see server/chatSettings.js).
  fs.writeFileSync(path.join(home, 'chat-settings.json'), JSON.stringify({ showReplyDetails: true }));
  // The last folder something was copied to in the demo ("Copy to…" starts there, see server/copyTo.js).
  fs.writeFileSync(path.join(home, tourProjectId(demoPath), 'copy-to.json'), JSON.stringify({ last: '~/results/' }));
  seedPrReview(path.join(home, tourProjectId(demoPath)), prSha);
  seedOwnPr(path.join(home, tourProjectId(demoPath)), execFileSync('git', ['rev-parse', TOUR_OWN_PR.branch], { cwd: demoPath, env, encoding: 'utf8' }).trim());
  const port = await freePort();
  env.PORT = String(port);
  const before = realRecords();
  const logFile = path.join(root, 'server.log');
  const out = fs.openSync(logFile, 'a');
  const child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), demoPath], { cwd: root, env, detached: true, stdio: ['ignore', out, out] });
  let ended = null;
  child.on('exit', (code, signal) => { ended = signal ?? `exit code ${code}`; });
  const base = `http://127.0.0.1:${port}`;
  const stop = async ({ keep = false } = {}) => {
    if (ended === null) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      for (let i = 0; i < 50 && ended === null; i++) await sleep(100);
      if (ended === null) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    const after = realRecords();
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
    if (!keep) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return { changed };
  };
  try {
    let hello = null;
    for (let i = 0; i < 150 && !hello; i++) {
      if (ended !== null) throw new Error(`The test copy stopped (${ended}). Its log:\n${fs.readFileSync(logFile, 'utf8').slice(-2000)}`);
      hello = await api(base, '/api/hello').catch(() => null);
      if (!hello) await sleep(200);
    }
    if (!hello) throw new Error('The test copy did not start within 30 s.');
    const problems = isolationProblems(hello, { home, demoPath });
    if (problems.length) throw new Error(`The test copy is not sealed off, so the tour stops before taking any screenshot:\n- ${problems.join('\n- ')}`);
    const start = await api(base, '/api/launcher');
    const listed = (start.recent ?? []).map((r) => r.path);
    if (listed.some((p) => !String(p).startsWith(root))) throw new Error(`The test copy's start screen lists projects outside its own folder: ${listed.join(', ')}`);
    log(`Test copy sealed off: home ${home}, only the demo project open, port ${port}.`);
    const id = hello.projects[0].id;
    const p = `${base}/api/p/${id}`;
    // The task list: a waiting task, a draft, and the one the chat added.
    await api(p, '/tasks', { base: 'main', title: 'Add a farewell function', prompt: 'Add farewell(name) next to greet(name), with a test.' });
    await api(p, '/tasks', { base: 'main', title: 'Make the README friendlier, with an example of how to call greet() and what it prints', prompt: 'Rewrite README.md for people new to the project: what it does, how to install it, an example.' });
    await api(p, '/tasks', { base: 'main', title: 'Translate the greeting', prompt: 'Greet in Finnish when asked.', draft: true });
    // (Task 6: the one the chat added with the files attached there, the notes unticked on its card.)
    await api(p, '/tasks', { base: 'main', title: 'Greeting card page from the sketch', prompt: 'Add a greeting card page laid out like the attached sketch.', attachments: [TOUR_FILES.sketch] });
    // The chat's command card: run it for real (npm test in the demo project), so it shows a finished job (with a
    // variable set for it only, so its "Ran with" block shows).
    await api(p, '/chat/run/approve', { branch: 'main', id: 'tour-run-1', vars: [{ name: 'NODE_ENV', value: 'test' }] }).catch((err) => log(`Couldn't run the chat's command: ${err.message}`));
    // The Console: a finished job with output, and the queue in three slots: one still running in slot 1 with one
    // waiting behind it there, one running in slot 2, and slot 3 free (so moving the waiting one there is offered); and a
    // temporary slot 4 with a job running in it.
    await api(p, '/job-slots', { slots: 3 });
    // (It runs with two variables from the project's settings too, one of which, WANDB_MODE, it overrides with its own,
    // so the fold of its "Ran with" block lists all three, that one with the project's value struck through; the settings are taken away again right
    // after, so nothing else in the tour runs with them.)
    await api(p, '/variables', { vars: [{ name: 'DATA_DIR', value: 'data/greetings', secret: false }, { name: 'WANDB_MODE', value: 'online', secret: false }] }).catch((err) => log(`Couldn't set a project variable: ${err.message}`));
    await api(p, '/console/jobs', { branch: 'main', command: 'for i in $(seq 1 40); do echo "Line $i of a long output that is wider than a phone screen, to see how it wraps or scrolls"; done', name: 'Long output', vars: [{ name: 'CUDA_VISIBLE_DEVICES', value: '' }, { name: 'WANDB_MODE', value: 'offline' }] });
    await api(p, '/variables', { vars: [] }).catch((err) => log(`Couldn't clear the project variable: ${err.message}`));
    // …a full-screen program left running, for the Terminal view (with `cat` where the computer has no `less`)…
    await api(p, '/console/jobs', { branch: 'main', command: 'if command -v less >/dev/null; then less README.md; else cat README.md; sleep 600; fi', name: 'Live screen' });
    // …a terminal of the person's own ("+ Terminal"), with two commands typed in it, for "Pick a command to make a job from"…
    const shell = await api(p, '/console/terminals', { branch: 'main' }).catch((err) => log(`Couldn't open a terminal: ${err.message}`));
    if (shell?.job) {
      await sleep(1500);
      for (const keys of ['ls\r', 'echo "ready to train"\r']) {
        await api(p, `/chat-jobs/${encodeURIComponent(shell.job.id)}/keys`, { data: keys }).catch((err) => log(`Couldn't type in the terminal: ${err.message}`));
        await sleep(700);
      }
    }
    await api(p, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Slow job', queue: true, slot: 1 });
    await api(p, '/console/jobs', { branch: 'main', command: 'echo waited in line', name: 'Next in line', queue: true, slot: 1, vars: [{ name: 'SEED', value: '3' }] });
    await api(p, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Plots', queue: true, slot: 2 });
    // …and a temporary slot 4 the person added for one more run (as "+ New slot" on a job's card does).
    await api(p, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Extra run', queue: true, slot: 'new' });
    // …and a finished job that made files in several folders, for its "Other files" list (grouped by folder). Git is told to
    // look past them (in .git/info/exclude, which the list never shows), so the demo has no new unsaved changes from them.
    await api(p, '/console/jobs', {
      branch: 'main', name: 'Made files', command: [
        "printf 'results/\\nlogs/\\nsummary.csv\\nreport.pdf\\nnotes.txt\\n' >> .git/info/exclude",
        'mkdir -p results/run1 results/run2 results/run3 logs',
        'for r in 1 2 3; do echo \'{"loss": 0.1}\' > results/run$r/metrics.json; printf \'step,loss\\n1,0.5\\n2,0.3\\n\' > results/run$r/history.csv; head -c 2400000 /dev/zero > results/run$r/model.pt; done',
        'for i in 1 2 3 4 5 6 7 8; do echo "epoch $i done" > logs/epoch-$i.log; done',
        // (Deeper than the look goes, so its files section says the list may be incomplete.)
        'mkdir -p results/archive/2026/12/21/a/b/c/d && echo old > results/archive/2026/12/21/a/b/c/d/old.txt',
        "printf 'run,loss\\n1,0.1\\n2,0.2\\n' > summary.csv; printf '%%PDF-1.4' > report.pdf; echo 'All three runs finished.' > notes.txt",
        'echo "Saved the results of 3 runs"',
      ].join('; '),
    });
    // …and two finished jobs that made pictures (small SVGs of different shapes): one with several, under long paths, and one
    // with a single plot, for the picture tiles in "Files made or changed by this run".
    const plot = (w, h, c) => `printf '<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${c}"/><polyline points="10,${h - 10} ${w / 3},${h / 2} ${w / 2},${h - 30} ${w - 10},10" fill="none" stroke="white" stroke-width="4"/></svg>'`;
    const longDir = 'plots/learning-curves/2026-12-21/experiment-with-a-very-long-name/seed-0001';
    await api(p, '/console/jobs', {
      branch: 'main', name: 'Many pictures', command: [
        "printf 'plots/\\n' >> .git/info/exclude",
        `mkdir -p ${longDir}`,
        `${plot(600, 300, '#2a6f97')} > ${longDir}/validation-loss-against-training-steps-smoothed.svg`,
        `${plot(300, 300, '#8a5a44')} > ${longDir}/confusion-matrix-normalised-by-row.svg`,
        `${plot(200, 400, '#4f772d')} > ${longDir}/tall.svg`,
        'echo "Saved 3 plots"',
      ].join('; '),
    });
    await api(p, '/console/jobs', {
      branch: 'main', name: 'One picture', command: [
        "printf 'single/\\n' >> .git/info/exclude",
        'mkdir -p single',
        `${plot(500, 250, '#6a4c93')} > single/loss-curve-for-the-whole-run-with-a-long-name.svg`,
        'echo "Saved 1 plot"',
      ].join('; '),
    });
    // …and a finished job whose files were deleted since (as Tidy up or a deleted branch does with a branch's folder): one
    // picture, its page and a folder of its other files go once it has finished (below), one picture and one file stay,
    // for the "removed" tiles and tags.
    await api(p, '/console/jobs', {
      branch: 'main', name: 'Removed files', command: [
        "printf 'tidied/\\n' >> .git/info/exclude",
        'mkdir -p tidied/out',
        `${plot(500, 250, '#9c6644')} > tidied/accuracy-by-epoch.svg`,
        `${plot(500, 250, '#3a5a40')} > tidied/still-here.svg`,
        "echo '<h1>Report</h1>' > tidied/report.html",
        "printf 'a,b\\n1,2\\n' > tidied/out/scores.csv; echo 'kept' > tidied/notes.txt",
        'echo "Saved 2 plots, a report and 2 files"',
      ].join('; '),
    });
    // …and a job run several times, on main and on feature/farewell ("Unit tests"), beside one run only there ("Lint"), so
    // a version's list of runs groups them by job, with runs on other versions counted (see CommitRuns.jsx).
    const tests = await api(p, '/console/jobs', { branch: 'main', command: 'echo "12 tests passed"', name: 'Unit tests' }).catch((err) => log(`Couldn't start the Unit tests job: ${err.message}`));
    const again = async (branch) => {
      // (Refused while its run before still runs: tried again for a while.)
      for (let i = 0; i < 40; i++) {
        try {
          return await api(p, `/console/tabs/${encodeURIComponent(tests.tab.id)}/rerun`, { branch });
        } catch {
          await sleep(250);
        }
      }
      log(`Couldn't run Unit tests again on ${branch}.`);
      return null;
    };
    if (tests?.tab) for (const b of ['main', 'feature/farewell', 'feature/farewell']) await again(b);
    await api(p, '/console/jobs', { branch: 'feature/farewell', command: 'echo "lint: no problems"', name: 'Lint' }).catch((err) => log(`Couldn't start the Lint job: ${err.message}`));
    await sleep(3000);
    if (!fs.existsSync(path.join(demoPath, '.git'))) throw new Error('The demo project disappeared while the sample data was made.');
    for (const rel of ['tidied/accuracy-by-epoch.svg', 'tidied/report.html', 'tidied/out']) fs.rmSync(path.join(demoPath, rel), { recursive: true, force: true });
    // Unsaved edits in the demo's own folder (the tour's temporary copy), for the "unsaved changes" window.
    fs.appendFileSync(path.join(demoPath, 'README.md'), '\nA note written by hand, not saved yet.\n');
    fs.appendFileSync(path.join(demoPath, 'greet.js'), '\n// TODO: greet in other languages too\n');
    // …and new files git doesn't track, in a few folders, for the new-files tree in that window (folders with counts and sizes).
    for (const [rel, bytes] of [['scratch.txt', 120], ['data/raw/a.csv', 40000], ['data/raw/b.csv', 52000], ['data/raw/c.csv', 3100], ['data/clean/a.csv', 18000], ['experiments/run-1/notes.md', 900], ['experiments/run-1/loss.png', 64000]]) {
      fs.mkdirSync(path.dirname(path.join(demoPath, rel)), { recursive: true });
      fs.writeFileSync(path.join(demoPath, rel), Buffer.alloc(bytes, 97));
    }
    // (Unit tests once more on main, now with those edits not saved yet: its run there is marked so.)
    if (tests?.tab) await again('main');
    // A second Claude account, "Team", added but never signed in (the claude stand-in can't sign anything in), so the
    // accounts window has a card waiting for its sign-in. It isn't offered to projects, so the other screens don't change.
    await api(base, '/api/accounts/add', { name: 'Team' }).catch((err) => log(`Couldn't add the Team account: ${err.message}`));
    // A second project, "notes" (another copy of the demo, in the tour's own folder), opened after the checks above,
    // for the screens that need a project with its own queue and chat.
    const notesPath = path.join(root, 'notes');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), notesPath], { env, stdio: 'ignore' });
    // (Its chat: a job Claude suggested for slot 5, which isn't there.)
    seedJobChat(path.join(home, tourProjectId(notesPath)), { id: 'tour-notes-job', slotAsked: 5 });
    markSetUp(path.join(home, tourProjectId(notesPath)));
    await api(base, '/api/projects/open', { target: notesPath });
    const opened = (await api(base, '/api/hello')).projects ?? [];
    const outside = opened.filter((o) => !String(o.path).startsWith(root));
    if (outside.length || opened[0]?.id !== id) throw new Error(`The test copy has unexpected projects open: ${opened.map((o) => o.path).join(', ')}`);
    // On "notes", a paused queue in two slots: a job that started before the pause goes on running in slot 1, and two
    // added after it wait, one in each slot, until the queue is resumed.
    const n = `${base}/api/p/${opened[1]?.id}`;
    await api(n, '/job-slots', { slots: 2 });
    await api(n, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Training', queue: true, slot: 1 });
    await sleep(1500);
    await api(n, '/queue-paused', { paused: true });
    await api(n, '/console/jobs', { branch: 'main', command: 'echo evaluating', name: 'Evaluate', queue: true, slot: 1 });
    await api(n, '/console/jobs', { branch: 'main', command: 'echo plotting', name: 'Plots', queue: true, slot: 2 });
    // A third project, "solo", with the queue's single slot busy, and its chat asking for a job.
    const soloPath = path.join(root, 'solo');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), soloPath], { env, stdio: 'ignore' });
    seedJobChat(path.join(home, tourProjectId(soloPath)), { id: 'tour-solo-job' });
    markSetUp(path.join(home, tourProjectId(soloPath)));
    // A Python project file (not saved to git), so its "How the code runs" window has a tool to recommend.
    fs.writeFileSync(path.join(soloPath, 'pyproject.toml'), '[project]\nname = "solo"\nversion = "0.1.0"\n\n[tool.uv]\ndev-dependencies = []\n');
    await api(base, '/api/projects/open', { target: soloPath });
    const solo = ((await api(base, '/api/hello')).projects ?? []).find((o) => o.path === soloPath);
    if (!solo) throw new Error('The "solo" project did not open.');
    await api(`${base}/api/p/${solo.id}`, '/console/jobs', { branch: 'main', command: 'sleep 600', name: 'Training', queue: true });
    // A fourth project, "stuck", for the one job that doesn't stop: it ignores Ctrl+C (`stty -isig` turns the terminal's
    // interrupt off), so after Stop it stays "stopping" and the card offers Force stop. It is a project of its own so its
    // running job doesn't change the running counts or slots on the other screens.
    const stuckPath = path.join(root, 'stuck');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), stuckPath], { env, stdio: 'ignore' });
    markSetUp(path.join(home, tourProjectId(stuckPath)));
    await api(base, '/api/projects/open', { target: stuckPath });
    const stuck = ((await api(base, '/api/hello')).projects ?? []).find((o) => o.path === stuckPath);
    if (!stuck) throw new Error('The "stuck" project did not open.');
    const sp = `${base}/api/p/${stuck.id}`;
    const stuckJob = await api(sp, '/console/jobs', { branch: 'main', command: 'stty -isig; echo "Training… (Ctrl+C is switched off)"; while true; do sleep 1; done', name: 'Stuck job' });
    await sleep(1500);
    const stuckId = stuckJob?.job?.id ?? stuckJob?.tab?.runs?.at?.(-1)?.id;
    if (!stuckId) throw new Error('Could not start the stuck job.');
    await api(sp, `/chat-jobs/${encodeURIComponent(stuckId)}/stop`, {});
    await sleep(500);
    // A fifth project, "autopilot", where autopilot is on and building a task (see seedAutopilotProject).
    const autopilotPath = path.join(root, 'autopilot');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), autopilotPath], { env, stdio: 'ignore' });
    seedAutopilotProject(path.join(home, tourProjectId(autopilotPath)), autopilotPath, env);
    await api(base, '/api/projects/open', { target: autopilotPath });
    const building = ((await api(base, '/api/hello')).projects ?? []).find((o) => o.path === autopilotPath);
    if (!building) throw new Error('The "autopilot" project did not open.');
    // A sixth project, "fresh", opened for the first time with nothing done in it yet: its page shows the "Set up this
    // project" card (see server/setupCard.js; the other sample projects count as set up).
    const freshPath = path.join(root, 'fresh');
    execFileSync('bash', [path.join(ownAppDir, 'scripts', 'make-demo-repo.sh'), freshPath], { env, stdio: 'ignore' });
    await api(base, '/api/projects/open', { target: freshPath });
    const fresh = ((await api(base, '/api/hello')).projects ?? []).find((o) => o.path === freshPath);
    if (!fresh) throw new Error('The "fresh" project did not open.');
    // (Each page's address with the login token: every screenshot is taken in a browser of its own, which keeps it as
    // a cookie and goes on to the address without it.)
    const page = (u) => withToken(u, tourToken);
    return { url: page(`${base}/`), projectUrl: page(`${base}/p/${id}/`), notesUrl: page(`${base}/p/${opened[1]?.id}/`), soloUrl: page(`${base}/p/${solo.id}/`), stuckUrl: page(`${base}/p/${stuck.id}/`), autopilotUrl: page(`${base}/p/${building.id}/`), freshUrl: page(`${base}/p/${fresh.id}/`), loginUrl: `${base}/api/login`, base, root, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

// ---- the tour -----------------------------------------------------------------------------------------------------

async function main() {
  let opts;
  try {
    opts = parseTourArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  if (opts.list) {
    for (const s of SCREENS) console.log(s.name);
    return;
  }
  let screens;
  try {
    screens = screensFor(SCREENS, opts.only);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const tip = tourTip(opts);
  if (tip) console.log(tip);
  if (opts.only.length) console.log(onlyLine(opts.only, screens));
  if (!fs.existsSync(path.join(opts.app, 'dist', 'index.html'))) {
    console.log('Building the page first (npx vite build)…');
    execFileSync('npx', ['vite', 'build'], { cwd: opts.app, stdio: 'inherit' });
  }
  const log = (s) => console.log(s);
  const copy = await startTestCopy({ log, appDir: opts.app });
  let stopped = false;
  const finish = async () => {
    if (stopped) return null;
    stopped = true;
    const { changed } = await copy.stop();
    log('Test copy stopped and its temporary folders removed.');
    if (changed.length) log(`Note: these records of your real Branch Space changed while the tour ran (your own Branch Space may have been busy; the test copy could not reach them):\n- ${changed.join('\n- ')}`);
    return changed;
  };
  process.once('SIGINT', () => finish().then(() => process.exit(130)));
  process.once('SIGTERM', () => finish().then(() => process.exit(143)));
  try {
    if (opts.serve) {
      log(`Start screen: ${copy.url}\nProject:      ${copy.projectUrl}\nPress Ctrl-C to stop.`);
      await new Promise(() => {});
    }
    const out = path.resolve(opts.out ?? path.join(os.tmpdir(), `phone-tour-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`));
    fs.mkdirSync(out, { recursive: true });
    // The earlier run to compare with: the one named, or else the tour's own last run. When it is this same folder,
    // its pictures are moved aside first (to previous-run/), as this run overwrites them.
    let earlier = opts.noCompare ? null : opts.compare ?? lastRun(TOUR_STATE, opts.theme);
    if (earlier && path.resolve(earlier) === out) {
      const aside = path.join(out, 'previous-run');
      fs.rmSync(aside, { recursive: true, force: true });
      fs.mkdirSync(aside);
      // (report.json too, so its verdicts from --sense can be compared with this run's.)
      for (const f of fs.readdirSync(out)) if (f.endsWith('.png') || f === 'report.json') fs.renameSync(path.join(out, f), path.join(aside, f));
      earlier = aside;
    }
    if (opts.compare && !fs.existsSync(opts.compare)) throw new Error(`There is no folder ${opts.compare} to compare with.`);
    for (const d of ['before', 'changes']) fs.rmSync(path.join(out, d), { recursive: true, force: true });
    const jobs = tourJobs(screens, opts);
    const steady = steadyNames(path.basename(copy.root), path.basename(copy.root).replace(/[^-]+$/, (t) => '0'.repeat(t.length)));
    if (opts.styles) fs.rmSync(path.join(out, 'styles'), { recursive: true, force: true });
    log(`Taking ${jobs.length} screenshots${opts.theme ? ` in the ${opts.theme} theme` : ''}${opts.phoneOnly ? ' (phone sizes only)' : opts.desktopOnly ? ' (desktop sizes only)' : ''}…`);
    const rows = new Array(jobs.length);
    let next = 0;
    // A few browsers at a time (each its own, see screenshot.mjs).
    const worker = async () => {
      for (let i = next++; i < jobs.length; i = next++) {
        const { size, screen } = jobs[i];
        const file = path.join(out, shotFile(screen, size));
        const height = size.keyboard ? size.height - KEYBOARD_HEIGHT : size.height;
        let found = null;
        let error = null;
        // The live numbers are steadied before each step too, so a step that scrolls (to a card, to the middle) lands
        // on the same place as with the steadied text in the picture.
        const steps = [...screen.steps, ...(size.keyboard ? [focusInput(screen.typing.input)] : [])]
          .map((s) => (s.eval ? { eval: `${steadyLive}; ${s.eval}` } : s));
        try {
          await screenshot({
            url: screen.page === 'launcher' ? copy.url : screen.page === 'notes' ? copy.notesUrl : screen.page === 'solo' ? copy.soloUrl : screen.page === 'stuck' ? copy.stuckUrl : screen.page === 'autopilot' ? copy.autopilotUrl : screen.page === 'fresh' ? copy.freshUrl : screen.page === 'login' ? copy.loginUrl : copy.projectUrl, out: file, width: size.width, height, touch: size.touch,
            wait: screen.wait ?? 1200, timeout: 60000, steps, theme: opts.theme, init: screen.init,
            // (With --sense, also the headings and buttons on screen, top to bottom, for Claude's judgement.)
            measure: `(() => { ${steady}; ${steadyLive}; const found = ${measureScript({ touch: size.touch, shows: screen.shows ?? [], typing: size.keyboard ? screen.typing : null, stackOk: STACK_OK, wrapOk: WRAP_OK })};${opts.sense && screen.situation && !size.keyboard ? ` found.outline = ${outlineScript()};` : ''}${opts.styles ? ` found.styles = ${stylesScript()};` : ''} return found; })()`,
          }, { log: () => {}, onMeasure: (v) => (found = v) });
        } catch (err) {
          error = err.message.split('\n')[0];
        }
        if (found?.styles) {
          fs.mkdirSync(path.join(out, 'styles'), { recursive: true });
          fs.writeFileSync(path.join(out, 'styles', shotFile(screen, size).replace(/\.png$/, '.json')), JSON.stringify(found.styles, null, 1));
          delete found.styles;
        }
        if (!error && found?.missing?.length) error = `it didn't show what it should (${found.missing.join('; ')})`;
        rows[i] = { screen: screen.name, size: `${size.width}x${size.height}`, touch: size.touch, phone: size.phone, keyboardOpen: !!size.keyboard, file: path.basename(file), shot: fs.existsSync(file), error, ...found };
        log(`${screen.name} ${size.width}x${size.height}${size.keyboard ? ' (keyboard open)' : ''}: ${shortStatus(rows[i])}`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    let gone = [];
    if (earlier) {
      gone = compareRuns(rows, { out, earlier });
      if (opts.only.length || opts.phoneOnly || opts.desktopOnly) gone = []; // a partial run leaves pictures out on purpose
      log(`Compared with the earlier run in ${earlier}: ${rows.filter((r) => r.change?.status === 'changed' || r.change?.status === 'size').length} pictures changed.`);
    }
    const skipped = opts.only.length ? SCREENS.map((s) => s.name).filter((n) => !screens.some((s) => s.name === n)) : [];
    // The earlier run's verdicts from --sense (phone and desktop apart), to compare this run's with.
    const meta = { earlier, gone, phoneOnly: opts.phoneOnly, desktopOnly: opts.desktopOnly, look: opts.look, sense: opts.sense, skipped, earlierSense: opts.sense ? earlierSense(earlier) : {} };
    const write = () => {
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(rows, null, 2));
      fs.writeFileSync(path.join(out, 'report.md'), report(rows, meta));
      fs.writeFileSync(path.join(out, 'index.html'), gallery(rows, meta));
    };
    write();
    // Only a full run is remembered as the one to compare with next time (a partial one would make the next full run
    // see the pictures it left out as new).
    if (!opts.only.length && !opts.phoneOnly && !opts.desktopOnly) rememberRun(out, TOUR_STATE, opts.theme);
    await finish();
    if (opts.look) {
      log('Claude is looking at the screenshots (this uses your Claude usage)…');
      await lookAtScreenshots(rows.filter((r) => r.shot), { folder: out, model: opts.lookModel, log });
      write();
    }
    if (opts.sense) {
      log('Claude is judging whether the screens make sense (this uses your Claude usage)…');
      const judged = await senseOfScreens(rows, { screens, folder: out, model: opts.senseModel, log });
      const turned = compareSense(rows, meta.earlierSense);
      if (turned.length) log(`${turned.length} verdicts changed since the earlier run: ${turned.map((c) => `${c.screen} ${c.kind} ${c.was} → ${c.now}`).join(', ')}.`);
      if (!judged) log('No screen in this run has a situation, so there was nothing to judge.');
      else for (const kind of ['phone', 'desktop']) { const c = senseCounts(senseScreens(rows), kind); if (c) log(`Claude's verdicts, ${c}.`); }
      write();
    }
    log(`\nScreenshots, report.md and index.html (all of them on one page) are in ${out}`);
    // Loud, and last: a failing check makes the tour end with exit code 1.
    log(verdict(rows));
    if (failingChecks(rows).length) process.exitCode = 1;
  } finally {
    await finish();
  }
}

/**
 * What was found on one screenshot, as [label, [items]] pairs in the report's order (empty when all is well): not
 * reached, sideways scrolling, each kind of problem from tour-measure.mjs, the change since the earlier run, what
 * Claude saw (--look) and whether it thought the screen makes sense for its situation (--sense).
 */
export function findings(r) {
  const out = [];
  if (r.error) out.push(["Didn't reach it", [r.error]]);
  if (r.sideways) out.push(['Scrolls sideways', [`the page is ${r.pageWidth}px wide`]]);
  for (const [kind, label] of PROBLEM_KINDS) if (r[kind]?.length) out.push([label, r[kind]]);
  if (r.change && r.change.status !== 'same') out.push(['Since the earlier run', [describeChange(r.change)]]);
  if (r.look?.error) out.push(["Claude couldn't look", [r.look.error]]);
  else if (r.look?.length) out.push(['Claude saw', r.look]);
  if (r.sense?.error) out.push(["Claude couldn't judge whether it makes sense", [r.sense.error]]);
  else if (r.sense?.findings?.length) out.push([`Claude on whether it makes sense (${r.sense.verdict}${r.sense.was ? `, was ${r.sense.was} in the earlier run` : ''})`, r.sense.findings]);
  return out;
}

const sizeLabel = (r) => `${r.size}${r.keyboardOpen ? ', keyboard open' : ''}${r.phone === false ? ' (desktop)' : ''}`;

/**
 * A sentence saying a run was partial (which screens were not re-run, whether desktop or phone sizes were left out), so a
 * partial run is not read as a full pass; null for a full run.
 */
export function partialNote(rows, meta = {}) {
  const parts = [];
  if (meta.skipped?.length) parts.push(`Only ${[...new Set(rows.map((r) => r.screen))].length} screens were re-run; ${meta.skipped.length} were NOT re-run and are not checked here: ${meta.skipped.join(', ')}.`);
  if (meta.phoneOnly) parts.push('Desktop sizes were not run.');
  if (meta.desktopOnly) parts.push('Phone sizes were not run.');
  return parts.length ? `PARTIAL RUN. ${parts.join(' ')}` : null;
}

/**
 * The report's "Does it make sense" part (--sense): how many screens got each verdict on phones and on desktop, the
 * screens whose phone and desktop verdicts differ, the verdicts that changed since the earlier run, then per screen
 * Claude judged its phone and desktop verdicts side by side ("phone: confusing · desktop: mostly clear"), its situation
 * and the findings of each, the confusing ones first. Where this run didn't judge one kind of size (--phone-only,
 * --desktop-only), the earlier run's verdict for it is shown, marked as such. Empty when --sense wasn't asked for.
 */
export function senseSection(rows, meta = {}) {
  if (!meta.sense) return [];
  const md = (t) => String(t ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  const items = senseScreens(rows, meta.earlierSense ?? {});
  const lines = ['', '## Does it make sense', ''];
  if (!items.length) return [...lines, '- No screen in this run has a situation, so Claude judged none.'];
  const kinds = ['phone', 'desktop'].filter((k) => rows.some((r) => r.sense && senseKind(r) === k));
  const which = kinds.length === 2 ? 'one phone screenshot and one desktop screenshot' : `one ${kinds[0]} screenshot`;
  lines.push(`Claude looked at ${which} of each screen with the headings and buttons on it, and judged whether it makes sense for the situation.`);
  for (const k of ['phone', 'desktop']) {
    const c = senseCounts(items, k);
    if (c) lines.push(`- ${c[0].toUpperCase()}${c.slice(1)}`);
  }
  const differ = items.filter((it) => it.differs);
  if (differ.length) {
    lines.push('', '### Phone and desktop differ', '');
    for (const it of differ) lines.push(`- **${md(it.screen)}**: ${verdictLine(it)}`);
  }
  const changed = items.flatMap((it) => ['phone', 'desktop'].filter((k) => it[k]?.was).map((k) => `- **${md(it.screen)}** ${k}: ${it[k].was} → ${it[k].verdict}`));
  if (changed.length) lines.push('', '### Changed since the earlier run', '', ...changed);
  lines.push('', '### Every screen judged', '');
  for (const it of items) {
    lines.push(`- **${md(it.screen)}**: ${verdictLine(it)} · _${md(it.situation)}_`);
    for (const k of ['phone', 'desktop']) {
      const v = it[k];
      if (!v) continue;
      if (v.error) lines.push(`  - ${k}: couldn't judge it (${md(v.error)})`);
      for (const f of v.findings ?? []) lines.push(`  - ${k}${v.earlier ? ' (earlier run)' : ''}: ${md(f)}`);
    }
  }
  return lines;
}

/** report.md: a summary, then per screen and size a short list of each kind of problem found. */
export function report(rows, meta = {}) {
  const md = (t) => String(t ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  const screens = [...new Set(rows.map((r) => r.screen))];
  const sizes = [...new Set(rows.filter((r) => !r.keyboardOpen).map((r) => r.size))];
  const lines = ['# Phone tour', ''];
  lines.push(`${rows.length} screenshots of ${screens.length} screens at ${sizes.join(', ')}${rows.some((r) => r.keyboardOpen) ? ', and the screens where people type once more with the on-screen keyboard open (300px shorter)' : ''}.`);
  lines.push(meta.earlier ? `Compared with the earlier run in ${meta.earlier}.` : 'Not compared with an earlier run.');
  if (meta.look) lines.push('Claude looked at every screenshot (its findings are under "Claude saw").');
  if (meta.sense) lines.push('Claude judged whether each screen with a situation makes sense for it, on phones and on desktop apart (see "Does it make sense" below).');
  // The failing checks first, so they can't be missed in the long list of findings.
  const failing = failingChecks(rows);
  const partial = partialNote(rows, meta);
  if (partial) lines.push('', `> **${partial}**`);
  lines.push('', `**${verdict(rows)}**${partial ? ' (for the screens that were run only)' : ''}`, '', '## Failing checks', '');
  if (!failing.length) lines.push('- None.');
  for (const f of failing) lines.push(`- ${md(`${f.screen} ${sizeLabel(f)}`)} · ${f.label}: ${md(f.item)}`);
  lines.push('', '## Summary', '');
  const count = (test) => rows.filter(test);
  const summary = [
    ["Didn't reach it", count((r) => r.error)],
    ['Scrolls sideways', count((r) => r.sideways)],
    ...PROBLEM_KINDS.map(([k, label]) => [label, count((r) => r[k]?.length)]),
    ['Changed since the earlier run', count((r) => r.change?.status === 'changed' || r.change?.status === 'size')],
    ['New since the earlier run', count((r) => r.change?.status === 'new')],
    ['Claude saw something', count((r) => Array.isArray(r.look) && r.look.length)],
    ['Claude found something unclear on a phone', count((r) => r.sense?.findings?.length && senseKind(r) === 'phone')],
    ['Claude found something unclear on desktop', count((r) => r.sense?.findings?.length && senseKind(r) === 'desktop')],
  ];
  for (const [label, list] of summary) {
    if (!list.length) continue;
    const names = list.map((r) => `${r.screen} ${r.size}${r.keyboardOpen ? ' (keyboard)' : ''}`);
    lines.push(`- **${label}**: ${list.length} (${md(names.slice(0, 8).join(', '))}${names.length > 8 ? `, and ${names.length - 8} more` : ''})`);
  }
  if (meta.gone?.length) lines.push(`- **In the earlier run but not in this one**: ${md(meta.gone.join(', '))}`);
  // The same thing found on many screenshots (a row that breaks wherever the chat is open, say) is one thing to fix.
  const seen = new Map();
  for (const r of rows) for (const [label, items] of findings(r)) {
    if (label === "Didn't reach it" || label === 'Since the earlier run' || label.startsWith('Claude')) continue;
    for (const item of items) {
      const key = `${label}: ${item}`;
      seen.set(key, [...(seen.get(key) ?? []), `${r.screen} ${r.size}${r.keyboardOpen ? ' (keyboard)' : ''}`]);
    }
  }
  const common = [...seen].filter(([, on]) => on.length >= 3).sort((a, b) => b[1].length - a[1].length);
  if (common.length) {
    lines.push('', '## Seen on many screenshots', '', 'The same finding on three or more screenshots, most often first (likely one thing to fix):', '');
    for (const [key, on] of common.slice(0, 15)) lines.push(`- ${md(key)} — on ${on.length} (${md(on.slice(0, 4).join(', '))}${on.length > 4 ? ', …' : ''})`);
    if (common.length > 15) lines.push(`- and ${common.length - 15} more`);
  }
  if (summary.every(([, l]) => !l.length) && !meta.gone?.length) lines.push('- Nothing found.');
  lines.push(...senseSection(rows, meta));
  lines.push('', 'What the kinds mean: "Sticks out sideways" and "Cut off at the bottom": partly off the screen (or out of a pane that',
    'does not scroll); "On top of each other": buttons or text drawn over one another, or hidden under a bar that does not',
    'scroll away; "Text cut off": clipped by its box; "Text shortened with “…”": often on purpose, worth a look where the',
    'whole text matters; "Button labels on two lines" and "Button rows broken in two": out of room; "Too small to tap":',
    'smaller than 28px (a finger needs about 44; phone sizes only); "With the keyboard open": the text box or its button out',
    'of sight with the screen 300px shorter; "Didn\'t reach it": a tap on the way failed, or the screen did not show what it',
    'should. Each list stops at 12.', '', '## Screens');
  const verdicts = meta.sense ? new Map(senseScreens(rows, meta.earlierSense ?? {}).map((it) => [it.screen, it])) : new Map();
  for (const screen of screens) {
    lines.push('', `### ${screen}`, '');
    if (verdicts.has(screen)) lines.push(`Makes sense? ${verdictLine(verdicts.get(screen))}`, '');
    for (const r of rows.filter((x) => x.screen === screen)) {
      const found = findings(r);
      const pic = r.shot ? ` · ${r.file}` : '';
      const fails = FAILING_KINDS.some((k) => r[k]?.length);
      lines.push(`- **${sizeLabel(r)}**${pic}${fails ? ' · **fails**' : ''}${found.length ? '' : ': ok'}`);
      for (const [label, items] of found) lines.push(`  - ${label}: ${md(items.join('; '))}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * index.html: every screen's screenshots side by side, one row per screen, with what report.md says beside each; a
 * changed picture also shows the earlier one and the changes marked in red.
 */
export function gallery(rows, meta = {}) {
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const screens = [...new Set(rows.map((r) => r.screen))];
  const width = (r) => (r.phone === false ? 640 : Number(r.size.split('x')[0]));
  const img = (src, r, title) => `<a href="${esc(src)}" target="_blank"><img src="${esc(src)}" loading="lazy" style="width:${width(r)}px" title="${esc(title)}"></a>`;
  const cell = (r) => {
    const found = findings(r);
    const notes = found.map(([label, items]) => `<li><b>${esc(label)}:</b> ${items.map(esc).join('; ')}</li>`).join('');
    const changed = r.change && (r.change.status === 'changed' || r.change.status === 'size');
    const pics = !r.shot ? '' : changed
      ? `<div class="cmp"><div><small>earlier</small>${img(r.change.before, r, 'The earlier run')}</div><div><small>now</small>${img(r.file, r, 'This run')}</div>${r.change.marks ? `<div><small>what changed (red)</small>${img(r.change.marks, r, 'Changed pixels in red')}</div>` : ''}</div>`
      : img(r.file, r, r.file);
    const fails = FAILING_KINDS.some((k) => r[k]?.length);
    return `<figure class="${found.length ? 'bad' : 'ok'}${fails ? ' fail' : ''}"><figcaption><b>${esc(sizeLabel(r))}</b>${fails ? ' · <b class="fails">fails</b>' : ''}${found.length ? `<ul>${notes}</ul>` : ' · ok'}</figcaption>${pics}</figure>`;
  };
  const head = [meta.earlier ? `Compared with ${esc(meta.earlier)}.` : 'Not compared with an earlier run.', meta.gone?.length ? `Gone since then: ${esc(meta.gone.join(', '))}.` : ''].join(' ');
  const failing = failingChecks(rows);
  const partial = partialNote(rows, meta);
  // --sense: each screen's phone and desktop verdicts side by side under its name, and at the top the counts and the
  // screens where the two differ.
  const items = meta.sense ? senseScreens(rows, meta.earlierSense ?? {}) : [];
  const verdicts = new Map(items.map((it) => [it.screen, it]));
  const verdictHtml = (it) => ['phone', 'desktop'].filter((k) => it[k]).map((k) => `<span class="v v-${esc(it[k].error ? 'error' : it[k].verdict.replace(' ', '-'))}">${k}: ${esc(verdictWords(it[k]))}</span>`).join(' · ');
  const differ = items.filter((it) => it.differs);
  const senseHead = !meta.sense ? '' : `<div class="sense-head"><b>Does it make sense:</b> ${esc(['phone', 'desktop'].map((k) => senseCounts(items, k)).filter(Boolean).join('; ') || 'no screen in this run has a situation')}${differ.length ? `<br>Phone and desktop differ on: ${differ.map((it) => `<a href="#s-${esc(it.screen)}">${esc(it.screen)}</a> (${verdictHtml(it)})`).join(', ')}` : ''}</div>`;
  return `<!doctype html><meta charset="utf-8"><title>Phone tour</title>
<style>body{background:#222;color:#ddd;font:14px sans-serif;margin:16px}section{margin-bottom:28px}h2{font-size:16px}
section>div{display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap}figure{margin:0;max-width:100%}figcaption{max-width:640px;margin-bottom:4px}
figcaption ul{margin:4px 0;padding-left:18px}li{color:#f9a}li b{color:#fcc}img{display:block;border:1px solid #555;max-width:100%}
.cmp{display:flex;gap:6px;flex-wrap:wrap}.cmp small{display:block;color:#aaa}body.only-bad figure.ok,body.only-bad section.ok{display:none}
.v-confusing{color:#f88}.v-mostly-clear{color:#fd8}.v-clear{color:#8e8}.v-error{color:#aaa}.sense-head{padding:8px 12px;border-radius:6px;background:#333;margin-bottom:12px}.sense-head a{color:#9cf}p.sense{margin:0 0 6px}
.verdict{padding:8px 12px;border-radius:6px;background:#243;color:#cfe}.verdict.failed{background:#622;color:#fdd}figure.fail img{border-color:#f55}.partial{padding:8px 12px;border-radius:6px;background:#541;color:#fec}b.fails{color:#f66}</style>
<h1>Phone tour</h1>
<p class="verdict${failing.length ? ' failed' : ''}">${esc(verdict(rows))}${partial ? ' (for the screens that were run only)' : ''}</p>
${partial ? `<p class="partial">${esc(partial)}</p>` : ''}
${senseHead}
<p>${head} <label><input type="checkbox" onchange="document.body.classList.toggle('only-bad', this.checked)"> Only show pictures with something to look at</label></p>
${screens.map((s) => {
    const shots = rows.filter((r) => r.screen === s);
    return `<section id="s-${esc(s)}" class="${shots.some((r) => findings(r).length) ? 'bad' : 'ok'}"><h2>${esc(s)}</h2>${verdicts.has(s) ? `<p class="sense">Makes sense? ${verdictHtml(verdicts.get(s))}</p>` : ''}<div>${shots.map(cell).join('')}</div></section>`;
  }).join('\n')}
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Phone tour failed: ${err.message}`);
    process.exit(1);
  });
}
