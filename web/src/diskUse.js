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
 * What Clean up would do, as one plain sentence ("Free 380 MB: logs and evidence of 42 finished branches"), or null
 * when there is nothing to clean. `plan` is the server's planView.
 */
export function cleanupSentence(plan) {
  if (!plan?.branches?.length) return null;
  const what = plan.logs && plan.evidence ? 'logs and evidence' : plan.logs ? 'logs' : 'evidence';
  return `Free ${formatBytes(plan.bytes)}: ${what} of ${count(plan.branches.length, 'finished branch', 'finished branches')}`;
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
