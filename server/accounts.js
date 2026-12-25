// Which Claude account each project uses (a personal plan, a team plan…). Claude Code keeps each login in its own
// settings folder, chosen with the CLAUDE_CONFIG_DIR environment variable; "Default" is the normal login (no
// CLAUDE_CONFIG_DIR set by Branch Space, i.e. ~/.claude), which the person may give a name of their own. The saved accounts and each project's choice are kept in accounts.json in
// the app's state folder. spawnClaude (claude.js) looks the project's account up for every Claude run it starts, so a
// change only affects runs started after it.

import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { STATE_DIR } from './projects.js';
import { isTestCopy } from './home.js';
import { signedInNow, signInEnds } from './signedOut.js';

const FILE = 'accounts.json';
export const DEFAULT_ACCOUNT = Object.freeze({ id: 'default', name: 'Default', dir: null });
const MAX_NAME = 40;

/** An account name as saved: spaces tidied and trimmed, at most MAX_NAME characters. */
const cleanName = (name) => String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);

/**
 * The saved file, cleaned: { defaultName?, accounts: [{ id, name, dir, pending? }], projects: { <project folder>: <account id> } }.
 * `pending`: added but not signed in yet; it can't be chosen for a project until its sign-in has worked.
 * `defaultName`: the name the person gave the default account (shown instead of "Default").
 */
function readFile(stateDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8'));
    const accounts = (Array.isArray(raw?.accounts) ? raw.accounts : []).filter(
      (a) => a && typeof a.id === 'string' && a.id !== DEFAULT_ACCOUNT.id && typeof a.name === 'string' && typeof a.dir === 'string',
    );
    const projects = raw?.projects && typeof raw.projects === 'object' ? { ...raw.projects } : {};
    const defaultName = typeof raw?.defaultName === 'string' ? cleanName(raw.defaultName) : '';
    return {
      ...(defaultName ? { defaultName } : {}),
      accounts: accounts.map(({ id, name, dir, pending }) => ({ id, name, dir, ...(pending === true ? { pending: true } : {}) })),
      projects,
    };
  } catch {
    return { accounts: [], projects: {} };
  }
}

function writeFile(stateDir, data) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(data, null, 2));
}

/** The default account (the normal login, ~/.claude) under the name the person gave it, "Default" if none. */
function defaultOf(data) {
  return data.defaultName ? Object.freeze({ ...DEFAULT_ACCOUNT, name: data.defaultName }) : DEFAULT_ACCOUNT;
}

/** The default account as it is shown: its own name if the person renamed it, else "Default". */
export function defaultAccount(stateDir = STATE_DIR) {
  return defaultOf(readFile(stateDir));
}

/**
 * Every account to choose from, the default account first. Accounts added but not signed in yet are left out unless
 * `withPending` (the accounts window shows them, to finish signing them in or remove them).
 */
export function listAccounts(stateDir = STATE_DIR, { withPending = false } = {}) {
  const data = readFile(stateDir);
  return [defaultOf(data), ...data.accounts.filter((a) => withPending || !a.pending)];
}

/** A short id for an account name: "Team plan" → "team-plan". */
export function accountSlug(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

/** Where an account's Claude Code settings go: ~/.claude-<id>. */
export function accountFolder(id, home = os.homedir()) {
  return path.join(home, `.claude-${id}`);
}

/**
 * The folder new accounts' settings folders go in: the person's home folder, or, in a test copy of Branch Space
 * (`branch-space --home <folder>`), that folder, so a test copy never shares a sign-in with the real accounts.
 */
export function accountsHome(stateDir = STATE_DIR, homedir = os.homedir()) {
  return isTestCopy(stateDir, homedir) ? path.resolve(stateDir) : homedir;
}

/**
 * Save a new account called `name`; Branch Space picks its settings folder. It starts out pending: it can't be
 * chosen for a project until its sign-in has worked (confirmAccount), and is removed if the sign-in is given up.
 */
export function addAccount(name, { stateDir = STATE_DIR, home = accountsHome(stateDir) } = {}) {
  const clean = cleanName(name);
  if (!clean) throw new Error('Give the account a name, for example "Personal" or "Team".');
  const data = readFile(stateDir);
  const all = [defaultOf(data), ...data.accounts];
  checkNameFree(all, clean);
  let base = accountSlug(clean) || 'account';
  if (base === DEFAULT_ACCOUNT.id) base = 'default-2';
  let id = base;
  for (let n = 2; all.some((a) => a.id === id); n++) id = `${base}-${n}`;
  const account = { id, name: clean, dir: accountFolder(id, home), pending: true };
  data.accounts.push(account);
  writeFile(stateDir, data);
  return account;
}

function checkNameFree(accounts, name, exceptId = null) {
  if (accounts.some((a) => a.id !== exceptId && a.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`There is already an account called "${name}".`);
  }
}

/**
 * Give the account `id` a new name (its settings folder and id stay the same). For the default account an empty
 * name goes back to "Default". Names stay unique, case-insensitively. Returns the account.
 */
export function renameAccount(id, name, { stateDir = STATE_DIR } = {}) {
  const clean = cleanName(name);
  const data = readFile(stateDir);
  const all = [defaultOf(data), ...data.accounts];
  if (id === DEFAULT_ACCOUNT.id) {
    const shown = clean || DEFAULT_ACCOUNT.name;
    checkNameFree(all, shown, id);
    if (!clean || clean === DEFAULT_ACCOUNT.name) delete data.defaultName;
    else data.defaultName = clean;
    writeFile(stateDir, data);
    return defaultOf(data);
  }
  const account = data.accounts.find((a) => a.id === id);
  if (!account) throw new Error('There is no such account.');
  if (!clean) throw new Error('Give the account a name, for example "Personal" or "Team".');
  checkNameFree(all, clean, id);
  account.name = clean;
  writeFile(stateDir, data);
  return account;
}

/**
 * Forget the account `id` (its settings folder stays where it is, still signed in). Projects that used it go back
 * to "Default". Returns the folders of those projects.
 */
export function removeAccount(id, { stateDir = STATE_DIR } = {}) {
  const data = readFile(stateDir);
  if (id === DEFAULT_ACCOUNT.id) throw new Error(`"${defaultOf(data).name}" is your normal Claude login: it is always there and can't be removed.`);
  if (!data.accounts.some((a) => a.id === id)) throw new Error('There is no such account.');
  data.accounts = data.accounts.filter((a) => a.id !== id);
  const moved = [];
  for (const [folder, chosen] of Object.entries(data.projects)) {
    if (chosen === id) {
      delete data.projects[folder];
      moved.push(folder);
    }
  }
  writeFile(stateDir, data);
  return moved;
}

/** The account `id` is signed in: it can be chosen for projects from now on. Returns the account. */
export function confirmAccount(id, { stateDir = STATE_DIR } = {}) {
  const data = readFile(stateDir);
  const account = data.accounts.find((a) => a.id === id);
  if (!account) throw new Error('There is no such account.');
  if (account.pending) {
    delete account.pending;
    writeFile(stateDir, data);
  }
  return account;
}

/** The account the project in `folder` uses ("Default" when none was chosen, or the chosen one is gone). */
export function projectAccount(folder, { stateDir = STATE_DIR } = {}) {
  const data = readFile(stateDir);
  if (!folder) return defaultOf(data);
  const id = data.projects[path.resolve(folder)];
  return data.accounts.find((a) => a.id === id && !a.pending) ?? defaultOf(data);
}

/** Use the account `id` for the project in `folder` from now on (Claude runs already going keep theirs). */
export function setProjectAccount(folder, id, { stateDir = STATE_DIR } = {}) {
  if (!folder) throw new Error('Which project?');
  const data = readFile(stateDir);
  const key = path.resolve(folder);
  if (!id || id === DEFAULT_ACCOUNT.id) delete data.projects[key];
  else {
    const account = data.accounts.find((a) => a.id === id);
    if (!account) throw new Error('There is no such account.');
    if (account.pending) throw new Error(`"${account.name}" isn't signed in yet. Sign it in first (Claude accounts…).`);
    data.projects[key] = id;
  }
  writeFile(stateDir, data);
  return projectAccount(key, { stateDir });
}

/** The environment a Claude run for `account` needs: CLAUDE_CONFIG_DIR for a saved account, nothing for "Default". */
export function accountEnv(account) {
  return account?.dir ? { CLAUDE_CONFIG_DIR: account.dir } : {};
}

/** The command that signs an account in from a terminal (the page's "Sign in" runs the same, see claudeLogin.js). */
export function signInCommand(account, home = os.homedir()) {
  if (!account?.dir) return 'claude auth login';
  const shown = account.dir.startsWith(home + path.sep) ? `~/${path.relative(home, account.dir)}` : account.dir;
  return `CLAUDE_CONFIG_DIR=${/\s/.test(shown) ? `"${shown}"` : shown} claude auth login`;
}

/**
 * Is `account` signed in? Asks `claude auth status` with its settings folder: { signedIn: true | false | null, plan,
 * expiresAt }. `expiresAt` (ms, or null): when the sign-in ends; one past its end counts as signed out.
 * null: it couldn't be told (Claude Code missing, or too old to say).
 */
export function signInStatus(account, { bin = process.env.CLAUDE_BIN || 'claude', timeout = 15000 } = {}) {
  if (account?.dir && !fs.existsSync(account.dir)) return Promise.resolve({ signedIn: false, plan: null, expiresAt: null });
  return new Promise((resolve) => {
    execFile(bin, ['auth', 'status'], { timeout, env: { ...process.env, ...accountEnv(account) } }, (_err, stdout) => {
      let status = null;
      try {
        status = JSON.parse(String(stdout));
      } catch {
        /* older CLI or unexpected output */
      }
      if (!status || typeof status !== 'object') return resolve({ signedIn: null, plan: null, expiresAt: null });
      const plan = status.subscriptionType ? `${status.subscriptionType[0].toUpperCase()}${status.subscriptionType.slice(1)} plan` : null;
      const signedIn = signedInNow(status);
      resolve({ signedIn, plan: signedIn ? [plan, status.orgName].filter(Boolean).join(', ') || null : null, expiresAt: signInEnds(status) });
    });
  });
}

/**
 * The app-wide routes under /api/accounts:
 * - GET: { accounts: [{ id, name, dir, command, pending? }] }, those still to be signed in included (add ?status=1
 *   to also ask each one whether it is signed in; a pending one found signed in is confirmed).
 * - POST /add { name }: a new (pending) account; POST /rename { id, name }; POST /remove { id }.
 * - GET /status?id: whether one account is signed in (confirming it when it is).
 * - POST /project { path, account }: the account a project uses.
 * `onProjectChange(folder, { from, to })` is called when a project's account changed (the server shows it that
 * account's limits); what it returns for an open project (Claude work going on, work the usage limit stopped) goes
 * back to the page as `switched`, with the account it was using before (`from`),
 * `onRename(id)` when an account got a new name, `onRemove(id)` before one is removed, `onStatus(account, result)` when
 * one was asked whether it is signed in.
 */
export function accountsRouter({ stateDir = STATE_DIR, onProjectChange = () => {}, onRename = () => {}, onRemove = () => {}, onStatus = () => {}, status = signInStatus } = {}) {
  const router = express.Router();
  router.use(express.json());
  const wrap = (fn) => (req, res) =>
    Promise.resolve()
      .then(() => fn(req, res))
      .catch((err) => res.status(400).json({ error: err.message }));
  const described = (a) => ({ ...a, command: signInCommand(a) });
  // Ask whether `account` is signed in; one waiting for its sign-in is ready once it is.
  const check = async (account) => {
    const result = await status(account);
    if (account.pending && result.signedIn === true) {
      confirmAccount(account.id, { stateDir });
      delete account.pending;
    }
    onStatus(account, result);
    return result;
  };
  const all = async (withStatus) => {
    const accounts = listAccounts(stateDir, { withPending: true }).map(described);
    if (withStatus) await Promise.all(accounts.map(async (a) => Object.assign(a, await check(a))));
    return { accounts };
  };
  router.get('/', wrap(async (req, res) => res.json(await all(req.query.status === '1'))));
  router.post('/add', wrap(async (req, res) => {
    const account = addAccount(req.body?.name, { stateDir });
    res.json({ account: described(account), ...(await all(false)) });
  }));
  router.post('/rename', wrap(async (req, res) => {
    const account = renameAccount(String(req.body?.id ?? ''), req.body?.name, { stateDir });
    onRename(account.id);
    res.json({ account: described(account), ...(await all(false)) });
  }));
  router.post('/remove', wrap(async (req, res) => {
    onRemove(String(req.body?.id ?? ''));
    for (const folder of removeAccount(String(req.body?.id ?? ''), { stateDir })) onProjectChange(folder);
    res.json(await all(false));
  }));
  router.post('/project', wrap(async (req, res) => {
    const folder = String(req.body?.path ?? '');
    const before = projectAccount(folder, { stateDir });
    const account = setProjectAccount(folder, String(req.body?.account ?? ''), { stateDir });
    // (What the open project says about Claude work going on and work the usage limit stopped, for the page.)
    const after = before.id !== account.id ? onProjectChange(path.resolve(folder), { from: before.id, to: account.id }) : null;
    res.json({ account: described(account), ...(after && typeof after === 'object' ? { switched: { from: { id: before.id, name: before.name }, ...after } } : {}) });
  }));
  router.get('/status', wrap(async (req, res) => {
    const account = listAccounts(stateDir, { withPending: true }).find((a) => a.id === String(req.query.id ?? ''));
    if (!account) throw new Error('There is no such account.');
    const result = await check(account);
    res.json({ ...result, pending: !!account.pending });
  }));
  return router;
}
