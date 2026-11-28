// The chat's list of conversations to go back to, and what a task Claude added from the chat can still do.
// Pure, so the tests can check it.

/**
 * The conversations the chat's "Earlier chats" list offers, newest first:
 * - `open`: other branches' conversations that are still going (picking one switches the chat to that branch);
 * - `closed`: conversations ended with "New chat" (picking one brings it back). `gone` marks those whose branch
 *   has since been removed, which can't be continued.
 * `chats` is the server's conversations by branch, `archive` its list of closed ones.
 */
export function chatHistory({ chats = {}, archive = [], branches = [], current = null } = {}) {
  const names = new Set(branches.map((b) => b.name));
  const lastAt = (c) => c.messages.at(-1)?.at ?? 0;
  const open = Object.values(chats ?? {})
    .filter((c) => c?.messages?.length && c.branch !== current && names.has(c.branch))
    .sort((a, b) => lastAt(b) - lastAt(a))
    .map((c) => {
      const first = c.messages.find((m) => m.role === 'user') ?? c.messages[0];
      return {
        branch: c.branch,
        at: lastAt(c),
        preview: String(first?.text ?? ''),
        count: c.messages.filter((m) => m.role !== 'task' && m.role !== 'issue' && m.role !== 'project-issue').length,
        replying: c.status === 'thinking',
      };
    });
  const closed = (archive ?? []).map((c) => ({ ...c, gone: !names.has(c.branch) }));
  return { open, closed };
}

// How long a chat about another branch goes unused before the "Earlier chats" list offers to close it.
export const OLD_CHAT_MS = 24 * 60 * 60 * 1000;

/**
 * The chats about other branches (`open` from chatHistory) that "Close N chats older than a day" closes: last used
 * more than a day ago, Claude isn't replying in them, and their branch's work isn't waiting on a question Claude
 * asked (`jobs` by branch). The server checks the same before closing them.
 */
export function oldChats(open = [], { jobs = {}, now = Date.now() } = {}) {
  return open.filter((c) => !c.replying && c.at < now - OLD_CHAT_MS && jobs?.[c.branch]?.status !== 'question');
}

/** The heading over a task Claude added from the chat: which project's task list it went on. */
export function chatTaskLabel(message) {
  const name = message?.project?.name;
  return name ? `Added to ${name}'s task list` : 'Added to the task list';
}

/**
 * What the chat says under a task Claude put on the task list, from where that task is now. `canStart`: it is
 * still waiting, so it can be started straight away; `branch`: the branch Claude is building it on, once started.
 */
export function chatTaskState(taskId, tasks = []) {
  const task = taskId ? tasks.find((t) => t.id === taskId) : null;
  if (!task) return { canStart: false, note: taskId ? 'No longer on the task list.' : null, branch: null };
  const branch = task.branch ?? null;
  switch (task.status) {
    case 'waiting':
      return { canStart: true, note: null, branch: null };
    case 'building':
      return { canStart: false, note: 'Claude is working on this task.', branch };
    case 'question':
      return { canStart: false, note: 'Claude has a question about this task.', branch };
    case 'done':
      return { canStart: false, note: 'Claude has finished this task.', branch };
    case 'failed':
      return { canStart: false, note: "This task didn't finish. See the task list to try again.", branch };
    case 'skipped':
      return { canStart: false, note: 'Claude skipped this task. See the task list for why.', branch };
    default:
      return { canStart: false, note: null, branch };
  }
}

/** "5 min ago", "yesterday", "3 Nov": when a conversation was last used, in a few words. */
export function whenAgo(at, now = Date.now()) {
  if (!at) return '';
  const min = Math.round((now - at) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * Whether message `i` starts a stretch of the chat held while Claude was still working on the branch (a separate
 * Claude answered then), so the chat marks it there once rather than on every message.
 */
export function duringBuildStart(messages = [], i) {
  const m = messages[i];
  if (!m?.duringBuild || (m.role !== 'user' && m.role !== 'claude')) return false;
  for (let j = i - 1; j >= 0; j--) {
    const before = messages[j];
    if (before.role === 'user' || before.role === 'claude') return !before.duringBuild;
  }
  return true;
}
