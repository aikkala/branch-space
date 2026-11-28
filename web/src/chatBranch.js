// Which branch the chat is about. Pure, so the tests can check it.
//
// The top bar's "Chat with Claude" always starts on the main line; a branch's own "Chat with Claude about this
// work" asks for that branch. Selecting a branch in the picture never changes this.

/**
 * The branch the chat shows: the one asked for, if it still exists, otherwise the main line (for example when the
 * branch the chat was about has since been merged and removed).
 */
export function chatBranchFor(wanted, branches = [], defaultBranch) {
  if (wanted && branches.some((b) => b.name === wanted)) return wanted;
  return defaultBranch ?? null;
}

/**
 * The chat window's title: just "Chat" for the main line, otherwise "Chat about <branch>" so it stays clear which
 * branch the chat is about.
 */
export function chatTitle(branch, defaultBranch) {
  if (!branch || branch === defaultBranch) return 'Chat';
  return `Chat about ${branch}`;
}
