// The branch picture's first-time hint ("Click a commit dot or a branch…") is for people who haven't used the picture
// yet. One flag for the whole app (not per project), kept in this browser.
const KEY = 'branch-space:picture-hint-done';

/** Whether this person has used the picture (or hidden the hint) already. */
export function pictureHintDone(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers that the hint is not needed any more. */
export function markPictureHintDone(storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, '1');
  } catch {
    /* private mode etc.: only this page */
  }
}
