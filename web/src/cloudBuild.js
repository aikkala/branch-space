// Trial: building a task in Claude's cloud instead of on this computer (see server/cloud.js). The page's small helpers.

/** Why this project can't send tasks to Claude's cloud (plain words), or null when it can: it has to be on GitHub. */
export function cloudBlockedReason(repo) {
  if (!repo?.github) return "Claude's cloud gets the project from GitHub, and this project isn't on GitHub. Put it on GitHub first to use this.";
  return null;
}

/** Whether the task's last try in the cloud didn't finish (so it can go to the cloud again, or be built here). */
export const cloudFailed = (task) => task?.status === 'failed' && !!task.cloud?.failed;

/** "a few seconds ago", "5 minutes ago", "2 hours ago": how long ago `t` was. */
export function agoText(t, now = Date.now()) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'a few seconds ago';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
  const h = Math.round(m / 60);
  return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
}

/** What a task in the cloud is doing now, in a few words, for its row and its window. */
export function cloudProgress(task, now = Date.now()) {
  const c = task?.cloud;
  if (!c) return '';
  if (c.starting) return 'Starting the cloud session…';
  if (c.seenSha) return 'Its work has arrived on GitHub; bringing it in…';
  const started = c.startedAt ? `started ${agoText(c.startedAt, now)}` : 'started';
  return c.checkedAt ? `${started}; checked GitHub ${agoText(c.checkedAt, now)}` : started;
}
