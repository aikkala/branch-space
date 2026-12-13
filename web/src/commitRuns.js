// The commands that ran on each version in the picture (chat jobs and the Console's runs, see server/chatJobs.js):
// each job records the version it ran on (`sha`) and whether its folder had changes not saved yet (`dirty`). The
// picture shows a small badge on such a version ("▶ 3"), and clicking it opens a menu listing them (CommitRuns.jsx).
// These are the plain-words and list helpers for that; like the Console they never say "commit", only "version".

import { jobCard } from './chatRun.js';
import { whenAgo } from './chatHistory.js';
import { runChat, shortCommand, tabBusy } from './consoleTabs.js';

/**
 * The runs on each version: Map sha -> [{ job, tab }], newest first. `jobs`: every job the page has (state.chatJobs);
 * `tabs`: the Console's tabs, so a run in one knows it (null for a job still on its card in a chat). Jobs that never
 * started (waiting in the queue, or taken out of it) have no version and are left out.
 */
export function runsByCommit(jobs = [], tabs = []) {
  const tabOf = new Map();
  for (const t of tabs ?? []) for (const id of t.runs ?? []) tabOf.set(id, t);
  const out = new Map();
  for (const j of jobs ?? []) {
    if (!j?.sha || j.status === 'queued' || j.startedAt == null) continue;
    const list = out.get(j.sha) ?? [];
    list.push({ job: j, tab: tabOf.get(j.id) ?? null });
    out.set(j.sha, list);
  }
  for (const list of out.values()) list.sort((a, b) => (b.job.startedAt ?? 0) - (a.job.startedAt ?? 0));
  return out;
}

const commands = (n) => (n === 1 ? '1 command' : `${n} commands`);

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
 * now ("Console tab 3", "Console tab 3, closed", "its card in the chat").
 */
export function runRow({ job, tab }, now = Date.now()) {
  const card = jobCard(job, job, now);
  const place = tab ? `Console tab ${tab.n}${tab.closed ? ', closed' : ''}` : job.chat ? 'its card in the chat' : '';
  return {
    key: job.id,
    name: job.name || tab?.name || shortCommand(job.command, 40) || 'Command',
    command: shortCommand(job.command, 60),
    when: whenAgo(job.startedAt, now),
    state: job.status === 'running' ? 'Running' : card.state.replace(/\.$/, ''),
    tone: card.tone,
    dirty: !!job.dirty,
    place,
  };
}

/**
 * What can be done with a run from the menu: [{ id, label, hint, danger }].
 * - In a Console tab: "Open in Console" (shows the tab, opening it again first when it was closed), "Close tab" (an open
 *   tab whose runs have all finished) and "Remove…" (once they have all finished: asks first, see RemoveTab.jsx).
 * - Still on its card in a chat: "Open in Console" moves it there, as "Move to Console" on its card does; only while
 *   its chat is open (`chats`, `archive`: see runChat). It has no close or remove until it is in the Console.
 * `jobs`: every job the page has, to tell whether a tab's other runs still run.
 */
export function runActions({ job, tab }, { jobs = [], chats = {}, archive = [] } = {}) {
  if (tab) {
    if (tab.made) return [];
    const busy = tabBusy(tab, jobs.length ? jobs : [job]);
    const out = [{
      id: 'open',
      label: 'Open in Console',
      hint: tab.closed ? 'Opens its tab again and shows it in the Console.' : 'Shows its tab in the Console.',
    }];
    if (!busy && !tab.closed) out.push({ id: 'close', label: 'Close tab', hint: 'Puts the tab away under Closed in the Console, where it can be opened again.' });
    if (!busy) out.push({ id: 'remove', label: 'Remove…', hint: 'Asks first. Removes the tab and the saved output of its runs; the files they made stay unless you choose otherwise.', danger: true });
    return out;
  }
  const at = runChat(job, chats, archive);
  if (at?.where === 'open' && at.messageId) {
    return [{ id: 'move', label: 'Open in Console', hint: 'Moves it from its card in the chat to a tab of its own in the Console, as "Move to Console" on the card does.', chatBranch: at.branch, messageId: at.messageId }];
  }
  return [];
}

/**
 * Why a run in a chat has nothing to offer (see runActions), in a few words, or null.
 */
export function noActionWords({ job, tab }, { chats = {}, archive = [] } = {}) {
  if (tab) return null;
  const at = runChat(job, chats, archive);
  if (at?.where === 'open' && at.messageId) return null;
  if (at?.where === 'closed') return 'Its chat was closed: open it again from Earlier chats to move it to the Console.';
  return 'Its chat was removed, so it can\'t be moved to the Console.';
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

/** The menu's heading: how many commands ran on this version (its short form). */
export function runsHeading(runs = [], sha = '') {
  return `${commands(runs.length)} ran on version ${String(sha).slice(0, 7)}`;
}

/** Where a version's badge sits, from the version's dot (picture coordinates): just below and right of it. */
export function badgeAt(node) {
  return { x: node.x + 7, y: node.y + 9 };
}
