import os from 'node:os';

/**
 * Background details for "Report an issue": a small, deliberate bundle of what happened recently (the last errors
 * the server logged, the last Claude job that failed, which project and branch were open, the computer and the
 * version), cleaned of private details. It is only put together when the person has said yes (see report.js).
 */

const MAX_ERRORS = 20; // kept in memory
const SHOWN_ERRORS = 5; // put in the bundle
const MAX_ERROR = 600;
const MAX_JOB_TEXT = 1_200;
export const MAX_BUNDLE = 3_500;

// ---- recent errors ------------------------------------------------------------------------------------------

const errors = []; // newest last: [{ at, text }]

/** Remember an error the server ran into (only the newest few are kept, in memory). */
export function recordError(...parts) {
  const text = parts
    .map((p) => (p instanceof Error ? p.stack || p.message : typeof p === 'string' ? p : safeJson(p)))
    .join(' ')
    .trim();
  if (!text) return;
  errors.push({ at: Date.now(), text: text.slice(0, 4_000) });
  if (errors.length > MAX_ERRORS) errors.splice(0, errors.length - MAX_ERRORS);
}

/** The newest `n` errors remembered, oldest first. */
export function recentErrors(n = SHOWN_ERRORS) {
  return errors.slice(-n);
}

/** Forget the remembered errors (for tests). */
export function clearErrors() {
  errors.length = 0;
}

let watching = false;
/** Remember everything the server prints with console.error, as well as printing it as before. */
export function watchConsoleErrors() {
  if (watching) return;
  watching = true;
  const original = console.error.bind(console);
  console.error = (...args) => {
    try {
      recordError(...args);
    } catch {
      /* never let remembering an error break printing it */
    }
    original(...args);
  };
}

function safeJson(v) {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// ---- cleaning -----------------------------------------------------------------------------------------------

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with private details taken out: home-folder paths become `~`, email addresses and anything that looks
 * like a token, key or password are removed.
 */
export function cleanDetails(text, { home = os.homedir() } = {}) {
  let s = String(text ?? '');
  // Home folders: this computer's own first, then anyone's (/home/x, /Users/x, C:\Users\x).
  if (home && home.length > 1) s = s.replace(new RegExp(escape(home), 'g'), '~');
  s = s.replace(/\/(?:home|Users)\/[^/\s'"`:]+/g, '~');
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s'"`:]+/gi, '~');
  // Addresses with a name and password in them (https://user:pass@host).
  s = s.replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[removed]@');
  // Email addresses.
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email removed]');
  // Things given after a word like token, key, secret or password.
  s = s.replace(/\b(bearer)\s+[A-Za-z0-9+/_.=-]{8,}/gi, '$1 [removed]');
  s = s.replace(/\b([\w-]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|auth))(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi,
    (_m, word, sep) => `${word}${sep}[removed]`);
  // Well-known token shapes (GitHub, Anthropic and other API keys, AWS, Slack, JWTs).
  s = s.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/g, '[removed]');
  // Any other long run of letters and digits that isn't a commit id: likely a key.
  s = s.replace(/[A-Za-z0-9+/_=-]{32,}/g, (m) => {
    if (/^[0-9a-f]{32,40}$/.test(m)) return m; // commit ids
    if (!/\d/.test(m) || !/[A-Za-z]/.test(m)) return m; // plain words joined up, or numbers
    if (/^[\w/-]+$/.test(m) && /[-_/]/.test(m) && !/[A-Z].*\d|\d.*[A-Z]/.test(m)) return m; // e-g-branch-names-1
    return '[removed]';
  });
  return s;
}

// ---- the bundle ---------------------------------------------------------------------------------------------

const short = (s, n) => {
  const t = String(s ?? '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const PROBLEM = new Set(['failed', 'interrupted']);

/** The Claude job to tell about: the one on `branch` when it went wrong, otherwise the most recent that did. */
export function lastProblemJob(jobs, branch = null) {
  const list = Object.values(jobs ?? {}).filter((j) => j && PROBLEM.has(j.status));
  const onBranch = branch ? list.find((j) => j.branch === branch) : null;
  if (onBranch) return onBranch;
  return list.sort((a, b) => (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0))[0] ?? null;
}

function describeJob(job) {
  const what = { failed: job.unfinishedReason ? 'not finished' : 'failed', interrupted: 'stopped when Branch Space closed' }[job.status] ?? job.status;
  const lines = [`- Branch: ${job.branch}, ${what}${job.endedAt ? ` (${new Date(job.endedAt).toISOString()})` : ''}`];
  if (job.kind && job.kind !== 'task') lines.push(`- Kind of work: ${job.kind}`);
  if (job.unfinishedReason) lines.push(`- Claude said: ${short(job.unfinishedReason, 400)}`);
  if (job.activity) lines.push(`- Last thing it was doing: ${short(job.activity, 300)}`);
  if (job.summary) lines.push(`- Its final message or error:\n${indent(short(job.summary, MAX_JOB_TEXT))}`);
  return lines.join('\n');
}

const indent = (s) => s.split('\n').map((l) => `    ${l}`).join('\n');

/**
 * The bundle as plain text, cleaned and capped. `project` is { name, branch, jobs } for the project that was
 * open (or null), `errors` the recent errors, `version` the version running.
 */
export function buildBundle({ project = null, errors: errs = recentErrors(), version = null, system = systemInfo(), home } = {}) {
  const parts = [];
  parts.push(`Branch Space version: ${version ? String(version).slice(0, 7) : 'unknown'}`);
  parts.push(`Computer: ${system}`);
  if (project) {
    parts.push(`Project open: ${project.name ?? 'unknown'}`);
    parts.push(`Branch in view: ${project.branch || 'none'}`);
  } else {
    parts.push('Project open: none (the start screen)');
  }
  const job = project ? lastProblemJob(project.jobs, project.branch) : null;
  parts.push(job ? `Last Claude job that went wrong:\n${describeJob(job)}` : 'Last Claude job that went wrong: none');
  if (errs?.length) {
    parts.push(`Recent errors (newest last):\n${errs.map((e) => `- ${e.at ? `${new Date(e.at).toISOString()} ` : ''}${short(e.text, MAX_ERROR)}`).join('\n')}`);
  } else {
    parts.push('Recent errors: none');
  }
  let text = cleanDetails(parts.join('\n'), { home });
  if (text.length > MAX_BUNDLE) text = `${text.slice(0, MAX_BUNDLE)}\n…(shortened)`;
  return text;
}

/** The operating system and platform, in a line. */
export function systemInfo() {
  return `${os.type()} ${os.release()} (${process.platform}, ${process.arch}), Node ${process.version}`;
}
