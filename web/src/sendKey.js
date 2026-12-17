// Which key sends a message the person is typing to Claude, the same in every box where one is typed (the chat, the
// answer to Claude's question, "Report an issue", a change to files Claude made, a task): Shift+Enter sends, so Enter
// (also on a phone's keyboard) starts a new line. Ctrl+Enter (Cmd+Enter on a Mac) sends too, as in many other apps.
// Keys pressed while an input method is still composing text never send. The hint saying so is SendKeyHint.jsx.
export function isSendKey(e) {
  return e.key === 'Enter' && (!!e.shiftKey || !!e.ctrlKey || !!e.metaKey) && !e.nativeEvent?.isComposing;
}

/** Whether a key press only starts a new line (plain Enter): the hint under the box then stands out, in case the person meant to send. */
export function isNewLineKey(e) {
  return e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent?.isComposing;
}
