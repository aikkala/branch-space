import { useState } from 'react';
import { isNewLineKey, isSendKey } from './sendKey.js';

/**
 * The keys of a box where a message to Claude is typed (see sendKey.js): `useSendKeys(onSend)` gives the box's
 * `onKeyDown` (Shift+Enter, or Ctrl/Cmd+Enter, calls `onSend(e)`) and `nudge`, which turns on when plain Enter only
 * started a new line, so the hint stands out until the message is sent (`clear()` turns it off again).
 */
export function useSendKeys(onSend) {
  const [nudge, setNudge] = useState(false);
  const onKeyDown = (e) => {
    if (isSendKey(e)) {
      e.preventDefault();
      setNudge(false);
      onSend(e);
    } else if (isNewLineKey(e)) {
      setNudge(true);
    }
  };
  return { onKeyDown, nudge, clear: () => setNudge(false) };
}

/**
 * The always-visible hint under a box where a message to Claude is typed: "Shift + Enter sends · Enter: new line", with
 * the keys drawn as keys. `does`: what Shift+Enter does there ("sends", "adds it"). `nudge`: plain Enter was just
 * pressed, so it is drawn in the accent colour. Hidden on touch screens without a keyboard, where the button sends.
 */
export function SendKeyHint({ does = 'sends', nudge = false, className = '' }) {
  return (
    <span className={`send-key-hint small${nudge ? ' nudge' : ''}${className ? ` ${className}` : ''}`}
          title="Shift+Enter (or Ctrl+Enter) sends. Plain Enter starts a new line, so you can write several lines first.">
      <kbd>Shift</kbd>+<kbd>Enter</kbd> {does} · <kbd>Enter</kbd> new line
    </span>
  );
}
