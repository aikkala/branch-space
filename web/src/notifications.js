// Browser notifications (Settings → Notifications): the pure parts. The server sends each event once to every open
// Branch Space page (see server/notify.js); one page shows it with the browser's own notification, and clicking it
// opens the right place (a branch's chat for a question, the branch for a finished task, the task list for autopilot).

/** Whether browser notifications are switched on in this browser (kept in this browser only). */
export const BROWSER_KEY = 'branch-space-browser-notifications';
/** The notifications shown already in this browser (by any of its tabs), so each is shown once. */
export const SHOWN_KEY = 'branch-space-notified';
/** The window event that asks the page to open a place: detail { branch, place: 'chat' | 'branch' | 'tasks' }. */
export const OPEN_PLACE_EVENT = 'branch-space:open-place';
export const PLACES = ['chat', 'branch', 'tasks'];

export function loadBrowserOn(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(BROWSER_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveBrowserOn(on, storage = globalThis.localStorage) {
  try {
    storage?.setItem(BROWSER_KEY, on ? '1' : '0');
  } catch {
    /* private mode: stays as it is */
  }
}

/**
 * Claim the notification `id` for this tab: true when no tab of this browser has shown it yet (it is then marked
 * as shown), false when one has. Keeps the last 100.
 */
export function claimNotification(id, storage = globalThis.localStorage) {
  let shown = [];
  try {
    shown = JSON.parse(storage.getItem(SHOWN_KEY) || '[]');
    if (!Array.isArray(shown)) shown = [];
  } catch {
    shown = [];
  }
  if (shown.includes(id)) return false;
  try {
    storage.setItem(SHOWN_KEY, JSON.stringify([...shown, id].slice(-100)));
  } catch {
    /* can't remember: still show it */
  }
  return true;
}

/**
 * How long a tab waits before claiming a notification (ms): a tab showing the notification's project claims it at
 * once, so clicking it opens the place right there; other tabs (other projects, the start screen) wait a little.
 */
export function claimDelay(n, hereProject) {
  return n?.project && n.project.id === hereProject ? 0 : 800;
}

/** The browser notification for `n` (from the server): { title, body, tag } (tag: the same event replaces itself). */
export function notificationOptions(n) {
  const body = n.title ? `“${n.title}” – ${n.what}` : n.what;
  return { title: n.project?.name ? `${n.project.name} · Branch Space` : 'Branch Space', body, tag: `branch-space-${n.id}` };
}

/** The address of a project's page that opens `open` ({ branch, place }) when it loads. */
export function placeUrl(projectId, open = null) {
  const page = `/p/${encodeURIComponent(projectId)}/`;
  const q = new URLSearchParams();
  if (open?.branch) q.set('branch', open.branch);
  if (open?.place && PLACES.includes(open.place)) q.set('open', open.place);
  const s = q.toString();
  return s ? `${page}?${s}` : page;
}

/**
 * What a page's address asks it to open (see placeUrl, and linked.js's branchPage): { branch, place }, or null.
 * A branch alone means showing the branch.
 */
export function placeFromSearch(search = '') {
  const q = new URLSearchParams(search);
  const branch = q.get('branch') || null;
  const asked = q.get('open');
  const place = PLACES.includes(asked) ? asked : branch ? 'branch' : null;
  if (!place || (place !== 'tasks' && !branch)) return null;
  return { branch, place };
}

/**
 * What clicking notification `n` does from a tab showing `hereProject` (null: the start screen): 'here' (open the
 * place on this page), 'go' (load the project's page in this tab), 'open' (open the project's page in another tab)
 * or 'focus' (only bring the tab forward: the event isn't about one project).
 */
export function clickAction(n, hereProject) {
  if (!n?.project) return 'focus';
  if (n.project.id === hereProject) return 'here';
  return hereProject ? 'open' : 'go';
}
