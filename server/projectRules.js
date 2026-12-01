// What Claude is told when the project's own CLAUDE.md and Branch Space's instructions might disagree.
// CLAUDE.md keeps loading as before; these lines only say which one wins on what.

/** For build jobs: the project's file rules the code, Branch Space rules branches and the like. */
export const PROJECT_FILE_RULES = [
  "- The project's own CLAUDE.md files are required for anything about the code: style, conventions, where things live,",
  '  and the checks and tests to run before you finish. Actually run the checks it lists.',
  '- For branches, commits, merging, pushing, pull requests and where to work, these instructions win: Branch Space',
  "  manages those itself. If CLAUDE.md asks for something Branch Space handles differently, do it Branch Space's way",
  '  and mention the difference briefly in your final summary.',
];

/** For the chat prompts: the same split, in one sentence. */
export const PROJECT_FILE_CHAT_RULE =
  "Follow the project's own CLAUDE.md for anything about the code (style, conventions, where things live), but for " +
  'branches, commits, merging, pushing, pull requests and where to work, Branch Space handles those itself and ' +
  'its way wins: if CLAUDE.md asks for something different there, say so briefly instead of following it.';
