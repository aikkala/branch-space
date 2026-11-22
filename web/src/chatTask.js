// Turning part of a chat with Claude into a task for the task list (plain JS so the tests can load it).

/** The message of the person's that Claude's reply at `index` answers. */
export function questionFor(messages, index) {
  for (let i = index - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i];
  return null;
}

/** What the task asks Claude to do: Claude's reply at `index` and the question it answered. */
export function chatTaskPrompt(messages, index) {
  const reply = messages[index];
  const question = questionFor(messages, index);
  return [
    'Build what we discussed below.',
    '',
    question ? `I asked:\n${question.text}\n` : '',
    `You suggested:\n${reply.text}`,
  ].filter((x) => x !== '').join('\n');
}

/** A short title for the task: the question asked, else the start of Claude's reply. */
export function chatTaskTitle(messages, index) {
  const firstLine = (text) =>
    String(text ?? '')
      .split('\n')
      .map((l) => l.replace(/^#{1,6}\s+/, '').replace(/\*\*|`/g, '').trim())
      .find(Boolean);
  const line = firstLine(questionFor(messages, index)?.text) ?? firstLine(messages[index]?.text) ?? 'Idea from the chat';
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}
