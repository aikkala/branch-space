// What the task list's "In progress" section shows besides its own tasks: the other work Claude is doing on a branch
// right now (a branch started from "New branch", a follow-up asked in a branch's chat, a merge Claude resolves), so
// everything Claude is building is in the list, each linking to its branch.
import { planCount } from './planProgress.js';

/** The first line of a prompt, cut to `max` characters (with "…"), as a row's title. */
export function promptTitle(prompt, max = 80) {
  const line = String(prompt ?? '').split('\n').map((l) => l.replace(/^[#>*\s-]+/, '').trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/**
 * Claude's running jobs (`jobs`: branch → job, as the page has them) that no task in `tasks` stands for, oldest first:
 * [{ branch, title, count, activity }]. Left out: a task's own job (its row is there already), and autopilot fitting
 * a finished task in with the others (that task's row says so).
 */
export function otherWork(tasks = [], jobs = {}) {
  const taskBranches = new Set(tasks.filter((t) => t.status === 'building').map((t) => t.branch).filter(Boolean));
  return Object.values(jobs ?? {})
    .filter((j) => j?.status === 'running' && j.branch && !taskBranches.has(j.branch) && j.purpose !== 'gather')
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .map((j) => ({
      branch: j.branch,
      title: j.kind === 'resolve' && j.mergeSource ? `Resolving the merge of ${j.mergeSource}`
        : j.kind === 'catch-up' && j.mergeSource ? `Bringing ${j.mergeSource} in`
          : promptTitle(j.originalPrompt ?? j.prompt) || `Work on ${j.branch}`,
      count: planCount(j),
      activity: j.activity ?? null,
    }));
}

/** "Claude working", with how far along its plan is when Claude keeps one ("Claude working · 3/5"). */
export function workingWords(job) {
  const count = planCount(job);
  return count ? `Claude working · ${count}` : 'Claude working';
}
