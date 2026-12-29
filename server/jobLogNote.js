// What the branch's chat is told about the Claude job that builds (or built) the branch, read from the job's stream
// log, so it can answer "why is this stuck?" or "what is it doing?" without the raw log, which can be many megabytes.
//
// From the log: whether Claude's turn already ended with a final `result` (and whether anything came after it), the
// background commands still running (task_started / task_updated / task_notification events), a timer Claude set to
// wake itself later (ScheduleWakeup with its `scheduledFor`, CronCreate) that hasn't fired or been cancelled, and a
// compact tail: the last few things Claude said and the tools it used, each trimmed to one short line.

import fs from 'node:fs';
import { BackgroundWaits } from './backgroundWaits.js';
import { runAfterLogs } from './chatJobLogs.js';

/** At most this much of the end of a log is read (a stuck job's log can be tens of megabytes). */
export const MAX_LOG_READ = 24 * 1024 * 1024;
/** How many lines of the compact tail the chat is given. */
export const TAIL_LINES = 30;

const SAID_MAX = 300;
const TOOL_MAX = 200;

const oneLine = (s, max) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

const timeOf = (ev) => {
  const t = Date.parse(ev?.timestamp ?? '');
  return Number.isFinite(t) ? t : null;
};

/** One short line for a tool Claude used: its name and its command or description only (never file contents). */
export function toolLine(part) {
  const name = part?.name ?? 'tool';
  const input = part?.input && typeof part.input === 'object' ? part.input : {};
  let what;
  if (name === 'Bash') what = input.description || input.command;
  else if (name === 'ScheduleWakeup') what = input.stop ? 'cancel the pending wakeup' : `in ${input.delaySeconds ?? '?'}s${input.reason ? ` (${input.reason})` : ''}`;
  else if (name === 'CronCreate') what = [input.cron ?? input.schedule, input.prompt].filter(Boolean).join(' ');
  else what = input.description || input.file_path || input.notebook_path || input.pattern || input.url || input.query || input.command || input.path || input.prompt || '';
  return oneLine(what ? `${name}: ${what}` : name, TOOL_MAX);
}

/** The end of `file` (at most `maxBytes`), as text starting at a whole line; '' when it can't be read. */
function readTail(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    let text = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, start));
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // (the first line may be cut)
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * What a job's stream log shows, as { results, lastResult, afterResult, firstAt, lastAt, wakeup, crons, background,
 * tail }, or null when the log can't be read. `wakeup`: the ScheduleWakeup still pending ({ scheduledFor, reason,
 * prompt, setAt }), null when none was set, it fired or was cancelled. `crons`: CronCreate timers not deleted.
 * `background`: background commands still running ({ id, description }). `afterResult`: something happened after the
 * last result (Claude was woken again and is working). `tail`: the last TAIL_LINES lines Claude said or tools it used.
 */
export function readJobLog(file, { maxBytes = MAX_LOG_READ, tailLines = TAIL_LINES } = {}) {
  if (!file || !fs.existsSync(file)) return null;
  const text = readTail(file, maxBytes);
  const waits = new BackgroundWaits();
  const descriptions = new Map();
  const tail = [];
  const wakeups = new Map(); // tool_use id -> the ScheduleWakeup it set
  let wakeup = null;
  const crons = [];
  let results = 0;
  let lastResult = null;
  let firstAt = null;
  let lastAt = null;
  const push = (line) => {
    tail.push(line);
    if (tail.length > tailLines * 2) tail.splice(0, tail.length - tailLines);
  };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== 'object') continue;
    const at = timeOf(ev);
    if (at) {
      firstAt ??= at;
      lastAt = at;
    }
    waits.event(ev);
    if (ev.type === 'system' && ev.subtype === 'task_started' && ev.task_id) descriptions.set(ev.task_id, ev.description ?? '');
    if (ev.type === 'result') {
      results++;
      lastResult = { subtype: ev.subtype ?? null, isError: !!ev.is_error, at };
      push(`[Turn ended: result ${ev.subtype ?? ''}${ev.is_error ? ' (error)' : ''}]`.replace(' ]', ']'));
    } else if (ev.type === 'assistant') {
      for (const part of Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (part?.type === 'text' && part.text?.trim()) push(`Said: ${oneLine(part.text, SAID_MAX)}`);
        else if (part?.type === 'tool_use') {
          push(toolLine(part));
          if (part.name === 'ScheduleWakeup') {
            const input = part.input ?? {};
            if (input.stop) wakeup = null;
            else {
              const delay = Number(input.delaySeconds);
              wakeup = { scheduledFor: at && Number.isFinite(delay) ? at + delay * 1000 : null, estimated: true, reason: input.reason ?? null, prompt: input.prompt ?? null, setAt: at };
              wakeups.set(part.id, wakeup);
            }
          } else if (part.name === 'CronCreate') {
            crons.push({ toolId: part.id, id: null, schedule: part.input?.cron ?? part.input?.schedule ?? null, prompt: part.input?.prompt ?? null, setAt: at });
          } else if (part.name === 'CronDelete') {
            const gone = crons.findIndex((c) => c.id && c.id === part.input?.id);
            if (gone >= 0) crons.splice(gone, 1);
          }
        }
      }
    } else if (ev.type === 'user') {
      // The result of a timer tool: when the wakeup will really fire, or the cron's id.
      for (const part of Array.isArray(ev.message?.content) ? ev.message.content : []) {
        if (part?.type !== 'tool_result') continue;
        const set = wakeups.get(part.tool_use_id);
        const when = Number(ev.tool_use_result?.scheduledFor);
        if (set && Number.isFinite(when)) {
          set.scheduledFor = when;
          set.estimated = false;
        }
        const cron = crons.find((c) => c.toolId === part.tool_use_id);
        if (cron) cron.id = ev.tool_use_result?.id ?? ev.tool_use_result?.jobId ?? null;
      }
    } else if (ev.type === 'command_lifecycle' && ev.wakeup_source === 'loop_wakeup' && ev.state === 'started') {
      // The pending wakeup fired (Claude was woken by it).
      if (wakeup && (!ev.scheduled_for || !wakeup.scheduledFor || Math.abs(ev.scheduled_for - wakeup.scheduledFor) < 60_000)) wakeup = null;
    }
  }
  if (!lastAt) {
    try {
      lastAt = fs.statSync(file).mtimeMs;
    } catch {
      /* unknown */
    }
  }
  const background = [...waits.running].map((id) => ({ id, description: descriptions.get(id) ?? '' }));
  return {
    results,
    lastResult,
    afterResult: results > 0 && !waits.settled,
    firstAt,
    lastAt,
    wakeup,
    crons: crons.map(({ toolId, ...c }) => c),
    background,
    tail: tail.slice(-tailLines),
  };
}

const STATES = {
  running: 'running',
  done: 'finished',
  failed: 'failed',
  stopped: 'stopped',
  limit: 'stopped by the usage limit',
  question: 'paused on a question for the person',
  skipped: 'skipped (Claude decided not to build it)',
  interrupted: 'interrupted (the app stopped while it ran)',
};

const when = (ms, now) => {
  if (!ms) return 'unknown';
  const diff = Math.round((now - ms) / 60_000);
  const abs = Math.abs(diff);
  const span = abs < 120 ? `${abs} min` : abs < 48 * 60 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} days`;
  const rel = diff === 0 ? 'just now' : diff > 0 ? `${span} ago` : `in ${span}`;
  return `${new Date(ms).toISOString()} (${rel})`;
};

/**
 * The note the chat is given about the job on its branch (`job`: { status, startedAt, endedAt, log, alive, handOvers },
 * `alive`: whether Claude's process is still running), or '' when there is no job. Small: the state, the times, what
 * keeps the process alive, a short tail of the log, and the paths of the log and of the full logs of the commands run
 * after its turn (see runAfterLogs in chatJobLogs.js), which the chat may read for more.
 */
export function jobLogNote(job, { now = Date.now(), digest } = {}) {
  if (!job) return '';
  const d = digest !== undefined ? digest : readJobLog(job.log);
  const alive = !!job.alive;
  const lines = [];
  lines.push(`Claude's job on this branch: ${STATES[job.status] ?? job.status ?? 'unknown'}${job.status === 'running' ? '' : alive ? ' (but its process is still running)' : ''}.`);
  lines.push(`Started: ${when(job.startedAt ?? d?.firstAt, now)}. Last event in its log: ${when(d?.lastAt ?? job.endedAt, now)}.${job.endedAt && job.status !== 'running' ? ` Ended: ${when(job.endedAt, now)}.` : ''}`);
  if (d) {
    if (d.results > 0) {
      const res = `${d.lastResult?.subtype ?? 'a result'}${d.lastResult?.isError ? ', an error' : ''}`;
      if (alive && !d.afterResult) lines.push(`It already emitted its final result (${res}${d.results > 1 ? `; ${d.results} results in all` : ''}) but its process is still alive: its turn is over and something keeps it open (see below).`);
      else if (alive) lines.push(`It emitted a result earlier (${res}) and was woken again since: it is working again.`);
      else lines.push(`Its last turn ended with a result (${res}).`);
    } else if (alive) {
      lines.push('It has not emitted a final result yet: Claude is still in its turn.');
    } else {
      lines.push('Its log has no final result: Claude ended (or was ended) before finishing its turn.');
    }
    const gone = alive ? '' : ' (its process has ended, so this will not happen)';
    if (d.wakeup) {
      const at = d.wakeup.scheduledFor ? `${d.wakeup.estimated ? 'about ' : ''}${when(d.wakeup.scheduledFor, now)}` : 'an unknown time';
      lines.push(`Pending wakeup: ScheduleWakeup set for ${at}${d.wakeup.reason ? `, reason: "${oneLine(d.wakeup.reason, 200)}"` : ''}${gone}.${alive ? ' A pending wakeup keeps the process open until it fires.' : ''}`);
    }
    for (const c of d.crons) lines.push(`Recurring timer: CronCreate ${c.schedule ?? ''}${c.prompt ? ` "${oneLine(c.prompt, 120)}"` : ''}, not deleted${gone}.`);
    if (d.background.length) {
      const list = d.background.slice(0, 10).map((t) => `${t.id}${t.description ? ` (${oneLine(t.description, 120)})` : ''}`).join(', ');
      lines.push(`Background commands still running per its log: ${list}${d.background.length > 10 ? ` and ${d.background.length - 10} more` : ''}${gone}.`);
    }
    if (!d.wakeup && !d.crons.length && !d.background.length) lines.push('No pending wakeup, timer or background command in its log.');
    if (d.tail.length) lines.push(`The end of its log, compacted (what it said and the tools it used, oldest first):\n${d.tail.map((l) => `- ${l}`).join('\n')}`);
  } else {
    lines.push(job.log && !fs.existsSync(job.log) ? 'Its log is gone (cleaned up).' : 'It has no log to read.');
  }
  if (d && job.log) lines.push(`Its whole stream log (JSONL, one event per line, may be large: search it or read the end rather than all of it): ${job.log}`);
  for (const r of runAfterLogs(job)) {
    const how = r.running ? 'still running' : r.exitCode == null ? 'ended' : `exit code ${r.exitCode}`;
    lines.push(`The full log of the command run after its turn (${r.n}, ${how}) \`${oneLine(r.command, 120)}\`: ${r.log}`);
  }
  return `(About the Claude job that builds this branch, as of now:\n${lines.join('\n')})\n`;
}
