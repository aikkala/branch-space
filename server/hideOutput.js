import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_OWN, MIN_SCRUB } from './projectVars.js';

// Hiding the person's secret values (see projectVars.js) in what the commands Claude runs itself print back to it, in a
// task or while making files. Claude Code runs every command it is asked to run through the program named in
// CLAUDE_CODE_SHELL_PREFIX (given the whole command line as one argument), so Branch Space names a small program of its
// own there (`bin/hide-output.js`, through a launcher in the project's data folder, see launcher): it runs the command
// in the same shell Claude Code would have used and passes on what it prints with each secret value replaced by
// "[hidden: NAME]", keeping its exit code. Only the variables' names travel in the environment (BRANCH_SPACE_HIDE); the
// program reads their values from its own environment, so no secret is written anywhere new.
//
// A command that leaves something running in the background that still prints (`server &`) doesn't keep Claude
// waiting: once the command itself has ended and its output has gone quiet, what still prints is passed on (hidden in
// the same way) by a copy of the program left running on its own (see relay), so the background program isn't cut off.
// Not on Windows, where Claude Code's shell works differently: there, secrets are only kept out of what Claude is told.

/** The environment settings the program reads: the secret variables' names (JSON), the shell, and the person's own prefix. */
export const HIDE_NAMES = 'BRANCH_SPACE_HIDE';
export const HIDE_SHELL = 'BRANCH_SPACE_HIDE_SHELL';
export const HIDE_PREFIX = 'BRANCH_SPACE_HIDE_PREFIX';
/** How long a part that may be the start of a secret is held back before it is passed on as it is. */
export const HOLD_MS = 1000;
/** Once the command has ended: how long its output must be quiet, and how long it is waited for at most, before the rest is left to a relay. */
export const QUIET_MS = 150;
export const LINGER_MS = 1500;

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'hide-output.js');

/** What a secret's value is replaced with in Claude's copy of a command's output. */
export const hiddenMark = (name) => `[hidden: ${name}]`;

/** The secrets in `list` (the person's variables, see projectVars.js) worth hiding: long enough, and reaching Claude's commands. */
export function secretsToHide(list) {
  const seen = new Set();
  const out = [];
  for (const v of list ?? []) {
    const value = String(v?.value ?? '');
    if (!v?.secret || value.length < MIN_SCRUB || CLAUDE_OWN.test(v.name) || seen.has(v.name)) continue;
    seen.add(v.name);
    out.push({ name: v.name, value });
  }
  return out;
}

const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/** The shell Claude Code will run commands in (as it picks it: its own setting or SHELL when bash or zsh, else bash, else zsh), or null. */
export function pickShell(env = process.env, exists = (f) => {
  try {
    fs.accessSync(f, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}) {
  const named = [env.CLAUDE_CODE_SHELL, env.SHELL].filter((s) => s && /bash|zsh/.test(s) && path.isAbsolute(s) && exists(s));
  if (named.length) return named[0];
  const dirs = [...String(env.PATH ?? '').split(path.delimiter).filter(Boolean), '/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'];
  const order = path.basename(env.SHELL ?? '') === 'zsh' ? ['zsh', 'bash'] : ['bash', 'zsh'];
  for (const name of order) for (const d of dirs) if (path.isAbsolute(d) && exists(path.join(d, name))) return path.join(d, name);
  return null;
}

/** The launcher Claude Code is pointed at: a small script in the project's data folder that starts the program with this Node. */
export function launcher(dataDir) {
  const dir = path.join(dataDir, 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'hide-output');
  const sh = `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(SCRIPT)} "$@"\n`;
  let now = null;
  try {
    now = fs.readFileSync(file, 'utf8');
  } catch {
    /* not there yet */
  }
  if (now !== sh) fs.writeFileSync(file, sh, { mode: 0o755 });
  return file;
}

/**
 * `env` (the extra environment for Claude's own process) set up so that the secrets in `list` are hidden in what
 * Claude's commands print (see the notes at the top); `env` as it is when there is nothing to hide, on Windows, or
 * when no bash or zsh is found. `base`: the environment it is added to.
 */
export function hideSecretsEnv(env, list, { dataDir, base = process.env, platform = process.platform, shell = undefined } = {}) {
  const secrets = secretsToHide(list);
  if (!secrets.length || !dataDir || platform === 'win32') return env;
  const merged = { ...base, ...env };
  const sh = shell === undefined ? pickShell(merged) : shell;
  if (!sh) return env;
  let file;
  try {
    file = launcher(dataDir);
  } catch {
    return env;
  }
  // (Claude Code splits its prefix at the last " -", taking what follows as options: a path with one in it can't be used.)
  if (file.includes(' -')) return env;
  const own = merged.CLAUDE_CODE_SHELL_PREFIX;
  return {
    ...env,
    CLAUDE_CODE_SHELL: sh,
    CLAUDE_CODE_SHELL_PREFIX: file,
    [HIDE_NAMES]: JSON.stringify(secrets.map((s) => s.name)),
    [HIDE_SHELL]: sh,
    ...(own && own !== file ? { [HIDE_PREFIX]: own } : {}),
  };
}

/** The secrets to hide, as the program finds them: the names in BRANCH_SPACE_HIDE with their values in `env`. */
export function secretsFromEnv(env = process.env) {
  let names = [];
  try {
    names = JSON.parse(env[HIDE_NAMES] ?? '[]');
  } catch {
    names = [];
  }
  if (!Array.isArray(names)) return [];
  return secretsToHide(names.filter((n) => typeof n === 'string').map((name) => ({ name, value: env[name], secret: true })));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A filter for one stream of output: `push(bytes)` returns what may be passed on (each secret value replaced by its
 * mark), holding back an end that may be the start of a secret until more comes; `flush()` returns what is held back,
 * as it is. Works on the bytes themselves, so output that isn't text passes through unchanged.
 */
export function makeHider(secrets) {
  // (Bytes as latin1 text: one character per byte. Longest first, so a secret inside another doesn't break it up.)
  const list = secrets.map((s) => ({ bytes: Buffer.from(s.value, 'utf8').toString('latin1'), mark: hiddenMark(s.name) }))
    .filter((s) => s.bytes)
    .sort((a, b) => b.bytes.length - a.bytes.length);
  const marks = new Map(list.map((s) => [s.bytes, s.mark]));
  const re = list.length ? new RegExp(list.map((s) => escapeRe(s.bytes)).join('|'), 'g') : null;
  let held = '';
  return {
    push(chunk) {
      const text = held + (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf8')).toString('latin1');
      held = '';
      if (!re) return Buffer.from(text, 'latin1');
      let out = '';
      let last = 0;
      re.lastIndex = 0;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        out += text.slice(last, m.index) + marks.get(m[0]);
        last = m.index + m[0].length;
      }
      // (An end that is the start of a secret waits for what comes next.)
      const rest = text.slice(last);
      let keep = 0;
      for (const s of list) {
        for (let n = Math.min(s.bytes.length - 1, rest.length); n > keep; n--) {
          if (rest.endsWith(s.bytes.slice(0, n))) {
            keep = n;
            break;
          }
        }
      }
      held = rest.slice(rest.length - keep);
      return Buffer.from(out + rest.slice(0, rest.length - keep), 'latin1');
    },
    flush() {
      const out = Buffer.from(held, 'latin1');
      held = '';
      return out;
    },
    held: () => held.length,
  };
}

/** Pass what comes from `from` on to `to` through a hider; ends with `from`. Writing errors (Claude stopped reading) are ignored. */
function pipeHidden(from, to, secrets) {
  const hider = makeHider(secrets);
  let timer = null;
  let broken = false;
  const write = (buf) => {
    if (broken || !buf.length) return;
    try {
      to.write(buf);
    } catch {
      broken = true;
    }
  };
  to.on?.('error', () => {
    broken = true;
  });
  const onData = (chunk) => {
    clearTimeout(timer);
    write(hider.push(chunk));
    if (hider.held()) {
      timer = setTimeout(() => write(hider.flush()), HOLD_MS);
      timer.unref?.();
    }
  };
  from.on('data', onData);
  const done = new Promise((resolve) => from.on('close', resolve));
  return {
    done,
    onData,
    /** Write out what is held back now (before handing over, or at the end). */
    flush: () => {
      clearTimeout(timer);
      write(hider.flush());
    },
  };
}

/** A command line with the person's own prefix put in front, as Claude Code would have done (see its CLAUDE_CODE_SHELL_PREFIX). */
export function withOwnPrefix(prefix, command) {
  const at = prefix.lastIndexOf(' -');
  return at > 0 ? `${quote(prefix.slice(0, at))} ${prefix.slice(at + 1)} ${quote(command)}` : `${quote(prefix)} ${quote(command)}`;
}

/** The exit code a shell would report for a program that ended with `code` or by `signal`. */
export function exitCodeOf(code, signal) {
  if (code != null) return code;
  return 128 + (os.constants.signals[signal] ?? 1);
}

/**
 * The program Claude Code runs each command through (`args`: what it was given, normally the whole command line as
 * one argument). Resolves with the exit code to end with. `env`, `stdout`, `stderr`: for tests.
 */
export function runHidden(args, { env = process.env, stdout = process.stdout, stderr = process.stderr, script = SCRIPT } = {}) {
  const secrets = secretsFromEnv(env);
  const shell = env[HIDE_SHELL] || '/bin/sh';
  let file;
  let argv;
  if (args.length === 1) {
    const own = env[HIDE_PREFIX];
    file = shell;
    argv = ['-c', own ? withOwnPrefix(own, args[0]) : args[0]];
  } else {
    [file, ...argv] = args;
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, argv, { stdio: ['inherit', 'pipe', 'pipe'], env });
    } catch (err) {
      stderr.write(`${err.message}\n`);
      resolve(127);
      return;
    }
    const forward = (sig) => () => {
      try {
        child.kill(sig);
      } catch {
        /* gone already */
      }
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
    const handlers = signals.map((sig) => [sig, forward(sig)]);
    for (const [sig, h] of handlers) process.on(sig, h);
    const out = pipeHidden(child.stdout, stdout, secrets);
    const err = pipeHidden(child.stderr, stderr, secrets);
    let lastData = Date.now();
    child.stdout.on('data', () => (lastData = Date.now()));
    child.stderr.on('data', () => (lastData = Date.now()));
    child.on('error', (e) => {
      stderr.write(`${e.message}\n`);
    });
    child.on('exit', (code, signal) => {
      for (const [sig, h] of handlers) process.off(sig, h);
      const exit = exitCodeOf(code, signal);
      const ended = Promise.all([out.done, err.done]);
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearInterval(watch);
        out.flush();
        err.flush();
        resolve(exit);
      };
      ended.then(finish);
      // (Something the command left running still holds its output open: once it has gone quiet, a relay takes over.)
      const exitedAt = Date.now();
      const watch = setInterval(() => {
        if (finished) return;
        const now = Date.now();
        if (now - lastData < QUIET_MS && now - exitedAt < LINGER_MS) return;
        handOver(child, out, err, script, env);
        finish();
      }, 50);
    });
  });
}

/** Leave what still comes from `child`'s output to a relay of its own (see relay), so nothing that still prints is cut off. */
function handOver(child, out, err, script, env) {
  for (const [s, p] of [[child.stdout, out], [child.stderr, err]]) {
    // (Whatever this process has read already is passed on first; the rest stays in the pipe for the relay.)
    s.removeAllListeners('data');
    s.pause();
    for (let c = s.read(); c != null; c = s.read()) p.onData(c);
  }
  out.flush();
  err.flush();
  try {
    const relay = spawn(process.execPath, [script, '--relay'], { stdio: [child.stdout, 'inherit', 'inherit', child.stderr], env, detached: true });
    relay.on('error', () => {});
    relay.unref();
  } catch {
    /* without a relay, what the background program still prints is lost to Claude */
  }
  child.stdout.destroy();
  child.stderr.destroy();
}

/** The relay: pass on what comes in on 0 (to 1) and 3 (to 2), secrets hidden, until both end. */
export function relay({ env = process.env } = {}) {
  const secrets = secretsFromEnv(env);
  const streams = [];
  for (const [inFd, to] of [[0, process.stdout], [3, process.stderr]]) {
    let from;
    try {
      from = fs.createReadStream(null, { fd: inFd });
    } catch {
      continue;
    }
    from.on('error', () => {});
    const p = pipeHidden(from, to, secrets);
    streams.push(p.done.then(() => p.flush()));
  }
  return Promise.all(streams);
}
