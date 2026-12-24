import { execFile } from 'node:child_process';
import os from 'node:os';

// How many git processes run at the same time (the rest wait their turn). A project with thousands of branches asks
// several things of each one for every picture; started all at once they took seconds of the computer's time and
// hundreds of MB just for the processes. Commands that mostly wait for the network (see NETWORK) don't count.
const DEFAULT_AT_ONCE = Math.max(4, Math.min(16, os.availableParallelism?.() ?? os.cpus().length));
let atOnce = Number(process.env.BRANCH_SPACE_GIT_AT_ONCE) > 0 ? Number(process.env.BRANCH_SPACE_GIT_AT_ONCE) : DEFAULT_AT_ONCE;
let running = 0;
let most = 0;
const waiting = [];
// Talking to another computer can take minutes (or hang until a timeout): those never hold up the local ones.
const NETWORK = new Set(['fetch', 'push', 'pull', 'clone', 'ls-remote']);

/** git's own command among `args` ('log', 'fetch', …), past options such as `-c name=value` and `-C dir`. */
export function gitCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-c' || a === '-C' || a === '--git-dir' || a === '--work-tree') i++;
    else if (!a.startsWith('-')) return a;
  }
  return null;
}

/** Change how many git processes may run at once (tests); without `n`, back to the usual number. */
export function setGitAtOnce(n) {
  atOnce = n > 0 ? n : DEFAULT_AT_ONCE;
  while (running < atOnce && waiting.length) waiting.shift()();
}

/** How many local git processes run now, how many wait, and the most that ran at once since `reset`. */
export function gitLoad({ reset = false } = {}) {
  const out = { running, waiting: waiting.length, most, atOnce };
  if (reset) most = running;
  return out;
}

/** Wait for a free place among the git processes; resolves with the function that gives it back. */
function turn() {
  const take = () => {
    running++;
    most = Math.max(most, running);
    let given = false;
    return () => {
      if (given) return;
      given = true;
      running--;
      if (running < atOnce && waiting.length) waiting.shift()();
    };
  };
  if (running < atOnce) return Promise.resolve(take());
  return new Promise((resolve) => waiting.push(() => resolve(take())));
}

/**
 * Run git and resolve with { code, stdout, stderr }.
 * Throws on non-zero exit unless `allowFail` is set. `env`: extra environment variables for git (e.g. GIT_INDEX_FILE).
 * git runs with its messages in English (LC_ALL=C), so the ones the server matches read the same everywhere.
 * At most a few local git processes run at a time (see DEFAULT_AT_ONCE); the others wait in order.
 */
export async function git(args, opts = {}) {
  if (NETWORK.has(gitCommand(args))) return runGit(args, opts);
  const done = await turn();
  try {
    return await runGit(args, opts);
  } finally {
    done();
  }
}

function runGit(args, { cwd, allowFail = false, input, env = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: 64 * 1024 * 1024,
        // LC_ALL=C: git's messages in English whatever the person's language, as the server matches some of them
        // ("unrelated histories", "could not read Username", "tell me who you are"…). Names and commit messages
        // are bytes to git, so they come through unchanged.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C', ...(env ?? {}) },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        if (code !== 0 && !allowFail) {
          reject(new Error(`git ${args.join(' ')} failed (${code}): ${(stderr || err?.message || '').trim()}`));
        } else {
          resolve({ code, stdout, stderr });
        }
      },
    );
    if (input !== undefined) child.stdin.end(input);
  });
}

/**
 * Extra git options that borrow the GitHub CLI's sign-in for https downloads from github.com (what
 * `gh auth setup-git` would set up), for private projects when a plain download is refused.
 */
export const GH_CREDENTIALS = ['-c', 'credential.https://github.com.helper=', '-c', `credential.https://github.com.helper=!${process.env.GH_BIN || 'gh'} auth git-credential`];

/** Does this git error look like the download was refused for want of a sign-in? */
export const needsSignIn = (stderr) => /username|authenticat|credential|403|401/i.test(String(stderr ?? ''));
