// A console's real terminal as command blocks (see server/shell.js and LiveTerminal.jsx).
//
// The server passes on what the terminal shows with Branch Space's own plain markers in it (OSC 133 and 633, as VS
// Code's terminal uses): A where a prompt starts, B where the command line starts, "W;claude" just before Claude's
// command is typed in, E with the command line, C where it starts running (with who ran it and its run's id) and D
// where it ended (with its exit code). A Transcript keeps that text and reads the blocks out of it:
// - who ran each command, so its command line is coloured: Claude's in Claude's colour, the person's in their own
//   (only the command line: what the command prints keeps its own colours, so red errors stay red);
// - where each command's output starts and ends, how it ended and how many lines it printed, so a block can be folded.
//
// Folding: xterm.js can't hide lines, so the view is rebuilt instead. The terminal is cleared and the kept text written
// into it again, with each folded block's output swapped for one summary line (render). Everything else is written as
// it came, so the terminal ends up in the same state as before (the prompt, what is typed there, a program running),
// only with fewer lines above. This is sturdy because the terminal's own reader draws every line from real text: no
// lines are taken out of its buffer by hand. Full-screen programs (which draw on the terminal's other screen) are
// never folded.

/** Most of the text kept for rebuilding the view; the oldest commands go first (the terminal's scrollback goes too). */
export const MAX_KEPT = 2 * 1024 * 1024;
/** Commands that printed more lines than this start folded when a console's terminal is (re)opened. */
export const FOLD_AT = 200;

const MARK = /\x1b\](133|633);([^\x07\x1b]*)\x07/g;
const SGR = /\x1b\[[0-9;:]*m/g;
const ALT = /\x1b\[\?(?:1049|1047|47)h/;

/** One marker's text after its number ("C;who=claude;run=r1", "D;0", "E;ls") as { kind, … }, or null. */
export function readMark(num, body) {
  const [kind, ...rest] = String(body ?? '').split(';');
  if (num === '133') {
    if (kind === 'A' || kind === 'B') return { kind };
    if (kind === 'C') {
      const opts = Object.fromEntries(rest.map((p) => p.split('=')).filter((p) => p.length === 2));
      return { kind, who: opts.who === 'claude' ? 'claude' : 'you', run: opts.run || null };
    }
    if (kind === 'D') {
      const code = Number.parseInt(rest[0], 10);
      return { kind, code: Number.isFinite(code) ? code : null };
    }
    return null;
  }
  if (kind === 'W' && rest[0] === 'claude') return { kind: 'W' };
  if (kind === 'E') return { kind, text: unescapeMark(rest.join(';')) };
  return null;
}

/** A command line as a marker carries it: `\\`, `\n` and `\xHH` back to what they stand for. */
export function unescapeMark(text) {
  return String(text ?? '').replace(/\\(\\|n|r|x([0-9a-fA-F]{2}))/g, (_m, what, hex) => (hex ? String.fromCharCode(parseInt(hex, 16)) : what === 'n' ? '\n' : what === 'r' ? '\r' : '\\'));
}

/** A colour (#rrggbb or #rgb) as the terminal's "this colour" code, or '' when it isn't one. */
export function colourCode(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return '';
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return `\x1b[38;2;${parseInt(h.slice(0, 2), 16)};${parseInt(h.slice(2, 4), 16)};${parseInt(h.slice(4, 6), 16)}m`;
}

/** How a finished command ended, in a few words. */
export function endWords(block) {
  if (!block || block.code === undefined) return 'running';
  if (block.code === 0) return 'done';
  if (block.code === 130) return 'stopped';
  if (block.code == null) return 'ended';
  return `failed (exit ${block.code})`;
}

const plural = (n, one, many) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** The one line a folded block's output shows instead: the command, how it ended and how many lines are hidden. */
export function summaryLine(block, { cols = 100 } = {}) {
  const command = String(block.command ?? '').replace(/\s+/g, ' ').trim();
  const tail = ` · ${endWords(block)} · ${plural(block.lines, 'line', 'lines')} folded`;
  const room = Math.max(10, cols - tail.length - 4);
  const shown = command.length > room ? `${command.slice(0, room - 1)}…` : command;
  return `\x1b[0m\x1b[2m▸ ${shown || 'command'}${tail}\x1b[0m\r\n`;
}

/**
 * Lines a command's output takes: its line breaks, plus one for a last line without one. (Lines a progress bar
 * rewrote in place count once.)
 */
export function countLines(out) {
  const text = String(out ?? '').replace(MARK, '');
  if (!text) return 0;
  const breaks = (text.match(/\n/g) ?? []).length;
  const last = text.slice(text.lastIndexOf('\n') + 1).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
  return breaks + (last.trim() ? 1 : 0);
}

/**
 * The text of a console's terminal, read as command blocks. `push(chunk)` keeps more of it and returns what to write
 * into the terminal for it (with the command lines coloured, see paint); `render(folded)` returns the whole view again,
 * with the output of the blocks in `folded` (a Set of their keys) swapped for a summary line.
 * Each block: { key, who, command, start (where its output starts in `text`), end (where it ended, or null while it
 * runs), code, lines, alt (a full-screen program ran in it) }.
 */
export class Transcript {
  constructor({ colours = {}, max = MAX_KEPT } = {}) {
    this.colours = { claude: colourCode(colours.claude), you: colourCode(colours.you) };
    this.max = max;
    this.reset();
  }

  reset() {
    this.text = '';
    this.blocks = [];
    this.paintState = newPaint();
    this.pending = { command: null, claude: false };
    this.counter = 0;
  }

  /** The block running now (its output still coming), or null. */
  get current() {
    const last = this.blocks.at(-1);
    return last && last.end == null ? last : null;
  }

  /** Keep `chunk` and read its markers; returns what to write into the terminal, and the blocks that ended in it. */
  push(chunk) {
    const text = String(chunk ?? '');
    if (!text) return { show: '', ended: [] };
    const base = this.text.length;
    this.text += text;
    const ended = [];
    for (const m of text.matchAll(MARK)) {
      const mark = readMark(m[1], m[2]);
      if (!mark) continue;
      const at = base + m.index;
      if (mark.kind === 'W') this.pending.claude = true;
      else if (mark.kind === 'E') this.pending.command = mark.text;
      else if (mark.kind === 'C') {
        // (A block left open, when the shell said nothing more about it, ends where the next starts.)
        if (this.current) this.current.end = at;
        this.blocks.push({
          key: mark.run || `b${++this.counter}`, who: mark.who, command: this.pending.command ?? '', start: at + m[0].length, end: null,
          code: undefined, lines: 0, alt: false,
        });
        this.pending = { command: null, claude: false };
      } else if (mark.kind === 'D') {
        const b = this.current;
        if (b) {
          b.end = at;
          b.code = mark.code;
          const out = this.text.slice(b.start, at);
          b.lines = countLines(out);
          b.alt = ALT.test(out);
          ended.push(b);
        }
      } else if (mark.kind === 'A') {
        this.pending = { command: null, claude: false };
      }
    }
    this.trim();
    return { show: paint(text, this.paintState, this.colours), ended };
  }

  /** Forget the oldest text over the limit, from a prompt on, with the blocks in it. */
  trim() {
    if (this.text.length <= this.max) return;
    const from = this.text.length - Math.floor(this.max * 0.75);
    const at = this.text.indexOf('\x1b]133;A\x07', from);
    if (at < 0) return;
    this.text = this.text.slice(at);
    this.blocks = this.blocks.filter((b) => b.start >= at).map((b) => ({ ...b, start: b.start - at, end: b.end == null ? null : b.end - at }));
  }

  /** Whether block `b` can be folded: it ended, printed something, and isn't a full-screen program. */
  static foldable(b) {
    return !!b && b.end != null && b.lines > 0 && !b.alt;
  }

  /** The blocks that start folded: those that printed more than `at` lines. */
  longBlocks(at = FOLD_AT) {
    return new Set(this.blocks.filter((b) => Transcript.foldable(b) && b.lines > at).map((b) => b.key));
  }

  /** The whole view to write into a cleared terminal, with the blocks in `folded` folded to a summary line. */
  render(folded = new Set(), { cols = 100 } = {}) {
    let out = '';
    let at = 0;
    for (const b of this.blocks) {
      if (!folded.has(b.key) || !Transcript.foldable(b)) continue;
      out += this.text.slice(at, b.start) + summaryLine(b, { cols });
      at = b.end;
    }
    out += this.text.slice(at);
    return paint(out, newPaint(), this.colours);
  }
}

const newPaint = () => ({ input: false, who: 'you' });

/**
 * Colour the command lines in `text`: from where the command line starts (B) to where it starts running (C), in the
 * colour of who types it (the person's, or Claude's from its marker on), kept on after the shell's own colour changes
 * there; reset as it starts running and at each prompt. Output is left as it is. `state` carries on between pieces.
 */
export function paint(text, state, colours) {
  if (!colours.you && !colours.claude) return text;
  let out = '';
  let at = 0;
  const colourNow = () => (state.who === 'claude' ? colours.claude : colours.you) || '';
  const piece = (s) => (state.input ? s.replace(SGR, (m) => m + colourNow()) : s);
  for (const m of text.matchAll(MARK)) {
    out += piece(text.slice(at, m.index));
    at = m.index + m[0].length;
    const mark = readMark(m[1], m[2]);
    if (!mark) {
      out += m[0];
      continue;
    }
    if (mark.kind === 'B') {
      state.input = true;
      state.who = 'you';
      out += m[0] + colourNow();
    } else if (mark.kind === 'W') {
      state.who = 'claude';
      out += m[0] + (state.input ? colourNow() : '');
    } else if (mark.kind === 'C' || mark.kind === 'A') {
      out += (state.input || mark.kind === 'A' ? '\x1b[0m' : '') + m[0];
      state.input = false;
      state.who = 'you';
    } else out += m[0];
  }
  out += piece(text.slice(at));
  return out;
}

/**
 * Keeps the terminal's own answers out of the shell while the view is rebuilt. Programs ask the terminal things (where
 * the cursor is, what kind of terminal it is) and xterm.js answers by "typing" the answer; written again from the kept
 * text, those old questions would be answered again, and the answers would land in the shell as stray text. While
 * held (`hold()` … `release()`, which may nest), `pass(data)` refuses such answers (they start with ESC); what the
 * person types still goes through.
 */
export class ReplayGate {
  constructor() {
    this.held = 0;
  }

  hold() {
    this.held += 1;
  }

  release() {
    this.held = Math.max(0, this.held - 1);
  }

  /** Whether `data` from the terminal may go to the shell now. */
  pass(data) {
    return this.held === 0 || !String(data ?? '').startsWith('\x1b');
  }
}

/** Web addresses in a line of the terminal: [{ url, index }] (a server's "Listening on http://localhost:3000"). */
export function findUrls(line) {
  const found = [];
  for (const m of String(line ?? '').matchAll(/\bhttps?:\/\/[^\s"'<>`]+/g)) {
    const url = m[0].replace(/[),.;:!?\]]+$/, '');
    found.push({ url, index: m.index });
  }
  return found;
}

/**
 * What a link in the terminal opens: a page a command made (`bs-file:<run id>/<path>`, see server/consoles.js
 * madeLines) as { kind: 'file', run, path }, a web address as { kind: 'web', url }, or null.
 */
export function linkTarget(uri) {
  const s = String(uri ?? '');
  const file = /^bs-file:([^/]+)\/(.+)$/.exec(s);
  if (file) {
    try {
      return { kind: 'file', run: decodeURIComponent(file[1]), path: file[2].split('/').map(decodeURIComponent).join('/') };
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(s)) return { kind: 'web', url: s };
  return null;
}

/** Whether a picture or page's path is a picture (it goes to the chat) rather than a web page. */
export const isPicturePath = (p) => /\.(png|jpe?g|gif|svg|webp)$/i.test(String(p ?? ''));
