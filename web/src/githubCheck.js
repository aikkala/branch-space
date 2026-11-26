/**
 * The words on and next to "Check GitHub now": when GitHub's branches were last downloaded, or that the last try
 * failed, and what a click did. `check` is the state's `githubCheck` ({ okAt, error, errorAt, checking }); `now` is
 * the time in milliseconds. For a project opened from a URL the same button also gets the latest branches from the
 * shared copy (`remote`, the state's `repo.remote`), so "Get latest" isn't shown next to it.
 */

/** "just now", "3 min ago", "2 hours ago", "yesterday", "4 days ago". */
export function ago(at, now = Date.now()) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ${h === 1 ? 'hour' : 'hours'} ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Plain-language result of getting the latest branches from the shared copy (a syncFromRemote summary). */
export function describeSync({ created, updated, kept, skipped }) {
  const parts = [];
  if (created.length) parts.push(`${plural(created.length, 'new branch', 'new branches')}`);
  if (updated.length) parts.push(`${plural(updated.length, 'branch', 'branches')} updated`);
  if (kept.length) parts.push(`${plural(kept.length, 'branch', 'branches')} kept as they are here (they have changes of their own)`);
  if (skipped.length) parts.push(`${plural(skipped.length, 'branch', 'branches')} left for later (busy or with unsaved changes)`);
  return parts.length ? `From the remote: ${parts.join(', ')}` : 'Already up to date';
}

/** { text, failed, title } for the status next to the button; text is '' before the first try has finished. */
export function githubCheckText(check, now = Date.now()) {
  if (!check) return { text: '', failed: false, title: '' };
  const lastOk = check.okAt ? `Last reached GitHub ${ago(check.okAt, now)}.` : '';
  if (check.error && (!check.okAt || check.errorAt >= check.okAt)) {
    return {
      text: "Couldn't reach GitHub",
      failed: true,
      title: [`The last try ${ago(check.errorAt, now)} didn't work (offline, or not signed in?). It is tried again every few minutes.`, lastOk, check.error]
        .filter(Boolean)
        .join('\n'),
    };
  }
  if (!check.okAt) return { text: check.checking ? 'Checking…' : '', failed: false, title: '' };
  return {
    text: `Last checked ${ago(check.okAt, now)}`,
    failed: false,
    title: 'New branches from GitHub (and PRs opened there) are downloaded every few minutes. Your own branches here are never changed by this.',
  };
}

/**
 * Everything the one "Check GitHub now" button shows: { failed, text, title }. `failed` gives it the error style;
 * `text` is the note next to it; `title` (its tooltip) says what a click does and, when a part failed, which part
 * (getting the latest branches, or asking about the PRs) and why. `prsError` is from the last click, if any.
 */
export function githubButtonInfo(check, { remote = null, prsError = null } = {}, now = Date.now()) {
  const status = githubCheckText(check, now);
  const lines = [
    remote
      ? `Check GitHub (branches made there, PRs and whether they were accepted) and get the latest branches from ${remote.url}. Branches here with changes of their own are kept as they are.`
      : "Download what's new on GitHub (branches made there, PRs and whether they were accepted). Your own branches here aren't changed.",
  ];
  const failures = [];
  if (status.failed) {
    failures.push(`Getting the latest branches failed ${ago(check.errorAt, now)} (offline, or not signed in?): ${check.error}`);
  }
  if (prsError) failures.push(`Asking GitHub about the PRs failed: ${prsError}`);
  if (failures.length) lines.push('', ...failures, 'It is tried again every few minutes.');
  else if (check?.okAt) {
    lines.push('', `Last checked ${ago(check.okAt, now)}.`);
    if (remote?.lastSync?.summary) lines.push(describeSync(remote.lastSync.summary));
  }
  const text = status.failed ? status.text : prsError ? "Couldn't check the PRs" : status.text;
  return { failed: failures.length > 0, text, title: lines.join('\n') };
}

/**
 * The one-line result of a click ({ text, failed }), from the /github/check answer ({ download, prsError }):
 * the sync result for a project opened from a URL, otherwise whether anything new came; or which part failed.
 */
export function githubCheckResult({ download, prsError } = {}) {
  const failures = [];
  if (download?.error) failures.push(`couldn't get the latest branches (${download.error})`);
  if (prsError) failures.push(`couldn't ask about the PRs (${prsError})`);
  if (failures.length) return { failed: true, text: `Checked GitHub, but ${failures.join(' and ')}` };
  if (download?.summary) return { failed: false, text: `Checked GitHub. ${describeSync(download.summary)}` };
  if (download?.changed) return { failed: false, text: 'New changes from GitHub are in the picture' };
  return { failed: false, text: 'Nothing new on GitHub' };
}
