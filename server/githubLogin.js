import { spawn as spawnProcess } from 'node:child_process';
import express from 'express';
import { runCommand } from './prs.js';

/**
 * Signing in to GitHub from the page, so nobody needs a terminal for `gh auth login`. Branch Space runs
 * `gh auth login --web` itself (GitHub's device flow): gh prints a one-time code and the address where it is typed,
 * the page shows both, and gh finishes by itself once the person has entered the code on GitHub. One sign-in at a
 * time for the whole app (it is the computer's GitHub sign-in, not a project's).
 */

/** Where GitHub's device flow asks for the code, when gh doesn't say. */
export const DEVICE_URL = 'https://github.com/login/device';
/** gh gives up after GitHub's code expires (15 minutes); this is the app's own limit a little after that. */
const GIVE_UP_MS = 16 * 60_000;

const stripColours = (text) => String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

/** The one-time code and the address to type it at, from what `gh auth login --web` printed so far: { code, url }. */
export function readLoginOutput(text) {
  const plain = stripColours(text);
  const code = plain.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1] ?? plain.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/)?.[1] ?? null;
  const url = plain.match(/https:\/\/[^\s]+\/login\/device[^\s]*/)?.[0] ?? null;
  return { code: code ? code.toUpperCase() : null, url: code ? url ?? DEVICE_URL : url };
}

/** Why the sign-in didn't work, in plain words, from what gh printed. */
export function loginFailure(result) {
  if (result.code === 'ENOENT') {
    return 'GitHub’s command-line tool (gh) isn’t installed on this computer. Install it from https://cli.github.com, then try again.';
  }
  const text = stripColours(`${result.stderr ?? ''}\n${result.stdout ?? ''}`).trim();
  if (/GH_TOKEN|GITHUB_TOKEN/.test(text)) {
    return 'Branch Space was started with a GitHub token in GH_TOKEN or GITHUB_TOKEN, which gh uses instead of a sign-in. Fix or remove that token, then start Branch Space again.';
  }
  if (/expired|timed out|timeout/i.test(text)) return 'The code expired before it was entered on GitHub. Start the sign-in again for a new code.';
  if (/access_denied|denied|cancel/i.test(text)) return 'The sign-in was turned down on GitHub. Start it again if you meant to sign in.';
  if (/could not resolve host|network|unable to access|error connecting|connection refused/i.test(text)) {
    return 'Couldn’t reach GitHub. Check that this computer is online, then try again.';
  }
  const last = text.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return `The sign-in didn’t finish${last ? `: ${last}` : '.'}`;
}

/**
 * The sign-in in progress (or the last one). `status()` is { state, code, url, error, login }, `state` one of
 * 'idle' | 'starting' (gh hasn't printed its code yet) | 'waiting' (the code is shown, GitHub waits for it) |
 * 'done' | 'failed'. `spawn(cmd, args, options)` and `run(cmd, args)` start gh (replaceable in tests).
 */
export class GithubLogin {
  constructor({ gh = process.env.GH_BIN || 'gh', spawn = spawnProcess, run = runCommand, giveUpMs = GIVE_UP_MS } = {}) {
    this.ghBin = gh;
    this.spawn = spawn;
    this.run = run;
    this.giveUpMs = giveUpMs;
    this.child = null;
    this.state = { state: 'idle', code: null, url: null, error: null, login: null };
    this.seen = null; // resolves once gh has printed its code, or ended
  }

  status() {
    return { ...this.state };
  }

  /**
   * Starts a sign-in, or keeps the one already waiting (the same code). Resolves with the status once gh has printed
   * its code (or ended, or after `waitMs` without either).
   */
  async start({ waitMs = 15_000 } = {}) {
    if (!this.child) this.begin();
    let timer;
    await Promise.race([this.seen, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
    return this.status();
  }

  begin() {
    this.state = { state: 'starting', code: null, url: null, error: null, login: null };
    let output = '';
    let shown;
    this.seen = new Promise((resolve) => { shown = resolve; });
    const mine = {}; // this sign-in, so the end of one cancelled earlier changes nothing
    this.current = mine;
    let child;
    try {
      // (No terminal: gh then prints the code and the address instead of waiting for Enter and opening a browser. With
      // https as the protocol it doesn't ask which one.)
      child = this.spawn(this.ghBin, ['auth', 'login', '--hostname', 'github.com', '--web', '--git-protocol', 'https'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1', CLICOLOR: '0', GIT_TERMINAL_PROMPT: '0' },
      });
    } catch (err) {
      this.state = { ...this.state, state: 'failed', error: loginFailure({ code: err.code === 'ENOENT' ? 'ENOENT' : 1, stderr: err.message }) };
      shown();
      return;
    }
    this.child = child;
    const giveUp = setTimeout(() => child.kill('SIGTERM'), this.giveUpMs);
    giveUp.unref?.();
    const hear = (chunk) => {
      output += chunk;
      if (this.current !== mine || this.state.state !== 'starting') return;
      const { code, url } = readLoginOutput(output);
      if (code) {
        this.state = { ...this.state, state: 'waiting', code, url };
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
      if (this.current !== mine) {
        shown();
        return;
      }
      if (code === 0) {
        // Let git use the same sign-in too (what "gh auth setup-git" does), so pushing to GitHub works without asking.
        await this.run(this.ghBin, ['auth', 'setup-git', '--hostname', 'github.com']).catch(() => {});
        const who = await this.run(this.ghBin, ['api', 'user', '--jq', '.login']).catch(() => null);
        const login = who?.code === 0 ? who.stdout.trim().split('\n')[0] || null : null;
        this.state = { ...this.state, state: 'done', login };
      } else {
        this.state = { ...this.state, state: 'failed', error: loginFailure({ code: err?.code === 'ENOENT' ? 'ENOENT' : code, stderr: output || err?.message }) };
      }
      shown();
    };
    child.on('error', (err) => end(1, err));
    child.on('close', (code) => end(code));
  }

  /** Stops a sign-in in progress (the person closed it, or pressed Cancel). */
  cancel() {
    if (!this.child) return this.status();
    this.state = { state: 'idle', code: null, url: null, error: null, login: null };
    this.current = null;
    this.child.kill('SIGTERM');
    this.child = null;
    return this.status();
  }
}

/** The routes under /api/github-login: GET (how the sign-in stands), POST start, POST cancel. */
export function githubLoginRouter(login) {
  const router = express.Router();
  router.get('/', (_req, res) => res.json(login.status()));
  router.post('/start', async (_req, res) => {
    try {
      res.json(await login.start());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  router.post('/cancel', (_req, res) => res.json(login.cancel()));
  return router;
}
