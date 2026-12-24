// How a commit is named in the UI's sentences: always as a commit, with its short hash and message, and saying when
// it is the newest commit on the main line (the move-folder window, the release window).

/**
 * `commit 1a2b3c4 “Make the greeting excited”`, followed by `, the newest commit on main` when `sha` is where the main
 * line (`state.defaultBranch`) is now. `subject` may be missing (only the hash is said then).
 */
export function commitName(sha, subject = null, state = null) {
  const short = String(sha ?? '').slice(0, 7);
  const words = `commit ${short}${subject ? ` “${subject}”` : ''}`;
  const main = state?.defaultBranch;
  const newest = main && sha && state?.branches?.find((b) => b.name === main)?.sha === sha;
  return newest ? `${words}, the newest commit on ${main}` : words;
}
