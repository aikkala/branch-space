import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { git } from './git.js';
import { chatEnvNote } from './projectEnv.js';
import { blankSecrets } from './secrets.js';
import { heredocsOpened, takeBlocks } from './chatBlocks.js';
import { jobActionBlock, jobActionHowTo } from './chatJobActions.js';
import { MAX_VALUE, MAX_VARS, nameProblem } from './projectVars.js';
import { trackGroup } from './processTree.js';

// The chat can run a project's existing scripts and commands for the person, but only after they approve each one
// (or chose "Always allow" for that exact command). Claude never runs anything itself: it writes a ```run block
// in its reply, the app shows it to the person and runs it in the project's folder as a job of its own, shown as a card
// in the chat (see chatJobs.js); Claude is told how it went, and the end of its output, with the person's next message.

// How much of a command's output the chat keeps (the end of it), and how much of it goes back to Claude.
export const MAX_OUTPUT = 200_000;
const MAX_REPORT = 12_000;
const MAX_COMMAND = 2000;

// Programs that run a script file; with one of these flags they run code given right there instead.
const INTERPRETERS = {
  python: ['-c'], python3: ['-c'], python2: ['-c'], py: ['-c'], pypy: ['-c'], pypy3: ['-c'],
  node: ['-e', '--eval', '-p', '--print'], deno: ['eval'], bun: ['-e', '--eval', '-p', '--print'],
  bash: ['-c'], sh: ['-c'], zsh: ['-c'], dash: ['-c'], fish: ['-c'],
  ruby: ['-e'], perl: ['-e', '-E'], php: ['-r'], Rscript: ['-e'], lua: ['-e'], julia: ['-e'],
  pwsh: ['-c', '-command'], powershell: ['-c', '-command'],
};
// Commands that change, move or delete files, change the computer, or send things elsewhere: they may be run once
// after asking, but never "always".
const CHANGES_THINGS = new Set([
  'rm', 'rmdir', 'mv', 'cp', 'dd', 'chmod', 'chown', 'chgrp', 'ln', 'mkdir', 'touch', 'truncate', 'tee', 'shred',
  'sudo', 'su', 'doas', 'git', 'curl', 'wget', 'scp', 'rsync', 'ssh', 'kill', 'pkill', 'killall', 'shutdown', 'reboot',
  'apt', 'apt-get', 'brew', 'yum', 'dnf', 'pacman', 'pip', 'pip3', 'eval', 'exec', 'xargs', 'find', 'sed', 'patch',
]);

// Programs that run something as the computer's administrator: never "always".
const AS_ADMIN = new Set(['sudo', 'su', 'doas', 'pkexec', 'run0']);

/**
 * Split a command line into words, keeping quoted parts together. Returns null for anything that is more than one
 * plain command: several commands, pipes, output sent into files, or text the shell fills in itself.
 */
export function commandWords(command) {
  const words = [];
  let word = '';
  let has = false;
  let quote = null;
  const s = String(command ?? '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '$' || c === '`') return null;
      else if (c === '\\' && i + 1 < s.length) word += s[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      has = true;
    } else if (c === '\\' && i + 1 < s.length && s[i + 1] !== '\n') {
      word += s[++i];
      has = true;
    } else if (/\s/.test(c)) {
      if (c === '\n') return null;
      if (has || word) words.push(word);
      word = '';
      has = false;
    } else if (';&|<>`$(){}*?[]~!#'.includes(c)) {
      return null;
    } else {
      word += c;
      has = true;
    }
  }
  if (quote) return null;
  if (has || word) words.push(word);
  return words;
}

const looksLikePath = (w) => w.includes('/') || /\.[A-Za-z0-9]{1,5}$/.test(w);

/** Whether `file` is a file inside `folder` (not outside it, e.g. through ../). */
function fileInside(folder, file) {
  if (!folder) return false;
  const full = path.resolve(folder, file);
  const rel = path.relative(path.resolve(folder), full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  try {
    return fs.statSync(full).isFile();
  } catch {
    return false;
  }
}

/**
 * What kind of command `command` is, for deciding whether it may be always allowed. Returns
 * `{ simple, why, script }`: `simple` when it just runs one existing script or program of the project with some
 * options (`script`: the script file it runs, if any), and otherwise `why` in plain words. Only simple commands can
 * be "always allowed"; the rest are asked about every time.
 */
export function checkCommand(command, folder) {
  const text = String(command ?? '').trim();
  if (!text) return { simple: false, why: 'There is no command.', script: null };
  const words = commandWords(text);
  if (!words) {
    return { simple: false, why: 'It does more than run one script (for example it joins several commands or sends the output into a file).', script: null };
  }
  // (Settings in front, such as DEBUG=1, are fine.)
  let at = 0;
  while (at < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at])) at++;
  const program = words[at];
  if (!program) return { simple: false, why: 'There is no command.', script: null };
  const name = path.basename(program).replace(/\.exe$/i, '');
  const args = words.slice(at + 1);
  // (Also through a program in front, such as `env sudo …` or `nice sudo …`.)
  if (words.slice(at).some((w) => AS_ADMIN.has(path.basename(w)))) {
    return { simple: false, why: 'It runs something as the computer\'s administrator (sudo), so it is asked about every time.', script: null };
  }
  const interpreterName = Object.keys(INTERPRETERS).find((k) => name === k || (k.startsWith('python') && /^python[0-9.]*$/.test(name)));
  if (interpreterName) {
    const inline = INTERPRETERS[interpreterName];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (inline.includes(a) || inline.some((f) => f.startsWith('--') && a.startsWith(`${f}=`)) || (inline.includes('-c') && /^-[a-zA-Z]*c$/.test(a) && a !== '-c' && !a.startsWith('--'))) {
        return { simple: false, why: 'It runs code written right into the command instead of a script in the project.', script: null };
      }
      if (a === '-m' && /^python/.test(name)) {
        return args[i + 1] ? { simple: true, why: null, script: null } : { simple: false, why: 'It does not say what to run.', script: null };
      }
      if (a === 'run' && (name === 'deno' || name === 'bun')) continue;
      if (a === '-') break; // (the code comes from the input)
      if (a.startsWith('-')) continue;
      if (!fileInside(folder, a)) {
        return { simple: false, why: `The script ${a} is not in the project folder.`, script: null };
      }
      return { simple: true, why: null, script: a };
    }
    return { simple: false, why: 'It starts the program without a script to run.', script: null };
  }
  if (CHANGES_THINGS.has(name)) {
    return { simple: false, why: 'It can change, move or delete files, or reach other computers, so it is asked about every time.', script: null };
  }
  if (program.includes('/') || looksLikePath(program)) {
    if (!fileInside(folder, program)) return { simple: false, why: `The script ${program} is not in the project folder.`, script: null };
    return { simple: true, why: null, script: program };
  }
  // A program such as npm, make or pytest running what the project already has.
  return { simple: true, why: null, script: null };
}

/** A command written the same way each time (extra spaces don't matter), to compare with the allowed ones. */
export const sameCommand = (command) => String(command ?? '').trim().replace(/\s+/g, ' ');

/**
 * The commands the person chose to "Always allow" in a project's chat, kept in its data folder. Each is matched
 * exactly; it only runs without asking while it is still a simple run of an existing script (see checkCommand).
 */
export class AllowedCommands {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'chat-commands.json');
    this.list = [];
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(saved?.allowed)) this.list = saved.allowed.filter((a) => typeof a?.command === 'string' && a.command);
    } catch {
      /* none yet */
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ allowed: this.list }, null, 2));
  }

  has(command) {
    const want = sameCommand(command);
    return this.list.some((a) => a.command === want);
  }

  add(command) {
    const want = sameCommand(command);
    if (!want || this.has(want)) return;
    this.list.push({ command: want, at: Date.now() });
    this.save();
  }

  remove(command) {
    const want = sameCommand(command);
    const before = this.list.length;
    this.list = this.list.filter((a) => a.command !== want);
    if (this.list.length !== before) this.save();
  }

  view() {
    return this.list.map((a) => a.command);
  }
}

/** Whether `command` runs without asking: always allowed, and still a simple run of an existing script. */
export function mayRunUnasked(allowed, command, folder) {
  return allowed.has(command) && checkCommand(command, folder).simple;
}

/**
 * A command block's text with the lines outside here-documents trimmed and blank ones dropped. A here-document's body
 * and its end word are kept exactly as written (indentation, blank lines, the tabs a `<<-` end word may have), since
 * they are file contents (YAML, Python).
 */
export function tidyCommand(body) {
  const out = [];
  let waiting = []; // the here-documents whose bodies come next, the first one being read
  for (const raw of String(body ?? '').split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (waiting.length) {
      out.push(line);
      const h = waiting[0];
      if ((h.dash ? line.replace(/^\t+/, '') : line) === h.end) waiting.shift();
      continue;
    }
    const t = line.trim();
    if (!t) continue;
    out.push(t);
    waiting = heredocsOpened(t);
  }
  return out.join('\n').replace(/^\$\s+/, '');
}

/**
 * A ```run (or ```command) block Claude wrote, one command, read into { command, name, type, branch?, env?, about? } (its
 * name, where it runs, the branch whose code it runs on when that isn't the chat's own, the environment variables it sets
 * for this run only (see envAsked), and Claude's one plain line on what it does (see textAsked), from the block's first
 * line), or null
 * when it is empty or far too long. A command always runs straight away once approved, on its card in the chat: words
 * that once sent one to the Console or the queue (```run console```, ```run queue```) are no longer heeded; a ```job
 * block is for that (see jobBlock).
 */
export function runBlock({ info, body }) {
  const command = tidyCommand(body);
  if (!command || command.length > MAX_COMMAND) return null;
  // (Claude's own words go first, then the environment variables, so a value such as "name=x" is never read as the
  // block's other words.)
  const about = textAsked(info, 'about');
  const plain = withoutText(info);
  const env = envAsked(plain);
  const rest = withoutEnv(plain);
  const branch = branchAsked(rest);
  return { command, name: consoleAsked(rest), type: typeAsked(rest), ...(branch ? { branch } : {}), ...(env.length ? { env } : {}), ...(about ? { about } : {}) };
}

/** The longest of Claude's own words on a block's first line (about="…", because="…") that is kept. */
export const MAX_ABOUT = 200;

// Claude's own words on a block's first line: about="…" (what the command does) and because="…" (why the slot).
const TEXT_ATTR = /(?:^|\s)(about|because)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/**
 * Claude's own words on a block's first line, in quotes: `key` 'about' (```run about="Runs the tests"```, one plain
 * line saying what the command does, shown above it on its card) or 'because' (```job slot="1" because="…"```, why it
 * picked that slot). One line of plain text, cut to MAX_ABOUT characters; null when there is none.
 */
export function textAsked(info, key) {
  for (const m of String(info ?? '').matchAll(TEXT_ATTR)) {
    if (m[1].toLowerCase() !== key) continue;
    const text = String(m[2] ?? m[3] ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return text.length > MAX_ABOUT ? `${text.slice(0, MAX_ABOUT - 1).trimEnd()}…` : text;
  }
  return null;
}

/** A block's first line without Claude's own words (see textAsked), so they are never read as its other parts. */
function withoutText(info) {
  return String(info ?? '').replace(TEXT_ATTR, ' ');
}

// One env="…" (or env='…', or env=NAME=value without quotes) on a block's first line.
const ENV_ATTR = /(?:^|\s)env\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/gi;

/**
 * The environment variables a run or job block sets for that one run (```run env="CUDA_VISIBLE_DEVICES="```), as
 * [{ name, value, secret: false }], in order, a name given twice keeping its last value; [] when it sets none. Each
 * env="…" holds one NAME=value (the value may have spaces), or several separated by spaces (env="A=1 B=2"), and may be
 * repeated. A name that can't be one (see nameProblem in projectVars.js) is left out. Claude wrote the values, so none
 * is a secret: the person sees each one on the card before approving it.
 */
export function envAsked(info) {
  const found = new Map();
  for (const m of String(info ?? '').matchAll(ENV_ATTR)) {
    const text = String(m[1] ?? m[2] ?? m[3] ?? '').trim();
    for (const part of text.split(/\s+(?=[A-Za-z_][A-Za-z0-9_]*=)/)) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim();
      const value = part.slice(eq + 1);
      if (nameProblem(name) || value.includes('\0') || value.length > MAX_VALUE) continue;
      found.delete(name);
      found.set(name, value);
    }
  }
  return [...found].slice(0, MAX_VARS).map(([name, value]) => ({ name, value, secret: false }));
}

/** A block's first line without its env="…" parts (see envAsked). */
function withoutEnv(info) {
  return String(info ?? '').replace(ENV_ATTR, ' ');
}

/**
 * A ```job block Claude wrote with a command in it, for a long or heavy run: read as a run block (the same name="…",
 * branch="…", type="…", env="…" and about="…"), marked `job`, with the slot Claude suggests, if any (slot="2", see slotAsked),
 * and why (because="…", see textAsked). Once approved it goes to the Console and into the project's queue, in the slot the person picks.
 */
export function jobBlock(block) {
  const run = runBlock(block);
  if (!run) return null;
  const slot = slotAsked(withoutEnv(withoutText(block.info)));
  const because = slot ? textAsked(block.info, 'because') : null;
  return { ...run, job: true, ...(slot ? { slot } : {}), ...(because ? { because } : {}) };
}

/**
 * The slot of the project's queue a job block suggests (```job slot="2"```, see runQueue.js), as a whole number from 1,
 * or null. Only a suggestion: the person picks the slot on the card.
 */
export function slotAsked(info) {
  const m = /(?:^|\s)slot\s*=\s*(?:"\s*(\d+)\s*"|'\s*(\d+)\s*'|(\d+)(?=\s|$))/i.exec(String(info ?? ''));
  const n = Number(m?.[1] ?? m?.[2] ?? m?.[3]);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
}

/**
 * A ```job block, either kind: one asking to stop, close or remove a job or take one off the queue (its first line
 * says which, see jobActionBlock: { kind: 'action', … }), or else a command to run as a job ({ kind: 'job', … }, see
 * jobBlock). Null when it is neither.
 */
export function anyJobBlock(block) {
  const action = jobActionBlock(block);
  if (action) return { kind: 'action', ...action };
  const job = jobBlock(block);
  return job ? { kind: 'job', ...job } : null;
}

/** The block names Claude asks to run a command with, and how each is read (see takeBlocks in chatBlocks.js). */
export const RUN_BLOCKS = { run: runBlock, command: runBlock };

/** The block name for jobs (to run one, or to stop, close, remove or unqueue one), and how it is read. */
export const JOB_BLOCKS = { job: anyJobBlock };

/**
 * Take the commands Claude asked to run (```run blocks, one command each, and ```job blocks with a command) out of its
 * reply. Returns { text: the reply without them, commands: [string], runs: [{ command, name, type, job?, env? }] }; a ```job
 * block asking to stop or remove one stays in the text.
 */
export function takeRuns(reply) {
  const { text, found } = takeBlocks(reply, { ...RUN_BLOCKS, job: jobBlockOnly });
  const runs = found.map((f) => f.value);
  return { text, commands: runs.map((r) => r.command), runs };
}

/**
 * The numbers the chat's commands go by ("Command 2"), from its messages in order: each command that ran (or waits to)
 * on its card in the chat, and each command set up to run later once it has a job, counts in turn. Jobs (sent to the
 * Console from a ```job block) are left out: they go by their Console number. A command kept as a job later keeps its
 * number, so the others never change theirs. Returns a Map from message id to number. (The page has the same, see
 * commandNumbers in web/src/chatRun.js.)
 */
export function commandNumbers(messages = []) {
  const numbers = new Map();
  for (const m of messages ?? []) {
    if ((m?.role !== 'run' && m?.role !== 'later') || !m.jobId || m.toConsole) continue;
    numbers.set(m.id, numbers.size + 1);
  }
  return numbers;
}

/** A ```job block with a command to run (not one asking to stop, close, remove or unqueue a job), else null. */
function jobBlockOnly(block) {
  return jobActionBlock(block) ? null : jobBlock(block);
}

/**
 * The name a run block gives its job (```run name="server"```, or ```run console="server"``` for one that runs in the
 * shared Console, where it names its tab), or null.
 */
export function consoleAsked(info) {
  const m = /\b(?:name|console)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const name = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return name || null;
}

/**
 * Whether a run block asks for its command to run straight in the shared Console (```run console``` or
 * ```run console="server"```) rather than as a card in the chat.
 */
export function inConsoleAsked(info) {
  return /(^|\s)console(\s*=|\s|$)/i.test(String(info ?? ''));
}

/**
 * Whether a run block asks for its command to go in the project's queue (```run queue```, also with name="…",
 * console or type="…"), so it runs once the queued commands before it have ended instead of side by side with them (see
 * runQueue.js). A name that merely contains the word (name="queue test") doesn't count.
 */
export function queueAsked(info) {
  const bare = String(info ?? '').replace(/"[^"]*"|'[^']*'/g, '_').replace(/=\s*\S+/g, ' ');
  return /(^|\s)queued?(\s|$)/i.test(bare);
}

/**
 * The branch a run block asks its command to run on (```run branch="feature/plots"```), when that is another branch
 * than the chat's own, or null. Only something that could be a branch's name counts (no spaces, no "..", not starting
 * with "-"), so the block's other words are never taken for one.
 */
export function branchAsked(info) {
  const m = /(?:^|\s)branch\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const name = String(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
  if (!name || name.length > 200 || /[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{|^[-/.]|[/.]$|\.lock$/.test(name)) return null;
  return name;
}

/** Where a run block says the command runs (```run type="desktop"```: 'terminal', 'desktop' or 'container'), or null. */
export function typeAsked(info) {
  const m = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const type = String(m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim().toLowerCase();
  return ['terminal', 'desktop', 'container'].includes(type) ? type : null;
}

/**
 * A command as the person wrote it when changing one Claude suggested: each line trimmed, empty lines and a leading
 * "$ " dropped, as for Claude's own (see takeRuns). Throws, in plain words, for an empty or far too long one.
 */
export function editedCommand(text) {
  const command = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n').replace(/^\$\s+/, '');
  if (!command) throw new Error('Write the command to run, or skip it instead');
  if (command.length > MAX_COMMAND) throw new Error(`That command is too long (at most ${MAX_COMMAND} characters)`);
  return command;
}

/**
 * For Claude, after a command it suggested: the person changed it before it ran (`m.suggested`: what Claude
 * suggested), or ''.
 */
export function changedNote(m) {
  return m?.suggested && m.suggested !== m.command ? ` (the person changed it from your \`${blankSecrets(m.suggested)}\`)` : '';
}

/**
 * How Claude asks to run a command from the chat (`where`: the folder it runs in, described for Claude; `env`: how
 * the project's code runs, from effectiveEnv() in projectEnv.js, so the commands run as a task would run them; `tools`:
 * its other toolchains (npm, Cargo, Go, CMake), from projectTools() in toolchains.js; `code`:
 * whether Python loads the branch's own code there, see importNote() in ownImports.js; `vars`: what Claude is told
 * about the person's own environment variables, see varsNote() in projectVars.js: never a secret's value; `missing`:
 * which dependencies of the project folder aren't installed when the commands run there, see missingDepsNote() in
 * missingDeps.js).
 */
export function runHowTo({ where = 'the project folder', env = null, tools = [], code = '', vars = '', missing = '' } = {}) {
  const howEnv = chatEnvNote(env, tools);
  return [
    `You can also run the project's existing scripts and commands for the person; they run in ${where}. You cannot run`,
    'anything yourself: when the person asks you to run a script or command (or clearly agrees to your offer), put',
    'it in this block in your reply, one command per block, on one line:',
    '\n```run\n<the command, for example: python position_search.py --limit 10>\n```\n',
    'The app shows the person the exact command and runs it only if they approve it; you then get its output in the',
    'next message, so do not guess or make up the result, and say in a sentence what the command will do.',
    'When the person writes a new message instead of approving a command, it is not run and you are told so; they may',
    'still run it later from its card ("Run it after all", approved again), and then you hear how it went like any other.',
    'The person may not read the command, so ALWAYS put one short line saying what the command does on every',
    'run and job block\'s first line, shown above the command on its card: ```run about="Runs the project\'s tests"```',
    '(it goes with the others: ```job name="train-1" about="Trains the model for 50 rounds"```). No code, no quotes inside.',
    'Only run scripts and commands that already exist in the project: look for the script first and check how it is',
    'meant to be used. Never write a new script, never pass code right in the command (such as python -c or node -e),',
    'and never create, change or delete files to make a command work: if something is missing, explain what and',
    'offer a task instead. Do not run commands that delete or change the project\'s files, install software or send',
    'things to other computers unless the person asks for exactly that.',
    'There are two kinds of run, and the only difference between them is where they run and how long they are kept.',
    'A ```run block is a COMMAND, for quick, simple things (a test, a short script, a look at some data): once the person',
    'approves it, it runs straight away and stays on its card in the chat, with its live output (progress bars and',
    'colours too; the pictures a command makes show in the chat). The chat names them Command 1, Command 2, … in order.',
    'Several commands can run side by side, and the chat stays open meanwhile, so the person may write to you while',
    'they run. With each message the person sends you are told every command of this chat, how it stands and the end',
    'of its output, and where its whole output is saved, which you can read when asked (to compare two runs, say). When',
    'commands the person approved finish within a minute, the app asks you to reply by itself, so the person hears how',
    'they went without asking; you are not told when a longer one finishes. The person can keep a finished command as',
    'a job ("Keep as a job" on its card), to run it again later.',
    'A ```job block (the same as a run block, with `job` instead of `run`) is a JOB, for long or heavy runs (training a',
    'model, a benchmark, a big data run, a server that keeps running):',
    '\n```job name="train-1"\n<the command, for example: python train.py --epochs 50>\n```\n',
    'once approved it goes to the project\'s one shared Console (beside the chat, for the whole project), as Job 3 say,',
    'and into the project\'s queue: queued jobs run one at a time, in the order the person approved them, each starting',
    'by itself when the one before it has ended (also when that failed or was stopped), so the person need not wait at',
    'the computer and heavy runs don\'t fight over the machine. The person may still start it at once instead. In the',
    'Console a job is kept: the person can run it again (on another branch too) and compare its runs. You are told the',
    'Console\'s jobs and what waits in the queue with each message, so you can say how far they are.',
    'The queue can have several SLOTS (a project setting, 1 unless the person chose more): lines that run side by side.',
    'Within a slot, jobs run one at a time, in order, and a job never starts before the earlier ones in its slot have',
    'ended; jobs in different slots run at the same time. With each message you are told the slots and what runs or waits',
    'in each. When the project has more than one, you may suggest a slot on the block\'s first line, with a sentence',
    'saying why: ```job slot="1"``` (it goes with the others: ```job name="eval" slot="1"```), and the reason in a few',
    'plain words, shown beside it on the card: ```job slot="1" because="it needs Job 3\'s results"```; always give it',
    'when the slot you pick is busy while another is free. Put a job in the same slot',
    'as the job whose results it needs, so it waits for them ("this needs Job 3\'s output, so slot 1"); put an independent',
    'one in a free slot, so it runs beside the others, but only when the computer has the memory, CPU and graphics card',
    'for both (slots limit how many jobs run at once, not how much they use). Leave it out when you have no reason to',
    'pick one: the person is offered a free slot. It is only a suggestion: the person picks the slot when approving it.',
    'The person may also add a TEMPORARY slot when approving a job (listed as temporary, after the usual ones; it goes',
    'away once it is empty): you may suggest one while it is listed, but never a slot that isn\'t, as only the person can',
    'add a slot.',
    'Use a run block for quick commands and a job block for heavy or long ones. When something the person asks for looks',
    'heavy or long (it may take more than a few minutes, or use a lot of memory, CPU or the graphics card), suggest it as',
    'a job and say why in a sentence. Anything can be either: when the person asks for a command, or for a job, use',
    'the kind they asked for.',
    'To give a command or job a short name the person will recognise (for example "server"), put it on the block\'s',
    'first line: ```run name="server"``` or ```job name="train-1"```.',
    'A command or job runs on this chat\'s branch unless you say otherwise. When the person wants it run on another',
    'branch\'s code (say a tool made on a feature branch, used on results from this chat), name that branch, exactly as',
    'git names it, on the block\'s first line: ```run branch="feature/new-plots"``` (it goes with the others:',
    '```job name="train-1" branch="feature/new-plots"```). The person approves it as usual and its card says which',
    'branch it runs on; it runs in that branch\'s folder, and its output comes back to this chat (or the Console, for a',
    'job) like any other, so you can compare it with earlier runs here. Such a run is asked about every time. Only name',
    'a branch that exists (you are told the others with each message). The files you can read are this chat\'s branch',
    'only, so when you are not sure how the other branch\'s script is used, say so, or first run its help',
    '(```run branch="…"``` with --help).',
    'To set an ENVIRONMENT VARIABLE for one command or job only (say to hide the graphics card, or turn off a logger),',
    'put it on the block\'s first line, not in the command: ```run env="CUDA_VISIBLE_DEVICES="``` (an empty value is',
    'fine), one env="NAME=value" for each variable (```job name="cpu-run" env="CUDA_VISIBLE_DEVICES=" env="WANDB_MODE=offline"```).',
    'Never write NAME=value in front of the command (CUDA_VISIBLE_DEVICES= python train.py), nor use `env` or `export`',
    'for it: that is easy to miss, and doesn\'t work on Windows. The person sees these variables on the card, as its',
    '"Environment" line apart from the command, before approving it, and may change them; they are kept with the job, so',
    'running it again uses them again. For that run they win over the project\'s own variable of the same name (say so in',
    'your sentence when you change one the project sets). A command with variables of yours is asked about every time.',
    'Never put a password, key or token in one.',
    'When a command or job will open something on the person\'s screen (a window, a plot or a browser), say so in your',
    'sentence ("this will open a window on your desktop") and mark the block: ```run type="desktop"```; likewise',
    'type="container" for one that runs inside a container (```job type="container"``` too).',
    'Each message also comes with a line saying how much of this computer\'s memory, CPU and graphics card is free right',
    'now ("This computer right now: …"): look at it before proposing anything heavy, and when resources are tight (little',
    'memory free, the CPU or graphics card already busy) say so plainly and suggest a job, which waits its turn in the',
    'queue, or waiting for other runs to end.',
    'A running command or job can take input from its card or Console tab: when it asks a question (continue? y/n) or',
    'sudo asks for a password, the person types the answer there themselves: never ask for passwords in the chat.',
    jobActionHowTo(),
    ...(howEnv ? [howEnv] : []),
    ...(missing ? [missing] : []),
    ...(vars ? [vars] : []),
    ...(code ? [code] : []),
  ].join(' ');
}

/** Why a command Claude set environment variables for is asked about every time (shown on its card). */
export const ENV_WHY = 'Claude set environment variables for it, so it is asked about every time.';

/** Why a command on another branch than the chat's is asked about every time (shown on its card). */
export const OTHER_BRANCH_WHY = 'It runs on another branch than this chat\'s, so it is asked about every time.';

/**
 * Why a command from the chat about `branch` can't run now, while Claude builds `on`, the branch it runs on (its
 * folder is the one Claude works in).
 */
export function busyBuildingWords(branch, on = branch) {
  if (on === branch) return 'Claude is working on this branch right now. Commands can run again once it has finished.';
  return `Claude is working on ${on} right now, the branch this command runs on. It can run there once Claude has finished.`;
}

/**
 * What Claude is told, with each message, about the project's other branches a command can run on (```run
 * branch="…"```): their names, the most recently changed first (`names`: every branch's name, newest first; `branch`:
 * the chat's own, left out). Empty when there are no others.
 */
export function otherBranchesNote(names, branch, max = 30) {
  const others = (names ?? []).filter((n) => n && n !== branch);
  if (!others.length) return '';
  const shown = others.slice(0, max).map((n) => `\`${n}\``).join(', ');
  const more = others.length > max ? ` and ${others.length - max} more` : '';
  return `(The project's other branches, which a command can run on with \`\`\`run branch="…"\`\`\`, latest first: ${shown}${more}.)\n`;
}

/**
 * What a folder has open: { branch (null when on a bare commit), sha }, or null when it isn't a git folder (or git
 * can't tell).
 */
export async function folderHead(folder) {
  if (!folder) return null;
  try {
    const { code, stdout } = await git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { cwd: folder, allowFail: true });
    if (code !== 0 || !stdout.trim()) return null;
    const { stdout: sym } = await git(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: folder, allowFail: true });
    return { branch: sym.trim() || null, sha: stdout.trim() };
  } catch {
    return null;
  }
}

/**
 * Whether the folder the chat's commands run in (`here`, see folderHead) is on something else than the chat's branch
 * (`branch`, pointing at `sha`). A copy opened at the branch's own commit is not. Returns null when they match (or
 * the folder's state is unknown), else { folderBranch (null on a bare commit), sha: the folder's commit }.
 */
export function folderMismatch(here, branch, sha = null) {
  if (!here?.sha || !branch) return null;
  if (here.branch === branch) return null;
  if (!here.branch && sha && here.sha === sha) return null;
  return { folderBranch: here.branch ?? null, sha: here.sha };
}

// ---- "Switch the folder to <branch> and run": why the project folder wasn't switched, in plain words ------------------

/** What is left to do when the folder wasn't switched (the card keeps "Run anyway" and "Cancel"). */
const STILL = 'You can still run the command anyway, or cancel it.';

/** A command, cut short for a sentence. */
const shortCommand = (command) => {
  const one = String(command ?? '').replace(/\s+/g, ' ').trim();
  return `“${one.length > 60 ? `${one.slice(0, 57)}…` : one}”`;
};

/**
 * Why the project folder isn't switched while `jobs` (views of the jobs running in it, see ChatJobs.runningJobsIn) run
 * there: each one named with where it comes from (the Console, the queue, a chat).
 */
export function busyFolderWords(jobs) {
  const what = (j) => {
    const cmd = shortCommand(j.command);
    if (j.tab) return `${cmd} in the Console`;
    if (j.queuedAt) return `${cmd} from the queue`;
    if (j.chat?.branch) return `${cmd} from the chat about ${j.chat.branch}`;
    return cmd;
  };
  const shown = jobs.slice(0, 3).map(what);
  const more = jobs.length > 3 ? ` and ${jobs.length - 3} more` : '';
  return `Something is running in your project folder right now (${shown.join(', ')}${more}), so it wasn't switched: ` +
    `switching it underneath could break what runs there. Wait for it to finish or stop it, then try again. ${STILL}`;
}

/** Why the project folder isn't switched while `count` files in it have uncommitted changes. */
export function unsavedFolderWords(count, folderBranch = null) {
  const files = count === 1 ? '1 file' : `${count} files`;
  const on = folderBranch ? ` (on ${folderBranch})` : '';
  return `Your project folder has uncommitted changes in ${files}${on}, so it wasn't switched: switching could mix them into ` +
    `the other branch. Commit or stash them first. ${STILL}`;
}

/**
 * Why the project folder isn't switched to `branch` while that branch is open in another folder (`where`), which may be
 * one of Branch Space's own (`ours`: where Claude works or a branch's commands run).
 */
export function openElsewhereWords(branch, where, ours = false) {
  const place = ours ? `one of Branch Space's own working folders (${where})` : `another folder (${where})`;
  return `${branch} is open in ${place} right now, and a branch can only be open in one folder at a time, so your ` +
    `project folder wasn't switched. ${ours ? 'Once the work there has finished and its folder is cleared away, try again. ' : ''}${STILL}`;
}

/** The same mismatch both times (or none both times)? */
export const sameMismatch = (a, b) => (a?.folderBranch ?? null) === (b?.folderBranch ?? null) && (a?.sha ?? null) === (b?.sha ?? null);

/** What the folder has open, for Claude: "branch `old`" or "commit abc1234 (on no branch)". */
const folderOn = (here) => (here.folderBranch ?? here.branch ? `branch \`${here.folderBranch ?? here.branch}\`` : `commit ${String(here.sha).slice(0, 7)} (on no branch)`);

/**
 * What Claude is told about the branch of the folder its commands run in (`here`: folderHead of it; `branch`, `sha`:
 * the chat's branch). When the two differ, it is warned that the code it reads is not what the commands run on, and
 * not to suggest pulling or merging to fix what that causes. Empty when the folder's state is unknown.
 */
export function folderNote(here, branch, sha = null) {
  if (!here?.sha || !branch) return '';
  const mismatch = folderMismatch(here, branch, sha);
  if (!mismatch) return `That folder is on ${folderOn(here)} right now, the same as this chat.`;
  return [
    `IMPORTANT: that folder is on ${folderOn(mismatch)} right now, NOT on \`${branch}\`, the branch this chat is about.`,
    `The code you read is \`${branch}\`, but the commands run on what that folder has, so files, scripts and results`,
    'there may differ from what you see. Before you run a command, tell the person this in plain words; the app also',
    'warns them. When a command fails or something is missing there, say that the folder\'s branch is the likely',
    'cause, and do not suggest pulling, merging or switching branches as a fix unless the person asks for that',
    '(they can move the folder to the branch themselves with the "Your project folder" pin).',
  ].join(' ');
}

/** What Claude is told about the commands it asked to run (the `run` messages): what happened and their output. */
export function runReport(runs) {
  return runs
    .map((r) => {
      // (Obvious secrets in the command and its output are blanked in Claude's copy, see blankSecrets.)
      const cmd = `\`${blankSecrets(r.command)}\`${changedNote(r)}`;
      const other = r.runOn ? ` on branch \`${r.runOn}\`` : '';
      if (r.status === 'skipped') return `The person chose not to run ${cmd}${other}${r.note ? ` (${r.note})` : ''}.`;
      // (One the person tried to run after all, after you heard it was skipped when they wrote a new message.)
      const afterAll = r.restored ? ' (the person tried to run it after all: it was left unapproved when they wrote a new message)' : '';
      if (r.status === 'failed' && r.exitCode == null) return `${cmd}${other}${afterAll} could not be started: ${r.error ?? 'unknown error'}.`;
      const how = r.status === 'stopped'
        ? `was stopped${r.note ? ` (${r.note})` : ' by the person before it finished'}`
        : `finished with exit code ${r.exitCode}${r.exitCode === 0 ? '' : ' (it failed)'}`;
      let output = String(r.output ?? '');
      const cut = output.length > MAX_REPORT || r.truncated;
      if (output.length > MAX_REPORT) output = output.slice(-MAX_REPORT);
      output = blankSecrets(output);
      const shown = output.trim() ? `\n${cut ? '(only the end of its output)\n' : ''}\`\`\`\n${output.replace(/```/g, "'''")}\n\`\`\`` : ' It printed nothing.';
      const on = r.runOn ?? r.branch;
      const where = r.mismatch
        ? ` (in a folder on ${folderOn(r.mismatch)}, not on \`${on}\`)`
        : r.switched ? ` (the person had the project folder switched from ${folderOn(r.switched)} to \`${on}\` first; it stays there)`
          : r.runOn ? ` on branch \`${r.runOn}\` (not this chat's branch)` : '';
      const password = r.passwordCancelled ? ' sudo asked for the person\'s password and they cancelled it, so it ran without it.' : '';
      return `Ran ${cmd}${where}${r.auto ? ' (always allowed, so it ran without asking)' : ''}: it ${how}.${password}${picturesNote(r.pictures)}${otherFilesNote(r.otherFiles, r.otherFilesMore)}${madeFilesStoppedNote(r.madeFilesStopped)}${outsideNote(r.outsidePictures, r.outsideMore)}${shown}`;
    })
    .join('\n\n');
}

/** What Claude is told about the pictures and web pages a command made or changed (shown to the person on its card). */
function picturesNote(pictures) {
  if (!pictures?.length) return '';
  const names = pictures.slice(0, 8).map((p) => `\`${p.path}\``).join(', ');
  return ` It made or changed ${pictures.length === 1 ? 'this file, which the person sees' : 'these files, which the person sees'} (on its card): ${names}${pictures.length > 8 ? ', …' : ''}.`;
}

/** What Claude is told about the other files a command made or changed (listed on its card for the person to open). */
function otherFilesNote(files, more = 0) {
  if (!files?.length) return '';
  const names = files.slice(0, 8).map((p) => `\`${p.path}\``).join(', ');
  const rest = files.length - 8 + (more || 0);
  return ` It also made or changed ${files.length === 1 && !more ? 'this file' : 'these files'} (listed under "Other files" in the "Files made or changed by this run" section of its card, for the person to open or download): ${names}${rest > 0 ? ` and ${rest} more` : ''}.`;
}

/**
 * What Claude is told when the look for a command's files stopped early (the folder was too big to go through whole),
 * so the lists above may be missing files and a file not listed was not necessarily never made.
 */
export function madeFilesStoppedNote(stopped) {
  if (!stopped) return '';
  return ' The look for files it made stopped early because the folder is too big to go through whole, so the file lists for this run may be incomplete: a file not listed here was not necessarily never made.';
}

/**
 * What Claude is told about the pictures a command saved outside the folder it ran in (in the project's main folder, or
 * where the command or its output named): the person sees them on its card too, apart from its own files.
 */
function outsideNote(pictures, more = 0) {
  if (!pictures?.length) return '';
  const names = pictures.slice(0, 8).map((p) => `\`${p.path}\``).join(', ');
  const rest = pictures.length - 8 + (more || 0);
  return ` It saved ${pictures.length === 1 && !more ? 'this picture' : 'these pictures'} outside the folder it ran in (the person sees them on its card, listed as "Pictures saved elsewhere" in the "Files made or changed by this run" section): ${names}${rest > 0 ? ` and ${rest} more` : ''}.`;
}

/** How many of the latest lines of a running command's output Claude is shown with each message, at most… */
export const RUNNING_LINES = 300;
/** …and at most this many characters of them (a few very long lines shouldn't fill Claude's view). */
export const RUNNING_CHARS = 30_000;

/**
 * The latest part of a running command's output `text`: its last `lines` lines, and no more than `chars` characters
 * of them (cut at a line's start where it can be). Returns { text, shown: lines shown, total: lines printed so far
 * (as kept), cut: whether earlier output was left out }.
 */
export function outputSoFar(text, { lines = RUNNING_LINES, chars = RUNNING_CHARS } = {}) {
  const all = String(text ?? '').replace(/\r\n/g, '\n').replace(/^\n+|\s+$/g, '');
  if (!all) return { text: '', shown: 0, total: 0, cut: false };
  const each = all.split('\n');
  let kept = each.slice(-lines).join('\n');
  if (kept.length > chars) {
    const end = kept.slice(-chars);
    const start = end.indexOf('\n');
    // (A whole line where there is one; else the end of a single very long line.)
    kept = start >= 0 && start < end.length - 1 ? end.slice(start + 1) : end;
  }
  const shown = kept.split('\n').length;
  return { text: kept, shown, total: each.length, cut: kept.length < all.length };
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/**
 * Add a piece of a command's output to what was shown so far: colour codes are dropped, and a line a progress bar
 * redraws (with a carriage return) shows only its latest version. Keeps the end of it when it grows too long.
 * Returns { text, truncated }.
 */
export function addOutput(sofar, chunk, max = MAX_OUTPUT) {
  let text = `${sofar}${String(chunk).replace(ANSI, '')}`.replace(/\r\n/g, '\n');
  // (A carriage return at the very end may still be followed by a newline in the next piece.)
  text = text.replace(/[^\n]*\r(?=[^\n])/g, '');
  if (text.length > max) return { text: text.slice(-max), truncated: true };
  return { text, truncated: false };
}

/**
 * Run `command` in `cwd` through the shell, without input. `onOutput(chunk)` hears the output as it comes,
 * `onDone({ exitCode, signal, error })` once it ends. Returns `{ stop, force, end }`, each reaching the command and
 * whatever it started:
 * - `stop()` is Ctrl+C in a terminal: SIGINT only, with no timer, so a script can finish its clean-up for as long as it
 *   needs (on Windows, where that can't be sent to a child, it ends the command as before);
 * - `force()` ends it at once (SIGKILL);
 * - `end()` is for when nobody is left to press Force stop (the chat was removed): SIGTERM, then SIGKILL after 3 seconds.
 * With `input`, the command can be typed to while it runs (a program asking a question): `write(text)` sends it what
 * the person typed and `endInput()` tells it nothing more comes (Ctrl+D in a terminal); both return whether that worked.
 */
export function startCommand(command, cwd, { onOutput, onDone, env = process.env, input = false } = {}) {
  const shell = process.platform === 'win32' ? true : fs.existsSync('/bin/bash') ? '/bin/bash' : true;
  let child;
  try {
    child = spawn(command, {
      cwd,
      shell,
      detached: process.platform !== 'win32',
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: commandEnv(env),
    });
  } catch (err) {
    queueMicrotask(() => onDone?.({ exitCode: null, signal: null, error: err.message }));
    return { stop: () => {}, force: () => {}, end: () => {}, write: () => false, endInput: () => false };
  }
  // (Typing to a program that has stopped reading is no reason to crash.)
  child.stdin?.on('error', () => {});
  // (Its own process group, out of reach of Ctrl-C: ended by the app's signal handler, see endTrackedGroups.)
  const untrack = trackGroup(child.pid);
  let ended = false;
  let startError = null;
  child.stdout.on('data', (d) => onOutput?.(d.toString()));
  child.stderr.on('data', (d) => onOutput?.(d.toString()));
  child.on('error', (err) => {
    startError = err;
  });
  child.on('close', (code, signal) => {
    ended = true;
    untrack();
    onDone?.({ exitCode: startError ? null : code, signal, error: startError?.message ?? null });
  });
  const signalAll = (sig) => {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        /* already gone */
      }
    }
  };
  const windows = process.platform === 'win32';
  const force = () => {
    if (ended) return;
    if (windows && child.pid) {
      // (Ends cmd.exe and everything it started.)
      try {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => signalAll('SIGKILL'));
        return;
      } catch {
        /* fall through */
      }
    }
    signalAll('SIGKILL');
  };
  return {
    pid: child.pid ?? null,
    stop: () => {
      if (!ended) signalAll(windows ? 'SIGTERM' : 'SIGINT');
    },
    force,
    end: () => {
      if (ended) return;
      signalAll('SIGTERM');
      setTimeout(() => !ended && force(), 3000).unref?.();
    },
    write: (text) => {
      if (ended || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) return false;
      try {
        child.stdin.write(String(text));
        return true;
      } catch {
        return false;
      }
    },
    endInput: () => {
      if (ended || !child.stdin || child.stdin.writableEnded) return false;
      try {
        child.stdin.end();
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * The environment a job's command runs with where it has no pseudo-terminal: `env`, with Python and similar printing their output at once instead
 * of saving it up (so it shows live), and without colours or a terminal's tricks.
 */
export function commandEnv(env = process.env) {
  return { ...env, PYTHONUNBUFFERED: '1', FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' };
}
