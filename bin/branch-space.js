#!/usr/bin/env node
// The `branch-space` command.
//
//   branch-space                 start screen: open a project folder, or download one from GitHub
//   branch-space <folder|url>    open that project straight away
//
// It runs the Branch Space server (server/index.js) as a child process. One server keeps several projects open at
// once, each in its own browser tab. If Branch Space is already running, the project is opened there (next to the
// ones already open) instead of starting a second copy, unless that one keeps its things in another folder (--home):
// then this one starts apart from it, on the next free port.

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
import { checkCopy, readUpdateChoice, updateInstalledCopy } from '../server/selfupdate.js';
import { readReopenFile, RESTART_EXIT_CODE } from '../server/update.js';
import { appendLog, captureConsole, lineWriter, logFile, openLogFd } from '../server/appLog.js';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(appDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));

const HELP = `Branch Space ${pkg.version}: git branches as lines flowing in space; Claude writes the code.

Usage:
  branch-space                  Start, and choose a project in the browser
  branch-space <folder>         Open the git project in <folder> (branch-space . for the folder you are in)
  branch-space <git-url>        Open a project by its remote address (Branch Space keeps its own copy)
  branch-space map …            Keep the Code Space descriptions in .branch-space/ in step with the code
                                (branch-space map help for more)

Several projects can be open at once, each in its own browser tab. If Branch Space is already running, the project
is opened there, next to the others.

Options:
  --port <n>     Port to use (default 3001, or the next free one)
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
                 "Every change" in Settings)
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
let openBrowser = process.env.BRANCH_SPACE_NO_OPEN !== '1';
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h' || a === '--help') {
    process.stdout.write(HELP);
    process.exit(0);
  } else if (a === '-v' || a === '--version') {
    console.log(pkg.version);
    process.exit(0);
  } else if (a === '--port') {
    preferredPort = Number(argv[++i]);
  } else if (a.startsWith('--port=')) {
    preferredPort = Number(a.slice(7));
  } else if (a === '--update') {
    selfUpdate();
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
  } else {
    project = a;
  }
}
if (!Number.isInteger(preferredPort) || preferredPort <= 0) {
  console.error('--port needs a port number');
  process.exit(2);
}

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error(`Branch Space's web page hasn't been built. In ${appDir}, run: npm run build`);
  process.exit(1);
}

// ---- updating Branch Space itself ------------------------------------------------------------------------------
function selfUpdate() {
  refuseInTestCopy();
  const checked = checkCopy(appDir);
  if (checked.error) {
    console.error(checked.error);
    process.exit(1);
  }
  const { updated, note, broken } = updateApp();
  if (broken) console.error('Branch Space could not be installed again. Run scripts/install.sh in ' + appDir + ' to see why.');
  else if (note) console.error(note);
  else if (!updated) console.log('Branch Space is already up to date.');
  else {
    console.log('Updated. If Branch Space is already running, it keeps using the old version until it restarts:');
    console.log('press "Restart to use the new version" at the top of its page (it waits for Claude to finish),');
    console.log('or close it (Ctrl-C where it runs) and start it again with branch-space.');
  }
  process.exit(broken || note ? 1 : 0);
}

/**
 * Get the latest version and install it. Running a customised version: bring in the official changes, keeping the
 * customisation. Trying a branch: nothing (the person goes back first).
 */
function updateApp({ stdio = 'inherit' } = {}) {
  if (runsTriedBranch(appDir)) return { updated: false, note: TRYING_UPDATE_NOTE, broken: false };
  // "Releases only" (the default; see Settings): move to the newest release instead of the newest change.
  const { releasesOnly } = readUpdateChoice();
  return runsMyVersion(appDir) ? updateMyVersion(appDir, { releasesOnly, stdio }) : updateInstalledCopy(appDir, { releasesOnly, stdio });
}

/**
 * Run `step` (downloading and installing a version of the app) with what its commands print (git, npm) going to the
 * app log, where the page shows it once the app runs again (Settings → App → App log). `step` gets the stdio to use.
 */
function intoLog(step) {
  const fd = openLogFd();
  try {
    return step(fd === null ? 'inherit' : ['inherit', fd, fd]);
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** `branch-space --official`: go back to the official version, for when a customised version broke the app. */
function backToOfficial() {
  refuseInTestCopy();
  if (!runsCustomised(appDir)) {
    useOfficialVersion(appDir); // tidies up what is left of an earlier switch, if anything
    console.log('Branch Space is already running the official version.');
    process.exit(0);
  }
  const { switched, note, broken } = useOfficialVersion(appDir);
  if (broken) console.error('Branch Space could not be installed again. Run scripts/install.sh in ' + appDir + ' to see why.');
  else if (note) console.error(note);
  else if (switched) {
    console.log('Branch Space is back on the official version. Your customised copy (and its branches) is kept as it was.');
    console.log('If Branch Space is running, close it (Ctrl-C where it runs) and start it again with: branch-space');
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
const urlFor = (port) => `http://127.0.0.1:${port}`;
const pageFor = (port, id) => (id ? `${urlFor(port)}/p/${encodeURIComponent(id)}/` : `${urlFor(port)}/`);

// Generous: on a slow computer (a Raspberry Pi) the first answer alone can take over a second, and a Branch Space
// that isn't recognised in time is passed over, starting a second one next to it.
async function hello(port) {
  try {
    const res = await fetch(`${urlFor(port)}/api/hello`, { signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    return data?.app === 'branch-space' ? data : null;
  } catch {
    return null;
  }
}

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
  for (let port = preferred; port < preferred + 20; port++) {
    const running = await hello(port);
    if (running && sameHome(running, STATE_DIR)) return { port, running, others };
    if (running) others.push({ port, home: runningHome(running) });
    else if (await portIsFree(port)) return { port, running: null, others };
  }
  throw new Error(`No free port between ${preferred} and ${preferred + 19}. Choose one with --port.`);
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
    const h = await hello(port);
    if (h?.mode === 'host' && (!wantProject || h.projects?.length)) return { up: true, id: h.projects?.[0]?.id ?? null };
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
    headers: { 'Content-Type': 'application/json' },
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
const ONE_RUN = ['BRANCH_SPACE_ALSO_OPEN', 'BRANCH_SPACE_UPDATE_NOTE', 'BRANCH_SPACE_UPDATE_BRANCH', 'BRANCH_SPACE_BRANCH_FILE', 'BRANCH_SPACE_TRIES_REFS', 'REPO'];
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
function runServer(target, port, { also = [], note = null } = {}) {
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
    if (also.length) env.BRANCH_SPACE_ALSO_OPEN = JSON.stringify(also);
    if (note) env.BRANCH_SPACE_UPDATE_NOTE = note;
    child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), ...(target ? [target] : [])], {
      stdio: ['inherit', 'pipe', 'pipe'],
      env,
    });
    // Printed as before, and kept in the app log (also when the server stops while starting).
    const out = lineWriter({ source: 'server', level: 'info', echo: (c) => process.stdout.write(c) });
    const err = lineWriter({ source: 'server', level: 'error', echo: (c) => process.stderr.write(c) });
    child.stdout.on('data', out);
    child.stderr.on('data', err);
    child.on('exit', (code, signal) => {
      out.end();
      err.end();
      if (code && code !== RESTART_EXIT_CODE && !stopping) {
        appendLog({ source: 'command', level: 'error', text: `Branch Space stopped (exit code ${code}).` });
      }
      child = null;
      resolve(signal ? 128 + 2 : code ?? 0);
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
  for (;;) {
    if (code !== RESTART_EXIT_CODE) {
      const quickly = Date.now() - started < 60000;
      if (!(justSwitched && code !== 0 && quickly && !stopping && runsCustomised(appDir))) return code;
      const trying = runsTriedBranch(appDir);
      console.error(trying
        ? 'branch-space: the branch you are trying stopped right after it started; going back to the version from before…'
        : 'branch-space: your customised version stopped right after it started; going back to the official version…');
      const back = intoLog((stdio) => (trying ? stopTrying(appDir, { stdio }) : useOfficialVersion(appDir, { stdio })));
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
      ({ changed, note, broken } = intoLog((stdio) => applyRestart(appDir, { action, customisation: reopen.customisation, tryBranch: reopen.tryBranch, stdio })));
    } else if (!download) {
      // The newest version is installed already (with branch-space --update): just restart.
      ({ changed, note, broken } = { changed: true, note: null, broken: false });
    } else {
      const r = intoLog((stdio) => updateApp({ stdio }));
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
    code = await runServer(null, port, { also: open.length ? open : target ? [target] : [], note });
  }
}

let stopping = false; // the person stopped Branch Space (Ctrl-C)
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopping = true;
    if (child) child.kill(sig);
    else process.exit(0);
  });
}

// ---- main -------------------------------------------------------------------------------------------------------
try {
  const target = project ? await resolveProject(project) : null;
  const { port, running, others } = await findPort(preferredPort);
  const url = urlFor(port);
  if (testCopy) console.log(`This is a test copy of Branch Space: it keeps everything it saves in ${STATE_DIR}.`);
  for (const other of others) {
    console.log(`Another Branch Space runs at ${urlFor(other.port)}, keeping its things in ${other.home}; ${running ? 'not using it' : `starting a separate one at ${url}`}.`);
  }

  if (running && running.mode !== 'host') {
    // An older Branch Space that shows one project at a time.
    console.log(`An older Branch Space is running at ${url}; opening it.`);
    if (target) console.log('To open several projects at once, close it (Ctrl-C where it runs) and start branch-space again.');
    open(url);
    process.exit(0);
  }
  if (running) {
    if (!target) {
      console.log(`Branch Space is already running at ${url}; opening its start screen.`);
      console.log('To open a project there, run: branch-space <folder>  (branch-space . for the folder you are in)');
      open(pageFor(port, null));
      process.exit(0);
    }
    if (!isRemoteUrl(target)) rememberProject(target);
    const opened = await openThere(port, target);
    console.log(`Branch Space is already running at ${url}; opened ${opened.name} there.`);
    open(pageFor(port, opened.id));
    process.exit(0);
  }

  if (target && !isRemoteUrl(target)) rememberProject(target);
  // From here on, what this command prints (starting, updating, restarting) is kept in the app log too.
  captureConsole({ source: 'command' });
  console.log(`Branch Space ${pkg.version}: ${url}`);
  const exit = serve(target, port);
  waitUntilUp(port, !!target).then(({ up, id }) => {
    if (!up) return;
    if (!target) console.log('Choose a project in the browser.');
    open(pageFor(port, id));
  });
  process.exit(await exit);
} catch (err) {
  console.error(`branch-space: ${err.message}`);
  process.exit(1);
}
