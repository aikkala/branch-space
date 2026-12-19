// The branch panel's console: what Claude ran during a job and what it printed.
//
// Two sources:
// - The job's stream (Claude Code's stream-json output): each `tool_use` is a step, and the matching `tool_result`
//   (in a `user` message) is its output. Claude's short messages are steps too. See StepLog and stepsFromLog.
// - Live output of long commands: Claude Code only reports a command's output once it ends, so jobs are asked to
//   also write the output of long commands to a log file in RUN_FOLDER in their folder; LiveTail follows the newest
//   one there, like `tail -f`.
// Everything kept is limited (lines and characters per step, number of steps, total size), so it never grows
// without bound.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { describeTool, plainToolActivity } from './claude.js';

/** The folder in a job's worktree where long commands write their output (ignored by git, see prepareRunFolder). */
export const RUN_FOLDER = '.branch-space-run';
/** Per step (and for the live view): at most this many of the last lines… */
export const MAX_LINES = 3000;
/** …and this many characters. */
export const MAX_CHARS = 200_000;
/** What isn't a command (a file Claude read, a search): only its last few lines are kept. */
export const SHORT_LINES = 40;
/** At most this many steps are kept; older ones are dropped (and counted). */
export const MAX_STEPS = 200;
/** All the steps' output together: past this, the oldest outputs are cut down to their last few lines. */
export const TOTAL_CHARS = 2_000_000;
/** The note shown where output was cut. */
export const CUT_NOTE = '(earlier output cut)';

const SAID_CHARS = 2000;
const COMMAND_TOOLS = new Set(['Bash', 'BashOutput']);

/** The last `lines` lines (and at most `chars` characters) of `text`: { text, cut } (cut: something was left out). */
export function keepLast(text, { lines = MAX_LINES, chars = MAX_CHARS } = {}) {
  let s = String(text ?? '');
  let cut = false;
  if (s.length > chars) {
    s = s.slice(-chars);
    s = s.slice(s.indexOf('\n') + 1 || 0); // don't start in the middle of a line
    cut = true;
  }
  // Count lines from the end, without splitting all of a big text.
  let at = s.length;
  if (s.endsWith('\n')) at--;
  for (let n = 0; n < lines; n++) {
    at = at > 0 ? s.lastIndexOf('\n', at - 1) : -1;
    if (at < 0) break;
  }
  if (at >= 0) {
    s = s.slice(at + 1);
    cut = true;
  }
  return { text: s, cut };
}

/** The text of a `tool_result`'s content: a string, or a list of parts (text parts joined, pictures named). */
export function toolResultText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return typeof content === 'object' && content.text ? String(content.text) : '';
  return content
    .map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text ?? '' : p?.type === 'image' ? '[a picture]' : ''))
    .filter((s) => s !== '')
    .join('\n');
}

/**
 * The steps of one job, built from its stream events one by one. Each step is
 * `{ id, kind: 'said'|'ran', at?, text?, tool?, title?, command?, output?, cut?, error?, running? }`:
 * 'said' is something Claude wrote (`text`); 'ran' is a tool it used, with what it ran (`command` for a command,
 * else `title`, e.g. "Read: src/app.js") and, once it finished, its `output`. `at` is when the step came in (so the
 * branch's console can show it in order with the commands run there); steps rebuilt from a log have none.
 */
export class StepLog {
  constructor({ maxSteps = MAX_STEPS, maxLines = MAX_LINES, maxChars = MAX_CHARS, totalChars = TOTAL_CHARS, now = () => Date.now() } = {}) {
    this.limits = { maxSteps, maxLines, maxChars, totalChars };
    this.now = now;
    this.stamp = true; // (off while steps are rebuilt from a log: when they happened isn't known)
    this.steps = [];
    this.dropped = 0; // steps left out from the start (too many)
    this.said = 0;
  }

  /** Take in one stream event (parsed, or a line of JSON). Returns the steps it added or changed. */
  add(ev) {
    if (typeof ev === 'string') {
      try {
        ev = JSON.parse(ev);
      } catch {
        return [];
      }
    }
    const changed = [];
    if (ev?.type === STEP_EVENT && ev.step && typeof ev.step === 'object') {
      // A step Branch Space ran itself (a command Claude handed over, see Jobs.handOver), as written to the job's log.
      const { output, error, ...rest } = ev.step;
      const step = this.push({ ...rest, id: String(rest.id ?? `bs-${this.steps.length + this.dropped}`), kind: 'ran', running: undefined });
      if (output !== undefined) this.setOutput(step, String(output), !!error);
      return [step];
    }
    if (ev?.type === 'assistant') {
      for (const part of ev.message?.content ?? []) {
        if (part.type === 'text' && part.text?.trim()) {
          const said = part.text.trim();
          changed.push(this.push({ id: `said-${++this.said}`, kind: 'said', text: said.length > SAID_CHARS ? `${said.slice(0, SAID_CHARS)}…` : said }));
        } else if (part.type === 'tool_use') {
          const input = part.input ?? {};
          const command = COMMAND_TOOLS.has(part.name) && typeof input.command === 'string' ? input.command : undefined;
          changed.push(this.push({
            id: part.id ?? `tool-${this.steps.length + this.dropped}`,
            kind: 'ran',
            tool: part.name,
            title: command ? (input.description ? String(input.description) : undefined) : plainToolActivity(part),
            // The technical wording ("Edit: a.css"), for the person who wants to see exactly what ran: shown on hover.
            ...(command ? {} : { detail: describeTool(part) }),
            command,
            running: true,
          }));
        }
      }
    } else if (ev?.type === 'user') {
      const content = ev.message?.content;
      for (const part of Array.isArray(content) ? content : []) {
        if (part?.type !== 'tool_result') continue;
        const step = this.steps.find((s) => s.id === part.tool_use_id);
        if (!step) continue;
        this.setOutput(step, toolResultText(part.content), !!part.is_error);
        changed.push(step);
      }
      this.budget();
    }
    return changed;
  }

  push(step) {
    if (this.stamp) step.at = this.now();
    this.steps.push(step);
    while (this.steps.length > this.limits.maxSteps) {
      this.steps.shift();
      this.dropped++;
    }
    return step;
  }

  setOutput(step, text, error) {
    const short = !COMMAND_TOOLS.has(step.tool);
    const { text: kept, cut } = keepLast(text, short ? { lines: SHORT_LINES, chars: 8000 } : { lines: this.limits.maxLines, chars: this.limits.maxChars });
    step.output = kept;
    step.cut = cut || undefined;
    step.error = error || undefined;
    step.running = undefined;
  }

  /** Keep the steps' output together under the total limit: cut the oldest down first. */
  budget() {
    let total = this.steps.reduce((n, s) => n + (s.output?.length ?? 0), 0);
    for (const step of this.steps) {
      if (total <= this.limits.totalChars) break;
      if (!step.output || step.output.length < 4000) continue;
      const before = step.output.length;
      const { text } = keepLast(step.output, { lines: SHORT_LINES, chars: 4000 });
      step.output = text;
      step.cut = true;
      total -= before - text.length;
    }
  }

  /** What the page gets: `{ steps, dropped }`. */
  view() {
    return { steps: this.steps, dropped: this.dropped };
  }
}

/** The event Branch Space adds to a job's log for a step it ran itself ({ type, step }, see StepLog.add). */
export const STEP_EVENT = 'branch-space-step';

/** The event Branch Space adds to a job's log when it ends, keeping the last live output (see LiveTail). */
export const LIVE_EVENT = 'branch-space-live';

/**
 * A finished (or earlier) job's console, rebuilt from its log file: `{ steps, dropped, live }`. Only the end of a
 * long log is read (`into`: a StepLog to add the steps to, e.g. one that goes on). `live` is the last live output kept when the job ended ({ file, text, cut }), or null.
 */
export function stepsFromLog(file, { tail = 8 * 1024 * 1024, into = new StepLog() } = {}) {
  const steps = into;
  let live = null;
  let text = '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - tail);
    const buf = Buffer.alloc(size - start);
    text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, start));
    if (start > 0) {
      text = text.slice(text.indexOf('\n') + 1); // (the first line may be cut)
      steps.dropped = 1; // some earlier steps aren't known
    }
  } catch {
    return { steps: [], dropped: 0, live: null };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const stamping = steps.stamp;
  steps.stamp = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === LIVE_EVENT) live = { file: ev.file ?? null, ...keepLast(ev.text ?? '') };
    else steps.add(ev);
  }
  steps.stamp = stamping;
  // Steps of an earlier run that never got their output (Claude was stopped) aren't running any more.
  for (const s of steps.steps) if (s.running) s.running = undefined;
  return { ...steps.view(), live };
}

/**
 * Make RUN_FOLDER in a job's worktree, ignored by git so it is never committed: it holds a `.gitignore` with `*`
 * (which ignores the folder's files and itself), the same in every project, with nothing added to the project's own
 * `.gitignore`. Returns the folder, or null when it couldn't be made.
 */
export function prepareRunFolder(worktree) {
  if (!worktree) return null;
  const folder = path.join(worktree, RUN_FOLDER);
  try {
    fs.mkdirSync(folder, { recursive: true });
    const ignore = path.join(folder, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '# Branch Space: output of long commands, never committed\n*\n');
    return folder;
  } catch {
    return null;
  }
}

/** What a job is told about long commands (see LiveTail). */
export function runFolderPrompt() {
  return [
    '',
    'The person can watch what your commands print. Claude Code only passes on a command\'s output when it ends, so for',
    'scripts or commands that may run longer than about a minute (test suites, builds, installs, training runs), also',
    `send their output to a log file in the \`${RUN_FOLDER}/\` folder of this worktree, for example`,
    `\`npm test 2>&1 | tee ${RUN_FOLDER}/tests.log\` (one short name per command). That folder is ignored by git: never`,
    'commit it or add it to .gitignore.',
  ];
}

/**
 * Follows the newest `.log` file in a job's RUN_FOLDER (like `tail -f`), keeping its last MAX_LINES lines.
 * Emits 'output' with `{ file, text, reset }`: `text` is what was added (or, with `reset`, all that is kept, for a
 * new file). It polls, since watching files isn't reliable everywhere.
 */
export class LiveTail extends EventEmitter {
  constructor(folder, { interval = 1000, maxLines = MAX_LINES, maxChars = MAX_CHARS } = {}) {
    super();
    this.folder = folder;
    this.interval = interval;
    this.limits = { lines: maxLines, chars: maxChars };
    this.file = null;
    this.offset = 0;
    this.text = '';
    this.cut = false;
    this.partial = Buffer.alloc(0); // bytes of a character cut at the end of a read
    this.timer = null;
  }

  start() {
    if (!this.timer) {
      this.timer = setInterval(() => this.poll(), this.interval);
      this.timer.unref?.();
    }
    return this;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    try {
      this.poll(); // what was written last
    } catch {
      /* the folder may be gone */
    }
  }

  /** The newest log file in the folder (by when it was last written), or null. */
  newest() {
    let best = null;
    let names = [];
    try {
      names = fs.readdirSync(this.folder);
    } catch {
      return null;
    }
    for (const name of names) {
      if (!name.endsWith('.log')) continue;
      try {
        const st = fs.statSync(path.join(this.folder, name));
        if (st.isFile() && (!best || st.mtimeMs > best.mtimeMs)) best = { name, mtimeMs: st.mtimeMs, size: st.size };
      } catch {
        /* removed meanwhile */
      }
    }
    return best;
  }

  /** Read what was added since the last look; emits 'output' when there is something. */
  poll() {
    const latest = this.newest();
    if (!latest) return;
    let reset = false;
    if (latest.name !== this.file || latest.size < this.offset) {
      // A new file (or the old one started over): begin with its end.
      this.file = latest.name;
      this.offset = Math.max(0, latest.size - this.limits.chars * 2);
      this.text = '';
      this.cut = this.offset > 0;
      this.partial = Buffer.alloc(0);
      reset = true;
    }
    if (latest.size === this.offset && !reset) return;
    let added = '';
    let fd;
    try {
      fd = fs.openSync(path.join(this.folder, this.file), 'r');
      const length = Math.max(0, latest.size - this.offset);
      const buf = Buffer.alloc(length);
      const read = fs.readSync(fd, buf, 0, length, this.offset);
      this.offset += read;
      let bytes = Buffer.concat([this.partial, buf.subarray(0, read)]);
      const whole = completeUtf8(bytes);
      this.partial = bytes.subarray(whole);
      bytes = bytes.subarray(0, whole);
      added = bytes.toString('utf8');
      if (reset && this.cut) added = added.slice(added.indexOf('\n') + 1);
    } catch {
      return;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    if (!added && !reset) return;
    const kept = keepLast(this.text + added, this.limits);
    this.text = kept.text;
    this.cut = this.cut || kept.cut;
    this.emit('output', { file: this.file, text: reset ? this.text : keepLast(added, this.limits).text, reset, cut: this.cut || undefined });
  }

  /** All that is kept: `{ file, text, cut }`, or null before any log file was written. */
  snapshot() {
    return this.file ? { file: this.file, text: this.text, cut: this.cut || undefined } : null;
  }
}

/** How many bytes at the start of `buf` are whole UTF-8 characters (a character may be cut at the end). */
function completeUtf8(buf) {
  let i = buf.length;
  // Look back at most 3 bytes for the start of a multi-byte character.
  for (let back = 1; back <= Math.min(3, buf.length); back++) {
    const b = buf[buf.length - back];
    if ((b & 0xc0) === 0x80) continue; // a continuation byte
    if (b >= 0xc0) {
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      if (back < need) i = buf.length - back;
    }
    break;
  }
  return i;
}
