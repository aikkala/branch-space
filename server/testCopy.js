import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { sameFolder } from './home.js';
import { withoutInternalEnv } from './internalEnv.js';

// "Try in a test copy": run a branch of the customised copy of Branch Space as a separate Branch Space, straight from
// the branch's own working copy, next to the person's real one. It keeps everything it saves in a folder of its own
// (`--home`, here BRANCH_SPACE_HOME) inside the real Branch Space's folder, under test-copies/<branch>/home, and runs
// on the next free port. The real Branch Space and the installed app are never touched. Unlike "Try this branch"
// (myversion.js), which switches the real app to the branch.
//
// For each branch: test-copies/<branch>/about.json (which branch and project it is for), output.log (what
// installing, building and the test copy itself printed) and home/ (the test copy's own folder).

/** The port the person's own Branch Space normally runs on: a test copy never starts there. */
export const MAIN_PORT = 3001;

/** Where the things of the test copy of `branch` go, inside the real Branch Space's folder `stateDir`. */
export function testCopyFolder(stateDir, branch) {
  return path.join(stateDir, 'test-copies', String(branch).replace(/[^\w.-]+/g, '_'));
}

/** The test copy's own folder (its `--home`) inside `folder`. */
export const homeIn = (folder) => path.join(folder, 'home');

/**
 * Why the Branch Space code in `codeFolder` can't run as a test copy, or null when it can. Code from before `--home`
 * doesn't know about a folder of its own, so it would use (and change) the real Branch Space's saved things.
 */
export function cantRunAsTestCopy(codeFolder) {
  if (!fs.existsSync(path.join(codeFolder, 'server', 'index.js'))) return `There is no Branch Space code in ${codeFolder}.`;
  let home = '';
  try {
    home = fs.readFileSync(path.join(codeFolder, 'server', 'home.js'), 'utf8');
  } catch {
    /* too old */
  }
  if (!home.includes('BRANCH_SPACE_HOME')) {
    return 'This branch was made from an older Branch Space that can\'t keep its things in a folder of its own, so it ' +
      'would share (and change) your real Branch Space\'s saved things. Bring the latest official version into your ' +
      'customised copy first, or use "Switch to this branch".';
  }
  return null;
}

/** The newest change time of the files under `dir` (0 when it isn't there). */
function newest(dir) {
  let latest = 0;
  const walk = (at) => {
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(at, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          latest = Math.max(latest, fs.statSync(p).mtimeMs);
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  try {
    if (fs.statSync(dir).isDirectory()) walk(dir);
    else latest = fs.statSync(dir).mtimeMs;
  } catch {
    /* not there */
  }
  return latest;
}

/** Whether `npm install` must run in `codeFolder`: nothing installed yet, or package.json / its lock file changed since. */
export function needsInstall(codeFolder) {
  const installed = path.join(codeFolder, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(installed)) return true;
  const at = fs.statSync(installed).mtimeMs;
  return ['package.json', 'package-lock.json'].some((f) => newest(path.join(codeFolder, f)) > at);
}

/** Whether the web page in `codeFolder` must be built: never built, or its files changed since. */
export function needsBuild(codeFolder) {
  const page = path.join(codeFolder, 'dist', 'index.html');
  if (!fs.existsSync(page)) return true;
  const at = fs.statSync(page).mtimeMs;
  return ['web', 'vite.config.js', 'package.json'].some((f) => newest(path.join(codeFolder, f)) > at);
}

const portIsFree = (port) =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });

/** The first free port from `from` on, never one in `avoid` (the person's own Branch Space's port). */
export async function nextFreePort(from, { avoid = [MAIN_PORT], tries = 100 } = {}) {
  for (let port = Math.max(1024, from); port < from + tries && port < 65536; port++) {
    if (avoid.includes(port)) continue;
    if (await portIsFree(port)) return port;
  }
  throw new Error(`No free port between ${from} and ${from + tries - 1} for the test copy.`);
}

/**
 * The folder where `branch` of the project `repo` (a Repo, see repo.js) is checked out. When it isn't checked out
 * anywhere, a working copy is made at `fallback` (where Claude's work on that branch goes).
 */
export async function branchFolder(repo, branch, fallback) {
  await repo.run(['worktree', 'prune'], { allowFail: true }); // forget folders that were deleted by hand
  const open = (await repo.worktrees()).find((w) => w.branch === branch);
  if (open && fs.existsSync(open.path)) return open.path;
  await repo.run(['worktree', 'add', '--force', fallback, branch]);
  return fallback;
}

/** What a Branch Space on `port` says about itself (/api/hello), or null. */
async function hello(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/hello`, { signal: AbortSignal.timeout(3000) });
    const data = await res.json();
    return data?.app === 'branch-space' ? data : null;
  } catch {
    return null;
  }
}

/** The environment for a test copy keeping its things in `home` on `port`: none of the real one's own settings. */
export function testCopyEnv(home, port, env = process.env) {
  const out = withoutInternalEnv(env);
  // Settings for one run of the real server (which project, where its records go) must not reach the test copy.
  for (const k of ['REPO', 'DATA_DIR', 'CLONE_DIR']) delete out[k];
  return { ...out, BRANCH_SPACE_HOME: home, PORT: String(port) };
}

/** The last `n` lines of the file `file` ('' when there is none). */
function tail(file, n = 15) {
  try {
    return fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-n).join('\n');
  } catch {
    return '';
  }
}

/** Run `command args` in `cwd`, its output added to the open file `fd`. Rejects when it fails. */
function run(command, args, { cwd, fd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', fd, fd] });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')} failed (exit code ${code})`))));
  });
}

/**
 * The test copies the real Branch Space started, and the folders of earlier ones still on the disk. Emits 'change'
 * whenever one starts, is ready, fails or stops.
 *
 * - stateDir: the real Branch Space's folder (STATE_DIR).
 * - fromPort: test copies get the first free port from here on (never `avoid`).
 * - readyMs: how long a test copy may take to answer after it started.
 * - env: the environment they start from (without the real one's own settings, see testCopyEnv).
 */
export class TestCopies extends EventEmitter {
  constructor({ stateDir, fromPort = MAIN_PORT + 1, avoid = [MAIN_PORT], readyMs = 90_000, env = process.env, npm = process.platform === 'win32' ? 'npm.cmd' : 'npm' }) {
    super();
    this.env = env; // the environment test copies (and installing, building) start from
    this.stateDir = stateDir;
    this.fromPort = fromPort;
    this.avoid = avoid;
    this.readyMs = readyMs;
    this.npm = npm;
    /** branch -> { branch, projectName, projectPath, codeFolder, folder, home, status, step, port, error, startedAt, child } */
    this.copies = new Map();
  }

  changed() {
    this.emit('change');
  }

  /** The test copy of `branch` as the page sees it (no process handle). */
  static view({ child: _child, stopping: _stopping, ...rest }) {
    return rest;
  }

  /**
   * Running, starting or failed test copies, and the folders of stopped ones (status 'stopped'), each as { branch,
   * projectName, status: 'preparing' | 'running' | 'failed' | 'stopped', step, port, folder, error, startedAt }.
   */
  list() {
    const out = [...this.copies.values()].map((c) => TestCopies.view(c));
    const root = path.join(this.stateDir, 'test-copies');
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      /* none yet */
    }
    for (const name of names.sort()) {
      const folder = path.join(root, name);
      let about;
      try {
        about = JSON.parse(fs.readFileSync(path.join(folder, 'about.json'), 'utf8'));
      } catch {
        continue;
      }
      if (!about?.branch || this.copies.has(about.branch)) continue;
      out.push({ branch: about.branch, projectName: about.projectName ?? null, status: 'stopped', step: null, port: null, folder, home: homeIn(folder), error: null, startedAt: about.startedAt ?? null });
    }
    return out;
  }

  /** Whether a test copy of `branch` is starting or running. */
  isRunning(branch) {
    const c = this.copies.get(branch);
    return !!c && (c.status === 'preparing' || c.status === 'running');
  }

  /**
   * Start the Branch Space code in `codeFolder` (the working copy of `branch`) as a test copy: install what it needs
   * and build its web page when needed (`prepare`), then run it with its own folder on the next free port. Resolves
   * with the test copy once it answers, or rejects (and stops it) when it can't start.
   */
  async start({ branch, codeFolder, projectName = null, projectPath = null, prepare = true }) {
    if (this.isRunning(branch)) throw new Error(`A test copy of ${branch} is already running.`);
    const reason = cantRunAsTestCopy(codeFolder);
    if (reason) throw new Error(reason);
    const folder = testCopyFolder(this.stateDir, branch);
    const home = homeIn(folder);
    fs.mkdirSync(home, { recursive: true });
    const startedAt = new Date().toISOString();
    fs.writeFileSync(path.join(folder, 'about.json'), JSON.stringify({ branch, projectName, projectPath, codeFolder, startedAt }, null, 2));
    const logPath = path.join(folder, 'output.log');
    const copy = { branch, projectName, codeFolder, folder, home, status: 'preparing', step: 'Getting ready', port: null, error: null, startedAt, child: null, stopping: false };
    this.copies.set(branch, copy);
    this.changed();

    const fd = fs.openSync(logPath, 'a');
    try {
      const env = withoutInternalEnv(this.env);
      if (prepare && needsInstall(codeFolder)) {
        this.step(copy, 'Installing what it needs');
        fs.writeSync(fd, `\n$ npm install (in ${codeFolder})\n`);
        await run(this.npm, ['install', '--no-audit', '--no-fund'], { cwd: codeFolder, fd, env });
      }
      if (prepare && needsBuild(codeFolder)) {
        this.step(copy, 'Building its web page');
        fs.writeSync(fd, `\n$ npm run build (in ${codeFolder})\n`);
        await run(this.npm, ['run', 'build'], { cwd: codeFolder, fd, env });
      }
      if (copy.stopping) throw new Error('Stopped before it started.');
      this.step(copy, 'Starting');
      copy.port = await nextFreePort(this.fromPort, { avoid: this.avoid });
      fs.writeSync(fd, `\n$ node server/index.js (in ${codeFolder}, port ${copy.port}, its own folder ${home})\n`);
      const child = spawn(process.execPath, [path.join(codeFolder, 'server', 'index.js')], {
        cwd: codeFolder,
        env: testCopyEnv(home, copy.port, this.env),
        stdio: ['ignore', fd, fd],
      });
      copy.child = child;
      let exited = null;
      child.once('error', (err) => { exited = err.message; });
      child.once('exit', (code, signal) => {
        exited = exited ?? `it stopped (${signal ?? `exit code ${code}`})`;
        copy.child = null;
        if (copy.stopping || copy.status !== 'running') return;
        // It stopped by itself: its folder stays, shown as a stopped test copy.
        this.copies.delete(branch);
        this.changed();
      });
      const end = Date.now() + this.readyMs;
      for (;;) {
        if (exited) throw new Error(`The test copy didn't start: ${exited}.`);
        if (copy.stopping) throw new Error('Stopped before it started.');
        const h = await hello(copy.port);
        if (h && typeof h.home === 'string' && sameFolder(h.home, home)) break;
        if (h) throw new Error(`Another program answered on port ${copy.port}.`);
        if (Date.now() > end) throw new Error(`The test copy didn't answer within ${Math.round(this.readyMs / 1000)} seconds.`);
        await new Promise((r) => setTimeout(r, 300));
      }
      copy.status = 'running';
      copy.step = null;
      this.changed();
      return TestCopies.view(copy);
    } catch (err) {
      const stoppedByPerson = copy.stopping;
      await this.kill(copy);
      if (stoppedByPerson) throw err;
      const last = tail(logPath);
      copy.status = 'failed';
      copy.step = null;
      copy.error = err.message + (last ? `\n\nLast lines it printed:\n${last}` : '');
      this.changed();
      throw new Error(copy.error);
    } finally {
      fs.closeSync(fd);
    }
  }

  step(copy, text) {
    copy.step = text;
    this.changed();
  }

  /** End the test copy's process (asked politely first), resolving once it has ended. */
  async kill(copy, waitMs = 5000) {
    const child = copy.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), waitMs);
    await gone;
    clearTimeout(timer);
  }

  /**
   * Stop the test copy of `branch` (ending its process), and with `removeData` also delete its folder. Resolves
   * with { stopped, removed }.
   */
  async stop(branch, { removeData = false } = {}) {
    const copy = this.copies.get(branch);
    let stopped = false;
    if (copy) {
      copy.stopping = true;
      stopped = !!copy.child;
      await this.kill(copy);
      this.copies.delete(branch);
    }
    const removed = removeData ? this.removeData(branch) : false;
    this.changed();
    return { stopped, removed };
  }

  /** Delete the folder of the stopped test copy of `branch`. Only ever one inside test-copies/. */
  removeData(branch) {
    if (this.isRunning(branch)) throw new Error(`Stop the test copy of ${branch} first.`);
    const folder = testCopyFolder(this.stateDir, branch);
    const root = path.join(this.stateDir, 'test-copies');
    if (path.dirname(folder) !== root || !fs.existsSync(folder)) return false;
    fs.rmSync(folder, { recursive: true, force: true });
    return true;
  }

  /** End every test copy at once (when the real Branch Space stops). */
  stopAll() {
    for (const copy of this.copies.values()) {
      try {
        copy.child?.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
}
