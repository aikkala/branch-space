import { spawn as spawnProcess } from 'node:child_process';
import express from 'express';
import { accountEnv, listAccounts, signInStatus } from './accounts.js';
import { withoutInternalEnv } from './internalEnv.js';
import { signInOf } from './limits.js';

/**
 * Signing in to a Claude account from the page, so nobody needs a terminal for `claude auth login`, or has to know
 * which settings folder an account uses. Branch Space runs it with the account's folder: Claude Code opens the
 * browser on this computer and finishes by itself once the person has signed in there. It also prints an address
 * that works on any device and ends with a code to paste, which the page passes on. One sign-in at a time.
 */

const GIVE_UP_MS = 10 * 60_000;
const MAX_CODE = 4000;

const stripColours = (text) => String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

/** The address to sign in at, from what `claude auth login` printed so far, or null. */
export function readLoginUrl(text) {
  return stripColours(text).match(/https:\/\/[^\s]+(?=\s)/)?.[0] ?? null;
}

/** Why the sign-in didn't work, in plain words, from what Claude Code printed. */
export function claudeLoginFailure({ code = 1, output = '', timedOut = false } = {}) {
  if (code === 'ENOENT') return 'Claude Code isn’t installed, or isn’t on the PATH Branch Space was started with. Install it from https://claude.com/claude-code, then try again.';
  if (timedOut) return 'Nobody finished the sign-in in time. Start it again when you’re ready.';
  const text = stripColours(output).replace(/https:\/\/\S+/g, '').trim();
  const said = text.match(/couldn['’]t log in:\s*([^\n]+)/i)?.[1]
    ?? text.split('\n').map((l) => l.replace(/^.*Paste code here[^>]*>\s*/i, '').trim()).filter((l) => l && !/^(opening browser|if the browser)/i.test(l)).pop();
  // (Node's own words for no network or DNS, as "getaddrinfo EAI_AGAIN platform.claude.com", say little by themselves.)
  if (/\b(EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ETIMEDOUT)\b/.test(said ?? '')) {
    return `Branch Space’s computer couldn’t reach Claude to finish the sign-in. Check its internet connection, then try again. (${said})`;
  }
  return `The sign-in didn’t finish${said ? `: ${said}` : '.'}`;
}

/**
 * The sign-in in progress (or the last one). `status()` is { state, account, url, error, plan, changed }, `state` one
 * of 'idle' | 'starting' | 'waiting' (the person is signing in) | 'checking' (Claude Code is done or has the code) |
 * 'done' | 'failed'. `changed`: the account's folder is now signed in as someone else, or for another organisation.
 * `onDone(account)` once it worked. `spawn`, `check` and `who` are replaceable in tests.
 */
export class ClaudeLogin {
  constructor({ bin = () => process.env.CLAUDE_BIN || 'claude', spawn = spawnProcess, check = signInStatus, who = (a) => signInOf({ ...process.env, ...accountEnv(a) }), onDone = () => {}, giveUpMs = GIVE_UP_MS } = {}) {
    Object.assign(this, { bin, spawn, check, who, onDone, giveUpMs });
    this.child = null;
    this.current = null;
    this.reset();
  }

  reset() {
    this.state = { state: 'idle', account: null, url: null, error: null, plan: null, changed: false };
  }

  status() {
    return { ...this.state };
  }

  /** Start signing `account` in, or keep the sign-in already waiting for it; one for another account is stopped. */
  async start(account, { waitMs = 15_000 } = {}) {
    if (this.child && this.state.account !== account.id) this.cancel();
    if (!this.child) this.begin(account);
    let timer;
    await Promise.race([this.seen, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
    return this.status();
  }

  begin(account) {
    const mine = {}; // this sign-in, so the end of one cancelled earlier changes nothing
    this.current = mine;
    const set = (change) => { if (this.current === mine) this.state = { ...this.state, ...change }; };
    this.reset();
    set({ state: 'starting', account: account.id });
    let shown;
    this.seen = new Promise((resolve) => { shown = resolve; });
    const before = this.who(account);
    let output = '';
    let timedOut = false;
    const env = { ...withoutInternalEnv(), ...accountEnv(account), NO_COLOR: '1' };
    // (The account's own sign-in is what is wanted, not an API key from the environment; as in spawnClaude.)
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    let child;
    try {
      child = this.spawn(this.bin(), ['auth', 'login'], { stdio: ['pipe', 'pipe', 'pipe'], env });
    } catch (err) {
      set({ state: 'failed', error: claudeLoginFailure({ code: err.code, output: err.message }) });
      shown();
      return;
    }
    this.child = child;
    child.stdin?.on('error', () => {}); // it may have ended before the code reached it
    const giveUp = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, this.giveUpMs);
    giveUp.unref?.();
    const hear = (chunk) => {
      output = (output + chunk).slice(-20_000);
      if (this.current !== mine || this.state.state !== 'starting') return;
      const url = readLoginUrl(output);
      if (url) {
        set({ state: 'waiting', url });
        shown();
      }
    };
    child.stdout?.on('data', hear);
    child.stderr?.on('data', hear);
    let ended = false;
    const end = async (code, err) => {
      if (ended) return;
      ended = true;
      clearTimeout(giveUp);
      if (this.child === child) this.child = null;
      if (this.current === mine) {
        if (code === 0) {
          set({ state: 'checking', url: null });
          // (Claude Code's word for it: an exit code alone doesn't say this account's folder is signed in now.)
          const res = await Promise.resolve(this.check(account)).catch(() => ({ signedIn: null }));
          if (res.signedIn === false) set({ state: 'failed', error: 'Claude Code finished, but says the account still isn’t signed in. Try again.' });
          else if (this.current === mine) {
            const after = this.who(account);
            await Promise.resolve(this.onDone(account)).catch(() => {});
            set({ state: 'done', plan: res.plan ?? null, changed: !!before && !!after && before !== after });
          }
        } else {
          set({ state: 'failed', url: null, error: claudeLoginFailure({ code: err?.code === 'ENOENT' ? 'ENOENT' : code, output: output || err?.message, timedOut }) });
        }
      }
      shown();
    };
    child.on('error', (err) => end(1, err));
    child.on('close', (code) => end(code));
  }

  /** The code the person got after signing in on another device (or when the browser couldn't finish it by itself). */
  enter(code) {
    const text = String(code ?? '').trim();
    if (!text) throw new Error('Paste the code first.');
    if (text.length > MAX_CODE || /\s/.test(text)) throw new Error('That doesn’t look like the code. Copy it again from the browser.');
    if (!this.child || this.state.state !== 'waiting') throw new Error('No sign-in is waiting for a code. Start it again.');
    this.state = { ...this.state, state: 'checking' };
    this.child.stdin.write(`${text}\n`);
    return this.status();
  }

  /** Stop a sign-in in progress. `accountId`: only when it is that account's. */
  cancel(accountId = null) {
    if (accountId && this.state.account !== accountId) return this.status();
    if (this.child) {
      this.current = null;
      this.child.kill('SIGTERM');
      this.child = null;
      this.reset();
    }
    return this.status();
  }
}

/** The routes under /api/claude-login: GET (how it stands), POST start { account }, POST code { code }, POST cancel. */
export function claudeLoginRouter(login, { find = (id) => listAccounts(undefined, { withPending: true }).find((a) => a.id === id) } = {}) {
  const router = express.Router();
  router.use(express.json());
  const wrap = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  };
  router.get('/', wrap(() => login.status()));
  router.post('/start', wrap((req) => {
    const account = find(String(req.body?.account ?? ''));
    if (!account) throw new Error('There is no such account.');
    return login.start(account);
  }));
  router.post('/code', wrap((req) => login.enter(req.body?.code)));
  router.post('/cancel', wrap(() => login.cancel()));
  return router;
}
