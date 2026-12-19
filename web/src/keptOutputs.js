import { formatSize } from './attachments.js';

// The branch panel's "Untracked files from Claude's copy" (KeptOutputs.jsx, see server/outputs.js): the words it shows.

/** "3 files, 12 MB" for the untracked files kept from Claude's copy, `outputs` ({ count, bytes }). */
export function keptLine(outputs) {
  if (!outputs?.count) return '';
  return `${outputs.count} ${outputs.count === 1 ? 'file' : 'files'}, ${formatSize(outputs.bytes ?? 0)}`;
}

/** What moving them into the project's folder did ({ moved, left }), in a sentence. */
export function movedLine({ moved = 0, left = [] } = {}) {
  const parts = [];
  if (moved) parts.push(`Moved ${moved} ${moved === 1 ? 'file' : 'files'} into the project's folder.`);
  if (left.length) {
    parts.push(`${left.length} ${left.length === 1 ? 'file stays' : 'files stay'} here, because the project's folder has ${left.length === 1 ? 'a file' : 'files'} with the same name already.`);
  }
  return parts.join(' ') || 'Nothing was moved.';
}
