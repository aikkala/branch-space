// The words of the "uncommitted changes" window (UnsavedChanges.jsx): shown when the project folder can't be moved, or
// switched for a chat command, because tracked files there have uncommitted changes.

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
 * as "to main", or null) for `purpose` 'move' (the pin) or 'switch' (a chat command, which then runs), or only to look
 * at them and commit or discard them with nothing moved ('view', clicking the pin's note):
 * { title, intro, keep, keepHint, discard, confirm, confirmButton, cancel, discarding }.
 */
export function unsavedWords(info, { where = null, purpose = 'move' } = {}) {
  const n = info?.total ?? info?.files?.length ?? 0;
  const on = info?.branch ? ` on ${info.branch}` : '';
  if (purpose === 'view') return viewWords(n, info?.branch ?? null);
  const to = where ? ` ${where}` : '';
  const verb = purpose === 'switch' ? 'switch' : 'move';
  const tail = purpose === 'switch' ? ', switch and run' : ' and move';
  return {
    title: 'Your project folder has uncommitted changes',
    intro: `${n === 1 ? 'This file' : `These ${n} files`} in your project folder${on} ${n === 1 ? 'was' : 'were'} edited since the last commit. ` +
      `To ${verb} the folder${to}, first choose what to do with the changes. Untracked files are left as they are.`,
    keep: `Commit them on a new branch${tail}`,
    keepHint: 'Your changes are committed on a new branch of their own (named like saved/2026-12-13), so you can come back to them any time.',
    discard: `Discard changes${tail}`,
    confirm: discardConfirm(n),
    confirmButton: `Discard for good${tail}`,
    cancel: 'Cancel',
    discarding: 'Discarding…',
  };
}

/** "These changes will be gone for good: …", the same words whichever way the window was opened. */
const discardConfirm = (n) =>
  `These changes will be gone for good: ${n === 1 ? 'the file goes' : `the ${filesWord(n)} go`} back to how ${n === 1 ? 'it was' : 'they were'} in the last commit. This can't be undone.`;

/** The window's words when opened from the pin's note, with nothing to move (`n` edited files, the folder on `branch`). */
function viewWords(n, branch) {
  const stays = branch ? `stays on ${branch}` : 'stays where it is';
  return {
    title: `${n ? 'Uncommitted changes' : 'Untracked files'} in your project folder${branch ? ` on ${branch}` : ''}`,
    intro: n
      ? `${n === 1 ? 'This file was' : `These ${n} files were`} edited since the last commit. Pick a file to see its diff.`
      : 'No tracked file has changes. Only untracked files are here.',
    keep: 'Commit them on a new branch',
    keepHint: `Commits the changes on a new branch (named like saved/2026-12-13) and puts the files back as they are in the last commit; the folder ${stays}. Untracked files are left alone either way.`,
    discard: 'Discard changes…',
    confirm: discardConfirm(n),
    confirmButton: 'Discard for good',
    cancel: 'Close',
    discarding: 'Discarding…',
  };
}

/** The words for the new files git doesn't track, listed under the edited ones in the window opened from the pin's note. */
export const untrackedWords = (n) =>
  `${n === 1 ? '1 untracked file' : `${n} untracked files`} (left as ${n === 1 ? 'it is' : 'they are'})`;

/** The toast after a move that kept the edits on the new branch `saved`. */
export const keptWords = (saved) => (saved ? `Your uncommitted changes were committed on the new branch ${saved}.` : '');

/** The toast after keeping (on the new branch `saved`) or throwing away the edits from the window opened on the pin's note. */
export const resolvedWords = (saved, branch = null) =>
  saved
    ? `${keptWords(saved)} Your project folder is back at the last commit${branch ? ` on ${branch}` : ''}.`
    : `The uncommitted changes in your project folder were discarded.`;
