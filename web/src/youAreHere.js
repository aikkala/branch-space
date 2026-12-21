// Words for the "Your project folder" pin: what the project's own folder has open (see Repo.checkout() on the server).

const files = (n) => (n === 1 ? '1 file' : `${n} files`);
const changes = (n) => (n === 1 ? '1 commit' : `${n} commits`);

/**
 * `checkout`: { sha, branch, unsaved, untracked, behind: { count, of, shared } | null, at } from the server (`unsaved`:
 * tracked files with uncommitted edits, the ones that block moving the folder; `untracked`: new files git doesn't track).
 * `sharedLabel`: what to call the shared copy (e.g. 'GitHub'). `folder`: the project folder's path, for the tooltip.
 * Returns { label, notes: [{ text, warn, unsaved, untracked }], title }. `unsaved`: the warning about edited tracked
 * files; `untracked`: the quiet note about new files, shown only when no tracked file is edited. Both open the window.
 */
export function youAreHereText(checkout, { sharedLabel = 'the shared copy', folder } = {}) {
  const { branch, unsaved, untracked, behind, at } = checkout;
  const label = branch ? `Your project folder · ${branch}` : 'Your project folder · a specific save point';
  const notes = [];
  const title = [];
  const where = folder ? `Your project folder (${folder})` : 'Your project folder';

  if (branch) {
    title.push(`${where} is on the branch "${branch}", at this point.`);
  } else {
    title.push(`${where} is looking at this exact save point, not at a branch. New work made there won't belong to any branch until one is started from it.`);
    if (at) notes.push({ text: `same point as ${at}` });
  }

  if (behind?.count > 0) {
    if (behind.shared) {
      notes.push({ text: `${changes(behind.count)} behind ${sharedLabel}`, warn: true });
      title.push(`${sharedLabel} has ${changes(behind.count)} on "${branch}" that this folder doesn't have yet.`);
    } else {
      notes.push({ text: `${changes(behind.count)} behind ${behind.of}`, warn: true });
      title.push(`"${behind.of}" has moved on since: it has ${changes(behind.count)} newer than this point.`);
    }
  }

  if (unsaved > 0) {
    notes.push({ text: `unsaved changes in ${files(unsaved)}`, warn: true, unsaved: true });
    title.push(`${unsaved === 1 ? 'One file has' : `${unsaved} files have`} changes there that haven't been saved yet (not committed). Click the note to see them.`);
  } else if (untracked > 0) {
    // Only new files (output, data…): nothing a move or switch would touch, so no warning.
    notes.push({ text: `${untracked === 1 ? '1 new file' : `${untracked} new files`} never committed`, untracked: true });
    title.push(`${untracked === 1 ? 'One new file' : `${untracked} new files`} there ${untracked === 1 ? 'was' : 'were'} never committed; moving the folder leaves ${untracked === 1 ? 'it' : 'them'} as ${untracked === 1 ? 'it is' : 'they are'}. Click the note to see ${untracked === 1 ? 'it' : 'them'}.`);
  }

  return { label, notes, title: title.join('\n') };
}

/**
 * The commit dot closest to `point` (graph coordinates) within `radius`, for dropping the pin onto; null when none is
 * that close. `nodes`: the layout's Map of sha -> { x, y, commit }.
 */
export function nearestCommit(nodes, point, radius = 22) {
  let best = null;
  let bestD = radius;
  for (const n of nodes.values()) {
    const d = Math.hypot(n.x - point.x, n.y - point.y);
    if (d <= bestD) {
      best = n;
      bestD = d;
    }
  }
  return best;
}
