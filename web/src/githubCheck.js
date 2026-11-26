/**
 * The words next to "Check GitHub now": when GitHub's branches were last downloaded, or that the last try failed.
 * `check` is the state's `githubCheck` ({ okAt, error, errorAt, checking }); `now` is the time in milliseconds.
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
