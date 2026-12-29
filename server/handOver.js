import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { killTree, trackGroup } from './processTree.js';

// Handing a long command over to Branch Space. A job's Claude that starts a long command in the background and waits
// for it often ends its turn with nothing left to wake it, so the branch stays "building" with nothing running.
// Instead, for a command that may take more than a few minutes (a long test suite, a benchmark, an end-to-end run),
// Claude commits its work and ends its final message with a RUN-AFTER line. When its process has ended, Branch Space
// runs that command in the job's folder (see Jobs.handOver), shows it as a step of the job with its live output, and
// resumes Claude's conversation with the exit code, the end of the output and where the full log is, so Claude can fix
// what it shows and finish. Detaching and wait loops are turned down by the job's hook (see jobHook.js).

/** The line a job's final message ends with to hand a command over: `RUN-AFTER: <command>`. */
export const RUN_AFTER_MARK = 'RUN-AFTER:';
/** At most this many commands are handed over in one job; a further RUN-AFTER line is not run. */
export const MAX_HAND_OVERS = 2;
/** How many of the command's last output lines Claude is given (the full log is named too). */
export const TAIL_LINES = 50;
/** A handed-over command still running after this long is stopped (Claude is told so). */
export const HAND_OVER_TIMEOUT_MS = 3 * 60 * 60 * 1000;
/** How long the output may stay open after the command itself ended (a program it left running) before it is cut. */
export const LINGER_MS = 2000;

/** What every job is told about long commands (replacing the old advice on waiting for them). */
export const HAND_OVER_RULES = [
  '',
  'Long commands: for any command that may take more than a few minutes (a long test suite, a benchmark, an end-to-end',
  'run), do not start it in the background, detach it (nohup, setsid, a trailing `&`) or wait for it in a loop, and set',
  'no timers or watchers: nothing would wake you again when it ends. Instead commit your work and end your final message',
  `with one line \`${RUN_AFTER_MARK} <command>\` (one shell command line, run from this folder). Branch Space then runs it here after`,
  'your turn, with the same environment, shows its output to the person, and resumes this conversation with its exit',
  'code, the last lines of its output and the path of its full log, so you can fix what it shows and finish.',
  `At most ${MAX_HAND_OVERS} per task. In that message the ${RUN_AFTER_MARK} line is the last line (no UNFINISHED or QUESTION line).`,
  'Run shorter commands in the foreground. A server you need while you work (for screenshots, say) may run with the',
  "Bash tool's run_in_background option; it is stopped when you finish.",
  "A test copy of Branch Space started by hand (`node bin/branch-space.js --home <tmp> --port <spare port> --no-open <repo>`) must",
  "always get `--no-open`, so nothing opens in the person's own browser; take screenshots with `scripts/screenshot.mjs`.",
];

/**
 * The command Claude handed over in its final message: the text of its last `RUN-AFTER:` line (Claude's own markdown,
 * like **RUN-AFTER:** or the command in backquotes, is allowed), or null when there is none.
 */
export function runAfterCommand(summary) {
  if (!summary) return null;
  const mark = new RegExp(`^[\\s>*_\`#-]*${RUN_AFTER_MARK.replace(':', '')}[*_\`]*\\s*:[*_]*\\s*(.*)$`);
  const lines = String(summary).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(mark);
    if (!m) continue;
    let command = m[1].trim().replace(/[*_]+$/, '').trim();
    const quoted = command.match(/^(`+)([\s\S]*?)\1$/);
    if (quoted) command = quoted[2].trim();
    return command || null;
  }
  return null;
}

// (Colour codes and the lines a progress bar keeps rewriting are noise for Claude.)
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

/** The last `lines` lines of `text` for Claude: colour codes out, a rewritten line as it was last, long lines cut. */
export function outputTail(text, { lines = TAIL_LINES, width = 500 } = {}) {
  const all = String(text ?? '')
    .replace(ANSI, '')
    .split('\n')
    .map((l) => {
      const shown = l.endsWith('\r') ? l.slice(0, -1) : l;
      const last = shown.slice(shown.lastIndexOf('\r') + 1);
      return last.length > width ? `${last.slice(0, width)}…` : last;
    });
  while (all.length && !all.at(-1).trim()) all.pop();
  return { text: all.slice(-lines).join('\n'), lines: Math.min(lines, all.length), cut: all.length > lines };
}

/** A duration for people: "45 s", "3 min 20 s", "1 h 5 min". */
export function took(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} h`;
}

/** How the command ended, in one sentence. */
export function endedText({ code = null, signal = null, timedOut = false, stopped = false, error = null, timeoutMs = HAND_OVER_TIMEOUT_MS }) {
  if (error) return `It could not be started: ${error}.`;
  if (timedOut) return `It was still running after ${took(timeoutMs)}, so Branch Space stopped it.`;
  if (stopped) return 'It was stopped.';
  if (code === null && signal) return `It was ended by the signal ${signal}.`;
  return `Exit code: ${code}.`;
}

/**
 * What Claude's conversation is resumed with after the `n`th handed-over command (`max` at most): the command, how it
 * ended, how long it took, its last output lines and the full log's path, and what to do next.
 */
export function handOverMessage({ command, n, max = MAX_HAND_OVERS, ran, output, log }) {
  const tail = outputTail(output);
  const left = max - n;
  return [
    `Branch Space ran the command you handed over, after your turn (${n} of ${max}):`,
    '',
    '```',
    command,
    '```',
    '',
    `${endedText(ran)} It took ${took(ran.ms ?? 0)}.`,
    tail.text
      ? `Its last ${tail.lines} lines of output${log ? ` (the full log is ${log})` : ''}:`
      : `It printed nothing${log ? ` (its log is ${log})` : ''}.`,
    ...(tail.text ? ['', '```', tail.text, '```'] : []),
    '',
    'Look at the result, fix what it shows, commit, and finish as your instructions say, with your summary.',
    left > 0
      ? `If you need to run a long command again, you may hand it over once more the same way (${left} left).`
      : 'That was the last hand-over for this task: run any further check in the foreground, or say what is left in an UNFINISHED line.',
  ].join('\n');
}

/**
 * Run a handed-over `command` in `cwd` with `env`, writing what it prints (through `hide`, which takes a Buffer and
 * returns one, and `flush`) to the file `log`. `shell`: the shell to run it with (null: the system's own, on Windows).
 * Returns { child, done } at once; `done` resolves to { code, signal, timedOut, error, ms, output } (the last 64 KB of
 * output) when it has ended, also after `stop()`-ing it with killTree. `onOutput` is called with each chunk written.
 */
export function runCommand(command, { cwd, env, shell, log, timeoutMs = HAND_OVER_TIMEOUT_MS, hide = (b) => b, flush = () => Buffer.alloc(0) }) {
  const started = Date.now();
  let out = null;
  try {
    out = fs.createWriteStream(log, { flags: 'w' });
    out.on('error', () => {});
  } catch {
    out = null;
  }
  let output = '';
  let timedOut = false;
  let error = null;
  const take = (chunk) => {
    const b = hide(chunk);
    if (!b?.length) return;
    out?.write(b);
    output = (output + b.toString('utf8')).slice(-65536);
  };
  const child = shell
    ? spawn(shell, ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  // (Its own process group, out of reach of Ctrl-C: ended by the app's signal handler, see endTrackedGroups.)
  const untrack = shell ? trackGroup(child.pid) : () => {};
  child.stdout?.on('data', take);
  child.stderr?.on('data', take);
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(child.pid);
  }, timeoutMs);
  timer.unref?.();
  const done = new Promise((resolve) => {
    let ended = false;
    const end = (code, signal) => {
      if (ended) return;
      ended = true;
      untrack();
      clearTimeout(timer);
      take(flush());
      const result = { code: code ?? null, signal: signal ?? null, timedOut, error: error?.message ?? null, ms: Date.now() - started, output };
      if (out) out.end(() => resolve(result));
      else resolve(result);
    };
    child.on('error', (err) => {
      error = err;
      if (!child.pid) end(null, null);
    });
    // (A program the command left running may keep its output open: don't wait for it long.)
    child.on('exit', () => {
      const cut = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, LINGER_MS);
      cut.unref?.();
    });
    child.on('close', end);
  });
  return { child, done };
}
