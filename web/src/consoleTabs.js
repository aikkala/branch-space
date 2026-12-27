// The shared Console on the page (see server/consoleTabs.js and Console.jsx): one for the whole project, beside every
// chat, made of jobs ("Job 3"). Each tab is one job with its runs (run 1, run 2, …), each run tied to the exact commit
// of the code it ran on. These are the plain-words and list helpers for Console.jsx.

/** A commit as the person sees it: its first 7 characters. */
export const shortVersion = (sha) => String(sha ?? '').slice(0, 7);

/**
 * The commit job `j` ran on, in plain words: "main, latest" when its branch is still at that commit (`branches`: the
 * branches as the page has them, each { name, sha }), else "main, commit abc1234"; with ", plus unsaved changes" when
 * its folder had changes not yet saved as a commit when it started. A branch no longer there says so, unless `quiet`
 * (where BRANCH_REMOVED is shown beside it instead).
 *
 * A job that ran in the project folder while it had another branch open than the one it was meant for (`j.mismatch`, the
 * folder as it was when the job started) says what it really ran on: that branch ("old-branch, latest, not main"), or
 * "commit abc1234, on no branch, not main" for a commit that is on no branch.
 */
export function versionWords(j, branches = [], { quiet = false } = {}) {
  if (!j?.branch) return '';
  const mm = j.mismatch;
  if (mm && !mm.folderBranch) return `commit ${shortVersion(mm.sha ?? j.sha)}, on no branch, not ${j.branch}${j.dirty ? ', plus uncommitted changes' : ''}`;
  const name0 = mm ? mm.folderBranch : j.branch;
  const b = branches.find((x) => x.name === name0);
  const name = b || quiet ? name0 : `${name0} (removed since)`;
  const not = mm ? `, not ${j.branch}` : '';
  if (!j.sha) return `${name}${not}`;
  const which = b && b.sha === j.sha ? 'latest' : `commit ${shortVersion(j.sha)}`;
  return `${name}, ${which}${not}${j.dirty ? ', plus uncommitted changes' : ''}`;
}

/**
 * Whether the branch run `j` ran on was removed since (`branches`: those the page has; while it has none yet that isn't
 * known, so no). Its tab is kept in the Console with BRANCH_REMOVED beside its commit, which no longer shows in the
 * picture; once the branch is brought back the note goes.
 */
export function branchRemoved(j, branches = []) {
  const name = j?.mismatch ? j.mismatch.folderBranch : j?.branch;
  return !!name && branches.length > 0 && !branches.some((b) => b.name === name);
}

/** The small note beside a run whose branch was removed, and what it means. */
export const BRANCH_REMOVED = 'its branch was removed';
export const BRANCH_REMOVED_TITLE = 'The branch this ran on was removed, so its commit no longer shows in the picture. The tab and its output are kept here until you remove it.';

/** The tooltip for a run's commit: the full hash, and what "latest" and "uncommitted changes" mean. */
export function versionTitle(j, branches = []) {
  if (!j?.sha) return 'The commit it ran on isn\'t known';
  const mm = j.mismatch;
  const name = mm ? mm.folderBranch : j.branch;
  const b = name ? branches.find((x) => x.name === name) : null;
  const latest = b && b.sha === j.sha;
  return [
    mm ? `It was meant for ${j.branch}, but your project folder had ${name ? `branch ${name}` : 'a commit on no branch'} open when it started, so it ran on commit ${j.sha}${name ? ` of ${name}` : ''}.` : `It ran on commit ${j.sha} of ${j.branch}.`,
    latest ? 'That is still the latest commit of the branch.' : b ? 'The branch has newer commits since.' : '',
    j.dirty ? 'Its folder also had uncommitted changes.' : '',
  ].filter(Boolean).join(' ');
}

/** The runs of tab `t` (job views, oldest first), from `jobs` (every job the page has). Runs no longer kept are left out. */
export function tabRuns(t, jobs = []) {
  const byId = new Map(jobs.map((j) => [j.id, j]));
  return (t?.runs ?? []).map((id) => byId.get(id)).filter(Boolean);
}

/** The command of a tab (its latest run's), on one short line. */
export function shortCommand(command, max = 32) {
  const line = String(command ?? '').split('\n')[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Whether tab `t` is a terminal (the person's own shell, see server/terminal.js) rather than a job's runs. */
export function isTerminalTab(t, jobs = []) {
  return !!tabRuns(t, jobs).at(-1)?.terminal;
}

/**
 * A tab's title: "Job 3 · server" (its name) or "Job 3 · npm test" (its command, shortened); a terminal's
 * "Terminal · main" (its branch, or the name the person gave it).
 */
export function tabTitle(t, jobs = []) {
  const last = tabRuns(t, jobs).at(-1);
  if (last?.terminal) return `Terminal · ${t.name || last.branch || 'project'}`;
  return `Job ${t.n} · ${t.name || shortCommand(last?.command) || 'command'}`;
}

/**
 * What a half of a split Console says it shows, at its top: the tab's title and the run on show ("Job 3 · Long output ·
 * Run 2 of 3"; `run`: the run on show, `draft`: the draft's name instead, such as "Run 3 (new)"); a terminal's title alone.
 */
export function halfTitle(t, jobs = [], { run = null, draft = null } = {}) {
  const runs = tabRuns(t, jobs);
  const title = tabTitle(t, jobs);
  if (runs.at(-1)?.terminal) return title;
  const at = run ? runs.findIndex((r) => r.id === run.id) : -1;
  const which = draft ?? (at < 0 ? null : runs.length > 1 ? `Run ${at + 1} of ${runs.length}` : 'Run 1');
  return which ? `${title} · ${which}` : title;
}

/** The longest name a tab can be given (the server keeps the same limit). */
export const TAB_NAME_MAX = 40;

/**
 * What the person typed as a tab's name, as the server will keep it ("" for none), or null when it is the name the tab
 * already has (nothing to save).
 */
export function newTabName(t, typed) {
  const name = String(typed ?? '').replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim().slice(0, TAB_NAME_MAX);
  return name === (t?.name ?? '') ? null : name;
}

/**
 * The Console's open tabs, in the order the person put them in (`order`: ids, kept by the server; ones no longer there
 * are skipped), then those it doesn't mention, in the order they were opened; and its closed ones (the latest closed first).
 */
export function openTabs(tabs = [], order = null) {
  const place = new Map((order ?? []).map((id, i) => [id, i]));
  const at = (t) => place.get(t.id) ?? Infinity;
  return tabs.filter((t) => !t.closed).sort((a, b) => (at(a) === at(b) ? a.n - b.n : at(a) - at(b)));
}
export function closedTabs(tabs = []) {
  return tabs.filter((t) => t.closed).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
}

/** The tab on show: `want` when it is open, else the newest open one (or null when none is open), wherever it was moved. */
export function shownTab(tabs = [], want = null) {
  const open = openTabs(tabs);
  return open.find((t) => t.id === want) ?? open.at(-1) ?? null;
}

/** The order `ids` with `id` moved to just before `before`, or to the end (null). The same list when nothing moves. */
export function movedOrder(ids, id, before = null) {
  if (!ids.includes(id) || before === id) return ids;
  const rest = ids.filter((x) => x !== id);
  const at = before == null ? rest.length : rest.indexOf(before);
  if (at < 0) return ids;
  rest.splice(at, 0, id);
  return rest.every((x, i) => x === ids[i]) ? ids : rest;
}

/** The order `ids` with `id` one place to the left (`step` -1) or right (1); the same list at the end of the row. */
export function steppedOrder(ids, id, step) {
  const at = ids.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= ids.length) return ids;
  return movedOrder(ids, id, step < 0 ? ids[to] : ids[to + 1] ?? null);
}

/** The tab a dragged one would land before with the mouse at `x`, or null for the end. `boxes`: each tab's { id, left, right }, as shown. */
export const dropBefore = (boxes, x) => boxes.find((b) => x < (b.left + b.right) / 2)?.id ?? null;

/** How close to the end of the row (px) a dragged tab makes it slide, and how fast at most (px a second). */
export const EDGE = 36;
export const EDGE_SPEED = 900;

/** How fast the row slides (px a second, less than 0 to the left) with a dragged tab at `x`: faster nearer its end and beyond. */
export function edgeSpeed(x, left, right) {
  const zone = Math.min(EDGE, (right - left) / 4);
  if (zone <= 0) return 0;
  const into = x < left + zone ? x - (left + zone) : x > right - zone ? x - (right - zone) : 0;
  return Math.max(-1, Math.min(1, into / zone)) * EDGE_SPEED;
}

/** The list of tabs with tab `t` added or brought up to date (from a live update). */
export function withTab(list = [], t) {
  if (!t?.id) return list;
  const at = list.findIndex((x) => x.id === t.id);
  if (at < 0) return [...list, t];
  const next = list.slice();
  next[at] = t;
  return next;
}

/** The list of tabs without tab `id`. */
export const withoutTab = (list = [], id) => list.filter((t) => t.id !== id);

/** How many of the Console's jobs run right now (an open terminal is no job running, see server/terminal.js). */
export function consoleRunning(tabs = [], jobs = []) {
  const ids = new Set(tabs.flatMap((t) => t.runs ?? []));
  return jobs.filter((j) => ids.has(j.id) && j.status === 'running' && !j.terminal).length;
}

/**
 * How the work stands for the phone's Console button: { running, queued, outside }. `running` counts the jobs running in
 * the Console plus the command the queue runs now, each job once (a queued command that runs in the Console is both);
 * `queued` counts the commands still waiting in the queue; `outside` how many of those running didn't come through the
 * queue (started with Run or "Start now"), which the queue's own count leaves out (see outsideQueue).
 */
export function consoleWork(tabs = [], jobs = []) {
  const ids = new Set(tabs.flatMap((t) => t.runs ?? []));
  const running = new Set();
  for (const j of jobs) if (j?.status === 'running' && !j.terminal && (ids.has(j.id) || j.queue)) running.add(j.id);
  return { running: running.size, queued: jobs.filter((j) => j?.status === 'queued').length, outside: outsideQueue(tabs, jobs).length };
}

/**
 * The jobs running in the Console that didn't come through the queue (started with Run, or "Start now"): the queue's
 * list leaves them out, so it names them under its slots, and the Console's count says how many of its jobs they are.
 * Open terminals are no jobs running.
 */
export function outsideQueue(tabs = [], jobs = []) {
  const ids = new Set(tabs.flatMap((t) => t.runs ?? []));
  return jobs.filter((j) => j?.status === 'running' && !j.terminal && !j.queue && ids.has(j.id));
}

/** The line under the queue's slots naming the jobs that run outside it (`outside`, see outsideQueue), or ''. */
export function outsideQueueWords(outside = []) {
  if (!outside.length) return '';
  return outside.length === 1
    ? 'Also running in the Console, outside the queue:'
    : `Also running in the Console, outside the queue (${outside.length}):`;
}

/** The phone's Console button: "Console · 1 running · 2 queued", each part left out when it is zero. */
export function consoleWorkLabel({ running = 0, queued = 0 } = {}) {
  return ['Console', running > 0 && `${running} running`, queued > 0 && `${queued} queued`].filter(Boolean).join(' · ');
}

/** The same in full sentences, for the phone Console button's hover text ('' when nothing runs or waits). */
export function consoleWorkTitle({ running = 0, queued = 0, outside = 0 } = {}) {
  const parts = [];
  // (Some started outside the queue: the queue's own count leaves them out, so say how many of them there are.)
  const apart = outside > 0 && outside < running ? ` (${outside} of them outside the queue)` : outside > 0 && outside === running && queued > 0 ? ' (outside the queue)' : '';
  if (running > 0) parts.push(`${running === 1 ? 'One job runs in the Console now' : `${running} jobs run in the Console now`}${apart}`);
  if (queued > 0) parts.push(queued === 1 ? 'one job waits in the queue' : `${queued} jobs wait in the queue`);
  return parts.length ? `${parts.join(', and ')}.`.replace(/^./, (c) => c.toUpperCase()) : '';
}

/** Whether a run of tab `t` still runs, or waits in the project's queue. */
export const tabBusy = (t, jobs = []) => tabRuns(t, jobs).some((j) => j.status === 'running' || j.status === 'queued');

/**
 * Where the chat a run came from is now, and the message holding its command (the card of a command the person
 * approved, `runId`, or of one Claude set up to run later, `laterId`). `chats`: the open chats by branch, each { id,
 * messages }; `archive`: the closed chats (those closed with "New chat"), each { id, branch }. Returns null for a run
 * that came from no chat (the person ran it in the Console), else { where, branch, chatId, messageId }:
 * - 'open': the message is in the chat open about `branch` (the run's own chat first; a command set up to run later
 *   moves along into the new chat when its chat is closed with "New chat"), or the run's chat is open there but the
 *   message isn't in it any more (`messageId` null: the chat then opens at the bottom);
 * - 'closed': the run's chat was closed with "New chat" and can be opened again from Earlier chats (its messages are
 *   only on the page once it is, so `messageId` is the one to look for then);
 * - 'gone': the chat was removed (and no open chat holds the message): nothing to open.
 */
export function runChat(j, chats = {}, archive = []) {
  if (!j || j.source === 'person') return null;
  const messageId = j.runId ?? j.laterId ?? null;
  if (!messageId) return null;
  const role = j.runId ? 'run' : 'later';
  const chatId = j.chat?.id ?? null;
  const open = Object.entries(chats ?? {}).filter(([, c]) => c);
  const holds = ([, c]) => (c.messages ?? []).some((m) => m.role === role && m.id === messageId);
  const holder = open.find((e) => chatId && e[1].id === chatId && holds(e)) ?? open.find(holds);
  if (holder) return { where: 'open', branch: holder[0], chatId: holder[1].id ?? null, messageId };
  const same = chatId ? open.find(([, c]) => c.id === chatId) : null;
  if (same) return { where: 'open', branch: same[0], chatId, messageId: null };
  const closed = chatId ? (archive ?? []).find((c) => c.id === chatId) : null;
  if (closed) return { where: 'closed', branch: closed.branch, chatId, messageId };
  return { where: 'gone', branch: j.chat?.branch ?? j.branch ?? null, chatId, messageId: null };
}

/**
 * Who started a run, in a few words: "you ran it here" ("you queued it here" while it waits in the queue), or for one that came from a chat which chat it was ("approved
 * in the chat about feature/x", "set up in an earlier chat about main to run by itself"), or that the chat was removed.
 * Without `chats` (not known), just "approved in a chat" or "set up in a chat to run by itself".
 */
export function runWho(j, chats = null, archive = []) {
  // (One still waiting in the queue hasn't run yet.)
  if (j?.source === 'person') return j.status === 'queued' && j.startedAt == null ? 'you queued it here' : 'you ran it here';
  const later = !!j?.laterId && !j?.runId;
  const at = chats ? runChat(j, chats, archive) : null;
  if (!at) return later ? 'set up in a chat to run by itself' : 'approved in a chat';
  if (at.where === 'gone') return later ? 'set up to run by itself in a chat that was removed' : 'approved in a chat that was removed';
  const chat = `${at.where === 'closed' ? 'an earlier chat' : 'the chat'} about ${at.branch}`;
  return later ? `set up in ${chat} to run by itself` : `approved in ${chat}`;
}

/** The tooltip for a run's link back to its chat (see runChat). */
export function runChatTitle(at) {
  if (!at || at.where === 'gone') return '';
  if (at.where === 'closed') return `Open this earlier chat about ${at.branch} again and show the message with this command. The chat about ${at.branch} now on show is kept under Earlier chats.`;
  return at.messageId ? `Open the chat about ${at.branch} and show the message with this command` : `Open the chat about ${at.branch} (the message with this command isn't there any more)`;
}

/**
 * The branches a run can be re-run on, for the "Run again on…" choice: the tab's own branch first, then the others (the
 * main line next), each { name, label }. `ownWord` marks the first one: "its own" for a job's branch, "this chat's"
 * for a new job's.
 */
export function rerunChoices(own, branches = [], defaultBranch = null, { ownWord = 'its own' } = {}) {
  const names = branches.map((b) => b.name);
  const rest = names.filter((n) => n !== own).sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
  // The branch itself is marked by its own word alone ("main (this chat)"), without also "(main line)".
  const label = (n) => (n === own ? `${n} (${ownWord})` : `${n}${n === defaultBranch ? ' (main line)' : ''}`);
  return [...(own && names.includes(own) ? [own] : []), ...rest].map((name) => ({ name, label: label(name) }));
}

/**
 * The branch picker "+ Terminal" shows first: the same branches as the New job form (see rerunChoices, the chat's branch
 * first and marked "this chat's"), and the one picked to start with, the one a terminal opened on until now: the chat's
 * branch (`branch`), else the main line, else the first there is ('' when there are none). { choices, start }.
 */
export function terminalChoices(branch, branches = [], defaultBranch = null) {
  const choices = rerunChoices(branch, branches, defaultBranch, { ownWord: "this chat's" });
  const has = (n) => !!n && choices.some((c) => c.name === n);
  const start = has(branch) ? branch : has(defaultBranch) ? defaultBranch : choices[0]?.name ?? '';
  return { choices, start };
}

/**
 * The one line a card in the chat becomes once its run is a job in the Console: "Kept as Job 3 in the Console" (a
 * finished command kept with "Keep as a job"), "Moved to the Console as Job 3" (one moved there before); for a job sent
 * there on approving it, how it stands ("Job 3, waiting in the queue in the Console", "Job 3, running in the Console",
 * "Job 3, ran in the Console"). One taken out of the queue before its turn never ran, and says so ("Job 3, taken out
 * of the queue"), as does one that couldn't be started ("Job 3 couldn't run"). `state` (see tabState): a job that was
 * closed or removed since is said after it, "Job 3, ran in the Console (closed)".
 */
export function movedWords(m, state = 'open') {
  if (!m?.movedTo) return '';
  return `${whereWords(m)}${stateNote(state)}`;
}

const stateNote = (state) => (state === 'open' ? '' : ` (${state})`);

/** Where a moved card's job is and how it stands, whatever became of its tab (see movedWords). */
function whereWords(m) {
  const job = `Job ${m.tabN ?? '?'}`;
  if (m.status === 'stopped' && m.startedAt == null && m.queuedAt != null) return `${job}, taken out of the queue`;
  // (Failed without an exit code: it never started, as its card would say with "Could not run".)
  if (m.status === 'failed' && m.exitCode == null) return `${job} couldn't run`;
  if (m.kept) return `Kept as ${job} in the Console`;
  if (!m.toConsole) return `Moved to the Console as ${job}`;
  const how = m.status === 'queued' ? 'waiting in the queue in the Console'
    : ['running', 'approved', 'asking'].includes(m.status) ? 'running in the Console' : 'ran in the Console';
  return `${job}, ${how}`;
}

/**
 * What became of the tab a line in the chat is about (its id and number `n`): 'open', 'closed' (it can be opened again)
 * or 'removed' (gone for good, with its output). `tabs`: the Console's tabs as the page has them; `last`: the number of
 * the newest tab there had been when the page loaded its state; `gone`: the ids removed since. A tab in neither was
 * only just made and is still on its way to the page: it counts as open.
 */
export function tabState({ id, n = null }, tabs = [], { last = null, gone = [] } = {}) {
  const t = tabs.find((x) => x.id === id);
  if (t) return t.closed ? 'closed' : 'open';
  return gone.includes(id) || (last != null && (n ?? 0) <= last) ? 'removed' : 'open';
}

/** The line about files Claude made (`name`, run `run`) that are in Console tab `tab` ({ n, closed }, or null while not known). */
export function filesTabWords(name, run, tab = null) {
  return `“${name}”, run ${run}, is in the Console${tab ? ` as Job ${tab.n}` : ''}${stateNote(tab?.closed ? 'closed' : 'open')}`;
}

/**
 * "Remove run…" on a Console tab's top bar, for the run on show: `{ run: { job, tab, n }, total }` as RemoveRunDialog
 * wants it, or null when the button stays away: the run is still going or waiting, it is a terminal, or it is the job's
 * only run (closing and removing the tab covers that). `n` counts as the "Run N" pills do (by position in the tab).
 */
export function consoleRemoveRun(tab, job, jobs = []) {
  if (!tab || tab.made || !job || job.terminal || job.status === 'running' || job.status === 'queued') return null;
  const all = tabRuns(tab, jobs);
  const at = all.findIndex((j) => j.id === job.id);
  if (at < 0 || all.length <= 1) return null;
  return { run: { job, tab, n: at + 1 }, total: all.length };
}
