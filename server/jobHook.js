import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_AFTER_MARK } from './handOver.js';

// A job's Claude may not detach a command or wait for one in a loop. A command started with `nohup … &` (or in the
// background some other way) and watched with `until ! pgrep …; do sleep …; done` leaves Claude ending its turn with
// nothing that wakes it again, so the branch stays "building" with nothing running. Jobs hand long commands over to
// Branch Space instead (the RUN-AFTER line, see handOver.js), which runs them after Claude's turn and
// resumes its conversation with the result.
//
// This is a PreToolUse hook Branch Space gives every job (with --settings, see jobSettings): Claude Code runs
// `bin/job-hook.js` before each Bash command, with the call as JSON on its stdin; exit code 2 turns the command down,
// and what it printed on stderr is shown to Claude. The checks are kept conservative, so ordinary commands
// (`a && b`, `2>&1`, `&>log`, quoted text that mentions nohup) always pass; only the shapes that detach or poll are
// turned down. Also turned down: starting Branch Space's own server without `--no-open`, which opens the project in
// the person's own browser (see bin/branch-space.js).

/** The line a job ends its final message with to hand a long command over (see handOver.js). */
const HAND_OVER = `\`${RUN_AFTER_MARK} <command>\``;

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'job-hook.js');

/** What Claude is told when it starts Branch Space's server without `--no-open` (it would open the person's browser). */
const NO_OPEN_MESSAGE =
  "Branch Space blocked this command: it starts Branch Space's server without `--no-open`, which opens a page in the " +
  "person's own browser. Start a test copy with `--no-open` (or `BRANCH_SPACE_NO_OPEN=1` in front), for example " +
  '`node bin/branch-space.js --home <tmp> --port <spare port> --no-open <repo>`, and take screenshots with ' +
  '`scripts/screenshot.mjs`, which uses its own headless browser.';

/** What Claude is told when a command is turned down, by kind. */
export const BLOCK_MESSAGES = Object.freeze({
  detach:
    'Branch Space blocked this command: it detaches a process (nohup, setsid, disown or a trailing `&`), and nothing ' +
    `would wake you again when it ends. For a command that may take more than a few minutes, commit your work and end your final message with the line ${HAND_OVER}: ` +
    'Branch Space runs it in this folder after your turn and resumes this conversation with its exit code and output. ' +
    'Run shorter commands in the foreground. A server you need while you work (for screenshots, say) may run with the ' +
    "Bash tool's run_in_background option; it is stopped when you finish.",
  open:
    NO_OPEN_MESSAGE,
  wait:
    'Branch Space blocked this command: it waits in a loop (while/until with sleep or pgrep), which can keep you ' +
    `waiting on a command that nothing reports back from. For a command that may take more than a few minutes, commit your work and end your final message with the line ${HAND_OVER}: ` +
    'Branch Space runs it in this folder after your turn and resumes this conversation with its exit code and output. ' +
    'For a short wait (a server starting), use a bounded loop such as ' +
    '`for i in $(seq 30); do curl -sf URL && break; sleep 1; done`.',
});

/**
 * What a make-files run (see deliverables.js) is told instead: it has no hand-over, so the advice is to keep
 * commands short and in the foreground.
 */
export const BLOCK_MESSAGES_NO_HAND_OVER = Object.freeze({
  open: NO_OPEN_MESSAGE,
  detach:
    'Branch Space blocked this command: it detaches a process (nohup, setsid, disown or a trailing `&`), and nothing ' +
    'would wake you again when it ends. Run it in the foreground. A server you need while you work may run with the ' +
    "Bash tool's run_in_background option; it is stopped when you finish.",
  wait:
    'Branch Space blocked this command: it waits in a loop (while/until with sleep or pgrep), which can keep you waiting ' +
    'on a command that nothing reports back from. Run the command in the foreground; for a short wait (a server starting), ' +
    'use a bounded loop such as `for i in $(seq 30); do curl -sf URL && break; sleep 1; done`.',
});

const NO_HAND_OVER_FLAG = '--no-hand-over';

/**
 * `command` with what can't detach or loop taken out, so the checks see only its shape: quoted text (kept as an empty
 * '' or ""), escaped characters, comments and here-document bodies.
 */
export function shellSkeleton(command) {
  const s = String(command ?? '');
  let out = '';
  let heredocs = []; // here-documents opened on this line: their bodies start on the next one
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      out += s[i + 1] === '\n' ? ' ' : '_'; // (a line carried on, or an escaped character)
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      out += "''";
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      out += '""';
      i = j + 1;
      continue;
    }
    if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (c === '<' && s[i + 1] === '<' && s[i + 2] !== '<') {
      const m = s.slice(i).match(/^<<(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2/);
      if (m) {
        heredocs.push({ end: m[3], dash: !!m[1] });
        out += '<<EOF';
        i += m[0].length;
        continue;
      }
    }
    if (c === '\n' && heredocs.length) {
      out += '\n';
      i++;
      for (const h of heredocs) {
        while (i < s.length) {
          const nl = s.indexOf('\n', i);
          const line = s.slice(i, nl < 0 ? s.length : nl);
          i = nl < 0 ? s.length : nl + 1;
          if ((h.dash ? line.replace(/^\t+/, '') : line) === h.end) break;
        }
      }
      heredocs = [];
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

// Where a command word can start: the start of a line, after ; & | ( ) { } or $( or a backquote, or after a keyword or
// wrapper that runs the next word as a command (or a variable set for it: `FOO=1 nohup …`).
const AT_COMMAND = String.raw`(?:^|[;&|(){}\x60]|\$\()[ \t]*(?:(?:sudo|exec|time|command|then|do|else|env|\w+=\S*)[ \t]+)*`;
const WORD_END = String.raw`(?=[ \t]|$|[;&|)])`;

const DETACH_WORD = new RegExp(`${AT_COMMAND}(?:nohup|setsid|disown)${WORD_END}`, 'm');
// A lone `&` (not `&&`, `|&`, `>&` or `<&`) ending a line, or a subshell: `server &`, `(server &)`.
const TRAILING_AMP = /(?:^|[^&|<>])&[ \t]*(?:$|\))/m;
// while/until … sleep or pgrep … done
const WAIT_LOOP = new RegExp(
  `${AT_COMMAND}(?:while|until)[ \\t][\\s\\S]*?(?:^|[\\s;&|(){}])(?:sleep|pgrep)${WORD_END}[\\s\\S]*?(?:^|[\\s;&|(){}])done${WORD_END}`,
  'm',
);

// `branch-space …` or `node …/bin/branch-space.js …`, with the rest of that simple command after it.
const BRANCH_SPACE_RUN = new RegExp(
  `${AT_COMMAND}(?:branch-space|node(?:js)?[ \\t]+(?:-\\S+[ \\t]+)*\\S*bin/branch-space\\.js)${WORD_END}([^;&|\\n)]*)`,
  'gm',
);
// What branch-space does without starting a server (so without opening a page): see bin/branch-space.js.
const NO_SERVER_ARGS = new Set(['--stop', '--approve', '--uninstall', '-h', '--help', '-v', '--version', '--update', '--official']);
const NO_OPEN_ENV = /BRANCH_SPACE_NO_OPEN=["']?1/;

/** Whether `command` starts Branch Space's server (which opens the browser) without `--no-open`. */
function opensBrowser(command, shape) {
  if (NO_OPEN_ENV.test(String(command ?? ''))) return false;
  for (const m of shape.matchAll(BRANCH_SPACE_RUN)) {
    const args = m[1].split(/[ \t]+/).filter(Boolean);
    if (args[0] === 'map' || args.includes('--no-open')) continue; // (`map` only as the first word: see bin/branch-space.js)
    if (args.some((a) => NO_SERVER_ARGS.has(a) || a.startsWith('--approve='))) continue;
    return true;
  }
  return false;
}

/**
 * Whether Branch Space turns down `command` in a job: 'detach' (nohup, setsid, disown, or a backgrounding `&` ending a
 * line), 'wait' (a while/until loop with sleep or pgrep), 'open' (starts Branch Space's server without `--no-open`,
 * which would open the person's browser), or null when it may run.
 */
export function blockedKind(command) {
  const shape = shellSkeleton(command);
  if (opensBrowser(command, shape)) return 'open';
  if (DETACH_WORD.test(shape) || TRAILING_AMP.test(shape)) return 'detach';
  if (WAIT_LOOP.test(shape)) return 'wait';
  return null;
}

/** What Claude is told when `command` is turned down (see BLOCK_MESSAGES), or null when it may run. */
export function blockedCommand(command, { handOver = true } = {}) {
  const kind = blockedKind(command);
  return kind ? (handOver ? BLOCK_MESSAGES : BLOCK_MESSAGES_NO_HAND_OVER)[kind] : null;
}

/**
 * The hook's answer for one call (`input`: what Claude Code gives the hook, parsed): { block: message } for a Bash
 * command that is turned down, else null. Anything it can't read is let through.
 */
export function hookDecision(input, { handOver = true } = {}) {
  if (input?.tool_name !== 'Bash') return null;
  const message = blockedCommand(input?.tool_input?.command ?? '', { handOver });
  return message ? { block: message } : null;
}

const shellWord = (s) => (/^[\w./:@%+-]+$/.test(s) ? s : `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`);

/**
 * The settings Branch Space adds to every job's Claude (with --settings, merged with the person's own): the
 * PreToolUse hook on Bash commands (see the top of this file). `node`: the Node that runs it (this one).
 * `handOver: false` for runs that can't hand a command over (make-files runs): the messages don't mention RUN-AFTER.
 */
export function jobSettings({ node = process.execPath, script = SCRIPT, handOver = true } = {}) {
  return JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${shellWord(node)} ${shellWord(script)}${handOver ? '' : ` ${NO_HAND_OVER_FLAG}`}`, timeout: 10 }] }],
    },
  });
}

/** Runs the hook on `stdin`'s call: exit code 2 and the reason on stderr to turn the command down, else 0. */
export async function runHook({ stdin = process.stdin, stderr = process.stderr, argv = process.argv.slice(2) } = {}) {
  let text = '';
  for await (const chunk of stdin) text += chunk;
  let input = null;
  try {
    input = JSON.parse(text);
  } catch {
    return 0;
  }
  const decision = hookDecision(input, { handOver: !argv.includes(NO_HAND_OVER_FLAG) });
  if (!decision) return 0;
  stderr.write(`${decision.block}\n`);
  return 2;
}
