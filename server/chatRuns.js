import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { git } from './git.js';
import { chatEnvNote } from './projectEnv.js';
import { HIDDEN, blankSecrets } from './secrets.js';

// The chat can run a project's existing scripts and commands for the person, but only after they approve each one
// (or chose "Always allow" for that exact command). Claude never runs anything itself: it writes a ```run block
// in its reply, the app shows it to the person, runs it in the project's folder in a console of its own (see
// consoles.js) and hands the output back to Claude.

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
 * Take the commands Claude asked to run (```run blocks, one command each) out of its reply.
 * Returns { text: the reply without them, commands: [string] }.
 */
export function takeRuns(reply) {
  const commands = [];
  const runs = [];
  const text = String(reply ?? '').replace(/```(?:run|command)([ \t][^\n]*)?\n([\s\S]*?)(?:```|$)/g, (whole, info, body) => {
    const command = body.split('\n').map((l) => l.trim()).filter(Boolean).join('\n').replace(/^\$\s+/, '');
    if (!command || command.length > MAX_COMMAND) return whole;
    commands.push(command);
    runs.push({ command, console: consoleAsked(info), type: typeAsked(info) });
    return '';
  });
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), commands, runs };
}

/** The console a run block names (```run console="server"```, or console=tests), or null. */
export function consoleAsked(info) {
  const m = /\bconsole\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(String(info ?? ''));
  const name = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return name || null;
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
 * the project's code runs, from effectiveEnv() in projectEnv.js, so the commands run as a task would run them).
 */
export function runHowTo({ where = 'the project folder', env = null } = {}) {
  const howEnv = chatEnvNote(env);
  return [
    `You can also run the project's existing scripts and commands for the person; they run in ${where}. You cannot run`,
    'anything yourself: when the person asks you to run a script or command (or clearly agrees to your offer), put',
    'it in this block in your reply, one command per block, on one line:',
    '\n```run\n<the command, for example: python position_search.py --limit 10>\n```\n',
    'The app shows the person the exact command and runs it only if they approve it; you then get its output in the',
    'next message, so do not guess or make up the result, and say in a sentence what the command will do.',
    'Only run scripts and commands that already exist in the project: look for the script first and check how it is',
    'meant to be used. Never write a new script, never pass code right in the command (such as python -c or node -e),',
    'and never create, change or delete files to make a command work: if something is missing, explain what and',
    'offer a task instead. Do not run commands that delete or change the project\'s files, install software or send',
    'things to other computers unless the person asks for exactly that.',
    'Each approved command runs in one of this chat\'s own consoles, shown as tabs in a panel beside the chat: each is a',
    'real terminal, which the person watches live and also types their own commands into (the pictures a command makes',
    'show in the chat, and the web pages it makes or the servers it starts are links there that the person can open); the',
    'chat stays open meanwhile, so the person may write to you while it runs. A command goes to the console tab the person',
    'has open, unless something still runs there (a server, say) or the person has started typing a command line there:',
    'then to a free tab of this chat or a new one, so it never waits, interrupts or types over theirs. When the person asks',
    'for a particular console (for example "run it in the server console"), name it on the block\'s first line:',
    '```run console="server"```; a name this chat has no console for opens a new console with that name. Each console has a type, shown to the person as a label: terminal',
    '(ordinary commands), desktop (a command that opens a window, a plot or a browser on the person\'s own screen) or',
    'container (commands run inside a container). When a command will open something on the person\'s screen, say so in',
    'your sentence ("this will open a window on your desktop") and mark the block: ```run type="desktop"```; likewise',
    'type="container" for one that runs inside a container. If a command uses sudo (or ssh) and it asks for a password, the',
    'person types it into the console themselves: never ask for passwords in the chat.',
    ...(howEnv ? [howEnv] : []),
  ].join(' ');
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
      if (r.status === 'skipped') return `The person chose not to run ${cmd}${r.note ? ` (${r.note})` : ''}.`;
      if (r.status === 'failed' && r.exitCode == null) return `${cmd} could not be started: ${r.error ?? 'unknown error'}.`;
      const how = r.status === 'stopped'
        ? `was stopped${r.note ? ` (${r.note})` : ' by the person before it finished'}`
        : `finished with exit code ${r.exitCode}${r.exitCode === 0 ? '' : ' (it failed)'}`;
      let output = String(r.output ?? '');
      const cut = output.length > MAX_REPORT || r.truncated;
      if (output.length > MAX_REPORT) output = output.slice(-MAX_REPORT);
      output = blankSecrets(output);
      const shown = output.trim() ? `\n${cut ? '(only the end of its output)\n' : ''}\`\`\`\n${output.replace(/```/g, "'''")}\n\`\`\`` : ' It printed nothing.';
      const where = r.mismatch ? ` (in a folder on ${folderOn(r.mismatch)}, not on \`${r.branch}\`)` : '';
      const password = r.passwordCancelled ? ' sudo asked for the person\'s password and they cancelled it, so it ran without it.' : '';
      return `Ran ${cmd}${where}${r.auto ? ' (always allowed, so it ran without asking)' : ''}: it ${how}.${password}${picturesNote(r.pictures)}${shown}`;
    })
    .join('\n\n');
}

/** What Claude is told about the pictures and web pages a command made or changed (shown to the person in its console). */
function picturesNote(pictures) {
  if (!pictures?.length) return '';
  const names = pictures.slice(0, 8).map((p) => `\`${p.path}\``).join(', ');
  return ` It made or changed ${pictures.length === 1 ? 'this file, which the person sees' : 'these files, which the person sees'} (pictures in the chat, pages from its console): ${names}${pictures.length > 8 ? ', …' : ''}.`;
}

/** How long something took, in words for Claude ("3 min"). */
const took = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};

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

/**
 * What Claude is told, with a message, about the commands from this chat still running in their consoles
 * (`consoles`: as Consoles keeps them; `now`: the time): which, for how long, whether sudo waits for the password, and
 * the latest part of their output so far (see outputSoFar), clearly marked as still running. Empty when none runs.
 */
export function runningNote(consoles = [], now = Date.now(), { lines = RUNNING_LINES, chars = RUNNING_CHARS } = {}) {
  if (!consoles.length) return '';
  const each = consoles.map((c) => {
    const so = outputSoFar(c.output ?? c.tail, { lines, chars });
    // (Output older than what the console keeps is gone already: then the line count is only of what is kept.)
    const earlier = so.cut || c.truncated;
    const which = !earlier ? `All of its output so far (${so.total} ${so.total === 1 ? 'line' : 'lines'}), the command still running:`
      : `The latest ${so.shown} ${so.shown === 1 ? 'line' : 'lines'} of its output so far (earlier output left out${c.truncated ? '' : `; ${so.total} lines in all`}), the command still running:`;
    const end = so.text ? `\n${which}\n\`\`\`\n${blankSecrets(so.text).replace(/```/g, "'''")}\n\`\`\`` : ' It has printed nothing yet.';
    const waits = c.password ? ' It is waiting for the person to type the password sudo asked for.' : '';
    const later = c.kind === 'later' ? ' (it was set up in this chat to run by itself)' : '';
    return `STILL RUNNING: \`${blankSecrets(c.command)}\`${later} has been running for ${took(now - (c.startedAt ?? now))}${c.stopping ? ' (the person asked it to stop; it is finishing up)' : ''}.${waits}${picturesNote(c.pictures)}${end}`;
  });
  return [
    `(Still running in ${consoles.length === 1 ? 'a console' : 'consoles'}, started from this chat; the person can see ${consoles.length === 1 ? 'it' : 'them'} live and chat with you meanwhile.`,
    'This is its output up to the moment of this message, not its end: if the person asks how it is going, judge from it whether it looks healthy',
    '(errors, warnings, numbers going wrong, no progress) and say so in plain words.',
    'When one finishes you get its full output and how it ended. Do not ask to run it again while it runs.',
    `${each.join('\n\n')})\n`,
  ].join(' ');
}

/**
 * What the person's message keeps about the commands whose output so far Claude was shown with it (`consoles`: as
 * runningNote takes them), so the chat can say so under it: { sawRunning: [{ command, lines }] }, or {} when none ran.
 */
export function sawRunning(consoles = [], { lines = RUNNING_LINES, chars = RUNNING_CHARS } = {}) {
  if (!consoles.length) return {};
  return { sawRunning: consoles.map((c) => ({ command: blankSecrets(c.command), lines: outputSoFar(c.output ?? c.tail, { lines, chars }).shown })) };
}

/**
 * What Claude is told with a message about the chat's consoles (`terminals`: each { name, running: the run going on
 * in it, or null }): their names and what runs in each, so the person can say "run it in the server console". ''
 * when the chat has only its first console and nothing runs there.
 */
export function consolesNote(terminals = [], now = Date.now()) {
  const typed = (t) => (t.type && t.type !== 'terminal');
  if (!terminals.length || (terminals.length === 1 && !terminals[0].running && !typed(terminals[0]))) return '';
  const each = terminals.map((t) => {
    const r = t.running;
    const kind = t.type === 'desktop' ? ' (a desktop console: its commands use the person\'s screen)' : t.type === 'container' ? ' (a container console: its commands run inside a container)' : '';
    // (The person's own command is named only where they let Claude see that console; else just that it is busy.)
    const busy = !r ? 'free' : r.hidden ? `busy: the person is running something of their own there (for ${took(now - (r.startedAt ?? now))})` : `running \`${blankSecrets(r.command)}\` for ${took(now - (r.startedAt ?? now))}${r.own ? ' (the person typed it themselves)' : ''}`;
    return `"${t.name}"${kind}: ${busy}`;
  });
  return `(This chat's consoles, where approved commands run: ${each.join('; ')}.)\n`;
}

/**
 * What Claude is told about the commands the person typed themselves into the chat's consoles, only from those where
 * "Let Claude see what I run here" is on (`shared`: each { name, runs }, see Consoles.ownFor): each command, where it
 * ran, how it ended and the end of its output (obvious secrets blanked), so "I ran X and it failed, why?" can be
 * answered. '' when there is nothing to tell.
 */
export function ownNote(shared = [], now = Date.now()) {
  const withRuns = shared.filter((t) => t.runs?.length);
  if (!withRuns.length) return '';
  const how = (r) => {
    const time = took((r.endedAt ?? now) - (r.startedAt ?? now));
    if (r.status === 'running') return `still running (for ${time})${r.waitsForPassword ? ', waiting for the person to type the password sudo asked for' : ''}`;
    if (r.status === 'done') return `finished fine after ${time}`;
    if (r.status === 'stopped') return `was stopped after ${time}${r.note ? ` (${r.note})` : ''}`;
    if (r.exitCode == null) return `could not run${r.error ? `: ${r.error}` : ''}`;
    return `failed with exit code ${r.exitCode} after ${time}`;
  };
  const each = withRuns.map((t) => {
    const runs = t.runs.map((r) => {
      const out = blankSecrets(String(r.output ?? '').trim());
      const shown = out ? `\n\`\`\`\n${r.cut ? '…' : ''}${out.replace(/```/g, "'''")}\n\`\`\`` : ' It printed nothing.';
      return `\`${blankSecrets(r.command)}\`${r.here ? ` (in ${r.here})` : ''}: ${how(r)}.${shown}`;
    });
    return `In the console "${t.name}", oldest first:\n${runs.join('\n\n')}`;
  });
  return [
    '(The person typed these commands themselves into this chat\'s consoles, where they let you see what they run.',
    'You did not run them and cannot type into them; if they ask about one (why it failed, say), this is what happened.',
    `Passwords they typed are never shown here, and obvious secrets are blanked as ${HIDDEN}.\n\n${each.join('\n\n')})\n`,
  ].join(' ');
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
  let ended = false;
  let startError = null;
  child.stdout.on('data', (d) => onOutput?.(d.toString()));
  child.stderr.on('data', (d) => onOutput?.(d.toString()));
  child.on('error', (err) => {
    startError = err;
  });
  child.on('close', (code, signal) => {
    ended = true;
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
 * The environment a console's command runs with: `env`, with Python and similar printing their output at once instead
 * of saving it up (so it shows live), and without colours or a terminal's tricks, which a console can't show.
 */
export function commandEnv(env = process.env) {
  return { ...env, PYTHONUNBUFFERED: '1', FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' };
}
