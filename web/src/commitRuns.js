// The jobs that ran on each version in the picture (the runs in the Console's tabs, see server/chatJobs.js):
// each job records the version it ran on (`sha`) and whether its folder had changes not saved yet (`dirty`). The
// picture shows a small badge on such a version ("▶ 3"), and clicking it opens a menu listing them (CommitRuns.jsx).
// These are the plain-words and list helpers for that; like the Console they never say "commit", only "version".

import { jobCard } from './chatRun.js';
import { whenAgo } from './chatHistory.js';
import { shortCommand, tabBusy } from './consoleTabs.js';

/**
 * The runs on each version: Map sha -> [{ job, tab }], newest first. `jobs`: every job the page has (state.chatJobs);
 * `tabs`: the Console's tabs (open and closed). Only runs that are in a Console tab count: a job still on its card in a
 * chat (also one whose chat was closed or removed) is left out until it is moved to the Console, and so are jobs that
 * never started (waiting in the queue, or taken out of it), which have no version.
 */
export function runsByCommit(jobs = [], tabs = []) {
  const tabOf = new Map();
  for (const t of tabs ?? []) {
    if (t.made) continue;
    for (const id of t.runs ?? []) tabOf.set(id, t);
  }
  const out = new Map();
  for (const j of jobs ?? []) {
    const tab = tabOf.get(j?.id);
    // (A terminal, the person's own shell, is no run of a job: it gets no badge.)
    if (!tab || !j.sha || j.terminal || j.status === 'queued' || j.startedAt == null) continue;
    const list = out.get(j.sha) ?? [];
    list.push({ job: j, tab });
    out.set(j.sha, list);
  }
  for (const list of out.values()) list.sort((a, b) => (b.job.startedAt ?? 0) - (a.job.startedAt ?? 0));
  return out;
}

const commands = (n) => (n === 1 ? '1 job' : `${n} jobs`);

/**
 * The badge on a version with `runs` (see runsByCommit): { count, label ("▶ 3"), running (how many still run), dirty
 * (some ran with changes not saved yet, so not on exactly this version: the badge is drawn hollow), title }.
 */
export function runsBadge(runs = []) {
  const count = runs.length;
  const running = runs.filter((r) => r.job.status === 'running').length;
  const dirty = runs.filter((r) => r.job.dirty).length;
  const title = [
    `${commands(count)} ran on this version${running ? ` (${running} still running)` : ''}.`,
    dirty
      ? `${dirty === count ? (count === 1 ? 'It' : 'All of them') : dirty === 1 ? 'One of them' : `${dirty} of them`} also had changes that weren't saved yet, so ${dirty === 1 ? "it didn't" : "they didn't"} run exactly this version.`
      : '',
    'Click to see them.',
  ].filter(Boolean).join(' ');
  return { count, label: `▶ ${count}`, running, dirty: dirty > 0, title };
}

/**
 * What one run says in the menu: { key, name, command, when, state, tone, dirty, place }. `name`: the name it was
 * given, else its tab's, else its command shortened; `state`: how it ended, or that it still runs; `place`: where it is
 * now ("Job 3 in the Console", "Job 3 in the Console, closed").
 */
export function runRow({ job, tab }, now = Date.now()) {
  const card = jobCard(job, job, now);
  const place = tab ? `Job ${tab.n} in the Console${tab.closed ? ', closed' : ''}` : '';
  return {
    key: job.id,
    name: job.name || tab?.name || shortCommand(job.command, 40) || 'Job',
    // (Whether `name` is a plain description, not just the command again: then the raw command is shown below it.)
    described: !!(job.name || tab?.name),
    command: shortCommand(job.command, 60),
    when: whenAgo(job.startedAt, now),
    state: job.status === 'running' ? 'Running' : card.state.replace(/\.$/, ''),
    tone: card.tone,
    dirty: !!job.dirty,
    place,
  };
}

/**
 * What can be done with a run from the menu (every run is in a Console tab): [{ id, label, hint, danger }].
 * "Open in Console" (shows the tab, opening it again first when it was closed), "Close tab" (an open tab whose runs have
 * all finished) and "Remove…" (once they have all finished: asks first, see RemoveTab.jsx).
 * `jobs`: every job the page has, to tell whether a tab's other runs still run.
 */
export function runActions({ job, tab }, { jobs = [] } = {}) {
  if (!tab || tab.made) return [];
  const busy = tabBusy(tab, jobs.length ? jobs : [job]);
  const out = [{
    id: 'open',
    label: 'Open in Console',
    hint: tab.closed ? 'Opens the job again and shows it in the Console.' : 'Shows the job in the Console.',
  }];
  if (!busy && !tab.closed) out.push({ id: 'close', label: 'Close job', hint: 'Only tidies it away: the job stays under Closed in the Console and can be opened again.' });
  if (!busy) out.push({ id: 'remove', label: 'Remove…', hint: 'Deletes the job and its saved output for good (asks first); the files it made stay unless you choose otherwise.', danger: true });
  return out;
}

/**
 * The other projects the runs on a version used (each job's `deps`, see server/runDeps.js), once each: [{ key, path,
 * name, branch }]. `branch`: the chosen branch it ran from a copy of, else the branch that project's own folder had open.
 */
export function runsDeps(runs = []) {
  const seen = new Map();
  for (const { job } of runs) {
    for (const d of job.deps ?? []) {
      if (!d?.path) continue;
      const branch = d.use || d.on || null;
      const key = `${d.path}\u0000${branch ?? ''}`;
      if (seen.has(key)) continue;
      const name = d.name || String(d.path).split(/[\\/]/).filter(Boolean).at(-1) || d.path;
      seen.set(key, { key, path: d.path, name, branch });
    }
  }
  return [...seen.values()];
}

/** The menu's heading: how many jobs ran on this version (its short form). */
export function runsHeading(runs = [], sha = '') {
  return `${commands(runs.length)} ran on version ${String(sha).slice(0, 7)}`;
}

/**
 * The title of the menu: "Jobs that ran on this version", with the version named by its message and date (the short
 * id only when there is no message). `commit`: { sha, subject, time (unix seconds) }.
 */
export function runsTitle(commit = {}, sha = '') {
  const subject = String(commit?.subject ?? '').trim();
  const shown = subject.length > 60 ? `${subject.slice(0, 59)}…` : subject;
  const date = commit?.time ? new Date(commit.time * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const of = shown ? `“${shown}”` : `version ${String(sha || commit?.sha || '').slice(0, 7)}`;
  return { title: 'Jobs that ran on this version', version: date && shown ? `${of} · ${date}` : of };
}

/** Where a version's badge sits, from the version's dot (picture coordinates): just below and right of it. */
export function badgeAt(node) {
  return { x: node.x + 7, y: node.y + 9 };
}
