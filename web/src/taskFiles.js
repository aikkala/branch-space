/**
 * The files on the chat's card for a task Claude added (`m`: the message, with the chat's `attachments` that went
 * along and `filesOff`, the ones the person unticked), each with its tick: [{ file, on, canChange, title }].
 * `waiting`: the task is still waiting, so the ticks can change; the server may also have found it started or gone
 * (`m.filesLocked`, for a task on another project's list, whose state this page doesn't see).
 */
export function taskFileChips(m, { waiting = false } = {}) {
  const off = new Set(m?.filesOff ?? []);
  const locked = m?.filesLocked || (!waiting ? 'Claude has started on this task (or it is gone), so its files can\'t change any more' : null);
  const where = m?.project ? `${m.project.name}'s copy of this file` : 'This file';
  return (m?.attachments ?? []).map((file) => {
    const on = !off.has(file.id);
    const title = locked
      ? `${file.name}: ${on ? 'goes along with this task' : 'left out of this task'}. ${locked}.`
      : on
        ? `${where} goes along with this task, so the Claude that builds it can see it. Untick to leave it out`
        : `${where} is left out of this task. Tick to send it along again`;
    return { file, on, canChange: !locked, title };
  });
}
