import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { git } from './git.js';
import { isRemoteUrl, displayUrl, scrubCredentials, repoNameFromUrl } from './remote.js';
import { guardTestHome } from './home.js';
import { signedInNow } from './signedOut.js';

/**
 * Helpers for the start screen: which projects were opened recently, browsing folders, checking that git and
 * Claude Code are ready, and downloading (cloning) a project.
 */

const HOME = os.homedir();
// Branch Space's own folder: ~/.branch-space, or the one chosen with `branch-space --home <folder>` (see home.js).
// Everything the app saves goes in it; other modules take it from here.
export const STATE_DIR = guardTestHome(process.env, HOME);
const RECENT_FILE = path.join(STATE_DIR, 'recent.json');
const MIN_GIT = [2, 38];

// ---- recent projects ------------------------------------------------------------------------------------------

export function readRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8'));
    return Array.isArray(list) ? list.filter((e) => typeof e?.path === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberProject(projectPath) {
  const list = readRecent().filter((e) => e.path !== projectPath);
  list.unshift({ path: projectPath, openedAt: Date.now() });
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(RECENT_FILE, JSON.stringify(list.slice(0, 12), null, 2));
}

/** Takes a project off the recently opened list (the folder itself is left alone). */
export function forgetRecentProject(projectPath) {
  const list = readRecent();
  const rest = list.filter((e) => e.path !== projectPath);
  if (rest.length === list.length) return false;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(RECENT_FILE, JSON.stringify(rest, null, 2));
  return true;
}

export async function recentProjects() {
  return Promise.all(
    readRecent().map(async (e) => {
      const info = await inspectFolder(e.path).catch(() => null);
      return {
        path: e.path,
        name: path.basename(e.path),
        openedAt: e.openedAt,
        exists: !!info?.isRepo,
        remote: info?.remotes?.[0]?.url ?? null,
      };
    }),
  );
}

// ---- folders --------------------------------------------------------------------------------------------------

export function expandHome(p) {
  if (!p) return HOME;
  return p === '~' ? HOME : p.startsWith('~/') ? path.join(HOME, p.slice(2)) : p;
}

const isRepoDir = (dir) => fs.existsSync(path.join(dir, '.git'));

/** Subfolders of `dir`, marking the ones that are git repositories. Hidden folders are left out. */
export function browse(dirArg) {
  const dir = path.resolve(expandHome(dirArg));
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error(`There is no folder at ${dir}`);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new Error(`Branch Space isn't allowed to look inside ${dir}`);
  }
  const folders = entries
    .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isSymbolicLink() && isDir(path.join(dir, e.name)))))
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), isRepo: isRepoDir(path.join(dir, e.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .slice(0, 500);
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, isRepo: isRepoDir(dir), home: HOME, folders };
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Is `dir` (inside) a git repository, where is its top folder, and which remotes does it have? */
export async function inspectFolder(dirArg) {
  const dir = path.resolve(expandHome(dirArg));
  if (!isDir(dir)) return { path: dir, exists: false, isRepo: false };
  const top = await git(['rev-parse', '--show-toplevel'], { cwd: dir, allowFail: true });
  if (top.code !== 0) return { path: dir, exists: true, isRepo: false };
  const root = top.stdout.trim();
  const { stdout } = await git(['remote', '-v'], { cwd: root, allowFail: true });
  const remotes = [];
  for (const line of stdout.split('\n')) {
    const m = line.match(/^(\S+)\s+(\S+)\s+\(fetch\)/);
    if (m) remotes.push({ name: m[1], url: displayUrl(m[2]) });
  }
  remotes.sort((a, b) => (a.name === 'origin' ? -1 : b.name === 'origin' ? 1 : 0));
  return { path: root, exists: true, isRepo: true, remotes };
}

// ---- checks ---------------------------------------------------------------------------------------------------

function run(cmd, args, timeout = 15000, { env = undefined, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, env, cwd }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) }));
  });
}

const SET_IDENTITY = 'Set them once in a terminal: git config --global user.name "Your Name" and ' +
  'git config --global user.email "you@example.com".';

/**
 * Does git know who is committing? Claude's work is saved as commits, so without a name and email they fail (and git
 * only says so when one is made). Resolves to null when git has them, or a check for the start screen: a problem
 * (ok: false) when git can't make up an identity either, or a note (warn: true) when it makes one up from this
 * computer's name. Looked at outside any project (in `cwd`, the home folder), so only the person's own settings count.
 */
export async function gitIdentityCheck({ env = process.env, cwd = HOME } = {}) {
  const opts = { env: { ...env, LC_ALL: 'C' }, cwd };
  const [ident, email] = await Promise.all([
    run('git', ['var', 'GIT_COMMITTER_IDENT'], 15000, opts),
    run('git', ['config', '--get', 'user.email'], 15000, opts),
  ]);
  if (ident.err) {
    return { ok: false, label: 'git name', message: `git doesn't know your name and email yet, so Claude's work can't be saved as commits. ${SET_IDENTITY}` };
  }
  if (email.stdout.trim() || env.GIT_COMMITTER_EMAIL || env.EMAIL) return null;
  // git made one up: "Name <user@host> 1700000000 +0200" without the time.
  const madeUp = ident.stdout.trim().replace(/\s+\d+\s+[+-]\d{4}$/, '');
  return { ok: true, warn: true, label: 'git name', message: `git has no email for you, so commits get ${madeUp}, made up from this computer's name. ${SET_IDENTITY}` };
}

/**
 * Is everything Branch Space needs installed and signed in? Messages are written for non-developers.
 * `folders`: the projects to look at when the "Default" Claude account isn't signed in (by default the recent ones
 * still there), to say which of them still use it. A check with `accounts: true` offers the Claude accounts window;
 * `warn: true` marks a mild note (nothing is broken unless a project still uses the signed-out account).
 */
export async function checkPrerequisites({ stateDir = STATE_DIR, folders = null } = {}) {
  const [gitRes, claudeRes, identity] = await Promise.all([
    run('git', ['--version']),
    run(process.env.CLAUDE_BIN || 'claude', ['auth', 'status']),
    gitIdentityCheck().catch(() => null),
  ]);

  let gitCheck;
  const v = gitRes.stdout.match(/(\d+)\.(\d+)/);
  if (gitRes.err || !v) {
    gitCheck = { ok: false, label: 'git', message: 'git is not installed. Install it from https://git-scm.com and start Branch Space again.' };
  } else {
    const [maj, min] = [Number(v[1]), Number(v[2])];
    const ok = maj > MIN_GIT[0] || (maj === MIN_GIT[0] && min >= MIN_GIT[1]);
    gitCheck = {
      ok,
      label: 'git',
      message: ok ? `git ${v[0]}` : `git ${v[0]} is too old: Branch Space needs ${MIN_GIT.join('.')} or newer.`,
    };
  }

  let claudeCheck;
  if (claudeRes.err && claudeRes.err.code === 'ENOENT') {
    claudeCheck = {
      ok: false,
      label: 'Claude Code',
      message: 'Claude Code is not installed. Install it (https://claude.com/claude-code), sign in, then start Branch Space again.',
    };
  } else {
    let status = null;
    try {
      status = JSON.parse(claudeRes.stdout);
    } catch {
      /* older CLI or unexpected output */
    }
    if (signedInNow(status)) {
      const plan = status.subscriptionType ? `${status.subscriptionType[0].toUpperCase()}${status.subscriptionType.slice(1)} plan` : null;
      const via = status.authMethod === 'claude.ai' ? [plan, status.orgName].filter(Boolean).join(', ') : status.authMethod;
      claudeCheck = { ok: true, label: 'Claude Code', message: `Signed in${via ? ` (${via})` : ''}` };
    } else if (status) {
      claudeCheck = await defaultSignedOutCheck({ stateDir, folders });
    } else {
      claudeCheck = { ok: true, label: 'Claude Code', message: 'Installed (could not check the sign-in)' };
    }
  }
  // (Only once git itself is there: its name is the next thing to sort out.)
  return gitCheck.ok && identity ? [gitCheck, claudeCheck, identity] : [gitCheck, claudeCheck];
}

const quoted = (names) => names.map((n) => `"${n}"`).join(', ');

/**
 * The "Default" Claude account isn't signed in. That only matters if no other saved account is signed in (then
 * Claude can't work at all), or for the projects that still use "Default"; otherwise it is a mild note.
 */
async function defaultSignedOutCheck({ stateDir, folders }) {
  const { DEFAULT_ACCOUNT, defaultAccount, listAccounts, projectAccount, signInStatus } = await import('./accounts.js');
  const label = 'Claude Code';
  const defaultName = defaultAccount(stateDir).name;
  const head = `The "${defaultName}" Claude account isn't signed in`;
  const others = listAccounts(stateDir).filter((a) => a.id !== DEFAULT_ACCOUNT.id);
  const statuses = await Promise.all(others.map((a) => signInStatus(a).catch(() => ({ signedIn: null }))));
  const signedIn = others.filter((_a, i) => statuses[i].signedIn === true).map((a) => a.name);

  if (!signedIn.length) {
    const message = others.length
      ? `${head}, and neither is any of your other Claude accounts, so Claude can't work yet. Open Claude accounts to sign one in.`
      : `${head}, so Claude can't work yet. Open Claude accounts to sign it in, or to add another account.`;
    return { ok: false, label, message, accounts: true };
  }

  const list = (folders ?? readRecent().map((e) => e.path).filter(isDir)).map((f) => path.resolve(f));
  const onDefault = [...new Set(list)].filter((f) => projectAccount(f, { stateDir }).id === DEFAULT_ACCOUNT.id);
  const via = `You can use ${signedIn.length === 1 ? 'your other account' : 'your other accounts'} ${quoted(signedIn)}, which ${signedIn.length === 1 ? 'is' : 'are'} signed in.`;
  const projects = onDefault.map((f) => path.basename(f));
  const rest = projects.length
    ? ` ${projects.length === 1 ? 'This project still uses' : 'These projects still use'} "${defaultName}", so Claude can't work in ${projects.length === 1 ? 'it' : 'them'} until you sign it in or choose another account: ${quoted(projects)}.`
    : ` None of your projects use "${defaultName}" right now.`;
  return { ok: true, warn: true, label, message: `${head}. ${via}${rest}`, accounts: true, projects };
}

// ---- cloning --------------------------------------------------------------------------------------------------

/**
 * "owner/project" is short for a GitHub repository. Use SSH when this computer is set up for it (the GitHub CLI's
 * protocol for github.com, or else a working SSH key), since private repositories need it; otherwise HTTPS.
 */
export async function normaliseRemote(input) {
  const value = String(input ?? '').trim();
  // "owner/project", "github.com/owner/project" or the address copied from the browser.
  const m = value.match(/^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (!m || (isRemoteUrl(value) && !/github\.com\//.test(value))) return isRemoteUrl(value) ? value : null;
  return (await githubPrefersSsh()) ? `git@github.com:${m[1]}/${m[2]}.git` : `https://github.com/${m[1]}/${m[2]}.git`;
}

async function githubPrefersSsh() {
  const gh = await run('gh', ['config', 'get', 'git_protocol', '-h', 'github.com'], 5000);
  const configured = gh.err?.code === 'ENOENT' ? '' : gh.stdout.trim();
  if (configured) return configured === 'ssh';
  // No GitHub CLI preference: does an SSH key get us in? (GitHub answers "successfully authenticated", exit code 1.)
  const ssh = await run('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=accept-new', 'git@github.com'], 8000);
  return /successfully authenticated/i.test(ssh.stderr + ssh.stdout);
}

/** Where a clone goes by default: next to the most recently opened project whose folder still exists, else in the home folder. */
export function defaultCloneParent() {
  for (const { path: p } of readRecent()) {
    const parent = path.dirname(p);
    // A project whose folder is gone (or whose parent is) can't be where the folder chooser starts.
    try {
      if (fs.statSync(p).isDirectory()) return parent;
    } catch { /* gone: try the next */ }
  }
  return HOME;
}

export { repoNameFromUrl };

/**
 * Clone `url` into `dest`, reporting progress lines through `onProgress`. Resolves with the clone's path.
 */
export function cloneRepo(url, dest, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
      reject(new Error(`${dest} already exists and isn't empty. Choose another folder name.`));
      return;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // (`--`: the address is never read as an option, whatever it starts with.)
    const child = spawn('git', ['clone', '--progress', '--', url, dest], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes' },
    });
    let tail = '';
    child.stderr.on('data', (chunk) => {
      tail = (tail + chunk).slice(-4000);
      const last = String(chunk).split(/[\r\n]+/).filter(Boolean).pop();
      if (last) onProgress(scrubCredentials(last.trim()));
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve(dest);
      else reject(new Error(explainCloneError(tail)));
    });
  });
}

function explainCloneError(stderr) {
  const text = scrubCredentials(stderr);
  if (/Repository not found|not found|does not exist/i.test(text)) {
    return "Couldn't find that repository. Check the address, and that your account has access to it.";
  }
  if (/Permission denied|Authentication failed|could not read Username|terminal prompts disabled/i.test(text)) {
    return "You don't have access to that repository from this computer. Sign in to GitHub (for example: gh auth login), then try again.";
  }
  if (/Could not resolve host|unable to access/i.test(text)) return "Couldn't reach the server. Check the address and your internet connection.";
  const last = text.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return `Downloading failed: ${last || 'unknown error'}`;
}
