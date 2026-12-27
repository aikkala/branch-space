// The chat's list of conversations to go back to, and what a task Claude added from the chat can still do.
// Pure, so the tests can check it.

/**
 * The words "Earlier chats" shows for a conversation: the last thing the person or Claude said (it recalls what the
 * talk was about better than how it began), on one line. The server does the same for closed chats (chatPreview).
 */
export function lastSaid(messages = []) {
  const said = messages.findLast((m) => (m.role === 'user' || m.role === 'claude') && String(m.text ?? '').trim()) ?? messages.at(-1);
  return String(said?.text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * The first thing the person asked in a conversation, on one line ('' when they haven't said anything yet): what
 * "Earlier chats" shows until the chat has a topic title. The server does the same for closed chats (firstAsked in
 * server/chatTopic.js).
 */
export function firstAsked(messages = []) {
  return String((messages ?? []).find((m) => m?.role === 'user' && String(m.text ?? '').trim())?.text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * The main line of an entry in "Earlier chats": the chat's short topic title (written by Claude, see nameChat in
 * server/chat.js), else the first thing the person asked, else the last thing said.
 */
export function chatTitle({ topic = null, asked = '', preview = '' } = {}) {
  const line = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  return line(topic) || line(asked) || line(preview);
}

/**
 * The conversations the chat's "Earlier chats" list offers, newest first. Each branch (the main line too) has one
 * current chat; "New chat" sets it aside (the server's `archive`, "closed" in the code, "earlier" or "set aside" on
 * screen) and a set-aside one can be reopened.
 * - `open`: other branches' current conversations (picking one switches the chat to that branch; its × deletes it);
 * - `closed`: the set-aside conversations (picking one brings it back as its branch's chat), by when their last
 *   message was sent. Those about removed branches are deleted by the server (see Chats.dropGone), so they aren't
 *   marked here.
 * The same chats grouped as the list shows them:
 * - `here`: the chat on show (`current`'s), even when it has no messages yet (`empty`), or null without a branch;
 * - `mainLine`: { chat, earlier }: the main line's (`defaultBranch`) current chat when it isn't the one on show, and
 *   its set-aside chats;
 * - `branchGroups`: [{ branch, chat, earlier, at }], one per other branch with a chat: its current chat (null when it
 *   is the one on show or has none) and its set-aside ones, the branch with the newest message first.
 * Each chat has a `title` (see chatTitle), the main line, and a `preview` (the last thing said, where the talk left
 * off), the fainter second line, which is '' when it would only repeat the title.
 * `chats` is the server's conversations by branch, `archive` its list of set-aside ones.
 */
export function chatHistory({ chats = {}, archive = [], branches = [], current = null, defaultBranch = null } = {}) {
  const names = new Set(branches.map((b) => b.name));
  const lastAt = (c) => c.messages?.at(-1)?.at ?? 0;
  const entry = (c) => {
    const messages = c.messages ?? [];
    const title = chatTitle({ topic: c.topic, asked: firstAsked(messages), preview: lastSaid(messages) });
    return {
      id: c.id,
      branch: c.branch,
      at: lastAt(c),
      topic: c.topic || null,
      title,
      preview: secondLine(lastSaid(messages), title),
      count: messages.filter((m) => m.role !== 'task' && m.role !== 'issue' && m.role !== 'project-issue' && m.role !== 'handoff').length,
      replying: c.status === 'thinking',
    };
  };
  const open = Object.values(chats ?? {})
    .filter((c) => c?.messages?.length && c.branch !== current && names.has(c.branch))
    .sort((a, b) => lastAt(b) - lastAt(a))
    .map(entry);
  const closedLast = (c) => c.lastAt ?? c.closedAt ?? 0;
  const closed = [...(archive ?? [])]
    .map((c) => {
      const title = chatTitle(c);
      return { ...c, lastAt: closedLast(c), title, preview: secondLine(c.preview, title) };
    })
    .sort((a, b) => b.lastAt - a.lastAt);

  const shown = current ? chats?.[current] : null;
  const here = current ? { ...entry(shown ?? { branch: current }), branch: current, empty: !shown?.messages?.length } : null;
  const isMain = (branch) => !!defaultBranch && branch === defaultBranch;
  const mainLine = { chat: open.find((c) => isMain(c.branch)) ?? null, earlier: closed.filter((c) => isMain(c.branch)) };
  const groups = new Map();
  const group = (branch) => {
    if (!groups.has(branch)) groups.set(branch, { branch, chat: null, earlier: [], at: 0 });
    return groups.get(branch);
  };
  for (const c of open) if (!isMain(c.branch)) group(c.branch).chat = c;
  for (const c of closed) if (!isMain(c.branch)) group(c.branch).earlier.push(c);
  const branchGroups = [...groups.values()]
    .map((g) => ({ ...g, at: Math.max(g.chat?.at ?? 0, g.earlier[0]?.lastAt ?? 0) }))
    .sort((a, b) => b.at - a.at);
  return { open, closed, here, mainLine, branchGroups };
}

/**
 * The groups "Earlier chats" lists, in the order it shows them: the group of the branch on show first (its set-aside
 * chats, as its current chat is the one on top), then the main line's, then the other branches' (newest first). Each
 * is { branch, isMain, isCurrent, chat, earlier } (`chat`: that branch's chat now, shown when another is on show;
 * `earlier`: its set-aside chats); a group with no chat to list is left out. `history` is chatHistory's answer.
 */
export function historyGroups(history, { current = null, defaultBranch = null } = {}) {
  const groups = [];
  const { mainLine, branchGroups = [] } = history ?? {};
  if (defaultBranch && (mainLine?.chat || mainLine?.earlier?.length)) {
    groups.push({ branch: defaultBranch, isMain: true, chat: mainLine.chat ?? null, earlier: mainLine.earlier ?? [] });
  }
  for (const g of branchGroups) groups.push({ branch: g.branch, isMain: false, chat: g.chat ?? null, earlier: g.earlier ?? [] });
  const withFlag = groups.map((g) => ({ ...g, isCurrent: g.branch === current }));
  return [...withFlag.filter((g) => g.isCurrent), ...withFlag.filter((g) => !g.isCurrent)];
}

/** How a branch is named in "Earlier chats": the main line says so, as its name alone ("main") doesn't. */
export function branchChatName(branch, defaultBranch) {
  return defaultBranch && branch === defaultBranch ? `${branch} (main line)` : branch;
}

/** From how many chats in the list the filter box is offered. */
export const FILTER_FROM = 6;

/**
 * The groups (from historyGroups) with only the chats that match what was typed in the filter box: its words are
 * all looked for, in any order, in a chat's title, last thing said and branch name. A group whose branch name matches
 * keeps all its chats. An empty filter keeps everything.
 */
export function filterGroups(groups = [], query = '') {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return groups;
  const has = (text) => words.every((w) => text.includes(w));
  const kept = [];
  for (const g of groups) {
    const branchText = `${g.branch} ${g.isMain ? 'main line' : ''}`.toLowerCase();
    const matches = (c) => has(`${branchText} ${c.title ?? ''} ${c.preview ?? ''}`.toLowerCase());
    if (has(branchText)) { kept.push(g); continue; }
    const chat = g.chat && matches(g.chat) ? g.chat : null;
    const earlier = g.earlier.filter(matches);
    if (chat || earlier.length) kept.push({ ...g, chat, earlier });
  }
  return kept;
}

/** The titles of some chats for a hover text: “A”, “B”, “C” and 2 more (at most `max` named). */
export function titleList(chats = [], max = 5) {
  const named = chats.slice(0, max).map((c) => `“${c.title || 'Untitled chat'}”`);
  const more = chats.length - named.length;
  return more > 0 ? `${named.join(', ')} and ${more} more` : named.join(', ');
}

// The last thing said, under an entry's title: left out when it says the same.
const secondLine = (preview, title) => {
  const text = String(preview ?? '').replace(/\s+/g, ' ').trim();
  return text === title ? '' : text;
};

export const DAY_MS = 24 * 60 * 60 * 1000;
// How many days unused make a chat old, unless Settings → Chats and Console says otherwise (the server's default too).
export const DEFAULT_OLD_DAYS = 1;

/** How long unused makes a chat old, from Settings → Chats and Console (`settings` as the server sends it, `chatSettings`). */
export function oldChatMs(settings) {
  const days = Number(settings?.oldDays);
  return (Number.isInteger(days) && days >= 1 ? days : DEFAULT_OLD_DAYS) * DAY_MS;
}

/** "a day", "3 days": the age that makes a chat old, as the buttons say it. */
export function olderThanText(settings) {
  const days = oldChatMs(settings) / DAY_MS;
  return days === 1 ? 'a day' : `${days} days`;
}

/**
 * The current chats about other branches (`open` from chatHistory, or the branches' ones in "Earlier chats") that
 * "Close N branch chats older than …" closes: last used
 * longer ago than `olderThan` (Settings → Chats and Console), Claude isn't replying in them, and their branch's work isn't
 * waiting on a question Claude asked (`jobs` by branch). The server checks the same before closing them.
 */
export function oldChats(open = [], { jobs = {}, now = Date.now(), olderThan = DAY_MS } = {}) {
  return open.filter((c) => !c.replying && c.at < now - olderThan && jobs?.[c.branch]?.status !== 'question');
}

/**
 * The set-aside chats (`closed` from chatHistory, or one group's `earlier`) that "Delete N earlier chats older than …"
 * deletes: last message sent longer ago than `olderThan` (Settings → Chats and Console), the time the list shows. The server
 * deletes the same ones (see closedOlderThan in server/chat.js; the page sends their ids so only that group's go).
 */
export function oldClosedChats(closed = [], { now = Date.now(), olderThan = DAY_MS } = {}) {
  return closed.filter((c) => (c.lastAt ?? c.closedAt ?? 0) < now - olderThan);
}

/** The heading over a task Claude added from the chat (which project's task list it went on), or changed there. */
export function chatTaskLabel(message) {
  const name = message?.project?.name;
  if (message?.edited) return 'Changed on the task list';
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

/**
 * The quiet line under a task Claude added in this chat, once the task's branch exists: the chat here can't see that
 * branch's code, but the branch's own chat can, so the line offers to continue there. Returns { branch, lead, link }
 * (lead: "Built on its own branch —", link: "open its chat"), or null when there is nothing to offer (the task wasn't
 * added, went to another project, has no branch yet or its branch is gone, or this chat is already about it).
 */
export function taskChatLink(m, tasks = [], { branches = [], current = null } = {}) {
  if (!m || m.role !== 'task' || m.error || m.project || !m.taskId) return null;
  const task = (tasks ?? []).find((t) => t.id === m.taskId);
  const branch = task?.branch ?? null;
  if (!branch || branch === current || !(branches ?? []).some((b) => b.name === branch)) return null;
  const still = task.status === 'building' || task.status === 'question';
  return { branch, lead: still ? 'Being built on its own branch —' : 'Built on its own branch —', link: 'open its chat' };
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
