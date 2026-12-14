// What else goes when the person removes a branch (its window, see RemoveBranchDialog in web/src/Dialogs.jsx).
//
// Always: the commands still shown as cards in the branch's chats (open and closed) go with those chats. They are set
// aside, not deleted, so that undoing the removal brings them back (see Chats.forget and ChatJobs.setAside).
// Only when the person ticks it: the Console tabs holding runs of the branch (tabs still running a command stay), and,
// with "Also delete files", the files those commands and tab runs made, moved to the computer's bin as the Console's own
// Remove window does (see jobFiles.js). Undoing the removal brings neither back. "Clear merged branches" never takes them.

/** The Console tabs holding a run of `branch` (views, those with files Claude made left out), each with `busy` (a run still goes). */
export function branchTabs(consoleTabs, branch) {
  if (!branch) return [];
  return consoleTabs.list()
    .filter((t) => !t.made && t.runs.some((id) => consoleTabs.jobs.items.get(id)?.branch === branch))
    .map((t) => ({ ...t, busy: consoleTabs.isBusy(t.id) }));
}

/** The ids of the jobs still shown as cards in `branch`'s chats, its open one and its closed ones (not moved to the Console). */
export function cardJobs(chats, branch) {
  const ids = new Set([chats.chats.get(branch)?.id, ...chats.archive.filter((c) => c.branch === branch).map((c) => c.id)].filter(Boolean));
  return [...chats.jobs.items.values()].filter((j) => ids.has(j.chat?.id) && !j.tab).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)).map((j) => j.id);
}

/**
 * What the window shows before `branch` is removed: { tabs: [{ id, n, name, command (its latest run's), busy }],
 * commands: how many commands its chats hold (they go with it) }.
 */
export function removalInfo({ chats, consoleTabs }, branch) {
  const tabs = branchTabs(consoleTabs, branch).map((t) => ({
    id: t.id, n: t.n, name: t.name, command: consoleTabs.jobs.items.get(t.runs.at(-1))?.command ?? null, busy: t.busy,
  }));
  return { tabs, commands: cardJobs(chats, branch).length };
}

/** The runs whose files "Also delete files" covers: the branch's chat-card commands, and with `tabs` the runs of its tabs that may go. */
export function fileRuns({ chats, consoleTabs }, branch, { tabs = false } = {}) {
  const runs = cardJobs(chats, branch);
  if (tabs) for (const t of branchTabs(consoleTabs, branch)) if (!t.busy) runs.push(...t.runs);
  return [...new Set(runs)];
}

/** The files "Also delete files" offers (see offer in jobFiles.js). */
export function removalFiles(parts, branch, { tabs = false } = {}) {
  return parts.chats.jobs.madeFiles(fileRuns(parts, branch, { tabs }));
}

/**
 * Remove `branch` (`removeLocal`: removes it as always, keeping what undo needs), and with it what the person ticked:
 * `tabs`, its Console tabs (those still running stay), and `files`, which of the files removalFiles offered (by the names it
 * gave them) go to the computer's bin first. When the files can't be deleted now nothing at all is done (it throws).
 * Returns { sha, tabs: { removed: [ids], kept: how many stayed because they still run }, files: how deleting them went,
 * or null }.
 */
export async function removeBranchWith(parts, branch, { tabs = false, files = [] } = {}, removeLocal) {
  const { chats, consoleTabs } = parts;
  const keys = (files ?? []).filter((k) => typeof k === 'string');
  // (Before the branch goes: then the files are still where the records say, and not yet moved to its results folder.)
  const done = keys.length ? await chats.jobs.removeFiles(fileRuns(parts, branch, { tabs }), keys) : null;
  // (Which tabs before the branch goes, as its runs are ended with it.)
  const theTabs = tabs ? branchTabs(consoleTabs, branch) : [];
  const sha = await removeLocal(branch);
  const removed = [];
  let kept = 0;
  for (const t of theTabs) {
    if (t.busy || consoleTabs.isBusy(t.id)) {
      kept++;
      continue;
    }
    consoleTabs.drop(t.id);
    if (!consoleTabs.tabs.has(t.id)) removed.push(t.id);
  }
  return { sha, tabs: { removed, kept }, files: done };
}
