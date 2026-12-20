import { useState } from 'react';
import { RepairedNote } from './RepairedNote.jsx';

/**
 * A card for a block Claude wrote (a task, issue, command…) that Branch Space couldn't read, so nothing was done with it.
 * The raw text is shown, with a Copy button, so it can be fixed or sent back to Claude. `m`: { name, raw }.
 */
export function UnreadableBlock({ m }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.raw ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* no clipboard here: the text is shown to select */
    }
  };
  return (
    <div className="msg task failed unreadable-block">
      <span className="msg-run-label">Couldn't read a <code>{m.name}</code> block, so nothing was done with it</span>
      <RepairedNote m={m} />
      <details>
        <summary>Raw text</summary>
        <pre className="unreadable-raw">{m.raw}</pre>
      </details>
      <div className="msg-task-buttons">
        <button onClick={copy} title="Copy the block's raw text">{copied ? 'Copied' : 'Copy'}</button>
      </div>
    </div>
  );
}
