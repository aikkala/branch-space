// What a job's card shows of its output: the job runs in a terminal of its own (see server/chatJobs.js), so its output
// has what a terminal understands. JobScreen reads it as a terminal would, enough for a log to look right: colours and
// bold, carriage returns and cursor moves that redraw a progress bar in place, erased lines, tabs and backspaces.
// Lines are never wrapped here (the page wraps them), and clearing the screen starts a fresh screen below what was
// shown before instead of throwing it away, so the whole run can still be read back.

/** The size of a job's terminal (see JOB_COLS and JOB_ROWS in server/chatJobs.js). */
export const SCREEN_ROWS = 30;
/** The most lines a card keeps (the oldest go first); the job's saved output has them all. */
export const MAX_LINES = 5000;

const PLAIN = Object.freeze({});
const LEVELS = [0, 95, 135, 175, 215, 255];

/** One of the 256 terminal colours: 0–15 as its number (shown with the theme's colours), the rest as rgb(…). */
export function colour256(n) {
  if (!Number.isInteger(n) || n < 0 || n > 255) return null;
  if (n < 16) return n;
  if (n >= 232) {
    const g = 8 + (n - 232) * 10;
    return `rgb(${g},${g},${g})`;
  }
  const i = n - 16;
  return `rgb(${LEVELS[Math.floor(i / 36)]},${LEVELS[Math.floor(i / 6) % 6]},${LEVELS[i % 6]})`;
}

/** The style after an SGR sequence's numbers (`params`), starting from `style`. */
export function applySgr(style, params) {
  const s = { ...style };
  const p = params.length ? params : [0];
  for (let i = 0; i < p.length; i++) {
    const n = p[i];
    if (n === 0 || Number.isNaN(n)) {
      for (const k of Object.keys(s)) delete s[k];
    } else if (n === 1) s.bold = true;
    else if (n === 2) s.dim = true;
    else if (n === 3) s.italic = true;
    else if (n === 4) s.underline = true;
    else if (n === 7) s.inverse = true;
    else if (n === 22) {
      delete s.bold;
      delete s.dim;
    } else if (n === 23) delete s.italic;
    else if (n === 24) delete s.underline;
    else if (n === 27) delete s.inverse;
    else if (n >= 30 && n <= 37) s.fg = n - 30;
    else if (n >= 90 && n <= 97) s.fg = n - 90 + 8;
    else if (n === 39) delete s.fg;
    else if (n >= 40 && n <= 47) s.bg = n - 40;
    else if (n >= 100 && n <= 107) s.bg = n - 100 + 8;
    else if (n === 49) delete s.bg;
    else if (n === 38 || n === 48) {
      const key = n === 38 ? 'fg' : 'bg';
      if (p[i + 1] === 5) {
        const c = colour256(p[i + 2]);
        if (c != null) s[key] = c;
        i += 2;
      } else if (p[i + 1] === 2) {
        const [r, g, b] = p.slice(i + 2, i + 5).map((x) => Math.max(0, Math.min(255, x || 0)));
        s[key] = `rgb(${r},${g},${b})`;
        i += 4;
      }
    }
  }
  return Object.keys(s).length ? Object.freeze(s) : PLAIN;
}

/** Two styles that look the same. */
const sameStyle = (a, b) => a === b || (a.fg === b.fg && a.bg === b.bg && !!a.bold === !!b.bold && !!a.dim === !!b.dim
  && !!a.italic === !!b.italic && !!a.underline === !!b.underline && !!a.inverse === !!b.inverse);

/**
 * A job's output read as a terminal shows it. `write(text)` adds what it printed (a piece may end mid-sequence: the
 * rest comes with the next piece); `lines` are the lines so far, each { chars, styles, v } (`v` changes whenever the
 * line does, so a page can redraw only those); `segments(line)` gives a line as runs of text in one style.
 */
export class JobScreen {
  constructor({ rows = SCREEN_ROWS, maxLines = MAX_LINES } = {}) {
    this.rows = rows;
    this.maxLines = maxLines;
    this.lines = [];
    this.row = 0;
    this.col = 0;
    this.top = 0; // the first line of the screen as it is now (where the cursor's row 1 is)
    this.style = PLAIN;
    this.partial = '';
    this.saved = null;
    this.dropped = 0; // lines dropped from the front so far (beyond maxLines)
    this.version = 0;
  }

  line(row) {
    while (this.lines.length <= row) this.lines.push({ chars: [], styles: [], v: 0 });
    return this.lines[row];
  }

  touch(l) {
    l.v++;
    this.version++;
  }

  /** The first line the cursor may move up to: the screen's top. */
  screenTop() {
    return Math.max(this.top, this.lines.length - this.rows, 0);
  }

  put(ch) {
    const l = this.line(this.row);
    while (l.chars.length < this.col) {
      l.chars.push(' ');
      l.styles.push(PLAIN);
    }
    l.chars[this.col] = ch;
    l.styles[this.col] = this.style;
    this.col++;
    this.touch(l);
  }

  newline() {
    this.row++;
    this.col = 0;
    this.line(this.row);
    this.trim();
  }

  /** Keep at most maxLines lines, dropping the oldest. */
  trim() {
    const over = this.lines.length - this.maxLines;
    if (over <= 0) return;
    this.lines.splice(0, over);
    this.row = Math.max(0, this.row - over);
    this.top = Math.max(0, this.top - over);
    if (this.saved) this.saved.row = Math.max(0, this.saved.row - over);
    this.dropped += over;
    this.version++;
  }

  /** Erase in the current line: 0 from the cursor to its end, 1 from its start to the cursor, 2 all of it. */
  eraseLine(mode) {
    const l = this.line(this.row);
    if (mode === 2) {
      l.chars = [];
      l.styles = [];
    } else if (mode === 1) {
      for (let i = 0; i <= this.col && i < l.chars.length; i++) {
        l.chars[i] = ' ';
        l.styles[i] = PLAIN;
      }
    } else {
      l.chars.length = Math.min(l.chars.length, this.col);
      l.styles.length = l.chars.length;
    }
    this.touch(l);
  }

  csi(params, final, priv) {
    const n = (i, d = 1) => (Number.isFinite(params[i]) && params[i] > 0 ? params[i] : d);
    if (priv) return; // (a terminal's modes, such as hiding the cursor: nothing to show)
    switch (final) {
      case 'm':
        this.style = applySgr(this.style, params);
        break;
      case 'K':
        this.eraseLine(params[0] || 0);
        break;
      case 'J': {
        const mode = params[0] || 0;
        if (mode === 2 || mode === 3) {
          // (A fresh screen below what was shown, which stays to be read back.)
          const last = this.lines.length - 1;
          const empty = last >= 0 && !this.lines[last].chars.length;
          this.row = empty ? last : last + 1;
          this.col = 0;
          this.line(this.row);
          this.top = this.row;
          this.trim();
        } else if (mode === 0) {
          this.eraseLine(0);
          if (this.lines.length > this.row + 1) {
            this.lines.length = this.row + 1;
            this.version++;
          }
        }
        break;
      }
      case 'A':
        this.row = Math.max(this.screenTop(), this.row - n(0));
        break;
      case 'B':
        this.row += n(0);
        this.line(this.row);
        this.trim();
        break;
      case 'C':
        this.col += n(0);
        break;
      case 'D':
        this.col = Math.max(0, this.col - n(0));
        break;
      case 'E':
        this.row += n(0);
        this.col = 0;
        this.line(this.row);
        this.trim();
        break;
      case 'F':
        this.row = Math.max(this.screenTop(), this.row - n(0));
        this.col = 0;
        break;
      case 'G':
        this.col = n(0) - 1;
        break;
      case 'H':
      case 'f':
        this.row = this.screenTop() + n(0) - 1;
        this.col = n(1) - 1;
        this.line(this.row);
        this.trim();
        break;
      case 'd':
        this.row = this.screenTop() + n(0) - 1;
        this.line(this.row);
        this.trim();
        break;
      case 'P': {
        const l = this.line(this.row);
        l.chars.splice(this.col, n(0));
        l.styles.splice(this.col, n(0));
        this.touch(l);
        break;
      }
      case 'X': {
        const l = this.line(this.row);
        for (let i = this.col; i < Math.min(l.chars.length, this.col + n(0)); i++) {
          l.chars[i] = ' ';
          l.styles[i] = PLAIN;
        }
        this.touch(l);
        break;
      }
      case 's':
        this.saved = { row: this.row, col: this.col };
        break;
      case 'u':
        if (this.saved) ({ row: this.row, col: this.col } = this.saved);
        break;
      default:
        break;
    }
  }

  /** Add what the job printed next. */
  write(text) {
    const s = this.partial + String(text ?? '');
    this.partial = '';
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\x1b') {
        const end = this.escape(s, i);
        if (end < 0) {
          // (The rest of the sequence comes with the next piece; a very long one is dropped.)
          this.partial = s.length - i < 512 ? s.slice(i) : '';
          break;
        }
        i = end;
        continue;
      }
      if (ch === '\r') this.col = 0;
      else if (ch === '\n') this.newline();
      else if (ch === '\b') this.col = Math.max(0, this.col - 1);
      else if (ch === '\t') {
        const to = (Math.floor(this.col / 8) + 1) * 8;
        while (this.col < to) this.put(' ');
      } else if (ch >= ' ' && ch !== '\x7f') this.put(ch);
      i++;
    }
    if (!this.lines.length) this.line(0);
    return this;
  }

  /** Read the escape sequence starting at `s[i]`; returns where it ends, or -1 when it isn't complete yet. */
  escape(s, i) {
    const next = s[i + 1];
    if (next === undefined) return -1;
    if (next === '[') {
      let j = i + 2;
      while (j < s.length && /[0-?]/.test(s[j])) j++;
      while (j < s.length && /[ -/]/.test(s[j])) j++;
      if (j >= s.length) return -1;
      const body = s.slice(i + 2, j);
      const priv = /^[?<=>]/.test(body);
      const params = body.replace(/^[?<=>]/, '').split(/[;:]/).map((x) => (x === '' ? NaN : Number(x)));
      this.csi(body === '' ? [] : params.map((x) => (Number.isNaN(x) ? 0 : x)), s[j], priv);
      return j + 1;
    }
    if (next === ']' || next === 'P' || next === '_' || next === '^') {
      // (A title, a link or the like: until BEL or ESC \. The text a link wraps comes after it, and shows.)
      for (let j = i + 2; j < s.length; j++) {
        if (s[j] === '\x07') return j + 1;
        if (s[j] === '\x1b' && s[j + 1] === '\\') return j + 2;
        if (s[j] === '\x1b' && s[j + 1] === undefined) return -1;
      }
      return -1;
    }
    if ('()*+'.includes(next)) return i + 2 < s.length ? i + 3 : -1;
    if (next === '7') this.saved = { row: this.row, col: this.col };
    else if (next === '8' && this.saved) ({ row: this.row, col: this.col } = this.saved);
    else if (next === 'M') this.row = Math.max(this.screenTop(), this.row - 1);
    else if (next === 'D') this.newline();
    else if (next === 'E') this.newline();
    else if (next === 'c') {
      this.style = PLAIN;
      this.csi([2], 'J', false);
    }
    return i + 2;
  }

  /** Line `l` as runs of text in one style: [{ text, style }]. */
  segments(l) {
    const out = [];
    for (let i = 0; i < l.chars.length; i++) {
      const st = l.styles[i] ?? PLAIN;
      const last = out[out.length - 1];
      if (last && sameStyle(last.style, st)) last.text += l.chars[i];
      else out.push({ text: l.chars[i], style: st });
    }
    return out;
  }

  /** What is shown as plain text (no styles), lines joined. */
  text() {
    return this.lines.map((l) => l.chars.join('').replace(/\s+$/, '')).join('\n').replace(/\n+$/, '');
  }
}

/**
 * How a run of text in `style` is drawn: { className, css }. The 16 basic colours are the theme's (classes, see
 * styles.css); others a program chose itself (256 colours, or exact ones) come as they are.
 */
export function styleLook(style = PLAIN) {
  let { fg, bg } = style;
  const classes = [];
  if (style.inverse) {
    [fg, bg] = [bg, fg];
    if (fg == null) classes.push('ansi-inverse-fg');
    if (bg == null) classes.push('ansi-inverse-bg');
  }
  const css = {};
  if (typeof fg === 'number') classes.push(`ansi-fg-${fg}`);
  else if (fg) css.color = fg;
  if (typeof bg === 'number') classes.push(`ansi-bg-${bg}`);
  else if (bg) css.backgroundColor = bg;
  if (style.bold) classes.push('ansi-bold');
  if (style.dim) classes.push('ansi-dim');
  if (style.italic) classes.push('ansi-italic');
  if (style.underline) classes.push('ansi-underline');
  return { className: classes.join(' '), css };
}

/**
 * Where a job's new output (`at`: how much it had printed before it; `length`) goes, given how much the card has
 * (`end`, or null before it got any): 'add' right after, 'skip' (it has it already), 'part' (it has its start), or
 * 'reload' (some went missing: fetch the end of it again).
 */
export function outputFits(end, at, length) {
  if (end == null) return 'wait';
  if (at === end) return 'add';
  if (at + length <= end) return 'skip';
  if (at < end) return 'part';
  return 'reload';
}
