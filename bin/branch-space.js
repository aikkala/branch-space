#!/usr/bin/env node
// The `branch-space` command.
//
//   branch-space                 start screen: open a project folder, or download one from GitHub
//   branch-space <folder|url>    open that project straight away
//   branch-space --background    the same, without keeping the terminal open (see server/background.js)
//   branch-space --stop          end the running one
//   branch-space --approve <code>  approve a device's login code from the terminal (see server/approveDevice.js)
//   branch-space --uninstall     remove Branch Space from the computer (see server/uninstall.js)
//
// It runs the Branch Space server (server/index.js) as a child process. One server keeps several projects open at
// once, each in its own browser tab. If Branch Space is already running, the project is opened there (next to the
// ones already open) instead of starting a second copy, unless that one keeps its things in another folder (--home):
// then this one starts apart from it, on the next free port.

// First: a Node.js too old for Branch Space stops here with a plain message (see server/nodeVersion.js).
import '../server/nodeVersion.js';
// First: --home must be in BRANCH_SPACE_HOME before the modules below work out where Branch Space keeps its things.
import './useHome.js';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectFolder, rememberProject, STATE_DIR } from '../server/projects.js';
import { homeOption, isTestCopy, runningHome, sameHome, TEST_COPY_NOTE } from '../server/home.js';
import { approveDevice } from '../server/approveDevice.js';
import { askInTerminal, startApart, startedText, stopHint, stopRunning } from '../server/background.js';
import { alreadyRunning, findRunning, hello, noteRunning, PORT_SPAN, STARTING_NOTE, tokenHeaders, urlFor } from '../server/running.js';
import { ensureToken, withToken } from '../server/loginToken.js';
import { PUBLIC_LABEL, readPublicUrl } from '../server/publicUrl.js';
import { isRemoteUrl } from '../server/remote.js';
import {
  TRYING_UPDATE_NOTE,
  applyRestart,
  runsCustomised,
  runsMyVersion,
  runsTriedBranch,
  stopTrying,
  updateMyVersion,
  useOfficialVersion,
} from '../server/myversion.js';
import { aheadText, checkCopy, chooseUpdates, readUpdateChoice, updateInstalledCopy, versionText } from '../server/selfupdate.js';
import { readReopenFile, RESTART_EXIT_CODE } from '../server/update.js';
import { ensurePage } from '../server/pageBuild.js';
import { appendLog, captureConsole, lineWriter, logFile, openLogFd } from '../server/appLog.js';
import { killedText, receivedText } from '../server/howItEnded.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(appDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
// (The release it is at, such as v0.5: package.json's version isn't kept up to date with releases.)
const version = versionText(appDir, pkg.version);

const HELP = `Branch Space ${version}: git branches as lines flowing in space; Claude writes the code.

Usage:
  branch-space                  Start, and choose a project in the browser
  branch-space <folder>         Open the git project in <folder> (branch-space . for the folder you are in)
  branch-space <git-url>        Open a project by its remote address (Branch Space keeps its own copy)
  branch-space map …            Keep the Code Space descriptions in .branch-space/ in step with the code
                                (branch-space map help for more)

Several projects can be open at once, each in its own browser tab. If Branch Space is already running, the project
is opened there, next to the others.

Options:
  --background   Start Branch Space without keeping the terminal open: it keeps running when you close the terminal.
                 Says the address and how to stop it. If it is already running, it says so and starts nothing.
                 (To have it start when you log in to your computer: Settings → App, in Branch Space itself.)
  --stop         Stop the Branch Space that is running, however it was started. If Claude is working or commands are
                 running, it asks first. With --home <folder> it stops that test copy, and only that one; without it,
                 never a test copy.
  --approve <code>
                 Log in a device (a phone, say) by the code its login page shows, when no browser is logged in yet
                 (for example over SSH). Says which browser asked and asks "Approve?" (no is the default; with
                 nobody to answer, nothing is approved unless you add --yes). The code may be typed any way:
                 k7qf2mx, "K7QF 2MX". Needs the same access as reading ~/.branch-space/token.
  --yes          With --approve: approve without asking
  --uninstall    Remove Branch Space from this computer: first lists what goes and what stays and asks, then turns
                 off starting at login, stops it, has your projects forget Claude's worktrees, removes the
                 branch-space command and deletes ~/.branch-space (chats, task records, logs). Your projects and
                 their branches stay. With --home <folder> it removes only that test copy.
  --force        With --stop or --uninstall: don't ask, also when that interrupts Claude or a command
  --port <n>     Port to use (default 3001, or the next free one); with --stop or --approve: only the one on this port
  --no-open      Don't open the browser
  --home <folder>
                 Run a separate test copy of Branch Space that keeps everything it saves in <folder> instead of
                 ~/.branch-space: recent projects, settings, each project's tasks and records, Claude's working
                 copies, downloaded projects and new Claude accounts. It runs next to your usual Branch Space (on the
                 next free port) without touching its saved things. Setting BRANCH_SPACE_HOME=<folder> does the same.
                 The projects themselves are still the real ones: branches Claude makes and merges there are real.
                 A test copy shares the installed app with your usual one, so it can't update the app or switch
                 its version (Update app, Use my version, Try this branch, --update, --official).
  --update       Get the newest release of Branch Space and install it (or the latest change, if you chose
                 "Every change" in Settings). A copy already newer than the latest release stays where it is.
  --update --every-change
                 From now on update to every change (the newest commit on main), then update
  --update --releases-only
                 From now on update to releases only (the default), then update. Either is saved as your choice
                 in Settings → App updates. Installing with scripts/install.sh --every-change does the same.
  --official     Go back to the official version of Branch Space (after "Use my version" or "Try this branch")
  -h, --help     Show this help
  -v, --version  Show the version
`;

// ---- arguments --------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
// `branch-space map …`: keep the Code Space descriptions in step with the code (run by Claude during a task).
if (argv[0] === 'map') {
  const { runMapCommand } = await import('../server/codespace.js');
  process.exit(await runMapCommand(argv.slice(1)));
}
const homeError = homeOption(argv).error;
if (homeError) {
  console.error(homeError);
  process.exit(2);
}
// A test copy (--home or BRANCH_SPACE_HOME): it runs from the same installed app as the person's main Branch Space.
const testCopy = isTestCopy(STATE_DIR);
let project = null;
let preferredPort = Number(process.env.PORT || 3001);
let portGiven = false;
let openBrowser = process.env.BRANCH_SPACE_NO_OPEN !== '1';
let background = false; // --background
let stop = false; // --stop
let uninstall = false; // --uninstall
let approve = false; // --approve <code>
let yes = false; // --yes
const codeParts = []; // what was typed for the code: "K7QF 2MX" arrives as two words
let force = false; // --force
let selfHost = false; // --self-host: scripts/self-host.sh passes its own --background and --stop on to this command
let update = false; // --update
const updateChoices = []; // with --update: --every-change (false) or --releases-only (true), as releasesOnly
// How this run was started when nobody watches it: 'background' (by --background) or 'login' (see loginStart.js).
const unwatched = process.env.BRANCH_SPACE_STARTED || null;
delete process.env.BRANCH_SPACE_STARTED;
// Nobody reads what it prints then, so everything it says, from the very start, goes to the app log only.
if (unwatched) captureConsole({ source: 'command', echo: false });
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h' || a === '--help') {
    process.stdout.write(HELP);
    process.exit(0);
  } else if (a === '-v' || a === '--version') {
    console.log(version);
    process.exit(0);
  } else if (a === '--port') {
    preferredPort = Number(argv[++i]);
    portGiven = true;
  } else if (a.startsWith('--port=')) {
    preferredPort = Number(a.slice(7));
    portGiven = true;
  } else if (a === '--background') {
    background = true;
  } else if (a === '--stop') {
    stop = true;
  } else if (a === '--uninstall') {
    uninstall = true;
  } else if (a === '--approve') {
    approve = true;
    if (argv[i + 1] != null && !argv[i + 1].startsWith('-')) codeParts.push(argv[++i]);
  } else if (a.startsWith('--approve=')) {
    approve = true;
    codeParts.push(a.slice(10));
  } else if (a === '--yes') {
    yes = true;
  } else if (a === '--force') {
    force = true;
  } else if (a === '--self-host') {
    selfHost = true;
  } else if (a === '--update') {
    update = true;
  } else if (a === '--every-change' || a === '--releases-only') {
    updateChoices.push(a === '--releases-only');
  } else if (a === '--official') {
    backToOfficial();
  } else if (a === '--no-open') {
    openBrowser = false;
  } else if (a === '--home') {
    i++; // the folder: already in BRANCH_SPACE_HOME (see useHome.js)
  } else if (a.startsWith('--home=')) {
    /* already in BRANCH_SPACE_HOME */
  } else if (a.startsWith('-')) {
    console.error(`Unknown option ${a}\n\n${HELP}`);
    process.exit(2);
  } else if (approve) {
    codeParts.push(a);
  } else {
    project = a;
  }
}
if (updateChoices.length && !update) {
  console.error('--every-change and --releases-only go with --update, for example: branch-space --update --every-change');
  process.exit(2);
}
if (new Set(updateChoices).size > 1) {
  console.error('Use only one of --every-change and --releases-only');
  process.exit(2);
}
if (update) selfUpdate(updateChoices.length ? { releasesOnly: updateChoices[0] } : null);
if (!Number.isInteger(preferredPort) || preferredPort <= 0) {
  console.error('--port needs a port number');
  process.exit(2);
}
if ([background, stop, uninstall, approve].filter(Boolean).length > 1 || (force && !stop && !uninstall)) {
  console.error(force && !stop && !uninstall ? '--force only goes with --stop or --uninstall' : 'Use only one of --background, --stop, --approve and --uninstall');
  process.exit(2);
}
if (yes && !approve) {
  console.error('--yes only goes with --approve');
  process.exit(2);
}
if (approve && (project || !codeParts.length)) {
  console.error(project ? `--approve takes the code the device shows, not a project (${project}).` : "--approve needs the code the device's login page shows, for example: branch-space --approve K7QF-2MX");
  process.exit(2);
}

if (uninstall) {
  if (project) {
    console.error('--uninstall removes Branch Space itself, not a project (projects and their branches are kept). Run it without a project.');
    process.exit(2);
  }
  const { uninstall: removeBranchSpace } = await import('../server/uninstall.js');
  process.exit(await removeBranchSpace({
    home: STATE_DIR, port: preferredPort, onlyPort: portGiven, force, ask: process.stdin.isTTY ? askInTerminal : null,
  }));
}

if (approve) {
  process.exit(await approveDevice({
    home: STATE_DIR, port: preferredPort, onlyPort: portGiven, code: codeParts.join(''), yes, ask: process.stdin.isTTY ? askInTerminal : null,
  }));
}

if (stop) {
  if (project) {
    console.error('--stop stops Branch Space itself, with every project open in it. Run it without a project.');
    process.exit(2);
  }
  process.exit(await stopRunning({
    home: STATE_DIR, testCopy, port: preferredPort, onlyPort: portGiven, force, ask: process.stdin.isTTY ? askInTerminal : null,
  }));
}

// (For npm run self-host, the page is built in the pinned copy it runs from.)
if (!selfHost && !fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error(`Branch Space's web page hasn't been built. In ${appDir}, run: npm run build`);
  process.exit(1);
}

// ---- updating Branch Space itself ------------------------------------------------------------------------------
/**
 * `branch-space --update`, with `choice` ({ releasesOnly }) for --every-change or --releases-only: saved first, as the
 * Settings switch does (a running app shows it there), then the update follows it.
 */
function selfUpdate(choice = null) {
  refuseInTestCopy();
  if (choice) console.log(chooseUpdates(STATE_DIR, choice));
  const checked = checkCopy(appDir);
  if (checked.error) {
    console.error(checked.error);
    process.exit(1);
  }
  const { updated, note, broken, ahead } = updateApp();
  if (broken) console.error('Branch Space could not be installed again. Run scripts/install.sh in ' + appDir + ' to see why.');
  else if (note) console.error(note);
  else if (ahead) console.log(aheadText(ahead));
  else if (!updated) console.log('Branch Space is already up to date.');
  else {
    console.log('Updated. If Branch Space is already running, it keeps using the old version until it restarts:');
    console.log('press "Restart to use the new version" at the top of its page (it waits for Claude to finish),');
    console.log('or close it (Ctrl-C where it runs, or branch-space --stop) and start it again with branch-space.');
  }
  process.exit(broken || note ? 1 : 0);
}

/**
 * Get the latest version and install it. Running a customised version: bring in the official changes, keeping the
 * customisation. Trying a branch: nothing (the person goes back first).
 */
function updateApp({ stdio = 'inherit', openProjects = [] } = {}) {
  if (runsTriedBranch(appDir)) return { updated: false, note: TRYING_UPDATE_NOTE, broken: false };
  // "Releases only" (the default; see Settings): move to the newest release instead of the newest change.
  const { releasesOnly } = readUpdateChoice();
  return runsMyVersion(appDir) ? updateMyVersion(appDir, { releasesOnly, stdio, openProjects }) : updateInstalledCopy(appDir, { releasesOnly, stdio });
}

/**
 * Run `step` (downloading and installing a version of the app) with what its commands print (git, npm) going to the
 * app log, where the page shows it once the app runs again (Settings → App → App log). `step` gets the stdio to use.
 */
function intoLog(step) {
  const fd = openLogFd();
  const close = () => fd !== null && fs.closeSync(fd);
  let result;
  try {
    result = step(fd === null ? 'inherit' : ['inherit', fd, fd]);
  } catch (err) {
    close();
    throw err;
  }
  // (A step that works in the background: the log stays open until it is done.)
  if (result && typeof result.then === 'function') return result.finally(close);
  close();
  return result;
}

/** `branch-space --official`: go back to the official version, for when a customised version broke the app. */
function backToOfficial() {
  refuseInTestCopy();
  if (!runsCustomised(appDir)) {
    useOfficialVersion(appDir, { guard: false }); // tidies up what is left of an earlier switch, if anything
    console.log('Branch Space is already running the official version.');
    process.exit(0);
  }
  // The emergency way back: it doesn't hold back for a project folder or uncommitted changes (see switchBlocker).
  const { switched, note, broken } = useOfficialVersion(appDir, { guard: false });
  if (broken) console.error('Branch Space could not be installed again. Run scripts/install.sh in ' + appDir + ' to see why.');
  else if (note) console.error(note);
  else if (switched) {
    console.log('Branch Space is back on the official version. Your customised copy (and its branches) is kept as it was.');
    console.log('If Branch Space is running, close it (Ctrl-C where it runs, or branch-space --stop) and start it again with: branch-space');
  }
  process.exit(broken || note ? 1 : 0);
}

/** A test copy never changes the installed app it shares with the main Branch Space. */
function refuseInTestCopy() {
  if (!testCopy) return;
  console.error(`branch-space: ${TEST_COPY_NOTE} Run it without --home (and without BRANCH_SPACE_HOME) instead.`);
  process.exit(1);
}

// ---- helpers ----------------------------------------------------------------------------------------------------
const pageFor = (port, id) => (id ? `${urlFor(port)}/p/${encodeURIComponent(id)}/` : `${urlFor(port)}/`);
// The page's address with the login token (see server/loginToken.js), as printed for the person. (Made here when it is
// the first start, so it can be printed before the server is up; the server then uses the same one.)
const loginUrl = (url) => withToken(url, ensureToken(STATE_DIR));
// With a public address (see server/publicUrl.js), the login link on it as well, to print under the one on this computer
// (null when there is none).
const publicLogin = () => {
  const url = readPublicUrl(STATE_DIR);
  return url ? `  ${PUBLIC_LABEL} ${withToken(`${url}/`, ensureToken(STATE_DIR))}` : null;
};

function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

/**
 * The first port from `preferred` on that is free, or one where Branch Space is already running with the same folder
 * (STATE_DIR). One that keeps its things in another folder (a test copy, or the main one when this is a test copy)
 * is passed over, so the two stay apart; `others` lists those as { port, home }.
 */
async function findPort(preferred) {
  const others = [];
  for (let port = preferred; port < preferred + PORT_SPAN; port++) {
    const running = await hello(port, { home: STATE_DIR });
    if (running && sameHome(running, STATE_DIR) && running.trusted) return { port, running, others };
    // (One that says it has this folder but doesn't know its login token isn't ours: see hello in server/running.js.)
    if (running) others.push({ port, home: runningHome(running), unproven: sameHome(running, STATE_DIR) });
    else if (await portIsFree(port)) return { port, running: null, others };
  }
  throw new Error(`No free port between ${preferred} and ${preferred + PORT_SPAN - 1}. Choose one with --port.`);
}

/**
 * Open the page `url` of the Branch Space on `port` in the browser. It is logged in with a one-time code rather than
 * the token itself, since every user account on the computer can see the address a browser is started with (see
 * requireToken in server/loginToken.js). A copy too old for a login (`plain`) gets the plain address.
 */
async function openPage(port, url, { plain = false } = {}) {
  if (!openBrowser) return;
  if (plain) return open(url);
  try {
    const res = await fetch(`${urlFor(port)}/api/login/once`, { method: 'POST', headers: tokenHeaders(STATE_DIR), signal: AbortSignal.timeout(4000) });
    const { code } = await res.json();
    if (res.ok && code) {
      const u = new URL(url);
      u.searchParams.set('once', code);
      return open(u.href);
    }
  } catch {
    /* opened without it: the page then asks for the token, which is in the address printed above */
  }
  open(url);
}

function open(url) {
  if (!openBrowser) return;
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* no browser to open; the address is printed anyway */
  }
}

/** Wait until the server answers (and, when `target` is given, has a project open), then return its id. */
async function waitUntilUp(port, wantProject, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const h = await hello(port, { home: STATE_DIR });
    if (h?.mode === 'host' && h.trusted && (!wantProject || h.projects?.length)) return { up: true, id: h.projects?.[0]?.id ?? null };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { up: false };
}

async function resolveProject(arg) {
  if (isRemoteUrl(arg)) return arg;
  const info = await inspectFolder(arg);
  if (!info.exists) throw new Error(`There is no folder at ${info.path}`);
  if (!info.isRepo) throw new Error(`${info.path} isn't a git project`);
  return info.path;
}

/** Ask the Branch Space already running on `port` to open `target` too. Resolves with its id. */
async function openThere(port, target) {
  const res = await fetch(`${urlFor(port)}/api/projects/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...tokenHeaders(STATE_DIR) },
    body: JSON.stringify({ target }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Branch Space answered ${res.status}`);
  return data.opened;
}

// Settings handed to one run of the server only, by this command or scripts/self-host.sh. A `branch-space` started
// from inside another Branch Space (say, Claude starting a test copy while building Branch Space) inherits that one's,
// so they are never passed on: the server would open that one's projects, or think it was self-hosted. The project
// goes to the server as an argument, not in REPO.
const ONE_RUN = ['BRANCH_SPACE_STARTED', 'BRANCH_SPACE_ALSO_OPEN', 'BRANCH_SPACE_UPDATE_NOTE', 'BRANCH_SPACE_UPDATE_BRANCH', 'BRANCH_SPACE_BRANCH_FILE', 'BRANCH_SPACE_TRIES_REFS', 'BRANCH_SPACE_PAGE_FAILED', 'REPO'];
// A test copy keeps every project's records and downloaded copies in its own folder, whatever else was set.
const TEST_COPY_DROPS = ['DATA_DIR', 'CLONE_DIR'];

/** The environment for the server: this one, without settings meant for another run (or, in a test copy, another folder). */
function serverEnv(env, { testCopy: isTest = false } = {}) {
  const out = { ...env };
  for (const name of [...ONE_RUN, ...(isTest ? TEST_COPY_DROPS : [])]) delete out[name];
  return out;
}

let child = null;
// The server writes the projects that are open here before it restarts for an update (see server/index.js).
const reopenFile = path.join(os.tmpdir(), `branch-space-reopen-${process.pid}.json`);
function runServer(target, port, { also = [], note = null, pageFailed = false } = {}) {
  return new Promise((resolve) => {
    // BRANCH_SPACE_SWITCHES_VERSIONS: this command knows how to switch to the customised version and back (myversion.js).
    // BRANCH_SPACE_LOG_BY_PARENT: this command writes what the server prints to the app log (see server/appLog.js).
    const env = {
      ...serverEnv(process.env, { testCopy }),
      BRANCH_SPACE_LOG_BY_PARENT: '1',
      PORT: String(port),
      BRANCH_SPACE_SUPERVISED: '1',
      BRANCH_SPACE_REOPEN_FILE: reopenFile,
      BRANCH_SPACE_SWITCHES_VERSIONS: '1',
    };
    if (unwatched) env.BRANCH_SPACE_STARTED = unwatched;
    if (also.length) env.BRANCH_SPACE_ALSO_OPEN = JSON.stringify(also);
    if (note) env.BRANCH_SPACE_UPDATE_NOTE = note;
    if (pageFailed) env.BRANCH_SPACE_PAGE_FAILED = '1';
    child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), ...(target ? [target] : [])], {
      stdio: ['inherit', 'pipe', 'pipe'],
      env,
    });
    // Printed as before (unless nobody reads it), and kept in the app log (also when the server stops while starting).
    const out = lineWriter({ source: 'server', level: 'info', echo: unwatched ? null : (c) => process.stdout.write(c) });
    const err = lineWriter({ source: 'server', level: 'error', echo: unwatched ? null : (c) => process.stderr.write(c) });
    child.stdout.on('data', out);
    child.stderr.on('data', err);
    child.on('exit', (code, signal) => {
      out.end();
      err.end();
      if (code && code !== RESTART_EXIT_CODE && !stopping) {
        appendLog({ source: 'command', level: 'error', text: `Branch Space stopped (exit code ${code}).` });
      }
      child = null;
      const done = () => resolve(signal ? 128 + 2 : code ?? 0);
      if (!signal || stopping) return done();
      // Ended by a signal nobody asked for here. (When everything is stopped at once, as when logging out or pressing
      // Ctrl-C, this command may hear of it a moment after the server ended: that is no surprise, so wait for it.)
      setTimeout(() => {
        if (!stopping) appendLog({ source: 'command', level: 'error', text: killedText(signal) });
        done();
      }, 500);
    });
  });
}

/**
 * Run the server. When it exits asking for an update ("Update app" in the page, once Claude has finished), get the
 * latest version, install it (going back to the previous one if that fails) and start the server again with the
 * projects that were open. When the newest version is installed already ("Restart to use the new version"), only
 * start the server again. When it asks to switch to the person's customised version ("Use my version") or back to the
 * official one, or to try a branch of the customisation ("Try this branch"), do that instead (see server/myversion.js).
 *
 * If a customised version stops by itself right after it was switched to, go back to the official version (or, for a
 * tried branch, to what the app ran before).
 */
async function serve(target, port) {
  let started = Date.now();
  let code = await runServer(target, port);
  let open = [];
  let justSwitched = false;
  let pageFailed = false; // the web page couldn't be built again just now: the server doesn't try again, it says so
  for (;;) {
    if (code !== RESTART_EXIT_CODE) {
      const quickly = Date.now() - started < 60000;
      if (!(justSwitched && code !== 0 && quickly && !stopping && runsCustomised(appDir))) return code;
      const trying = runsTriedBranch(appDir);
      console.error(trying
        ? 'branch-space: the branch you are trying stopped right after it started; going back to the version from before…'
        : 'branch-space: your customised version stopped right after it started; going back to the official version…');
      const back = intoLog((stdio) => (trying ? stopTrying(appDir, { stdio, openProjects: open }) : useOfficialVersion(appDir, { stdio, openProjects: open })));
      if (!back.switched) {
        console.error(`branch-space: ${back.note || 'could not go back to the official version.'} Run: branch-space --official`);
        return code;
      }
      justSwitched = false;
      started = Date.now();
      code = await runServer(null, port, {
        also: open.length ? open : target ? [target] : [],
        note: trying
          ? 'The branch you tried stopped right after it started, so Branch Space went back to the version from before. Ask Claude to fix it on that branch, then try again.'
          : 'Your customised version stopped right after it started, so Branch Space went back to the official version. Ask Claude to fix it in your customised copy, then try again.',
      });
      continue;
    }
    const reopen = readReopenFile(reopenFile);
    open = reopen.projects;
    const { download, action } = reopen;
    let changed, note, broken;
    if (action) {
      ({ changed, note, broken } = intoLog((stdio) => applyRestart(appDir, { action, customisation: reopen.customisation, tryBranch: reopen.tryBranch, openProjects: open, stdio })));
    } else if (!download) {
      // The newest version is on disk already (installed with branch-space --update, or the copy's branch moved on, as
      // when the app runs from its own repository and a branch was merged): restart, after building the web page
      // again if its sources changed (after `npm install --ignore-scripts` when package-lock.json did; see server/pageBuild.js).
      ({ changed, note, broken } = { changed: true, note: null, broken: false });
      const page = await intoLog((stdio) => ensurePage(appDir, { stdio })).catch(() => null);
      pageFailed = !!page && !page.ok;
    } else {
      const r = intoLog((stdio) => updateApp({ stdio, openProjects: open }));
      ({ note, broken } = r);
      changed = r.updated;
    }
    if (broken) {
      console.error(`branch-space: Branch Space could not be installed again. What went wrong is in ${logFile()}; or run ${path.join(appDir, 'scripts', 'install.sh')} to see why.`);
      if (action === 'mine' || action === 'try') console.error('branch-space: to go back to the official version, run: branch-space --official');
      return 1;
    }
    if (note) console.error(`branch-space: ${note}`);
    justSwitched = (action === 'mine' || action === 'try') && changed;
    console.log(
      action === 'try' && changed ? `branch-space: starting the branch ${reopen.tryBranch}…`
      : justSwitched ? 'branch-space: starting your customised version…'
      : action === 'official' && changed ? 'branch-space: starting the official version…'
      : changed ? 'branch-space: starting the new version…'
      : 'branch-space: starting again…',
    );
    started = Date.now();
    // The projects go in BRANCH_SPACE_ALSO_OPEN, so one that can't be opened any more doesn't stop the others.
    code = await runServer(null, port, { also: open.length ? open : target ? [target] : [], note, pageFailed });
    pageFailed = false;
  }
}

let stopping = false; // the person stopped Branch Space (Ctrl-C), logged out or closed the terminal
let serving = false; // the server was started (before that, a signal only ends this command)
// Each of these is passed on to the server, and noted in the app log (see server/howItEnded.js). SIGHUP: the terminal
// this ran in was closed.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (sig === 'SIGHUP') {
      // Nobody reads the terminal any more: what is still printed there would only fail.
      for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
    }
    if (serving && !stopping) appendLog({ source: 'command', ...receivedText(sig) });
    stopping = true;
    if (child) child.kill(sig);
    else process.exit(0);
  });
}

/**
 * `--background`: start this command again apart from the terminal (or scripts/self-host.sh, for npm run self-host),
 * and wait until Branch Space answers. Returns the exit code.
 */
async function startInBackground(target) {
  // (Waiting a little longer for a project that is downloaded first; npm run self-host installs and builds first.)
  const waitMs = selfHost || (target && isRemoteUrl(target)) ? 900000 : 120000;
  const [cmd, args] = selfHost
    ? ['bash', [path.join(appDir, 'scripts', 'self-host.sh')]]
    : [process.execPath, [fileURLToPath(import.meta.url), '--no-open', '--port', String(preferredPort), ...(target ? [target] : [])]];
  console.log(selfHost ? 'Starting Branch Space in the background (it is installed and built first, which can take a minute)…' : 'Starting Branch Space in the background…');
  const env = serverEnv(process.env, { testCopy });
  if (selfHost) env.PORT = String(preferredPort);
  const result = await startApart(cmd, args, { env, home: STATE_DIR, waitMs });
  if (result.ok) {
    console.log(startedText({ name: `Branch Space ${version}`, port: result.port, home: STATE_DIR, testCopy }));
    const said = await hello(result.port, { home: STATE_DIR });
    await openPage(result.port, pageFor(result.port, target ? said?.projects?.[0]?.id : null));
    return 0;
  }
  // Another start was a moment quicker.
  const running = result.code === 0 ? await alreadyRunning({ home: STATE_DIR, port: preferredPort }) : null;
  if (running) {
    console.log(`${running}\nTo stop it, run: ${stopHint({ home: STATE_DIR, testCopy })}`);
    return 0;
  }
  console.error(`Branch Space could not be started in the background.${result.why ? ` What went wrong:\n\n${result.why}\n` : ''}`);
  console.error(`The app log has more: ${logFile()}`);
  return 1;
}

/** Where to look first for a Branch Space with the same folder: the port it is on, also when that isn't a usual one. Stops with a warning when one is starting or updating (it is not on its port for a moment), so no second one starts next to it. */
async function portToStartFrom() {
  const { copies, starting } = await findRunning({ home: STATE_DIR, port: preferredPort });
  if (!copies.length && starting.length) {
    console.error(`${STARTING_NOTE}, so no second copy was started. Try again in a minute.`);
    process.exit(1);
  }
  return copies[0]?.port ?? preferredPort;
}

// ---- main -------------------------------------------------------------------------------------------------------
try {
  const target = project ? await resolveProject(project) : null;
  if (unwatched) {
    // Started without anyone watching: never next to one that runs already.
    const running = await alreadyRunning({ home: STATE_DIR, port: preferredPort });
    if (running) {
      console.log(running);
      process.exit(0);
    }
  }
  preferredPort = await portToStartFrom();
  const { port, running, others } = await findPort(preferredPort);
  const url = urlFor(port);
  if (testCopy) console.log(`This is a test copy of Branch Space: it keeps everything it saves in ${STATE_DIR}.`);
  for (const other of others) {
    console.log(other.unproven
      ? `Something at ${urlFor(other.port)} says it is Branch Space keeping its things in ${other.home}, but it doesn't know that folder's login token, so it isn't yours; ${running ? 'not using it' : `starting a separate one at ${url}`}.`
      : `Another Branch Space runs at ${urlFor(other.port)}, keeping its things in ${other.home}; ${running ? 'not using it' : `starting a separate one at ${url}`}.`);
  }

  if (running && running.mode !== 'host') {
    // An older Branch Space that shows one project at a time.
    console.log(`An older Branch Space is running at ${url}; opening it.`);
    if (target) console.log('To open several projects at once, close it (Ctrl-C where it runs, or branch-space --stop) and start branch-space again.');
    open(url);
    process.exit(0);
  }
  if (running) {
    const howToStop = () => background && console.log(`To stop it, run: ${stopHint({ home: STATE_DIR, testCopy })}`);
    const alsoPublic = () => running.login && publicLogin() && console.log(publicLogin());
    // (A copy too old to need the login token doesn't say `login`.)
    const page = running.login ? loginUrl(`${url}/`) : url;
    if (!target) {
      console.log(`Branch Space is already running at ${page}${openBrowser ? '; opening its start screen' : ''}.`);
      alsoPublic();
      console.log('To open a project there, run: branch-space <folder>  (branch-space . for the folder you are in)');
      howToStop();
      await openPage(port, pageFor(port, null), { plain: !running.login });
      process.exit(0);
    }
    if (!isRemoteUrl(target)) rememberProject(target);
    const opened = await openThere(port, target);
    console.log(`Branch Space is already running at ${page}; opened ${opened.name} there.`);
    alsoPublic();
    howToStop();
    await openPage(port, pageFor(port, opened.id), { plain: !running.login });
    process.exit(0);
  }

  if (background) process.exit(await startInBackground(target));
  if (target && !isRemoteUrl(target)) rememberProject(target);
  // From here on, what this command prints (starting, updating, restarting) is kept in the app log too.
  if (!unwatched) captureConsole({ source: 'command' });
  // Also found by --stop and --background while the server is away for an update. Taken away on every clean stop: one
  // left behind tells the next start that this run ended unexpectedly (see server/running.js).
  process.on('exit', noteRunning({ port }));
  serving = true;
  console.log(`Branch Space ${version}: ${loginUrl(`${url}/`)}`);
  if (publicLogin()) console.log(publicLogin());
  const exit = serve(target, port);
  waitUntilUp(port, !!target).then(async ({ up, id }) => {
    if (!up) return;
    if (!target) console.log('Choose a project in the browser.');
    await openPage(port, pageFor(port, id));
  });
  process.exit(await exit);
} catch (err) {
  console.error(`branch-space: ${err.message}`);
  process.exit(1);
}
