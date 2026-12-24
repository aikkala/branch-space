// The words for Settings → Project → Disk use (see DiskUse.jsx and server/diskUse.js), kept apart so they can be tested.

/** A size in plain words: "0 bytes", "820 KB", "12 MB", "1.4 GB" (1 KB = 1000 bytes, as file managers show). */
export function formatBytes(n) {
  const bytes = Math.max(0, Number(n) || 0);
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1000;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${units[i]}`;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * What Clean up would do, as one plain sentence ("Free 380 MB: logs and evidence of 42 branches, the results
 * kept from runs of 2 removed branches (120 MB), and the output of 3 jobs from Console tabs closed long ago"), or null
 * when there is nothing to clean. `plan` is the server's planView.
 */
export function cleanupSentence(plan) {
  const branches = plan?.recordBranches ?? plan?.branches?.length ?? 0;
  const results = plan?.results?.branches ?? 0;
  const tabs = plan?.jobOutputs?.tabs ?? 0;
  const copies = plan?.testCopies?.count ?? 0;
  const checks = plan?.checkCopies?.count ?? 0;
  const deps = (plan?.deps?.copies ?? 0) + (plan?.deps?.setups ?? 0);
  if (!branches && !results && !tabs && !copies && !checks && !deps) return null;
  const parts = [];
  if (branches) {
    const what = plan.logs && plan.evidence ? 'logs and evidence' : plan.logs ? 'logs' : 'evidence';
    // ("finished" only when none of them was removed: cleanupDetail then says which are which)
    parts.push(`${what} of ${plan.removed ? count(branches, 'branch', 'branches') : count(branches, 'finished branch', 'finished branches')}`);
  }
  if (results) parts.push(`the untracked files from Claude's copies of ${count(results, 'removed branch', 'removed branches')} (${formatBytes(plan.results.bytes)})`);
  if (tabs) parts.push(`the saved output of ${count(plan.jobOutputs.runs, 'job', 'jobs')} from ${count(tabs, 'Console tab', 'Console tabs')} closed long ago`);
  if (copies) parts.push(`${count(copies, 'leftover test copy folder', 'leftover test copy folders')} (settings and working copies from "Try in a test copy", which nothing uses now)`);
  if (checks) parts.push(`${count(checks, 'copy', 'copies')} that evidence checks left behind (${formatBytes(plan.checkCopies.bytes)})`);
  if (deps) parts.push(`${count(plan.deps.copies, 'copy', 'copies')} and ${count(plan.deps.setups, 'setup', 'setups')} of other projects nothing runs with now (${formatBytes(plan.deps.bytes)})`);
  return `Free ${formatBytes(plan.bytes)}: ${parts.join(', and ')}`;
}

/** Which branches those are, in plain words ("30 already in the main line, 12 removed"). */
export function cleanupDetail(plan) {
  if (!plan?.branches?.length) return null;
  const parts = [];
  if (plan.finished) parts.push(`${plan.finished} already in the main line`);
  if (plan.removed) parts.push(`${plan.removed} removed`);
  return parts.join(', ');
}

/** How big a share of the whole a group is, from 0 to 100, for its bar. */
export const sharePercent = (bytes, total) => (total > 0 ? Math.min(100, Math.round((bytes / total) * 1000) / 10) : 0);

/**
 * What "Other" holds, under the list (`data` from /api/disk-use): "Other: the project’s lists and records (…). Most of
 * it: jobs.json 3.3 MB, chats.json 190 KB." Null when it takes no room.
 */
export function otherLine(data) {
  const other = data?.groups?.find((g) => g.id === 'other');
  if (!other?.bytes) return null;
  const about = other.about ? other.about.replace(/\.$/, '') : 'Everything else in the project’s data folder';
  const most = (other.biggest ?? []).map((b) => `${b.name} ${formatBytes(b.bytes)}`).join(', ');
  return `Other: ${about.charAt(0).toLowerCase()}${about.slice(1)}.${most ? ` Most of it: ${most}.` : ''}`;
}
