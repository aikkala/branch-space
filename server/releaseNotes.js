/**
 * Release notes written while the work is done. Claude ends a commit message with a line such as
 *
 *   Release-note: You can now see how much disk space a project uses, and clean it up.
 *
 * (or `Release-note: none` when the change makes no difference people can see). When Branch Space merges a branch,
 * the notes of the branch's own commits are gathered into the merge commit's message in the same form, so they
 * travel with the history (pushes, other computers), and "Mark as release" reads them back (see releases.js).
 */

export const NOTE_KEY = 'Release-note';

const SEP = '\x1e';
const NOTE_LINE = /^\s*release[- ]?notes?\s*:\s*(.*?)\s*$/i;

/** Whether a note says there is nothing to tell (`none`, `n/a`, `-`). */
export const isNone = (note) => /^(none|n\/a|nothing|-)\.?$/i.test(String(note ?? '').trim());

/**
 * The release notes in one commit message, in the order written ('none' ones included). A note may go on over the
 * next lines when they are indented, as git's trailers allow.
 */
export function notesIn(message) {
  const notes = [];
  let open = false;
  for (const line of String(message ?? '').split('\n')) {
    const m = NOTE_LINE.exec(line);
    if (m) {
      notes.push(m[1]);
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      notes[notes.length - 1] = `${notes[notes.length - 1]} ${line.trim()}`.trim();
    } else {
      open = false;
    }
  }
  return notes.filter((n) => n !== '');
}

const sameNote = (n) => n.trim().replace(/[.\s]+$/, '').replace(/\s+/g, ' ').toLowerCase();

/**
 * The notes of several commit messages taken together: { notes, said }. `notes` are the real ones, each once (in
 * the order given); `said` is whether any message had a note at all, so a set where every note was 'none'
 * (`said` but no `notes`) can be told apart from one where nobody wrote any.
 */
export function gatherNotes(messages) {
  const notes = [];
  const seen = new Set();
  let said = false;
  for (const message of messages) {
    for (const note of notesIn(message)) {
      said = true;
      if (isNone(note)) continue;
      const key = sameNote(note);
      if (seen.has(key)) continue;
      seen.add(key);
      notes.push(note);
    }
  }
  return { notes, said };
}

/**
 * The release-note lines to keep in a merge commit's message for gathered notes: one line per note, a single
 * `Release-note: none` when every commit said none, and nothing when no commit had a note.
 */
export function noteLines({ notes, said }) {
  if (notes.length) return notes.map((n) => `${NOTE_KEY}: ${n}`);
  return said ? [`${NOTE_KEY}: none`] : [];
}

/** `message` (a merge's first line, perhaps with more under it) with the note lines added under its first line. */
export function withNotes(message, gathered) {
  const lines = noteLines(gathered);
  if (!lines.length) return message;
  const [subject, ...rest] = String(message).split('\n');
  const body = rest.join('\n').replace(/^\n+/, '');
  return [subject, '', ...lines, ...(body ? ['', body] : [])].join('\n');
}

/**
 * The notes of the commits in `to` that `from` doesn't have yet (a branch's own work, against where it goes),
 * oldest first. `to` may also be a list (the other parents of a merge). Resolves to { notes, said }.
 */
export async function notesBetween(repo, from, to) {
  const tips = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!tips.length) return { notes: [], said: false };
  const not = from ? [`^${from}`] : [];
  const { code, stdout } = await repo.run(['log', '--reverse', '--no-color', `--format=%B${SEP}`, ...not, ...tips, '--'], { allowFail: true });
  if (code !== 0) return { notes: [], said: false };
  return gatherNotes(stdout.split(SEP));
}
