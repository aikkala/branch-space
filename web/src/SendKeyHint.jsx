import { isSendKey } from './sendKey.js';

/**
 * The keys of a box where a message to Claude is typed (see sendKey.js): `useSendKeys(onSend)` gives the box's
 * `onKeyDown`: Shift+Enter, or Ctrl/Cmd+Enter, calls `onSend(e)`; plain Enter is left alone (a new line).
 */
export function useSendKeys(onSend) {
  const onKeyDown = (e) => {
    if (isSendKey(e)) {
      e.preventDefault();
      onSend(e);
    }
  };
  return { onKeyDown };
}

/**
 * The small, quiet hint by a box where a message to Claude is typed: "⇧Enter sends · Enter newline", with the keys drawn
 * as flat keys; the full explanation is its tooltip. `does`: what Shift+Enter does there ("sends", "adds it"). Meant to
 * sit inline in the row of the box's buttons. Hidden on touch screens without a keyboard, where the button sends.
 */
export function SendKeyHint({ does = 'sends', className = '' }) {
  return (
    <span className={`send-key-hint${className ? ` ${className}` : ''}`}
          title="Shift+Enter (or Ctrl+Enter) sends. Plain Enter starts a new line, so you can write several lines first.">
      <kbd>⇧Enter</kbd> {does} · <kbd>Enter</kbd> newline
    </span>
  );
}
