// What else goes when the person removes a branch (its window, see RemoveBranchDialog in web/src/RemoveBranch.jsx).
//
// Always, without asking: the branch's commands (those still shown as cards in its chats, open and closed) and their
// saved output go with those chats. They are set aside, not deleted, so that undoing the removal brings them back (see
// Chats.forget and ChatJobs.setAside).
// Only those the person ticks, one by one (none are ticked to start with): the branch's jobs in the Console (tabs
// holding runs of it; one still running stays, one waiting in the queue is taken off it first). The rest are kept, with a
// note that their branch was removed. With "Also delete files", the files its commands and the ticked jobs' runs made go
// to the computer's bin as the Console's own Remove window does (see jobFiles.js). Undoing the removal brings neither the
// jobs nor the files back. "Clear merged branches" never takes them.

/**
 * The Console tabs (jobs) holding a run of `branch` (views, those with files Claude made left out), each with `busy` (a
 * run still goes, or waits in the queue) and `queued` (a run waits in the queue and none runs).
 */
export function branchTabs(consoleTabs, branch) {
  if (!branch) return [];
  const status = (id) => consoleTabs.jobs.items.get(id)?.status;
  return consoleTabs.list()
    .filter((t) => !t.made && t.runs.some((id) => consoleTabs.jobs.items.get(id)?.branch === branch))
    .map((t) => {
      const running = t.runs.some((id) => status(id) === 'running');
      return { ...t, busy: consoleTabs.isBusy(t.id), queued: !running && t.runs.some((id) => status(id) === 'queued') };
    });
}

/** Whether a job (tab view `t`) may go with the branch: not while one of its runs still runs (one only waiting may). */
const mayGo = (t) => !t.busy || t.queued;

/**
 * Which of the branch's tabs the person ticked (`tabs`: their ids; `true`, as older pages sent, means all of them), among
 * `all` (see branchTabs).
 */
function tickedTabs(all, tabs) {
  if (tabs === true) return all;
  const ids = new Set(Array.isArray(tabs) ? tabs.map(String) : []);
  return all.filter((t) => ids.has(t.id));
}

/** The ids of the jobs still shown as cards in `branch`'s chats, its open one and its closed ones (not moved to the Console). */
export function cardJobs(chats, branch) {
  const ids = new Set([chats.chats.get(branch)?.id, ...chats.archive.filter((c) => c.branch === branch).map((c) => c.id)].filter(Boolean));
  return [...chats.jobs.items.values()].filter((j) => ids.has(j.chat?.id) && !j.tab).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((j) => j.id);
}

/**
 * What the window shows before `branch` is removed: { tabs: its jobs, [{ id, n, name, command (its latest run's), busy
 * (one runs: it can't go), queued (it only waits in the queue: it can go) }], commands: how many commands its chats hold
 * (they go with it) }.
 */
export function removalInfo({ chats, consoleTabs }, branch) {
  const tabs = branchTabs(consoleTabs, branch).map((t) => ({
    id: t.id, n: t.n, name: t.name, command: consoleTabs.jobs.items.get(t.runs.at(-1))?.command ?? null, busy: t.busy && !t.queued, queued: t.queued,
  }));
  return { tabs, commands: cardJobs(chats, branch).length };
}

/**
 * The runs whose files "Also delete files" covers: the branch's chat-card commands, and the runs of the jobs the person
 * ticked (`tabs`: their ids) that may go.
 */
export function fileRuns({ chats, consoleTabs }, branch, { tabs = [] } = {}) {
  const runs = cardJobs(chats, branch);
  for (const t of tickedTabs(branchTabs(consoleTabs, branch), tabs)) if (mayGo(t)) runs.push(...t.runs);
  return [...new Set(runs)];
}

/** The files "Also delete files" offers (see offer in jobFiles.js). */
export function removalFiles(parts, branch, { tabs = [] } = {}) {
  return parts.chats.jobs.madeFiles(fileRuns(parts, branch, { tabs }));
}

/**
 * "Remove branch…" while Claude still builds the branch (the person was told that Claude stops and its work in progress
 * is lost): Claude is stopped and the removal waits until its run has wound up (its work saved on the branch, its folder
 * cleared, see Jobs.finish), so the branch can then be removed as usual. Gives up after `timeoutMs`; the removal then
 * refuses as before, as Claude is still working. Does nothing when Claude isn't working on it.
 */
export async function stopClaudeFirst(jobs, branch, { timeoutMs = 30000, every = 200 } = {}) {
  if (!jobs.isRunning(branch)) return false;
  try {
    jobs.stop(branch);
  } catch {
    /* it ended just now */
  }
  const until = Date.now() + timeoutMs;
  while (jobs.isRunning(branch) && Date.now() < until) await new Promise((r) => setTimeout(r, every));
  return !jobs.isRunning(branch);
}

/**
 * Remove `branch` (`removeLocal`: removes it as always, keeping what undo needs), and with it what the person ticked:
 * `tabs`, the ids of its jobs in the Console to remove (one still running stays; one waiting in the queue is taken off it
 * and goes), and `files`, which of the files removalFiles offered (by the names it gave them) go to the computer's bin
 * first. Its other jobs are kept. When the files can't be deleted now nothing at all is done (it throws).
 * Returns { sha, tabs: { removed: [ids], kept: how many ticked ones stayed because they still run }, files: how deleting
 * them went, or null }.
 */
export async function removeBranchWith(parts, branch, { tabs = [], files = [] } = {}, removeLocal) {
  const { chats, consoleTabs } = parts;
  const keys = (files ?? []).filter((k) => typeof k === 'string');
  // (Before the branch goes: then the files are still where the records say, and not yet moved to its results folder.)
  const done = keys.length ? await chats.jobs.removeFiles(fileRuns(parts, branch, { tabs }), keys) : null;
  // (Which tabs before the branch goes, as its runs are ended with it.)
  const theTabs = tickedTabs(branchTabs(consoleTabs, branch), tabs);
  const sha = await removeLocal(branch);
  const removed = [];
  let kept = 0;
  for (const t of theTabs) {
    // (One only waiting in the queue is taken off it first: it never ran, and would fail without its branch.)
    for (const id of t.runs) {
      if (consoleTabs.jobs.items.get(id)?.status !== 'queued') continue;
      try {
        if (chats.unqueue) chats.unqueue(id);
        else consoleTabs.jobs.unqueue(id);
      } catch {
        /* starting just now: it then counts as running */
      }
    }
    // (One that was running when the branch went stays, even once removing the branch has stopped it.)
    if (!mayGo(t) || consoleTabs.isBusy(t.id)) {
      kept++;
      continue;
    }
    consoleTabs.drop(t.id);
    if (!consoleTabs.tabs.has(t.id)) removed.push(t.id);
  }
  return { sha, tabs: { removed, kept }, files: done };
}
