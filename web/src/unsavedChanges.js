// The words of the "unsaved changes" window (UnsavedChanges.jsx): shown when the project folder can't be moved, or
// switched for a chat command, because tracked files there have edits nobody has saved as a commit yet.

/** The error code the server refuses such a move with (UNSAVED_CODE in server/repo.js). */
export const UNSAVED_CODE = 'unsaved-changes';

/** The `unsaved` details ({ sha, branch, files, total, stamp }) of an error from api(), or null for any other error. */
export const unsavedOf = (err) => (err?.code === UNSAVED_CODE && err.data?.unsaved ? err.data.unsaved : null);

/** What happened to one changed file, in plain words: "changed", "deleted", "renamed from x" or "new". */
export function kindWords(f) {
  if (f.kind === 'deleted') return 'deleted';
  if (f.kind === 'renamed') return f.oldPath ? `renamed from ${f.oldPath}` : 'renamed';
  if (f.kind === 'added') return 'new';
  return 'changed';
}

/** "1 file" or "3 files". */
export const filesWord = (n) => (n === 1 ? '1 file' : `${n} files`);

/**
 * The words of the window for `info` (the server's `unsaved`), when the folder is to move to `where` (plain words such
 * as "to main", or null) for `purpose` 'move' (the pin) or 'switch' (a chat command, which then runs):
 * { title, intro, keep, discard, confirm, confirmButton }.
 */
export function unsavedWords(info, { where = null, purpose = 'move' } = {}) {
  const n = info?.total ?? info?.files?.length ?? 0;
  const on = info?.branch ? ` on ${info.branch}` : '';
  const to = where ? ` ${where}` : '';
  const verb = purpose === 'switch' ? 'switch' : 'move';
  const tail = purpose === 'switch' ? ', switch and run' : ' and move';
  return {
    title: 'Your project folder has unsaved changes',
    intro: `${n === 1 ? 'This file' : `These ${n} files`} in your project folder${on} ${n === 1 ? 'was' : 'were'} edited since the last saved version. ` +
      `To ${verb} the folder${to}, first choose what to do with the edits. New files you added that were never saved are left as they are.`,
    keep: `Keep them on a new branch${tail}`,
    keepHint: 'Your edits are saved on a new branch of their own (named like saved/2026-12-13), so you can come back to them any time.',
    discard: `Discard changes${tail}`,
    confirm: `These edits will be gone for good: ${n === 1 ? 'the file goes' : `the ${filesWord(n)} go`} back to how ${n === 1 ? 'it was' : 'they were'} in the last saved version. This can't be undone.`,
    confirmButton: `Discard for good${tail}`,
  };
}

/** The toast after a move that kept the edits on the new branch `saved`. */
export const keptWords = (saved) => (saved ? `Your unsaved edits were kept on the new branch ${saved}.` : '');
