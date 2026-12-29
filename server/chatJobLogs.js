import fs from 'node:fs';
import path from 'node:path';

// Settings → Project → "Chats may read this project's job logs" (on until the person turns it off): whether this
// project's chats (the normal chat and the side chat while Claude builds) may read its Claude job logs, read-only. Only
// the logs folder in the project's data folder (`<data>/logs`, the jobs' stream logs and the full logs of the commands
// run after their turn), never the rest of it (other chats, settings, tokens). It is one more --add-dir for the chat's
// Claude run, so chatGuard.js's hook allows reads there with no special case.
//
// Off: a chat still reads the logs of the job on its own branch (its conversation is often that job's, continued),
// each as a single file, but not the folder. Kept per project in chat-job-logs.json; changes count from the next message.

export const JOB_LOGS_FILE = 'chat-job-logs.json';
/** At most this many branches a message names get their logs listed. */
export const MAX_NAMED_BRANCHES = 3;

/** The folder of the project's job logs (see Jobs: `<data>/logs`). */
export const jobLogsDir = (dataDir) => path.join(dataDir, 'logs');

/** Whether the project's chats may read its job logs: true unless the person turned it off. */
export function readChatJobLogs(dataDir) {
  if (!dataDir) return true;
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, JOB_LOGS_FILE), 'utf8'))?.read !== false;
  } catch {
    return true;
  }
}

/** Save the choice (on, the default, removes the file). Returns it as saved. */
export function saveChatJobLogs(dataDir, on) {
  const file = path.join(dataDir, JOB_LOGS_FILE);
  if (on) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ read: false }, null, 2));
  }
  return !!on;
}

/**
 * The logs of the commands Claude handed over in a job (see Jobs.handOver), as { n, command, log, exitCode, running }:
 * the full copy kept in the logs folder, else the one in the job's run folder while that is still there; those with
 * neither are left out.
 */
export function runAfterLogs(job, { exists = fs.existsSync } = {}) {
  const out = [];
  for (const h of job?.handOvers ?? []) {
    const log = [h?.kept, h?.log].find((p) => typeof p === 'string' && p && exists(p));
    if (!log) continue;
    out.push({ n: h.n ?? out.length + 1, command: String(h.command ?? ''), log, exitCode: h.exitCode ?? null, running: !h.endedAt });
  }
  return out;
}

/** Every log file of a job a chat may be pointed at that is there: its stream log and its run-after logs. */
export function jobLogFiles(job, { exists = fs.existsSync } = {}) {
  return [...(job?.log && exists(job.log) ? [job.log] : []), ...runAfterLogs(job, { exists }).map((r) => r.log)];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `word` stands on its own in `text` (not part of a longer name or path; a full stop after it is fine). */
const named = (text, word) => new RegExp(`(^|[^\\w/.-])${escape(word)}(?=$|[^\\w/.-]|\\.(?![\\w-]))`, 'i').test(text);

/**
 * The branches (of `branches`, names) the person's message `text` names, in the order of `branches`, at most `max`: by
 * full name, or by the part after its last / when that is long enough (8 characters or more) and no other branch ends
 * the same. `skip`: names left out (the chat's own branch when its job is told anyway).
 */
export function namedBranches(text, branches = [], { skip = [], max = MAX_NAMED_BRANCHES } = {}) {
  const t = String(text ?? '');
  if (!t.trim()) return [];
  const names = [...new Set((branches ?? []).filter((b) => typeof b === 'string' && b))];
  const tail = (b) => b.slice(b.lastIndexOf('/') + 1);
  const out = [];
  for (const b of names) {
    if (skip.includes(b) || out.length >= max) continue;
    const short = tail(b);
    const byShort = short !== b && short.length >= 8 && names.filter((o) => tail(o) === short).length === 1 && named(t, short);
    if (named(t, b) || byShort) out.push(b);
  }
  return out;
}

const STATES = { running: 'running', done: 'finished', failed: 'failed', stopped: 'stopped', limit: 'stopped by the usage limit', question: 'paused on a question', skipped: 'skipped', interrupted: 'interrupted' };
const day = (ms) => (ms ? new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z') : null);

/**
 * What chat Claude is told about the job logs of the branches the person's message names (`entries`: [{ branch, job }],
 * `job` as the project's buildJob gives it, or null): for each, its latest Claude job's stream log and the logs of the
 * commands run after its turn, so it can read the right file without searching. '' with no entries.
 */
export function branchLogsNote(entries = [], { exists = fs.existsSync } = {}) {
  if (!entries.length) return '';
  const lines = entries.map(({ branch, job }) => {
    const log = job?.log && exists(job.log) ? job.log : null;
    if (!log) return `- \`${branch}\`: ${job ? 'its latest Claude job has no log left (cleaned up)' : 'no Claude job log kept'}.`;
    const started = day(job.startedAt);
    const parts = [`its latest Claude job (${STATES[job.status] ?? job.status ?? 'unknown'}${started ? `, started ${started}` : ''}): ${log}`];
    for (const r of runAfterLogs(job, { exists })) {
      const how = r.running ? 'still running' : r.exitCode == null ? 'ended' : `exit code ${r.exitCode}`;
      parts.push(`command run after its turn (${r.n}, ${how}) \`${r.command.length > 120 ? `${r.command.slice(0, 119)}…` : r.command}\`: ${r.log}`);
    }
    return `- \`${branch}\`: ${parts.join('; ')}`;
  });
  return `(The job logs of the branches your message names, which you may read (read-only; a stream log is JSONL and may be large: search it or read its end):\n${lines.join('\n')})\n`;
}
