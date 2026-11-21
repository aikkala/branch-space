#!/usr/bin/env node
// The `branch-space` command.
//
//   branch-space                 start screen: open a project folder, or download one from GitHub
//   branch-space <folder|url>    open that project straight away
//
// It runs the start screen itself; once a project is chosen it runs the project server (server/index.js) as a
// child process on the same port. "Switch project" in the app makes that server exit with SWITCH_EXIT_CODE, and
// we go back to the start screen. If Branch Space is already running, it just opens it in the browser.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLauncher } from '../server/launcher.js';
import { inspectFolder, rememberProject } from '../server/projects.js';
import { isRemoteUrl } from '../server/remote.js';

const SWITCH_EXIT_CODE = 76;
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(appDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));

const HELP = `Branch Space ${pkg.version}: git branches as lines flowing in space; Claude writes the code.

Usage:
  branch-space                  Start, and choose a project in the browser
  branch-space <folder>         Open the git project in <folder>
  branch-space <git-url>        Open a project by its remote address (Branch Space keeps its own copy)

Options:
  --port <n>     Port to use (default 3001, or the next free one)
  --no-open      Don't open the browser
  --update       Get the latest version of Branch Space and install it
  -h, --help     Show this help
  -v, --version  Show the version
`;

// ---- arguments --------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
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
  } else if (a === '--no-open') {
    openBrowser = false;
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
  const fail = (msg) => {
    console.error(msg);
    process.exit(1);
  };
  const git = (args) => spawnSync('git', args, { cwd: appDir, encoding: 'utf8' });
  if (!fs.existsSync(path.join(appDir, '.git'))) fail(`This copy of Branch Space (${appDir}) wasn't installed from git, so it can't update itself.`);
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim();
  if (!branch) fail(`${appDir} isn't on a branch, so there is nothing to update to. (Is this a self-host copy? Use the Update app button there.)`);
  // npm may rewrite package-lock.json when installing; that's not a change of the person's own.
  const changed = git(['status', '--porcelain', '--untracked-files=no']).stdout.split('\n').filter(Boolean);
  if (changed.some((l) => !l.endsWith(' package-lock.json'))) fail(`${appDir} has changes of its own; not updating over them.`);
  if (changed.length) git(['checkout', '--', 'package-lock.json']);
  console.log(`Updating Branch Space in ${appDir} (${branch})…`);
  for (const [cmd, args] of [['git', ['pull', '--ff-only']], ['bash', [path.join('scripts', 'install.sh')]]]) {
    const res = spawnSync(cmd, args, { cwd: appDir, stdio: 'inherit' });
    if (res.status !== 0) fail('Updating failed; see the messages above.');
  }
  console.log('If Branch Space is running, close it (Ctrl-C) and start it again to use the new version.');
  process.exit(0);
}

// ---- helpers ----------------------------------------------------------------------------------------------------
const urlFor = (port) => `http://127.0.0.1:${port}`;

async function hello(port) {
  try {
    const res = await fetch(`${urlFor(port)}/api/hello`, { signal: AbortSignal.timeout(800) });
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

/** The first port from `preferred` on that is free, or one where Branch Space is already running. */
async function findPort(preferred) {
  for (let port = preferred; port < preferred + 20; port++) {
    const running = await hello(port);
    if (running) return { port, running };
    if (await portIsFree(port)) return { port, running: null };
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

async function waitUntilUp(port, timeoutMs = 120000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if ((await hello(port))?.mode === 'project') return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function resolveProject(arg) {
  if (isRemoteUrl(arg)) return arg;
  const info = await inspectFolder(arg);
  if (!info.exists) throw new Error(`There is no folder at ${info.path}`);
  if (!info.isRepo) throw new Error(`${info.path} isn't a git project`);
  return info.path;
}

let child = null;
function runProject(target, port) {
  return new Promise((resolve) => {
    child = spawn(process.execPath, [path.join(appDir, 'server', 'index.js'), target], {
      stdio: 'inherit',
      env: { ...process.env, PORT: String(port), BRANCH_SPACE_SUPERVISED: '1', BRANCH_SPACE_SWITCH_EXIT_CODE: String(SWITCH_EXIT_CODE) },
    });
    child.on('exit', (code, signal) => {
      child = null;
      resolve(signal ? 128 + 2 : code ?? 0);
    });
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (child) child.kill(sig);
    else process.exit(0);
  });
}

// ---- main -------------------------------------------------------------------------------------------------------
try {
  const { port, running } = await findPort(preferredPort);
  const url = urlFor(port);
  if (running) {
    console.log(`Branch Space is already running at ${url}${running.name ? ` (${running.name})` : ''}; opening it.`);
    if (project) console.log('To open another project there, use "Switch project" in the app.');
    open(url);
    process.exit(0);
  }

  let target = project ? await resolveProject(project) : null;
  let opened = false;
  console.log(`Branch Space ${pkg.version}: ${url}`);
  for (;;) {
    if (!target) {
      target = await runLauncher({
        port,
        distDir,
        onListening: () => {
          console.log('Choose a project in the browser.');
          if (!opened) open(url);
          opened = true;
        },
      });
    }
    if (!isRemoteUrl(target)) rememberProject(target);
    const exit = runProject(target, port);
    if (!opened) {
      waitUntilUp(port).then((up) => up && open(url));
      opened = true;
    }
    const code = await exit;
    if (code !== SWITCH_EXIT_CODE) process.exit(code);
    console.log('Back to the start screen.');
    target = null;
  }
} catch (err) {
  console.error(`branch-space: ${err.message}`);
  process.exit(1);
}
