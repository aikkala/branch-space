import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './Dialogs.jsx';

/**
 * The question behind "Stop autopilot" and "Stop Claude" while autopilot is building (see stopAsk.js for the wording):
 * Cancel sends nothing, the second button stops only what was pressed, the last (primary) stops autopilot too. Short labels keep the three on one row; the explanations are the hover texts.
 * `ask`: what stopAutopilotAsk / stopClaudeAsk returned. `onChoose('both' | 'only')` does the stopping; the dialog
 * stays open and shows the error if it fails. Drawn on the page itself (a portal): the panels it is asked from have a
 * blurred background, which would keep a dialog inside them from covering the page.
 */
export function StopAsk(props) {
  return typeof document === 'undefined' ? <StopAskDialog {...props} /> : createPortal(<StopAskDialog {...props} />, document.body);
}

/** The dialog itself (StopAsk puts it on the page). */
export function StopAskDialog({ ask, onChoose, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const choose = async (choice) => {
    setBusy(true);
    setError(null);
    try {
      await onChoose(choice);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={onCancel} label={ask.title}>
      <h2>{ask.title}</h2>
      <p>{ask.text}</p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button disabled={busy} onClick={onCancel} title="Close this question; nothing is stopped">Cancel</button>
        <button disabled={busy} onClick={() => choose('only')} title={ask.onlyTitle}>{ask.only}</button>
        <button className="primary" disabled={busy} onClick={() => choose('both')} title={ask.bothTitle}>{ask.both}</button>
      </div>
    </Modal>
  );
}
