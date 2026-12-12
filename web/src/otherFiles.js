// The other files a command made (a CSV, a PDF, a log, a saved model…), listed under its output on its chat card and
// Console tab as "Also made". The server finds them and serves them (findMadeFiles, consoleFile and previewFile in
// server/consoles.js); this is what the page says about them.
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
