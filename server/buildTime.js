// Where the time goes while Claude builds a task.
//
// While a job runs, a BuildTimer takes in each event of Claude's stream (the same ones the console's StepLog gets)
// and keeps running totals on the job (`job.time`, saved with it): how long went on running commands (split by kind:
// tests, building and checks, installing packages, the phone tour and screenshots, other commands), reading and
// searching files, editing files, Claude thinking and writing (the gaps when no tool runs, so approximate) and time
// not spent working (getting ready before Claude starts and wrapping up after, waiting and retrying after errors,
// sorting out clashes). It is counted as it goes, not worked out afterwards from the console's steps, since those are
// limited and a long task loses its oldest ones.
//
// The time between two events goes to whatever was going on: the tools still running (split evenly when several run
// at once), else Claude itself. So the categories add up to the time the job really took.
//
// Finished tasks' totals are also kept in a short history (see Jobs.recordTime), for the project's overview in
// Settings (buildTimeOverview).

/** The categories, in the order the page shows them. */
export const CATEGORIES = ['tests', 'build', 'install', 'screens', 'commands', 'reading', 'editing', 'thinking', 'setup', 'retry', 'clashes'];

/**
 * How a command is grouped, by its text: the first rule that matches wins, anything else is 'commands'. Add a rule
 * here for a new kind (and a label and colour for it on the page, see web/src/buildTime.js).
 */
export const COMMAND_RULES = [
  { kind: 'screens', test: /phone-tour|screenshot|tour-(?:measure|look|images)/i },
  {
    kind: 'install',
    test: /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add)\b|\bpip3?\s+install\b|\buv\s+(?:sync|add|pip\s+install)\b|\bpoetry\s+(?:install|add)\b|\b(?:conda|mamba|micromamba)\s+(?:install|create|env\s+create)\b|\bpixi\s+(?:install|add)\b|\bapt(?:-get)?\s+install\b|\bbrew\s+install\b|\bcargo\s+fetch\b|\bgo\s+mod\s+download\b|\bbundle\s+install\b/i,
  },
  {
    kind: 'tests',
    test: /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bnode\s+--test\b|\bpytest\b|\bjest\b|\bvitest\b|\bmocha\b|\bcargo\s+test\b|\bgo\s+test\b|\bunittest\b|\btox\b|\bplaywright\s+test\b/i,
  },
  {
    kind: 'build',
    test: /\bvite\s+build\b|\b(?:npm|pnpm|yarn|bun)\s+run\s+(?:build|lint|check|typecheck)\b|\bcargo\s+(?:build|check|clippy)\b|\bgo\s+(?:build|vet)\b|\bmake\b|\btsc\b|\bwebpack\b|\bnext\s+build\b|\bpython3?\s+-m\s+build\b|\bgradle\b|\bmvn\b|\bnode\s+--check\b|\beslint\b|\bruff\b|\bmypy\b/i,
  },
  { kind: 'clashes', test: /\bgit\s+(?:merge|rebase|cherry-pick|mergetool)\b|\bgit\s+checkout\s+--(?:ours|theirs)\b/i },
];

/** The kind of a command, from its text (see COMMAND_RULES). */
export function commandKind(command) {
  const text = String(command ?? '');
  return COMMAND_RULES.find((r) => r.test.test(text))?.kind ?? 'commands';
}

const READING_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch']);
const EDITING_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const COMMAND_TOOLS = new Set(['Bash', 'BashOutput', 'KillShell', 'KillBash']);

/**
 * The category a tool Claude used counts under, or null for one that is Claude's own (its to-do list, a helper agent
 * whose own tools are counted instead, tools not known here): that time counts as Claude thinking.
 */
export function toolCategory(name, input = {}) {
  if (name === 'Bash') return commandKind(input?.command);
  if (COMMAND_TOOLS.has(name)) return 'commands';
  if (READING_TOOLS.has(name)) return 'reading';
  if (EDITING_TOOLS.has(name)) return 'editing';
  return null;
}

const KEY_CHARS = 80;
const SLOWEST = 5;
const GROUPS = 30;
const SLOWEST_CHARS = 200;

/**
 * A command's text without what only says where it runs or where its output goes, for grouping the same command
 * across tasks: `cd x && npm test 2>&1 | tee .branch-space-run/tests.log` is `npm test`.
 */
export function commandKey(command) {
  let s = String(command ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  for (let i = 0; i < 5; i++) {
    const before = s;
    s = s.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/, '').replace(/^(?:timeout\s+\S+|time)\s+/, '');
    if (s === before) break;
  }
  s = s
    .replace(/\s*\|\s*(?:tee|tail|head|grep|cat|less)\b.*$/, '') // where its output is shown or kept
    .replace(/\s*\d*>&\d/g, '') // 2>&1
    .replace(/\s*\d*>>?\s*\S+/g, '') // > file
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > KEY_CHARS ? `${s.slice(0, KEY_CHARS - 1).trimEnd()}…` : s;
}

/** An empty record of where a job's time went. */
export function emptyTime() {
  return { ms: 0, totals: {}, slowest: [], commands: {} };
}

/** Whether `time` (a job's or an attempt's) holds anything to show. */
export function hasTime(time) {
  return !!time && typeof time === 'object' && time.ms > 0 && !!time.totals;
}

function addTo(totals, cat, ms) {
  if (ms > 0) totals[cat] = (totals[cat] ?? 0) + ms;
}

/** Keep the `SLOWEST` slowest of `list`, slowest first. */
function topSlowest(list) {
  return [...list].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST);
}

/** Keep the `GROUPS` command groups that took the most time in all. */
function topGroups(commands) {
  const entries = Object.entries(commands);
  if (entries.length <= GROUPS) return commands;
  return Object.fromEntries(entries.sort((a, b) => b[1].ms - a[1].ms).slice(0, GROUPS));
}

/**
 * Keeps the time of one job as it runs (see the top of this file). `time`: the record to add to (a job carrying on
 * after Claude's question goes on counting in the one it had), kept up to date in place, so the job can be saved at
 * any moment. Starts in 'setup' (getting ready before Claude starts) until Claude's first event.
 */
export class BuildTimer {
  constructor(time = null, now = Date.now()) {
    this.time = time && typeof time === 'object' && time.totals ? time : emptyTime();
    this.time.slowest ??= [];
    this.time.commands ??= {};
    this.last = now;
    this.phase = 'setup';
    this.running = new Map(); // tool use id -> { cat, at, command? }
  }

  /** Give the time since the last look to what was going on meanwhile. */
  advance(now = Date.now()) {
    const dt = Math.max(0, now - this.last);
    this.last = Math.max(this.last, now);
    if (!dt) return;
    this.time.ms += dt;
    const t = this.time.totals;
    if (this.phase === 'setup' || this.phase === 'retry') return addTo(t, this.phase, dt);
    const counted = [...this.running.values()].filter((r) => r.cat);
    if (!counted.length) return addTo(t, 'thinking', dt);
    // Several at once: each gets its share (the rounding goes to the first).
    const share = Math.floor(dt / counted.length);
    counted.forEach((r, i) => addTo(t, r.cat, i === 0 ? dt - share * (counted.length - 1) : share));
  }

  /** Not working for a while (`phase`: 'setup' while getting Claude started or wrapping up). */
  pause(phase = 'setup', now = Date.now()) {
    this.advance(now);
    this.closeAll(now);
    this.phase = phase;
  }

  /** Take in one event of Claude's stream (parsed). */
  event(ev, now = Date.now()) {
    if (!ev || typeof ev !== 'object') return;
    this.advance(now);
    if (ev.type === 'system') {
      if (/retry/i.test(String(ev.subtype ?? ''))) this.phase = 'retry';
      else if (ev.subtype === 'init') this.phase = 'work';
      return;
    }
    if (ev.type === 'result') {
      // Claude is done: what follows (saving the work, tidying up) is wrapping up.
      this.pause('setup', now);
      return;
    }
    if (ev.type !== 'assistant' && ev.type !== 'user') return;
    this.phase = 'work';
    const content = ev.message?.content;
    for (const part of Array.isArray(content) ? content : []) {
      if (part?.type === 'tool_use' && part.id) {
        const input = part.input && typeof part.input === 'object' ? part.input : {};
        const command = part.name === 'Bash' && typeof input.command === 'string' && !input.run_in_background ? input.command : null;
        this.running.set(part.id, { cat: toolCategory(part.name, input), at: now, command });
      } else if (part?.type === 'tool_result' && part.tool_use_id) {
        this.close(part.tool_use_id, now, part.is_error === true);
      }
    }
  }

  /** A tool call ended (`failed`: its result was an error). A test run that failed is counted (`failedTests`). */
  close(id, now, failed = false) {
    const r = this.running.get(id);
    if (!r) return;
    this.running.delete(id);
    if (r.command) this.noteCommand(r.command, r.cat, now - r.at);
    if (failed && r.cat === 'tests') this.time.failedTests = (this.time.failedTests ?? 0) + 1;
  }

  closeAll(now) {
    for (const id of [...this.running.keys()]) this.close(id, now);
  }

  /** A command that ended after `ms`: into its group and, when among the slowest, the slowest list. */
  noteCommand(command, kind, ms) {
    const key = commandKey(command);
    if (!key) return;
    const g = (this.time.commands[key] ??= { n: 0, ms: 0, kind });
    g.n++;
    g.ms += ms;
    this.time.commands = topGroups(this.time.commands);
    const text = String(command).trim();
    this.time.slowest = topSlowest([...this.time.slowest, { command: text.length > SLOWEST_CHARS ? `${text.slice(0, SLOWEST_CHARS - 1)}…` : text, key, kind, ms }]);
  }

  /** The job ended: count up to now, and end what still ran. Returns the record. */
  stop(now = Date.now()) {
    this.advance(now);
    this.closeAll(now);
    this.phase = 'setup';
    return this.time;
  }
}

/** Several records (a task's attempts) as one: the totals added up, the slowest commands and groups merged. */
export function mergeTimes(times) {
  const out = emptyTime();
  for (const t of times) {
    if (!hasTime(t)) continue;
    out.ms += t.ms;
    if (t.failedTests) out.failedTests = (out.failedTests ?? 0) + t.failedTests;
    for (const [cat, ms] of Object.entries(t.totals)) addTo(out.totals, cat, ms);
    out.slowest = topSlowest([...out.slowest, ...(t.slowest ?? [])]);
    for (const [key, g] of Object.entries(t.commands ?? {})) {
      const o = (out.commands[key] ??= { n: 0, ms: 0, kind: g.kind });
      o.n += g.n;
      o.ms += g.ms;
    }
  }
  out.commands = topGroups(out.commands);
  return out;
}

/** A command counts as slow in the overview when it takes at least this long on average. */
export const SLOW_MS = 5000;
/** The overview covers at most this many of the latest finished tasks. */
export const OVERVIEW_TASKS = 20;

/**
 * The project's overview of where build time goes, from the finished tasks' records (`entries`: { id, branch,
 * title, endedAt, time }, see Jobs.recordTime), the latest `limit` with time data:
 * `{ tasks, avgMs, totals, medianMs, longest, slowCommands }`: per category the average time per task; the median
 * task time and the longest tasks (with their titles); and the commands most often slow, grouped by command text,
 * with in how many tasks they ran, how often and their average time per run. `{ tasks: 0 }` when there is no data.
 */
export function buildTimeOverview(entries, { limit = OVERVIEW_TASKS, slowMs = SLOW_MS } = {}) {
  const list = (Array.isArray(entries) ? entries : [])
    .filter((e) => hasTime(e?.time))
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .slice(0, limit);
  if (!list.length) return { tasks: 0 };
  const n = list.length;
  const sums = {};
  for (const e of list) for (const [cat, ms] of Object.entries(e.time.totals)) addTo(sums, cat, ms);
  const totals = Object.fromEntries(CATEGORIES.filter((c) => sums[c]).map((c) => [c, Math.round(sums[c] / n)]));
  const times = list.map((e) => e.time.ms).sort((a, b) => a - b);
  const medianMs = n % 2 ? times[(n - 1) / 2] : Math.round((times[n / 2 - 1] + times[n / 2]) / 2);
  const longest = [...list].sort((a, b) => b.time.ms - a.time.ms).slice(0, 3)
    .map((e) => ({ id: e.id ?? null, branch: e.branch ?? null, title: e.title ?? e.branch ?? 'A task', ms: e.time.ms, endedAt: e.endedAt ?? null }));
  const groups = new Map();
  for (const e of list) {
    for (const [key, g] of Object.entries(e.time.commands ?? {})) {
      const o = groups.get(key) ?? { command: key, kind: g.kind ?? commandKind(key), tasks: 0, runs: 0, ms: 0 };
      o.tasks++;
      o.runs += g.n;
      o.ms += g.ms;
      groups.set(key, o);
    }
  }
  const slowCommands = [...groups.values()]
    .map((g) => ({ command: g.command, kind: g.kind, tasks: g.tasks, runs: g.runs, avgMs: Math.round(g.ms / Math.max(1, g.runs)) }))
    .filter((g) => g.avgMs >= slowMs)
    .sort((a, b) => b.tasks - a.tasks || b.avgMs - a.avgMs)
    .slice(0, 8);
  return { tasks: n, avgMs: Math.round(times.reduce((s, t) => s + t, 0) / n), totals, medianMs, longest, slowCommands };
}
