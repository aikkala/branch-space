// What the chat card for a task Claude asked to remove says (server: Chats.taskRemoveMessage, role 'task-remove'),
// in each state: waiting for the person ('asking'), removed ('removed', with Undo while the server still has what it
// needs to put the task back), put back ('restored'), not wanted ('declined') or not possible ('refused': the task has
// been started, is building or finished, or isn't on the list).

/** The task as the card names it: "Task 12: Dark mode". */
export const taskName = (m) => `Task ${m.taskId}: ${m.title}`;

/** The card's label, tone ('' | 'off' | 'failed') and the buttons it shows, for message `m`. */
export function taskRemoveCard(m) {
  const name = `task ${m.taskId}`;
  switch (m.status) {
    case 'removed':
      return { label: `Removed ${name} from the task list`, tone: '', buttons: m.canUndo ? ['undo'] : [] };
    case 'restored':
      return { label: `Put ${name} back on the task list`, tone: '', buttons: [] };
    case 'declined':
      return { label: `You chose not to remove ${name}`, tone: 'off', buttons: [] };
    case 'refused':
      return { label: `Can't remove ${name}`, tone: 'failed', buttons: [] };
    default:
      return { label: `Claude suggests removing ${name} from the task list`, tone: '', buttons: ['remove', 'decline'] };
  }
}
