import fs from 'node:fs';
import path from 'node:path';

// A terminal in the Console: the person's own shell (bash or zsh, from $SHELL; bash otherwise), run as a job of its own
// (see ChatJobs.start with `terminal`) in a branch's folder, with exactly the environment a job there gets: the project's
// environment (a conda environment, say) and its variables. Their own start-up file (~/.bashrc, ~/.zshrc) still runs, for
// their prompt, aliases and completion, but whatever it changes in the environment (a conda "base" it activates, a PATH
// it sets) is put back as the job had it afterwards, so commands typed there run as a job would run them.
//
// Each terminal keeps the commands typed in it in a history file of its own, written as each one is entered (bash:
// `history -a` before every prompt; zsh: INC_APPEND_HISTORY), so "Make a job from a command here" can offer them. The
// person's own history files (~/.bash_history, ~/.zsh_history) are never read or written by it.
//
// The start-up files written here hold no values of the environment (secret ones included): the shell keeps those in
// its own memory only.

/** Pagers off, so `git log`, `man` and the like print and return instead of waiting for a key. */
export const TERMINAL_ENV = { PAGER: 'cat', GIT_PAGER: 'cat', MANPAGER: 'cat' };
/** How many commands a terminal's history keeps, and how many "Make a job from a command here" lists at most. */
export const HISTORY_SIZE = 5000;
export const MAX_LISTED = 100;
/** The longest command listed (a longer one is left out: it is no command typed by hand). */
export const MAX_COMMAND = 4000;

/** `s` quoted for a POSIX shell (bash and zsh alike). */
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * The shell a terminal runs: { path, name } of the person's $SHELL when it is bash or zsh and is there, else bash (where
 * there is one), else plain sh (with no history of its own). `exists(path)` says whether a program is there.
 */
export function terminalShell({ env = process.env, exists = (p) => fs.existsSync(p) } = {}) {
  const own = String(env.SHELL ?? '').trim();
  const name = path.basename(own);
  if (own && path.isAbsolute(own) && (name === 'bash' || name === 'zsh') && exists(own)) return { path: own, name };
  for (const p of ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash']) if (exists(p)) return { path: p, name: 'bash' };
  return { path: '/bin/sh', name: 'sh' };
}

/** The start-up file of a bash terminal: the person's ~/.bashrc, the job's environment put back, this terminal's history. */
export function bashRc(historyFile) {
  return [
    '# Written by Branch Space for one terminal in its Console (see server/terminal.js). Safe to delete.',
    '# The environment as the job has it, to put back after the start-up file below.',
    '__bs_names=" $(compgen -e | tr \'\\n\' \' \') "',
    '__bs_env=$(export -p)',
    'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
    '# (What the start-up file added goes again, and what it changed is as before.)',
    'for __bs_n in $(compgen -e); do case "$__bs_names" in *" $__bs_n "*) ;; *) unset "$__bs_n" 2>/dev/null ;; esac; done',
    'eval "$__bs_env" 2>/dev/null',
    'unset __bs_names __bs_env __bs_n',
    '# This terminal\'s own history, written as each command is entered.',
    `HISTFILE=${shQuote(historyFile)}`,
    `HISTSIZE=${HISTORY_SIZE}`,
    `HISTFILESIZE=${HISTORY_SIZE}`,
    'shopt -s histappend',
    'PROMPT_COMMAND="history -a${PROMPT_COMMAND:+; $PROMPT_COMMAND}"',
    '',
  ].join('\n');
}

/**
 * The start-up files of a zsh terminal, in a folder of its own that ZDOTDIR points at: `.zshenv` notes the environment
 * as the job has it and runs the person's own .zshenv, `.zshrc` runs their .zshrc, puts the environment back and gives
 * the terminal its own history. ZDOTDIR is then as the person had it (`__BS_ZDOTDIR`, or none).
 */
export function zshRcs(historyFile) {
  const zshenv = [
    '# Written by Branch Space for one terminal in its Console (see server/terminal.js). Safe to delete.',
    '__bs_names=(${(k)parameters[(R)*export*]})',
    '__bs_env="$(export -p)"',
    '__bs_ours="$ZDOTDIR"',
    'ZDOTDIR="${__BS_ZDOTDIR:-$HOME}"',
    '[[ -f "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"',
    '__bs_home="$ZDOTDIR"',
    'ZDOTDIR="$__bs_ours"',
    '',
  ].join('\n');
  const zshrc = [
    '# Written by Branch Space for one terminal in its Console (see server/terminal.js). Safe to delete.',
    'ZDOTDIR="$__bs_home"',
    '[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"',
    'for __bs_n in ${(k)parameters[(R)*export*]}; do (( ${__bs_names[(Ie)$__bs_n]} )) || unset "$__bs_n" 2>/dev/null; done',
    'eval "$__bs_env" 2>/dev/null',
    'if [[ -n "$__BS_ZDOTDIR" ]]; then export ZDOTDIR="$__BS_ZDOTDIR"; else unset ZDOTDIR; fi',
    'unset __BS_ZDOTDIR __bs_names __bs_env __bs_ours __bs_home __bs_n',
    `HISTFILE=${shQuote(historyFile)}`,
    `HISTSIZE=${HISTORY_SIZE}`,
    `SAVEHIST=${HISTORY_SIZE}`,
    `fc -p ${shQuote(historyFile)} ${HISTORY_SIZE} ${HISTORY_SIZE}`,
    'setopt INC_APPEND_HISTORY',
    '',
  ].join('\n');
  return { '.zshenv': zshenv, '.zshrc': zshrc };
}

/**
 * Get terminal `shell` ({ path, name }, see terminalShell) ready to start in folder `dir` (its own, for its start-up
 * files and history): writes the files it needs and returns { argv, env: what to add to the job's environment,
 * history: its history file }. `env`: the job's environment, for the person's own ZDOTDIR.
 */
export function prepareTerminal(dir, shell, env = process.env) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const history = path.join(dir, 'history');
  if (!fs.existsSync(history)) fs.writeFileSync(history, '', { mode: 0o600 });
  const extra = { ...TERMINAL_ENV };
  if (shell.name === 'bash') {
    const rc = path.join(dir, 'bashrc');
    fs.writeFileSync(rc, bashRc(history), { mode: 0o600 });
    return { argv: [shell.path, '--rcfile', rc, '-i'], env: extra, history };
  }
  if (shell.name === 'zsh') {
    const dot = path.join(dir, 'zsh');
    fs.mkdirSync(dot, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(zshRcs(history))) fs.writeFileSync(path.join(dot, name), text, { mode: 0o600 });
    return { argv: [shell.path, '-i'], env: { ...extra, ZDOTDIR: dot, __BS_ZDOTDIR: env.ZDOTDIR ?? '' }, history };
  }
  return { argv: [shell.path, '-i'], env: extra, history };
}

/**
 * The commands in a terminal's history file (its text), newest first, each once (where it was typed last), at most
 * `max`. Understands bash's (with the "#1700000000" time lines HISTTIMEFORMAT adds) and zsh's (": 1700000000:0;command",
 * a line ending in a backslash going on on the next).
 */
export function parseHistory(text, max = MAX_LISTED) {
  const lines = String(text ?? '').split('\n');
  const commands = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\r$/, '');
    if (/^#\d+$/.test(line)) continue;
    const zsh = /^: \d+:\d+;/.test(line);
    line = line.replace(/^: \d+:\d+;/, '');
    // (zsh writes a command of several lines with a backslash at the end of each but the last.)
    while (zsh && line.endsWith('\\') && i + 1 < lines.length) line = `${line.slice(0, -1)}\n${lines[++i].replace(/\r$/, '')}`;
    if (line.trim()) commands.push(line);
  }
  const seen = new Set();
  const out = [];
  for (let i = commands.length - 1; i >= 0 && out.length < max; i--) {
    const c = commands[i].trim();
    if (!c || c.length > MAX_COMMAND || seen.has(c)) continue;
    seen.add(c);
    out.push(c);
  }
  return out;
}

/** The commands typed in a terminal (see parseHistory), from its history file; [] when there is none yet. */
export function readHistory(file, max = MAX_LISTED) {
  try {
    return parseHistory(fs.readFileSync(file, 'utf8'), max);
  } catch {
    return [];
  }
}
