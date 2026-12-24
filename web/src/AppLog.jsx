import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { logAsText, problemCount, problemIndexes, sourceLabel, stepProblem, whenText } from './appLog.js';

// The app log window (Settings → App → App log): what Branch Space itself printed lately, its messages, warnings and
// errors, also from before the last restart (for example why an update didn't work). Kept on the server in
// ~/.branch-space/logs/app.log (see server/appLog.js). Errors stand out; it opens at the latest problem (when there is
// one) rather than among the routine lines at the bottom, with "Previous problem" and "Next problem" to step through
// them; "Only problems" hides the rest; "Copy" puts it all on the clipboard, to paste into a chat with Claude or an
// issue, and "Report an issue…" opens that window (with the log offered as an attachment there).

/** The window itself; `onClose` goes back to Settings, `onReport` (optional) opens "Report an issue". */
export function AppLogDialog({ onClose, onReport = null }) {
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
  const problemsAt = problemIndexes(shown);
  // The problem picked (its position in `shown`): the latest one when the log opens, then "Previous"/"Next".
  const [at, setAt] = useState(null);
  useEffect(() => {
    setAt(null);
  }, [entries, problemsOnly]);
  // Open at the latest problem when there is one, else at the bottom (the newest lines).
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const target = at ?? problemsAt.at(-1);
    const el = target != null ? list.querySelector(`[data-entry="${target}"]`) : null;
    if (!el) {
      list.scrollTop = list.scrollHeight;
      return;
    }
    list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3;
  }, [entries, problemsOnly, at]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = at ?? problemsAt.at(-1) ?? null;
  const pos = current != null ? problemsAt.indexOf(current) : -1;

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
          {entries && ` ${problems === 0 ? 'No problems so far.' : `${problems} ${problems === 1 ? 'problem' : 'problems'} (in red and amber)${pos >= 0 ? `; showing ${pos === problemsAt.length - 1 ? 'the latest' : `${pos + 1} of ${problemsAt.length}`}` : ''}.`}`}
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
        {problemsAt.length > 0 && (
          <div className="app-log-steps">
            <button onClick={() => setAt(stepProblem(problemsAt, current, -1))} disabled={pos <= 0}
                    title="Go to the problem before this one">‹ Previous problem</button>
            <span className="muted small">Problem {pos + 1} of {problemsAt.length}</span>
            <button onClick={() => setAt(stepProblem(problemsAt, current, 1))} disabled={pos >= problemsAt.length - 1}
                    title="Go to the problem after this one">Next problem ›</button>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="app-log-list" ref={listRef} role="log" aria-label="App log">
          {entries === null && !error && <p className="muted">Loading…</p>}
          {entries && !shown.length && (
            <p className="muted">{problemsOnly ? 'No problems in the log.' : 'Nothing in the log yet.'}</p>
          )}
          {shown.map((e, i) => (
            <div key={i} data-entry={i} className={`app-log-entry ${e.level}${i === current ? ' picked' : ''}`}>
              <span className="app-log-when" title={e.at ?? ''}>{whenText(e.at)}</span>
              <span className="app-log-source">{sourceLabel(e.source)}</span>
              <pre className="app-log-text">{e.text}</pre>
            </div>
          ))}
        </div>
        {file && <p className="muted setting-note">Kept in {file}</p>}
      </div>
      <div className="actions">
        {onReport && <button onClick={onReport} title="Tell the people who make Branch Space about a problem; the app log and version can go with it">Report an issue…</button>}
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  );
}
