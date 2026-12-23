// The start screen's "Recent projects" section: which projects it lists, in which order. Used by Launcher.jsx.
//
// The rows are the projects open right now (always, at the top, in the order the server lists them) followed by the
// recent projects that aren't open, newest first. About five rows show at first; the rest wait behind "Show all".
// Open projects are never hidden, even when the recent list somehow doesn't have them.

export const RECENT_SHOWN = 5;

/**
 * `info`: the start screen's data ({ open, recent }). Returns { rows, hidden }: the rows to show (everything when
 * `showAll`) and how many more "Show all" would reveal. A row is { key, path, name, open, id, busy, commands, remote, exists,
 * account, recent } — `open`: open right now (`id` is its page), `recent`: it is on the recent list (so it has a ×).
 */
export function recentRows(info, showAll = false, limit = RECENT_SHOWN) {
  const open = info?.open ?? [];
  const recent = [...(info?.recent ?? [])].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
  const byPath = new Map(recent.map((r) => [r.path, r]));
  const openRows = open.map((p) => {
    const r = byPath.get(p.path);
    return {
      key: p.path, path: p.path, name: p.name, open: true, id: p.id, busy: p.busy ?? 0, commands: p.commands ?? 0,
      remote: p.remote ?? r?.remote ?? null, exists: true, account: p.account ?? r?.account, recent: !!r,
    };
  });
  const openPaths = new Set(open.map((p) => p.path));
  const rest = recent.filter((r) => !openPaths.has(r.path)).map((r) => ({
    key: r.path, path: r.path, name: r.name, open: !!r.openId, id: r.openId ?? null, busy: 0,
    remote: r.remote ?? null, exists: r.exists !== false, account: r.account, recent: true,
  }));
  const all = [...openRows, ...rest];
  if (showAll) return { rows: all, hidden: 0 };
  // Open projects all show; the recent ones fill up to the limit.
  const room = Math.max(0, limit - openRows.length);
  const rows = [...openRows, ...rest.slice(0, room)];
  return { rows, hidden: all.length - rows.length };
}

/**
 * What goes on in an open project, from its summary (`busy`: everything; `commands`: how many of those are jobs and
 * commands, see summary() in server/project.js): "Claude is working (1) · 4 jobs running", "1 job running", or '' when
 * nothing does. The jobs are never counted as Claude's work.
 */
export function busyWords({ busy = 0, commands = 0 } = {}) {
  const jobs = Math.min(Math.max(0, commands || 0), Math.max(0, busy || 0));
  const claude = Math.max(0, (busy || 0) - jobs);
  return [claude > 0 && `Claude is working (${claude})`, jobs > 0 && `${jobs} ${jobs === 1 ? 'job' : 'jobs'} running`].filter(Boolean).join(' · ');
}

/** The line under a project's name: what goes on there if busy, else its remote (or folder), or that the folder is gone. */
export function recentLine(row) {
  if (!row.exists) return 'folder no longer there';
  if (row.busy > 0) return busyWords(row);
  return row.remote ?? (row.open ? row.path : 'no remote repository');
}
