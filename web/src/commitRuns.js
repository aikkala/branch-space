// The jobs that ran on each version in the picture (the runs in the Console's tabs, see server/chatJobs.js):
// each job records the version it ran on (`sha`) and whether its folder had changes not saved yet (`dirty`). The
// picture shows a small badge on such a version ("▶ 3"), and clicking it opens a menu listing them (CommitRuns.jsx).
// These are the plain-words and list helpers for that; like the Console they never say "commit", only "version".

import { jobCard } from './chatRun.js';
import { whenAgo } from './chatHistory.js';
import { shortCommand, tabBusy, tabRuns } from './consoleTabs.js';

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
const runsWord = (n) => (n === 1 ? '1 run' : `${n} runs`);
// (How many jobs the runs belong to: each Console tab is one job.)
const jobCount = (runs = []) => new Set(runs.map((r) => r.tab?.id ?? r.job.id)).size;

/**
 * The badge on a version with `runs` (see runsByCommit): { count (runs), label ("▶ 3"), running (how many still run),
 * dirty (some ran with changes not saved yet, so not on exactly this version: the badge is drawn hollow), title }.
 */
export function runsBadge(runs = []) {
  const count = runs.length;
  const jobs = jobCount(runs);
  const running = runs.filter((r) => r.job.status === 'running').length;
  const dirty = runs.filter((r) => r.job.dirty).length;
  const title = [
    `${commands(jobs)} ran on this version${count > jobs ? `, ${count} runs in all` : ''}${running ? ` (${running} still running)` : ''}.`,
    dirty
      ? `${dirty === count ? (count === 1 ? 'It' : `All ${count === jobs ? 'of them' : 'the runs'}`) : dirty === 1 ? (count === jobs ? 'One of them' : 'One run') : `${dirty} ${count === jobs ? 'of them' : 'runs'}`} also had changes that weren't saved yet, so ${dirty === 1 ? "it didn't" : "they didn't"} run exactly this version.`
      : '',
    'Click to see them.',
  ].filter(Boolean).join(' ');
  return { count, label: `▶ ${count}`, running, dirty: dirty > 0, title };
}

/**
 * The runs on version `sha` (see runsByCommit, newest first) grouped by the job they belong to (their Console tab), the
 * job with the newest run here first: [{ key, tab, runs (newest first, each { job, tab, n }: `n` is its number among the
 * job's runs, as the Console's "Run 2" says), total (all the job's runs, on any version), elsewhere (how many of those ran
 * on other versions) }]. `jobs`: every job the page has, to count the job's other runs.
 */
export function runsByJob(runs = [], jobs = [], sha = '') {
  const groups = new Map();
  for (const run of runs) {
    const key = run.tab?.id ?? run.job.id;
    if (!groups.has(key)) {
      const all = run.tab ? tabRuns(run.tab, jobs.length ? jobs : runs.map((r) => r.job)) : [run.job];
      groups.set(key, {
        key,
        tab: run.tab ?? null,
        all,
        runs: [],
        total: all.length,
        elsewhere: all.filter((j) => j.sha && j.sha !== sha && j.startedAt != null && !j.terminal).length,
      });
    }
    const g = groups.get(key);
    const at = g.all.findIndex((j) => j.id === run.job.id);
    g.runs.push({ ...run, n: at >= 0 ? at + 1 : null });
  }
  return [...groups.values()].map(({ all, ...g }) => g);
}

/**
 * What a job's header in the menu says: { name, described, command, place, others }. `name`: its tab's name, else the
 * name of its newest run here, else that run's command shortened; `place`: where it is now ("Job 3 in the Console",
 * "Job 3 in the Console, closed"); `others`: its runs on other versions, which this menu doesn't list ("+2 runs on other
 * versions"), or ''.
 */
export function jobRow({ tab, runs = [], elsewhere = 0 }) {
  const job = runs[0]?.job ?? {};
  return {
    name: tab?.name || job.name || shortCommand(job.command, 40) || 'Job',
    // (Whether `name` is a plain description, not just the command again: then the raw command is shown below it.)
    described: !!(tab?.name || job.name),
    command: shortCommand(job.command, 60),
    place: tab ? `Job ${tab.n} in the Console${tab.closed ? ', closed' : ''}` : '',
    others: elsewhere ? `+${elsewhere === 1 ? '1 run on another version' : `${elsewhere} runs on other versions`}` : '',
  };
}

/**
 * What one run says in the menu: { key, name, number ("Run 2", as the Console calls it, when known), command, when, state,
 * tone, dirty, place }. `name`: the name it was given, else its tab's, else its command shortened; `state`: how it
 * ended, or that it still runs; `place`: where it is now ("Job 3 in the Console", "Job 3 in the Console, closed").
 */
export function runRow({ job, tab, n = null }, now = Date.now()) {
  const card = jobCard(job, job, now);
  const place = tab ? `Job ${tab.n} in the Console${tab.closed ? ', closed' : ''}` : '';
  return {
    key: job.id,
    name: job.name || tab?.name || shortCommand(job.command, 40) || 'Job',
    number: n ? `Run ${n}` : 'Run',
    command: shortCommand(job.command, 60),
    when: whenAgo(job.startedAt, now),
    state: job.status === 'running' ? 'Running' : job.status === 'queued' ? 'Waiting in the queue' : card.state.replace(/\.$/, ''),
    tone: card.tone,
    dirty: !!job.dirty,
    place,
  };
}

/**
 * What can be done with a whole job (its Console tab) from the menu, on its header only: [{ id, label, hint, danger }].
 * "Open in Console" (shows the tab, opening it again first when it was closed), "Close job" (an open tab whose runs have
 * all finished) and "Remove job…" (once they have all finished: asks first, see RemoveTab.jsx). `hint`: what it does, for
 * the button's tooltip. `jobs`: every job the page has, to tell whether the tab's runs still run.
 */
export function jobActions(tab, { jobs = [] } = {}) {
  if (!tab || tab.made) return [];
  const busy = tabBusy(tab, jobs);
  const out = [{
    id: 'open',
    label: 'Open in Console',
    hint: tab.closed ? 'Opens the job again and shows it in the Console, at its latest run.' : 'Shows the job in the Console, at its latest run.',
  }];
  if (!busy && !tab.closed) out.push({ id: 'close', label: 'Close job', hint: 'Only tidies it away: the job and all its runs stay under Closed in the Console and can be opened again.' });
  if (!busy) out.push({ id: 'remove', label: 'Remove job…', hint: 'Deletes the job with all its runs, on every version, and their saved output for good (asks first). The files they made stay unless you choose otherwise.', danger: true });
  return out;
}

/**
 * What can be done with one run from the menu: [{ id, label, hint, danger }]. A finished run can be removed on its own
 * ("Remove run…", asks first, see RemoveRunDialog); one that still runs or waits in the queue can't. `total`: how many
 * runs its job has (removing the only one removes the job too, which the hint says).
 */
export function runActions({ job, tab }, { total = 2 } = {}) {
  if (!tab || tab.made || job.status === 'running' || job.status === 'queued') return [];
  return [{
    id: 'remove-run',
    label: 'Remove run…',
    hint: total <= 1
      ? `Deletes this run and its saved output for good (asks first). It is the job's only run, so Job ${tab.n} goes too.`
      : "Deletes only this run and its saved output for good (asks first); the job's other runs stay.",
    danger: true,
  }];
}

/**
 * What "Remove job…" from a version's menu says it deletes: Job `n` and all its runs (`total`, on every version), with
 * how many of them ran on this version (`here`): "Removes Job 3 and its 5 runs (2 on this version), with their saved
 * output."
 */
export function removeJobWords({ n, total = 1, here = 1 }) {
  if (total <= 1) return `Removes Job ${n} and its only run, with its saved output.`;
  return `Removes Job ${n} and its ${total} runs (${here >= total ? 'all' : here} on this version), with their saved output.`;
}

/**
 * What "Remove run…" asks: { title, text, last, button }. `number`: "Run 2"; `name`: the job's name; `when`: when it
 * started ("5 min ago"); `total`: the job's runs; `n`: its number in the Console. The job's only run takes the job along
 * (`last`), which it says.
 */
export function removeRunWords({ number = 'Run', name = 'Job', when = '', total = 2, n }) {
  const last = total <= 1;
  return {
    title: 'Remove this run?',
    text: `${number} of ${name} (Job ${n})${when ? `, started ${when},` : ''} and its saved output go for good. This can't be undone. Files it made in the project stay.`,
    last: last ? `It is the job's only run, so Job ${n} goes from the Console too.` : `The job's ${total === 2 ? 'other run stays' : `other ${total - 1} runs stay`}.`,
    button: last ? 'Remove run and job' : 'Remove run',
  };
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

/** The menu's heading: how many jobs ran on this version, and how many runs when that is more (its short form). */
export function runsHeading(runs = [], sha = '') {
  const jobs = jobCount(runs);
  return `${commands(jobs)} ran on version ${String(sha).slice(0, 7)}${runs.length > jobs ? `, ${runsWord(runs.length)} in all` : ''}`;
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
