// "Copy to…" on a job's "Other files" list (CopyTo.jsx): what the window says and suggests. The server copies (the
// /chat-jobs/:id/copy-to route, see server/copyTo.js) and lists the folders to suggest (/folders).

/** The window event that asks the project page to show a toast: { text, kind } (see App.jsx). */
export const TOAST_EVENT = 'branch-space:toast';

/** Shows a toast on the project page from anywhere on it (a list deep in the Console, say). */
export function showToast(text, kind = 'info') {
  globalThis.window?.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { text, kind } }));
}

/** The address that copies one of job `id`'s made files or folders (POST { file | folder, to, replace, check }). */
export function copyToPath(id) {
  return `/api/chat-jobs/${encodeURIComponent(id)}/copy-to`;
}

/** The address that lists the subfolders of folder `dir` (and gives the home folder and the last folder copied to). */
export function foldersPath(dir = null) {
  return dir == null ? '/api/folders' : `/api/folders?path=${encodeURIComponent(dir)}`;
}

/** Whether `v` is a full path the server takes: starting with /, or ~ for the home folder. */
export function isFullPath(v) {
  const s = String(v ?? '').trim();
  return s === '~' || s.startsWith('~/') || s.startsWith('/');
}

/**
 * What has been typed, split where the suggestions come from: { dir (the folder whose subfolders to suggest, up to and
 * with its last /; null when it isn't a full path yet), prefix (the start of a subfolder's name typed after it) }.
 * "~/res" → { dir: "~/", prefix: "res" }; "~" → { dir: "~/", prefix: "" }.
 */
export function splitTyped(v) {
  const s = String(v ?? '').trimStart();
  if (s === '~') return { dir: '~/', prefix: '' };
  if (!isFullPath(s)) return { dir: null, prefix: '' };
  const i = s.lastIndexOf('/');
  return { dir: s.slice(0, i + 1), prefix: s.slice(i + 1) };
}

/**
 * The subfolders (`folders`, names) to suggest for what was typed after the folder (`prefix`): those whose names start
 * with it, upper or lower case alike, without the hidden ones (names starting with .) unless a . was typed; not the one
 * already typed in full. At most `limit`.
 */
export function suggestFolders(folders = [], prefix = '', limit = 50) {
  const p = String(prefix ?? '').toLowerCase();
  return (folders ?? [])
    .filter((name) => (p.startsWith('.') || !name.startsWith('.')) && name.toLowerCase().startsWith(p) && name !== prefix)
    .slice(0, limit);
}

/** The field's text after picking suggested subfolder `name` of `dir`: "~/" + "results" → "~/results/". */
export function pickFolder(dir, name) {
  return `${dir}${name}/`;
}

/** Folder `dest` as typed, without the / it may end in (but / and ~ on their own kept): "~/results/" → "~/results". */
export function tidyFolder(dest) {
  const s = String(dest ?? '').trim();
  const t = s.replace(/\/+$/, '');
  return t || (s.startsWith('/') ? '/' : '');
}

/**
 * The full path the file or folder `name` gets in folder `dest` (as typed): "~/results" + "run-out" (a folder) →
 * "~/results/run-out/"; a file has no / at the end. Empty when no folder is given yet.
 */
export function resultPath(dest, name, folder = false) {
  const d = tidyFolder(dest);
  if (!d) return '';
  return `${d === '/' ? '' : d}/${name}${folder ? '/' : ''}`;
}

/** `p` written from home folder `home` when it is in it: "/home/me/x" → "~/x". */
export function tildePath(p, home) {
  const s = String(p ?? '');
  if (!home) return s;
  if (s === home) return '~';
  return s.startsWith(`${home}/`) ? `~/${s.slice(home.length + 1)}` : s;
}

/** What the toast says once copied: "Copied run1/ to ~/results/run1/" (or "Replaced ~/results/run1/ with run1/ from the job"). */
export function copiedWords({ name, folder = false, path, replaced = false, home = null }) {
  const what = `${name}${folder ? '/' : ''}`;
  const where = `${tildePath(path, home)}${folder ? '/' : ''}`;
  return replaced ? `Replaced ${where} with a fresh copy of ${what}` : `Copied ${what} to ${where}`;
}

/** The label of the window's main button: "Copy", "Replace", or while it works "Copying…" / "Replacing…". */
export function copyLabel({ exists = false, busy = false } = {}) {
  if (exists) return busy ? 'Replacing…' : 'Replace';
  return busy ? 'Copying…' : 'Copy';
}
