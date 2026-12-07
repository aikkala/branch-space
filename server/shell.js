import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PtySession, keepEnd, ptyEnv, userShell } from './pty.js';

// A console's terminal: the person's own shell (bash or zsh) in a real terminal (see pty.js), shared by the person and
// Claude. The person types straight into it; Claude's approved commands are typed into it by Branch Space, only while
// nothing runs there and the person hasn't started typing a command line of their own.
//
// Shell integration: the shell is started with a few lines of Branch Space's own (BASH_RC, ZSH_RC) after the person's
// usual settings, which make it print invisible markers, as VS Code's terminal does (the OSC 133 convention): where
// each prompt starts (A) and ends (B, the command line starts), where a command starts running (C, with the command line
// itself, E) and where it ended with its exit code (D), and the folder it is in (P). Each marker carries a secret of this
// terminal (a nonce), so a program printing look-alike markers (a log being shown, say) can't fool it.
//
// TerminalShell reads the markers out of what the terminal shows: it knows when the shell is at its prompt, whether the
// person has typed something there, when a command starts and ends and how, and its output. It passes on to the page
// what the terminal shows with Branch Space's own plain markers in their place (CANONICAL), which the page uses to colour
// each command line by who ran it and to fold command blocks (see web/src/termBlocks.js); markers from anywhere else
// are taken out.

/** The private OSC number the shell's markers use, and the most of a marker held back while it is still coming in. */
const OSC = 6973;
const MAX_HELD = 16 * 1024;
/** How much of a command's output is kept (as the terminal showed it) to make the plain text Claude gets. */
export const RAW_MAX = 512 * 1024;
/** What is kept to show again when a page (re)connects: about the terminal's own scrollback. */
export const SHELL_REPLAY = 1024 * 1024;

/** The plain markers the page gets (see web/src/termBlocks.js). */
export const CANONICAL = {
  prompt: '\x1b]133;A\x07',
  input: '\x1b]133;B\x07',
  claude: '\x1b]633;W;claude\x07',
  start: (who, id) => `\x1b]133;C;who=${who}${id ? `;run=${id}` : ''}\x07`,
  command: (text) => `\x1b]633;E;${escapeMark(text)}\x07`,
  end: (code) => `\x1b]133;D${code == null ? '' : `;${code}`}\x07`,
};

/** `text` made safe inside a marker (no control characters or `;`). */
export function escapeMark(text) {
  return String(text ?? '').replace(/[\\;\x00-\x1f\x7f]/g, (ch) => (ch === '\\' ? '\\\\' : ch === '\n' ? '\\n' : `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`));
}

/** The text of a marker as the shell wrote it (see __bs_esc): `\\`, `\n`, `\r` and `\xHH` back to what they stand for. */
export function unescapeMark(text) {
  return String(text ?? '').replace(/\\(\\|n|r|x([0-9a-fA-F]{2}))/g, (_m, what, hex) => (hex ? String.fromCharCode(parseInt(hex, 16)) : what === 'n' ? '\n' : what === 'r' ? '\r' : '\\'));
}

// ---- the shell integration ------------------------------------------------------------------------------------

/**
 * The folder with the integration's own startup files (server/shell-integration): `bashrc` (bash is started with it
 * as its rcfile), `zsh/` (zsh's ZDOTDIR, whose files read the person's own first) and `common.sh` (shared by both).
 */
export const INTEGRATION_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shell-integration');

/**
 * How to start the person's shell with the markers: { argv, env, integrated }. Bash and zsh get them; another shell
 * (fish, say) is swapped for bash when there is one, since only those two are known to work with them.
 */
export function shellLaunch(env = process.env, { nonce, dir = INTEGRATION_DIR, shell = userShell(env) } = {}) {
  const name = path.basename(shell);
  const extra = { BRANCH_SPACE_SHELL_NONCE: nonce, BRANCH_SPACE_SHELL_DIR: dir };
  if (name === 'zsh') {
    const zdot = path.join(dir, 'zsh');
    return { argv: [shell, '-i'], env: { ...extra, BRANCH_SPACE_USER_ZDOTDIR: env.ZDOTDIR || env.HOME || os.homedir(), BRANCH_SPACE_ZDOTDIR: zdot, ZDOTDIR: zdot }, integrated: true };
  }
  const bash = name === 'bash' ? shell : fs.existsSync('/bin/bash') ? '/bin/bash' : null;
  if (bash) return { argv: [bash, '--rcfile', path.join(dir, 'bashrc'), '-i'], env: extra, integrated: true };
  return { argv: [shell, '-i'], env: {}, integrated: false };
}

// ---- reading what the terminal shows ------------------------------------------------------------------------------

const ANY_OSC = /\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/**
 * Splits what a terminal shows into text and the shell's markers. `feed(chunk)` returns the pieces in order: strings
 * (text, with markers in the OSC 133 and 633 families from anywhere else taken out) and marker objects { kind: 'A' |
 * 'B' | 'C' | 'D' | 'E' | 'P', code (D: the exit code, or null), text (E: the command line), cwd (P) }. A marker cut
 * in two between chunks is held back until the rest comes.
 */
export class MarkReader {
  constructor(nonce) {
    this.nonce = String(nonce);
    this.held = '';
  }

  feed(chunk) {
    let text = this.held + String(chunk ?? '');
    this.held = '';
    // (An OSC sequence not finished yet, or an escape at the very end: kept for the next chunk.)
    const open = text.lastIndexOf('\x1b');
    if (open >= 0) {
      const rest = text.slice(open);
      const unfinished = rest === '\x1b' || (rest.startsWith('\x1b]') && !/[\x07]|\x1b\\/.test(rest.slice(2)));
      if (unfinished && rest.length <= MAX_HELD) {
        this.held = rest;
        text = text.slice(0, open);
      }
    }
    const pieces = [];
    let at = 0;
    for (const m of text.matchAll(ANY_OSC)) {
      const [whole, num, body] = m;
      if (num !== String(OSC) && num !== '133' && num !== '633') continue;
      if (m.index > at) pieces.push(text.slice(at, m.index));
      at = m.index + whole.length;
      if (num !== String(OSC)) continue; // (someone else's marker: taken out)
      const semi = body.indexOf(';');
      if (semi < 0 || body.slice(0, semi) !== this.nonce) continue;
      const mark = parseMark(body.slice(semi + 1));
      if (mark) pieces.push(mark);
    }
    if (at < text.length) pieces.push(text.slice(at));
    return pieces;
  }

  /** What is still held back, given out as it is (the terminal ended). */
  flush() {
    const rest = this.held;
    this.held = '';
    return rest ? [rest] : [];
  }
}

/** One marker's text after the nonce ("D;0", "E;ls -l", "P;Cwd=/home/x") as an object, or null. */
export function parseMark(body) {
  const kind = body[0];
  const data = body.slice(2);
  switch (kind) {
    case 'A':
    case 'B':
    case 'C':
      return { kind };
    case 'D': {
      const code = Number.parseInt(data, 10);
      return { kind, code: Number.isFinite(code) ? code : null };
    }
    case 'E':
      return { kind, text: unescapeMark(data) };
    case 'P':
      return data.startsWith('Cwd=') ? { kind, cwd: unescapeMark(data.slice(4)) } : null;
    default:
      return null;
  }
}

/**
 * What the person typed at the prompt so far, roughly, to know whether they have started a command line of their own
 * (Claude's commands are never typed over it). Plain characters, Backspace, Ctrl+U and Ctrl+C are followed; anything
 * else (arrows, history, Tab) makes it unknown, which counts as started until the next prompt.
 */
export class LineModel {
  constructor() {
    this.reset();
  }

  reset() {
    this.text = '';
    this.unknown = false;
    this.entered = false;
  }

  /** Whether the person has a command line of their own started. */
  get started() {
    return this.unknown || this.text.length > 0;
  }

  /** Keys the person typed (as the terminal sends them). */
  feed(keys) {
    const s = String(keys ?? '');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\x1b') {
        // A pasted text comes whole between these two: it is typed text.
        if (s.startsWith('[200~', i + 1)) {
          const end = s.indexOf('\x1b[201~', i);
          const pasted = end < 0 ? s.slice(i + 6) : s.slice(i + 6, end);
          this.text += pasted;
          if (end < 0) return;
          i = end + 5;
          continue;
        }
        this.unknown = true;
        return;
      }
      if (ch === '\x7f' || ch === '\b') this.text = this.text.slice(0, -1);
      else if (ch === '\x15' || ch === '\x03') this.reset();
      else if (ch === '\r' || ch === '\n') {
        // (Enter: the line goes to the shell, which runs it or shows its prompt again.)
        this.reset();
        this.entered = true;
      }
      else if (ch === '\t' || ch < ' ') {
        // (Tab completes, Ctrl+R searches, Ctrl+W deletes a word…: not followed.)
        if (ch !== '\x0c') this.unknown = true;
      } else this.text += ch;
    }
  }
}

/**
 * What a command printed, as plain text for Claude: the screens of full-screen programs (vim, top) left out, colours
 * and cursor movements taken out, and a line rewritten with a carriage return (a progress bar) kept as it ended.
 */
export function plainText(raw) {
  let s = String(raw ?? '');
  s = s.replace(/\x1b\[\?(?:1049|1047|47)h[\s\S]*?(?:\x1b\[\?(?:1049|1047|47)l|$)/g, '\n(a full-screen program ran here)\n');
  s = s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  s = s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  s = s.replace(/\x1b[()*+][A-Za-z0-9]|\x1b[=>78DEHMNOZc]/g, '');
  s = s.replace(/\r+\n/g, '\n');
  const lines = s.split('\n').map((line) => {
    if (!/[\r\b]/.test(line)) return line;
    const out = [];
    let col = 0;
    for (const ch of line) {
      if (ch === '\r') col = 0;
      else if (ch === '\b') col = Math.max(0, col - 1);
      else out[col++] = ch;
    }
    return out.join('');
  });
  return lines.join('\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/**
 * A console's terminal: the person's shell with the markers, in a real terminal (`pty` makes the terminal session,
 * PtySession by default). It behaves as a full terminal session (write, resize, end, replay, 'data' and 'exit' events)
 * for the page, and tells Branch Space about each command through `hooks`, called as the markers come:
 * - `started({ who: 'claude' | 'you', command, id, cwd })`: a command started; `id` is that of Claude's command typed in
 *   (see type), else the hook returns an id for the person's own;
 * - `output(id, text)`: what it shows while it runs;
 * - `ended(id, { code, ran })`: it ended (`ran`: false when the shell didn't run Claude's command at all); what the hook
 *   returns is shown under it, before the next prompt (links to web pages it made, say);
 * - `cwd(folder)` and `changed()` (whether it is free or not changed).
 * Emits 'reset' with the replay when what is kept was cleared.
 */
export class TerminalShell extends EventEmitter {
  constructor({ cwd, env = process.env, cols = 120, rows = 30, hooks = {}, pty = (opts) => new PtySession(opts), shell = null }) {
    super();
    this.nonce = crypto.randomBytes(12).toString('hex');
    const launch = shellLaunch(env, { nonce: this.nonce, ...(shell ? { shell } : {}) });
    this.integrated = launch.integrated;
    this.hooks = hooks;
    this.reader = new MarkReader(this.nonce);
    this.line = new LineModel();
    this.phase = 'starting'; // starting, prompt (waiting at its prompt) or running
    this.current = null; // { id, who } of the command running
    this.pending = null; // { id, command, text } of Claude's command typed in, until it starts
    this.lastCommand = null;
    this.alt = false;
    this.paste = false;
    this.replay = '';
    this.exited = null;
    this.startedAt = Date.now();
    this.cwd = cwd;
    this.session = pty({ argv: launch.argv, cwd, env: { ...ptyEnv(env), ...launch.env }, cols, rows });
    this.cols = this.session.cols;
    this.rows = this.session.rows;
    this.session.on('data', (data) => this.onData(data));
    this.session.on('exit', (how) => this.onExit(how));
  }

  /**
   * Whether a command of Claude's may be typed in now: at the prompt, nothing typed there (nor a line just entered
   * that hasn't started yet), nothing on its way.
   */
  get free() {
    return !this.exited && this.phase === 'prompt' && !this.line.started && !this.line.entered && !this.pending;
  }

  /** Whether nothing runs in it: it waits at its prompt (the person may have typed something there). */
  get idle() {
    return !this.exited && (this.phase === 'prompt' || this.phase === 'between') && !this.pending && !this.current;
  }

  /** Whether the person has a command line of their own started at the prompt. */
  get typing() {
    return this.phase === 'prompt' && this.line.started;
  }

  /** Resolves once the shell shows its first prompt; rejects when it ends first or takes longer than `ms`. */
  ready(ms = 15000) {
    if (this.phase !== 'starting') return Promise.resolve(this);
    if (this.exited) return Promise.reject(new Error('The console\'s terminal ended.'));
    return new Promise((resolve, reject) => {
      const done = (err) => {
        clearTimeout(timer);
        this.off('prompt', ok);
        this.off('exit', gone);
        if (err) reject(err);
        else resolve(this);
      };
      const ok = () => done(null);
      const gone = () => done(new Error('The console\'s terminal ended before it was ready.'));
      const timer = setTimeout(() => done(new Error(this.integrated
        ? 'The console\'s terminal didn\'t get ready in time (something in your shell settings may wait for input).'
        : 'This console\'s shell can\'t tell Branch Space when a command starts and ends (only bash and zsh can).')), ms);
      timer.unref?.();
      this.on('prompt', ok);
      this.on('exit', gone);
    });
  }

  /** Pass on what the terminal showed, with the markers read and swapped for the page's own. */
  onData(data) {
    let out = '';
    for (const piece of this.reader.feed(data)) {
      if (typeof piece === 'string') out += this.text(piece);
      else out += this.mark(piece);
    }
    this.show(out);
  }

  show(out) {
    if (!out) return;
    this.replay = keepEnd(this.replay + out, SHELL_REPLAY);
    this.emit('data', out);
  }

  /** Plain text the terminal showed. */
  text(piece) {
    for (const m of piece.matchAll(/\x1b\[\?(1049|1047|47|2004)([hl])/g)) {
      if (m[1] === '2004') this.paste = m[2] === 'h';
      else this.alt = m[2] === 'h';
    }
    if (this.current) this.hooks.output?.(this.current.id, piece);
    else if (this.pending) this.pending.text = keepEnd(this.pending.text + piece, 64 * 1024);
    return piece;
  }

  /** One of the shell's markers: what it means, and the page's own marker in its place. */
  mark(m) {
    switch (m.kind) {
      case 'A': {
        // (A prompt while Claude's command waited to start: the shell didn't run it, a typo in it, say.)
        if (this.pending && !this.current) {
          const p = this.pending;
          this.pending = null;
          this.hooks.ended?.(p.id, { code: null, ran: false, text: p.text });
        }
        return CANONICAL.prompt;
      }
      case 'B': {
        // (What the person typed before the prompt showed stays typed: it shows after it.)
        this.line.entered = false;
        const first = this.phase === 'starting';
        this.phase = 'prompt';
        this.hooks.changed?.();
        if (first) this.emit('prompt');
        this.emit('free');
        return CANONICAL.input;
      }
      case 'E':
        this.lastCommand = m.text;
        return '';
      case 'C': {
        const p = this.pending;
        this.pending = null;
        this.phase = 'running';
        this.line.reset();
        const who = p ? 'claude' : 'you';
        const command = p ? p.command : (this.lastCommand ?? '').trim();
        this.lastCommand = null;
        const id = this.hooks.started?.({ who, command, id: p?.id ?? null, cwd: this.cwd }) ?? p?.id ?? null;
        this.current = { id, who };
        this.hooks.changed?.();
        return `${CANONICAL.command(command)}${CANONICAL.start(who, id)}`;
      }
      case 'D': {
        const done = this.current;
        this.current = null;
        this.line.reset();
        // (Not free until its next prompt shows.)
        if (this.phase !== 'starting') this.phase = 'between';
        let after = '';
        if (done) after = this.hooks.ended?.(done.id, { code: m.code, ran: true }) ?? '';
        this.hooks.changed?.();
        return `${CANONICAL.end(m.code)}${after}`;
      }
      case 'P':
        if (m.cwd && m.cwd !== this.cwd) {
          this.cwd = m.cwd;
          this.hooks.cwd?.(m.cwd);
        }
        return '';
      default:
        return '';
    }
  }

  onExit(how) {
    const rest = this.reader.flush().join('');
    if (rest) this.show(rest);
    this.exited = how ?? { code: null };
    this.phase = 'ended';
    const left = [this.current?.id, this.pending?.id].filter(Boolean);
    this.current = null;
    this.pending = null;
    for (const id of left) this.hooks.ended?.(id, { code: null, ran: false, gone: true });
    this.hooks.changed?.();
    this.emit('exit', this.exited);
  }

  /** The person typed `text` (keys as the page's terminal sends them). */
  write(text) {
    if (this.exited || typeof text !== 'string' || !text) return false;
    if (this.phase !== 'running') {
      const was = this.line.started;
      this.line.feed(text);
      if (was !== this.line.started) this.hooks.changed?.();
    }
    return this.session.write(text);
  }

  /**
   * Type Claude's command `command` (its run `id`) into the shell and press Enter, if it is free (see free): pasted
   * whole when the shell takes pastes, so a command of several lines runs as one. Returns whether it was typed.
   */
  type(command, id) {
    if (!this.free) return false;
    const text = String(command ?? '');
    this.pending = { id, command: text, text: '' };
    this.show(CANONICAL.claude);
    const body = this.paste ? `\x1b[200~${text}\x1b[201~` : text.replace(/\r?\n/g, '\r');
    this.session.write(`${body}\r`);
    this.hooks.changed?.();
    return true;
  }

  /** Ctrl+C, as the person would press it. */
  interrupt() {
    if (this.exited) return false;
    return this.session.write('\x03');
  }

  /** A signal for what runs in the foreground (Force stop); never the shell itself. */
  signal(sig = 'KILL') {
    return this.session.signalForeground?.(sig) ?? false;
  }

  resize(cols, rows) {
    this.session.resize(cols, rows);
    this.cols = this.session.cols;
    this.rows = this.session.rows;
  }

  end() {
    this.session.end();
  }

  /**
   * Forget what was shown before the current prompt (or the command running now): the console was cleared. Pages
   * showing it get the rest again ('reset').
   */
  clearHistory() {
    const at = this.replay.lastIndexOf(CANONICAL.prompt);
    this.replay = at > 0 ? this.replay.slice(at) : at === 0 ? this.replay : '';
    this.emit('reset', this.replay);
  }
}
