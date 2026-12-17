// The sentence added to a chat's intro line about what Claude can do there (tasks, files, the project's scripts, jobs).
export const TASKS_HINT = ' Ask Claude to add a task and it goes on the task list, to make you a file such as a slide deck or a report, or to run one of the project\'s scripts (it asks you first), now or by itself once some work has finished. For long or heavy runs, Claude can offer to run them as a job in the Console, where you can watch them.';

/**
 * The chat's intro in one short line, opening to the whole of it (on a computer; a phone shows "About this chat"):
 * `building` (Claude still works on the branch), `asking` (Claude stopped to ask something), `built` (the chat goes on
 * from the conversation in which Claude built the branch). Once the person has sent a message (`sent`) it is only
 * "About this chat", so the conversation starts higher up.
 */
export function chatIntroLine({ building = false, asking = false, built = false, sent = false } = {}) {
  if (sent) return 'About this chat';
  if (building) return 'Claude is still working here; asking won’t interrupt it.';
  if (asking) return 'Claude is waiting for your answer to its question.';
  if (built) return 'Claude built this branch and remembers the work.';
  return 'Ask about this branch or share ideas.';
}
