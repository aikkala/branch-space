import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { logAsText, problemCount, sourceLabel, whenText } from './appLog.js';

// The app log window (Settings → App → App log): what Branch Space itself printed lately, its messages, warnings and
// errors, also from before the last restart (for example why an update didn't work). Kept on the server in
// ~/.branch-space/logs/app.log (see server/appLog.js). Errors stand out; "Only problems" hides the rest; "Copy" puts
// it all on the clipboard, to paste into a chat with Claude or an issue.

/** The window itself; `onClose` goes back to Settings. */
export function AppLogDialog({ onClose }) {
  const [entries, setEntries] = useState(null);
  const [file, setFile] = useState(null);
  const [error, setError] = useState(null);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [copied, setCopied] = useState(false);
  const listRef = useRef(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api('/api/log?limit=1000');
      setEntries(res.entries ?? []);
      setFile(res.file ?? null);
    } catch (e) {
      setError(e.message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const shown = (entries ?? []).filter((e) => !problemsOnly || e.level !== 'info');
  // The newest entries are at the bottom: start there.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries, problemsOnly]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(logAsText(shown));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy to the clipboard here: select the text and copy it instead.");
    }
  };

  const problems = entries ? problemCount(entries) : 0;
  return (
    <Modal onCancel={onClose} name="settings" label="App log">
      <div className="app-log">
        <h2>App log</h2>
        <p className="muted">
          What Branch Space itself did lately, newest at the bottom, also from before it last restarted: starting,
          updating, and anything that went wrong.
          {entries && ` ${problems === 0 ? 'No problems so far.' : `${problems} ${problems === 1 ? 'problem' : 'problems'} (in red and amber).`}`}
        </p>
        <div className="app-log-tools">
          <label className="app-log-filter">
            <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} />
            Only problems
          </label>
          <span className="app-log-buttons">
            <button onClick={load}>Refresh</button>
            <button onClick={copy} disabled={!shown.length}>{copied ? 'Copied' : 'Copy'}</button>
          </span>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="app-log-list" ref={listRef} role="log" aria-label="App log">
          {entries === null && !error && <p className="muted">Loading…</p>}
          {entries && !shown.length && (
            <p className="muted">{problemsOnly ? 'No problems in the log.' : 'Nothing in the log yet.'}</p>
          )}
          {shown.map((e, i) => (
            <div key={i} className={`app-log-entry ${e.level}`}>
              <span className="app-log-when" title={e.at ?? ''}>{whenText(e.at)}</span>
              <span className="app-log-source">{sourceLabel(e.source)}</span>
              <pre className="app-log-text">{e.text}</pre>
            </div>
          ))}
        </div>
        {file && <p className="muted setting-note">Kept in {file}</p>}
      </div>
      <div className="actions">
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
