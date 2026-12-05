// Which key sends a message the person is typing: only Shift+Enter sends, so Enter (also on a phone's keyboard)
// starts a new line. Keys pressed while an input method is still composing text never send.
export function isSendKey(e) {
  return e.key === 'Enter' && !!e.shiftKey && !e.nativeEvent?.isComposing;
}
