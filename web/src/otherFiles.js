// The other files a command made (a CSV, a PDF, a log, a saved model…), listed under its output on its chat card and
// Console tab as "Also made", grouped by folder. The server finds them and serves them (findMadeFiles, consoleFile and
// previewFile in server/consoles.js) and opens their folders on its own computer (the /open-folder route); this is
// what the page says about them and how it lays them out.
import { formatSize } from './attachments.js';

/** Whether a job or run message `m` made anything to show under its output: pictures, pages or other files. */
export function hasMadeFiles(m) {
  return (m?.pictures?.length ?? 0) > 0 || (m?.otherFiles?.length ?? 0) > 0 || (m?.outsidePictures?.length ?? 0) > 0;
}

/**
 * The address of picture number `n` (`file`, on the list of those job `id` saved outside its folder, see
 * findOutsidePictures in server/consoles.js), to show it.
 */
export function outsidePicturePath(id, n, file) {
  return `/api/chat-jobs/${encodeURIComponent(id)}/outside/${Number(n)}?v=${file?.mtime ?? 0}`;
}

/** The folder a full path is in: "/data/runs/fig.png" → "/data/runs". */
export function folderOf(p) {
  const s = String(p ?? '');
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '/';
}

/**
 * What the card says above the pictures a command saved outside the branch's copy (`pictures`, with `more` left off):
 * how many, and the folder when they are all in one.
 */
export function outsideHeading(pictures = [], more = 0) {
  const n = (pictures?.length ?? 0) + (more || 0);
  if (!n) return '';
  const folders = [...new Set((pictures ?? []).map((p) => folderOf(p.path)))];
  const where = folders.length === 1 ? `, in ${folders[0]}` : ` (in ${folders.length} folders)`;
  return `${n === 1 ? '1 picture' : `${n} pictures`} saved outside this branch's copy${where}:`;
}

/** The file's name without its folders: "out/results.csv" → "results.csv". */
export function fileName(p) {
  return String(p ?? '').split('/').pop();
}

/** The address of file `file` of job `id`, to open (`as` 'open') or download (`as` 'download'). */
export function otherFilePath(id, file, as = 'download') {
  const enc = String(file.path).split('/').map(encodeURIComponent).join('/');
  return `/api/chat-jobs/${encodeURIComponent(id)}/files/${enc}?v=${file.mtime ?? 0}&as=${as}`;
}

/** The address of the quick look at file `file` of job `id` (see the /chat-jobs/:id/preview route). */
export function previewPath(id, file) {
  const enc = String(file.path).split('/').map(encodeURIComponent).join('/');
  return `/api/chat-jobs/${encodeURIComponent(id)}/preview/${enc}?v=${file.mtime ?? 0}`;
}

/**
 * What clicking file `f`'s name does: 'open' (a PDF, in the browser), 'preview' (the start of a table or text file,
 * shown under the list) or 'download' (everything else, and files too big to preview).
 */
export function fileAction(f) {
  if (!f?.preview || f.tooBig) return 'download';
  return f.preview === 'pdf' ? 'open' : 'preview';
}

/** The hint on file `f`'s name, in plain words. */
export function fileHint(f) {
  const action = fileAction(f);
  if (action === 'open') return 'Open it in the browser';
  if (action === 'preview') return 'Show the start of it here';
  if (f?.tooBig) return 'It is too big to preview here, so it downloads instead';
  return 'Download it';
}

// ---- grouped by folder ---------------------------------------------------------------------------------------------
// The list shows one row per folder (its files counted and their sizes added up), opened with a click to show its
// files and the folders inside it the same way; a long list of files shows its first few, then "Show all N".

/** How many files of a list are shown before "Show all N". */
export const SHOW_FIRST = 5;

/** The folder a path inside the job's folder is in ('' for the job's folder itself): "out/a/b.csv" → "out/a". */
function dirOf(p) {
  const s = String(p ?? '');
  const i = s.lastIndexOf('/');
  return i > 0 ? s.slice(0, i) : '';
}

const byName = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The files `files` (paths inside the job's folder, with /) as folders: { path: '', folders, files, count, size, own }, each
 * folder { path, name, folders, files, count (all files in it and the folders inside it), size (theirs, added up), own }.
 * `summaries` ([{ path, count, size }]; '' is the top) are files not listed one by one, only counted by the folder
 * they are directly in (the "unsaved changes" window sends those for a huge number of new files): they add to the
 * counts and sizes, and `own` is how many of a folder's files are only counted ("rest" rows, see listRows).
 * Files keep their order (newest first); folders go by name. A folder holding nothing but one other folder is shown as
 * one ("results/run1"). `name` is a folder's path from the folder it is shown in (at the top: from where the job ran).
 */
export function folderTree(files = [], summaries = []) {
  const root = { path: '', name: '', folders: [], files: [], count: 0, size: 0, own: 0 };
  const nodes = new Map([['', root]]);
  const node = (dir) => {
    if (nodes.has(dir)) return nodes.get(dir);
    const parent = node(dirOf(dir));
    const n = { path: dir, name: dir.slice(parent.path ? parent.path.length + 1 : 0), folders: [], files: [], count: 0, size: 0, own: 0 };
    parent.folders.push(n);
    nodes.set(dir, n);
    return n;
  };
  for (const f of files ?? []) {
    if (!f?.path) continue;
    const dir = dirOf(f.path);
    node(dir).files.push(f);
    for (let d = dir; ; d = dirOf(d)) {
      const n = nodes.get(d);
      n.count += 1;
      n.size += Number(f.size) || 0;
      if (!d) break;
    }
  }
  for (const g of summaries ?? []) {
    const count = Number(g?.count) || 0;
    if (typeof g?.path !== 'string' || count <= 0) continue;
    node(g.path).own += count;
    for (let d = g.path; ; d = dirOf(d)) {
      const n = nodes.get(d);
      n.count += count;
      n.size += Number(g.size) || 0;
      if (!d) break;
    }
  }
  const tidy = (n, parentPath) => {
    n.folders = n.folders.map((f) => {
      let g = f;
      while (!g.files.length && !g.own && g.folders.length === 1) g = g.folders[0];
      g.name = parentPath ? g.path.slice(parentPath.length + 1) : g.path;
      tidy(g, g.path);
      return g;
    }).sort(byName);
    return n;
  };
  return tidy(root, '');
}

/**
 * The rows the list shows for `tree` (see folderTree), in order: { kind: 'folder', folder, depth, open }, { kind: 'file',
 * file, depth }, { kind: 'all', folder (its path; '' for the loose files at the top), depth, count } ("Show all N") and
 * { kind: 'rest', depth, count } (files only counted, not listed, see folderTree).
 * Inside each folder its folders come first, then its files. `open`: the paths of the folders opened; `all`: those
 * whose files are all shown ('' for the top). A list is cut only when that leaves out at least two files.
 */
export function listRows(tree, { open = new Set(), all = new Set(), first = SHOW_FIRST } = {}) {
  const rows = [];
  const add = (n, depth) => {
    for (const f of n.folders) {
      const isOpen = open.has(f.path);
      rows.push({ kind: 'folder', folder: f, depth, open: isOpen });
      if (isOpen) add(f, depth + 1);
    }
    const cut = !all.has(n.path) && n.files.length > first + 1;
    for (const f of cut ? n.files.slice(0, first) : n.files) rows.push({ kind: 'file', file: f, depth });
    if (cut) rows.push({ kind: 'all', folder: n.path, depth, count: n.files.length });
    if (n.own) rows.push({ kind: 'rest', depth, count: n.own });
  };
  if (tree) add(tree, 0);
  return rows;
}

/** The folders opened at first: the only one, when everything is in one folder (nothing else to choose from). */
export function openAtFirst(tree) {
  return new Set(tree && !tree.files.length && tree.folders.length === 1 ? [tree.folders[0].path] : []);
}

/**
 * The folders opened at first for a list that is shown as a whole (the new files in the "unsaved changes" window): all
 * of them when there are at most `small` files, else as openAtFirst (large lists start collapsed).
 */
export function openSmall(tree, small = 30) {
  if (!tree || tree.count > small) return openAtFirst(tree);
  const open = new Set();
  const walk = (n) => n.folders.forEach((f) => (open.add(f.path), walk(f)));
  walk(tree);
  return open;
}

/** "1 file", "12 files". */
export function filesWord(n) {
  return n === 1 ? '1 file' : `${n} files`;
}

/** The address that opens a folder (`{ folder }`) or shows a file in its folder (`{ file }`) of job `id` on the computer. */
export function openFolderPath(id) {
  return `/api/chat-jobs/${encodeURIComponent(id)}/open-folder`;
}

/** The line after the list when more files were made than are listed: "and 37 more", or null. */
export function moreText(more) {
  const n = Number(more) || 0;
  return n > 0 ? `and ${n} more` : null;
}

/**
 * What a preview `p` (from the server's previewFile) says instead of the file, when it shows none: too big, not
 * plain text, or nothing in it. Null when there is something to show.
 */
export function previewProblem(p) {
  if (!p) return null;
  if (p.tooBig) return `This file is too big to preview here (${formatSize(p.size)}; previews are for files up to ${formatSize(p.limit)}). Download it to open it.`;
  if (p.binary) return 'This file isn\'t plain text, so it can\'t be previewed. Download it to open it.';
  if (p.kind === 'table' && !p.rows?.length) return 'This file is empty.';
  if (p.kind === 'text' && !p.text) return 'This file is empty.';
  if (p.kind !== 'table' && p.kind !== 'text') return 'There is no preview for this kind of file. Download it to open it.';
  return null;
}

export { formatSize };
