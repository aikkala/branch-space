// "Talk it over first" in the New task form: the task written so far goes into the chat, unsent, so the person can
// discuss it with Claude before anything is built. Pure, so it can be tested without the page.

/**
 * A short plain note about the part of the code a task was started from in Code Space ("New task here"), such as
 * "This is about Modal in web/src/Dialogs.jsx.", or null when there is none.
 */
export function focusNote(focus) {
  if (!focus) return null;
  const what = String(focus.label ?? focus.name ?? '').trim();
  const path = String(focus.path ?? '').trim();
  if (!what) return path ? `This is about ${path}.` : null;
  if (!path || path === what || focus.kind === 'file') return `This is about ${what}.`;
  return `This is about ${what} in ${path}.`;
}

/** The message drafted in the chat: the note about the part of the code (if any), then the text written so far. */
export function talkItOverText(prompt, focus = null) {
  const text = String(prompt ?? '').trim();
  const note = focusNote(focus);
  if (!note) return text;
  return text ? `${note}\n\n${text}` : note;
}

/**
 * The chat's message box with the draft added: text already typed there is kept, the draft goes after it.
 */
export function addToTyped(typed, draft) {
  const before = String(typed ?? '').replace(/\s+$/, '');
  if (!before.trim()) return draft;
  return `${before}\n\n${draft}`;
}

/**
 * What to do with the branch's chat before the draft goes in: 'new' starts a fresh chat (it already holds an
 * earlier conversation, which is kept under Earlier chats, as the chat's own "New chat" does), 'keep' uses it as it
 * is (nothing said there yet), and 'busy' keeps it too because Claude is still replying there and it can't be closed.
 */
export function chatForDraft(chat) {
  if (!chat?.messages?.length) return 'keep';
  if (chat.status === 'thinking') return 'busy';
  return 'new';
}
