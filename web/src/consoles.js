// Consoles on the page: one terminal-like view per branch (the main line too), and more when the person opens them
// (see server/consoles.js). Each shows, in order, the commands approved in that branch's chats (or set up there to run
// by itself later) with their live output, notes such as "work from another branch was added here", and, in the
// branch's first console, the steps Claude took while building the branch, folded so it isn't a firehose. These are
// the plain-words, list and timeline helpers for Consoles.jsx. ("Runs" are the commands; "terminals" the consoles.)
import { duration } from './chatRun.js';

/** A running command counts as long-running after this long: the list marks it, with Stop at hand. */
export const LONG_MS = 10 * 60 * 1000;
/** Whether console `c` has been running for long (see LONG_MS). */
export function isLong(c, now = Date.now()) {
  return c?.status === 'running' && now - (c.startedAt ?? now) >= LONG_MS;
}

/** How many commands run in consoles right now. */
export const runningCount = (list = []) => list.filter((c) => c.status === 'running').length;

/**
 * What console `c` is doing, in plain words: { state, tone } (tone: running, asking, ok, failed or off). `asking`: sudo
 * waits for the person's password.
 */
export function consoleState(c, now = Date.now()) {
  const took = c.startedAt != null ? duration((c.endedAt ?? now) - c.startedAt) : '';
  switch (c.status) {
    case 'running':
      if (c.password) return { state: 'Waiting for your password', tone: 'asking' };
      if (c.stopping) return { state: `Stopping… finishing up (${took})`, tone: 'running' };
      return { state: `Running for ${took}`, tone: 'running' };
    case 'done':
      return { state: `Finished in ${took}`, tone: 'ok' };
    case 'failed':
      if (c.exitCode == null) return { state: c.error ? `Could not run: ${c.error}` : 'Could not be started', tone: 'failed' };
      return { state: `Ended with a problem (error code ${c.exitCode}) after ${took}`, tone: 'failed' };
    case 'stopped':
      return { state: `Stopped${c.note ? `: ${c.note}` : ''} after ${took}`, tone: 'off' };
    default:
      return { state: '', tone: 'off' };
  }
}

/**
 * Where the console's command came from, and whether its chat can be gone back to: `{ words, how, chatId }`, `how`
 * being 'open' (it is the chat on show about that branch), 'closed' (among the closed chats: going back reopens it)
 * or 'gone' (that chat was deleted). `chats`: the chats by branch; `archive`: the closed ones.
 */
export function consoleChat(c, chats = {}, archive = []) {
  const branch = c?.chat?.branch ?? c?.branch ?? null;
  const chatId = c?.chat?.id ?? null;
  const later = c?.kind === 'later';
  const words = branch
    ? `${later ? 'Set up in' : 'Started from'} the chat about ${branch}${later ? ' to run by itself' : ''}`
    : 'Started from a chat';
  if (!branch) return { words, how: 'gone', chatId, branch };
  if (!chatId || chats[branch]?.id === chatId) return { words, how: 'open', chatId, branch };
  if (archive.some((a) => a.id === chatId)) return { words: `${words} (an earlier chat)`, how: 'closed', chatId, branch };
  return { words: `${words} (that chat was closed for good)`, how: 'gone', chatId, branch };
}

/** The list with console `c` added or brought up to date (from a live update). */
export function withConsole(list = [], c) {
  if (!c?.id) return list;
  const at = list.findIndex((x) => x.id === c.id);
  if (at < 0) return [c, ...list];
  const next = list.slice();
  next[at] = c;
  return next;
}

/** The list without console `id`. */
export const withoutConsole = (list = [], id) => list.filter((c) => c.id !== id);

/**
 * The whole output of a console, kept up to date from its live updates (`c`: with only the end of its output, `tail`,
 * and its full length, `outputSize`), given what is known already (`known`). Returns the new text, or null when the
 * update doesn't follow on from what is known (its start was cut off, or too much came at once): then the whole
 * output has to be fetched again.
 */
export function followOutput(known, c) {
  if (known == null || c?.tail == null || c.outputSize == null) return null;
  if (c.truncated) return null;
  const grew = c.outputSize - known.length;
  if (grew < 0 || grew > c.tail.length) return null;
  if (grew === 0) return known;
  return known + c.tail.slice(c.tail.length - grew);
}

/** The address of console `id`'s picture or page `file` (its path in the folder), changing when the file does. */
export function consoleFilePath(id, file) {
  const enc = String(file.path).split('/').map(encodeURIComponent).join('/');
  return `/api/consoles/${encodeURIComponent(id)}/files/${enc}?v=${file.mtime ?? 0}`;
}

// ---- the type of a console -----------------------------------------------------------------------------------------

/** What the person can pick for a console's type; "auto" lets it follow the commands that run there. */
export const TYPE_CHOICES = [
  { value: 'terminal', label: 'Terminal' },
  { value: 'desktop', label: 'Desktop' },
  { value: 'container', label: 'Container' },
  { value: 'auto', label: 'By itself' },
];

/** A console's type: 'terminal' (the default), 'desktop' or 'container'. */
export function typeOf(t) {
  return t?.type === 'desktop' || t?.type === 'container' ? t.type : 'terminal';
}

/** The label of a type and what it means, in plain words. */
export function typeWords(type) {
  if (type === 'desktop') return { label: 'Desktop', title: 'Commands here use your computer\'s screen, for example to open a window or a plot.' };
  if (type === 'container') return { label: 'Container', title: 'Commands here run inside a container, not directly on your computer.' };
  return { label: 'Terminal', title: 'Commands here run normally in the branch\'s folder.' };
}

/**
 * The line to show where a command runs, when that isn't an ordinary terminal: `when` is 'will' (before it runs),
 * 'now' (while it runs) or 'was' (after). Null for a terminal. The console never shows the desktop itself, it only says
 * to look at the screen.
 */
export function typeNote(type, when = 'now') {
  if (type === 'desktop') {
    if (when === 'will') return 'This will use your desktop: look at your screen once it runs.';
    if (when === 'was') return 'This used your desktop.';
    return 'This is using your desktop: look at your screen.';
  }
  if (type === 'container') {
    if (when === 'will') return 'This will run inside a container, not directly on your computer.';
    if (when === 'was') return 'This ran inside a container.';
    return 'This is running inside a container, not directly on your computer.';
  }
  return null;
}

/** The button's words: how many consoles run (and whether one waits for a password). */
export function consolesButtonText(list = []) {
  const n = runningCount(list);
  if (list.some((c) => c.status === 'running' && c.password)) return 'Consoles · password needed';
  return n ? `Consoles · ${n} running` : 'Consoles';
}

// ---- the consoles of each branch -------------------------------------------------------------------------------

/** The name of a branch's first console, as the server gives it (see FIRST_NAME in server/consoles.js). */
export const FIRST_NAME = 'Console';
/** A console needs about this much width; on a computer two or three are shown side by side, beyond that tabs. */
export const PANE_WIDTH = 360;
export const MAX_SIDE_BY_SIDE = 3;

/** The list of consoles with console `t` added or brought up to date (from a live update). */
export function withTerminal(list = [], t) {
  if (!t?.id) return list;
  const at = list.findIndex((x) => x.id === t.id);
  if (at < 0) return [...list, t];
  const next = list.slice();
  next[at] = t;
  return next;
}

/** The list without console `id`. */
export const withoutTerminal = (list = [], id) => list.filter((t) => t.id !== id);

/**
 * The open consoles of `branch`, its first one first. A branch whose first console the server hasn't made yet (nothing
 * happened there) still shows one: `{ id: null, branch, name: 'Console', first: true }`.
 */
export function branchTerminals(terminals = [], branch) {
  const open = terminals
    .filter((t) => t.branch === branch && !t.gone)
    .sort((a, b) => Number(!!b.first) - Number(!!a.first) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  return open.length ? open : [{ id: null, branch, name: FIRST_NAME, first: true, notes: [], createdAt: 0 }];
}

/** The commands shown in console `t` (oldest first). */
export const terminalRuns = (t, runs = []) => (t?.id ? runs.filter((r) => r.terminal === t.id).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)) : []);

/** The command still running in console `t`, or null. */
export const terminalBusy = (t, runs = []) => terminalRuns(t, runs).find((r) => r.status === 'running') ?? null;

/** Whether a command is still running on `branch`, in any of its consoles (asked before merging into it). */
export const runningOn = (branch, runs = []) => runs.filter((r) => r.status === 'running' && r.branch === branch);

/** The question asked before merging into a branch where something still runs: { title, text }. */
export function runningMergeWords(target, defaultBranch, running = []) {
  const where = target === defaultBranch ? 'the main line' : target;
  const what = running.length === 1 ? 'A command is' : `${running.length} commands are`;
  return {
    title: `${what} still running on ${where}`,
    text: `${what} still running on ${where}. Merge anyway, or wait until ${running.length === 1 ? 'it finishes' : 'they finish'}?`,
  };
}

/**
 * The consoles in the Consoles list's three parts: `running` (something runs in them, with what), `open` (idle consoles
 * of branches still here, newest activity first) and `earlier` (consoles of branches merged and closed, or removed).
 * Each item is { t, busy, last } (`last`: when something last happened there).
 */
export function terminalGroups(terminals = [], runs = []) {
  const items = terminals.map((t) => {
    const own = terminalRuns(t, runs);
    const busy = own.find((r) => r.status === 'running') ?? null;
    const last = Math.max(t.createdAt ?? 0, ...own.map((r) => r.endedAt ?? r.startedAt ?? 0), ...(t.notes ?? []).map((n) => n.at ?? 0));
    return { t, busy, last, count: own.length };
  });
  const byLast = (a, b) => b.last - a.last;
  return {
    running: items.filter((i) => i.busy).sort((a, b) => (a.busy.startedAt ?? 0) - (b.busy.startedAt ?? 0)),
    open: items.filter((i) => !i.busy && !i.t.gone).sort(byLast),
    earlier: items.filter((i) => !i.busy && i.t.gone).sort(byLast),
  };
}

/** How many consoles fit side by side in `width` pixels (one on a phone): 1 to MAX_SIDE_BY_SIDE. */
export function sideBySide(width, phone = false) {
  if (phone || !width) return 1;
  return Math.max(1, Math.min(MAX_SIDE_BY_SIDE, Math.floor(width / PANE_WIDTH)));
}

/**
 * Which consoles to show at once (`shown`), and whether as tabs: all side by side when they fit (`cols`), else tabs
 * with only the chosen one (`active`, by default the first) shown.
 */
export function consoleLayout(list = [], active = null, cols = 1) {
  const pick = list.find((t) => t.id === active) ?? list[0] ?? null;
  if (list.length <= cols) return { tabs: false, shown: list, active: pick?.id ?? null };
  return { tabs: true, shown: pick ? [pick] : [], active: pick?.id ?? null };
}

// ---- what a console shows, in order --------------------------------------------------------------------------------

/** Tools that read or search rather than run something: quiet steps, folded together (see consoleEntries). */
const READS = new Set(['Read', 'NotebookRead', 'LS']);
const SEARCHES = new Set(['Grep', 'Glob', 'WebSearch', 'WebFetch', 'ToolSearch']);
const CHANGES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** A step of Claude's that only reads, searches or edits: shown folded with its neighbours, not on a line of its own. */
export const isQuietStep = (step) => step?.kind === 'ran' && !step.command;

/** The one quiet line for a run of such steps, e.g. "looked at 12 files, searched 3 times". */
export function quietSummary(steps = []) {
  let read = 0;
  let searched = 0;
  let changed = 0;
  let other = 0;
  for (const s of steps) {
    if (READS.has(s.tool)) read++;
    else if (SEARCHES.has(s.tool)) searched++;
    else if (CHANGES.has(s.tool)) changed++;
    else other++;
  }
  const parts = [];
  if (read) parts.push(`looked at ${read === 1 ? '1 file' : `${read} files`}`);
  if (searched) parts.push(`searched ${searched === 1 ? 'once' : `${searched} times`}`);
  if (changed) parts.push(`changed ${changed === 1 ? '1 file' : `${changed} files`}`);
  if (other) parts.push(`${other === 1 ? '1 other step' : `${other} other steps`}`);
  return parts.join(', ') || 'nothing';
}

/**
 * What console `t` shows, oldest first: `runs` (commands from the chats, always in full), its notes, and, for a
 * branch's first console, `build` (Claude's steps while building it, see jobConsole.js; `jobStart`: when that work
 * began, for steps whose time isn't known). Claude's steps are folded: commands each on a line of their own (their
 * output under "show output"), and runs of reading, searching and editing as one quiet line ({ kind: 'quiet', steps }).
 * Entries: { kind: 'run'|'note'|'claude-start'|'said'|'step'|'quiet', id, at, … }. What came before the console was
 * cleared (`clearedAt`) is left out.
 */
export function consoleEntries({ runs = [], notes = [], build = null, jobStart = null, task = null, clearedAt = null } = {}) {
  const items = [];
  let seq = 0;
  for (const run of runs) items.push({ kind: 'run', id: `run-${run.id}`, at: run.startedAt ?? 0, seq: seq++, run });
  for (const note of notes) items.push({ kind: 'note', id: `note-${note.id}`, at: note.at ?? 0, seq: seq++, note });
  if (build && (build.steps?.length || build.live?.text)) {
    let last = jobStart ?? 0;
    items.push({ kind: 'claude-start', id: `claude-start-${build.jobId ?? ''}`, at: last, seq: seq++, task, dropped: build.dropped ?? 0 });
    for (const step of build.steps ?? []) {
      // (Never before the step it followed: rebuilt steps have no time of their own.)
      const at = Math.max(step.at ?? last, last);
      last = at;
      items.push({ kind: step.kind === 'said' ? 'said' : 'step', id: `step-${step.id}`, at, seq: seq++, step });
    }
  }
  items.sort((a, b) => a.at - b.at || a.seq - b.seq);
  const out = [];
  for (const it of items) {
    if (clearedAt != null && it.at < clearedAt && !(it.kind === 'run' && it.run.status === 'running')) continue;
    if (it.kind === 'step' && isQuietStep(it.step)) {
      const prev = out[out.length - 1];
      if (prev?.kind === 'quiet') {
        prev.steps.push(it.step);
        continue;
      }
      out.push({ kind: 'quiet', id: `quiet-${it.step.id}`, at: it.at, steps: [it.step] });
      continue;
    }
    const { seq: _seq, ...entry } = it;
    out.push(entry);
  }
  return out;
}

/** The console where command (run) `runId` shows, or null. */
export function terminalOfRun(runId, runs = [], terminals = []) {
  const run = runs.find((r) => r.id === runId);
  if (!run) return null;
  return terminals.find((t) => t.id === run.terminal) ?? null;
}

/**
 * Who started a command, in a few words: the person typed it into the console themselves, or Claude asked for it in
 * the chat and the person approved it (or set it up to run by itself).
 */
export function runWho(run) {
  if (run?.kind === 'own') return 'you typed it here';
  if (run?.kind === 'later') return 'Claude set it up, you let it run by itself';
  return 'Claude asked, you approved it';
}

/** Whether a command is one the person typed into the console themselves (not one of Claude's). */
export const isOwnRun = (run) => run?.kind === 'own';

// ---- typing into a console ---------------------------------------------------------------------------------------

/** The longest command the page lets the person type (see MAX_OWN_COMMAND in server/consoles.js). */
export const MAX_OWN_COMMAND = 8000;
/** How many of the person's earlier commands the input line remembers per console, for the up and down keys. */
export const MAX_HISTORY = 50;

/**
 * Whether the end of a program's output (`text`) asks for a password or something else secret: then what the person
 * types to it is hidden (dots in the box, never shown in the output or given to Claude).
 */
export function asksSecret(text) {
  const last = String(text ?? '').replace(/\s+$/, '').split('\n').pop() ?? '';
  return /(pass(word|phrase|code)?|secret|token|\bpin\b|api[ _-]?key)\b[^\n]{0,40}[:?>]?$/i.test(last.slice(-120));
}

/** The history with `command` added at its end (once: the same as the last isn't added again), keeping the newest. */
export function withHistory(history = [], command) {
  const text = String(command ?? '').trim();
  if (!text) return history;
  if (history[history.length - 1] === text) return history;
  return [...history, text].slice(-MAX_HISTORY);
}

/**
 * The up and down keys on the input line: which earlier command to show (`at`: its place in `history`, or null for
 * the one being typed) after a step back (`dir` -1, up) or forward (+1, down). Returns { at, text }; `draft` is what
 * was being typed, shown again after the newest.
 */
export function historyStep(history = [], at, dir, draft = '') {
  if (!history.length) return { at: null, text: draft };
  if (at == null) {
    if (dir > 0) return { at: null, text: draft };
    const last = history.length - 1;
    return { at: last, text: history[last] };
  }
  const next = at + dir;
  if (next < 0) return { at: 0, text: history[0] };
  if (next >= history.length) return { at: null, text: draft };
  return { at: next, text: history[next] };
}

/** The prompt in front of the input line: where the person's shell is ('' in the branch's folder), then `$`. */
export function promptText(here) {
  const where = String(here ?? '').trim();
  return where ? `${where} $` : '$';
}

/** What "Let Claude see what I run here" says, on or off (see Consoles.setShare in server/consoles.js). */
export function shareWords(on) {
  return on
    ? { label: 'Claude can see what you run here', title: 'Claude is told the commands you type in this console and what they printed, so you can ask about them in the chat. Passwords are never shown to it. Untick to stop.' }
    : { label: 'Let Claude see what I run here', title: 'Off: Claude doesn\'t know what you type in this console. Tick it so you can ask Claude about it in the chat ("I ran this and it failed, why?").' };
}

// ---- the full terminal: a real terminal for programs that need one (see server/pty.js, FullTerminal.jsx) -----------

// Programs that take over the whole screen or talk to the keyboard directly: they only work in a real terminal.
const FULL_SCREEN = new Set([
  'vi', 'vim', 'nvim', 'view', 'vimdiff', 'nano', 'pico', 'micro', 'emacs', 'joe', 'mcedit', 'helix', 'hx', 'kak',
  'top', 'htop', 'btop', 'atop', 'iotop', 'nvtop', 'glances', 'bmon', 'iftop', 'nload', 'nmon',
  'less', 'more', 'most', 'man', 'info', 'tig', 'lazygit', 'gitui', 'lazydocker', 'k9s', 'ncdu', 'mc', 'ranger', 'nnn', 'lf', 'vifm',
  'tmux', 'screen', 'byobu', 'zellij', 'watch', 'ssh', 'mosh', 'telnet', 'sftp', 'ftp', 'su', 'passwd', 'login', 'ipython', 'bpython', 'ptpython',
]);
// Shells and other programs that, started with no arguments, wait for typing (a prompt of their own).
const INTERACTIVE_BARE = new Set([
  'python', 'python2', 'python3', 'node', 'deno', 'bun', 'irb', 'pry', 'ghci', 'lua', 'R', 'julia', 'php', 'scala', 'sbt',
  'clojure', 'clj', 'erl', 'iex', 'swift', 'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'psql', 'mysql', 'mariadb', 'sqlite3',
  'redis-cli', 'mongosh', 'mongo', 'ftp', 'gdb', 'lldb', 'pdb', 'bc', 'dc',
]);
// Words in front of the real program that don't change what it is.
const LEADING = new Set(['sudo', 'env', 'command', 'exec', 'nice', 'time', 'nohup', 'doas']);

/**
 * Whether `command` (typed into a console's input line) needs a real terminal to work: a full-screen program (vim, top,
 * less, man), one that asks on the keyboard (ssh, su, passwd), a prompt of its own started bare (python, node, psql),
 * an editor git opens (git commit without -m, git rebase -i, git add -p), or a container started to type into
 * (docker run -it). Such a command opens in the console's full terminal instead.
 */
export function needsFullTerminal(command) {
  const text = String(command ?? '').trim();
  if (!text || text.includes('\n')) return false;
  // (Each program of a pipeline or a list: `git log | less` and `make && vim notes.txt` need one too.)
  return text.split(/\|\||&&|[|;&]/).some((part) => partNeedsTerminal(part));
}

/** Whether one simple command (no pipes or lists) needs a real terminal; see needsFullTerminal. */
function partNeedsTerminal(part) {
  const words = (String(part).trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? []).filter((w) => !/^\d?[<>]/.test(w));
  while (words.length) {
    const w = words[0];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) words.shift();
    else if (LEADING.has(w)) {
      words.shift();
      while (words.length && words[0].startsWith('-')) {
        const opt = words.shift();
        if (w === 'sudo' && ['-i', '-s'].includes(opt)) return true; // (sudo -i, sudo -s: a shell)
        if (['sudo', 'doas'].includes(w) && ['-u', '-g'].includes(opt)) words.shift();
      }
    } else break;
  }
  if (!words.length) return false;
  const program = words[0].replace(/^["']|["']$/g, '').replace(/^.*\//, '');
  const args = words.slice(1);
  const asksOnly = args.some((a) => ['--help', '--version', '-V'].includes(a));
  if (FULL_SCREEN.has(program)) return !asksOnly;
  if (INTERACTIVE_BARE.has(program)) {
    if (!args.length || (args.length === 1 && ['-i', '--interactive'].includes(args[0]))) return true;
    // (A database prompt opened on a database, unless it is given something to run.)
    if (['psql', 'mysql', 'mariadb', 'redis-cli', 'mongosh'].includes(program)) return !asksOnly && !args.some((a) => /^(-c|-e|-f|--command|--eval|--execute|--file)$/.test(a));
    if (program === 'sqlite3') return args.length === 1 && !args[0].startsWith('-');
    return false;
  }
  if (program === 'git') {
    const sub = args.find((a) => !a.startsWith('-'));
    // (git commit without a message opens an editor; -i and -p ask on the keyboard.)
    if (sub === 'commit') return !args.some((a) => /^(-m|--message|-F|--file|--no-edit|-C|--reuse-message|--fixup|--dry-run)/.test(a) || /^-[a-zA-Z]*m$/.test(a));
    if (['rebase', 'add', 'checkout', 'reset', 'stash', 'restore', 'clean'].includes(sub)) return args.some((a) => ['-i', '--interactive', '-p', '--patch'].includes(a));
    return false;
  }
  if (['docker', 'podman', 'nerdctl'].includes(program)) {
    const sub = args.find((a) => !a.startsWith('-'));
    return ['run', 'exec'].includes(sub) && args.some((a) => a === '--interactive' || a === '--tty' || /^-[a-z]*(it|ti)[a-z]*$/.test(a));
  }
  return false;
}

/**
 * The address of a console's full terminal (a WebSocket of its own; see server/index.js): for project `project`, the
 * console `t` (its branch, and its id when it has one yet), `cols` × `rows` big, with a command to type into it when
 * it opens (`run`).
 */
export function fullTerminalUrl({ project, t, cols, rows, run = null, location: loc = window.location }) {
  const q = new URLSearchParams({ branch: t.branch, cols: String(cols), rows: String(rows) });
  if (t.id) q.set('id', t.id);
  if (run) q.set('run', run);
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws/${encodeURIComponent(project)}/terminal?${q}`;
}

/**
 * The keys a phone's keyboard lacks, shown under the full terminal there: { label, title, data } (what the key sends).
 */
export const TERMINAL_KEYS = [
  { label: 'Esc', title: 'Escape', data: '\x1b' },
  { label: 'Tab', title: 'Tab', data: '\t' },
  { label: 'Ctrl+C', title: 'Stop what runs (Ctrl+C)', data: '\x03' },
  { label: 'Ctrl+D', title: 'End of typing (Ctrl+D)', data: '\x04' },
  { label: '↑', title: 'Up', data: '\x1b[A' },
  { label: '↓', title: 'Down', data: '\x1b[B' },
  { label: '←', title: 'Left', data: '\x1b[D' },
  { label: '→', title: 'Right', data: '\x1b[C' },
];

/** What the full terminal's line says when it ended (`code`: its shell's exit code, or null). */
export function fullEndedWords(code) {
  return code == null || code === 0 || code === 129 ? 'The full terminal ended.' : `The full terminal ended (its last exit code was ${code}).`;
}
