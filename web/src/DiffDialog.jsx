import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

/**
 * A window showing the changes to one file, or only those to one class or function in it (lines taken out in red,
 * lines put in in green), from the review view. Opens on top of the review window; Escape or clicking outside
 * closes only this window. For unchanged code (`unchanged`, e.g. code that may be affected) it shows the code itself.
 *
 * Also opened from the "unsaved changes" window (UnsavedChanges.jsx), with `folder` set: then commit `from` is compared
 * with the file as it is in the project's own folder now (its edits nobody has committed yet), and there is no `to`.
 *
 * `target`: { from, to, folder, path, oldPath, status, unchanged, symbol: { qualified, kind, label } | null }.
 */
export function DiffDialog({ target, onClose, onComment }) {
  const [wholeFile, setWholeFile] = useState(!target.symbol);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const symbol = wholeFile ? null : target.symbol;

  useEffect(() => {
    let stale = false;
    setData(null);
    setError(null);
    const q = new URLSearchParams(target.folder
      ? { from: target.from, folder: '1', path: target.path }
      : { from: target.from, to: target.to, path: target.path });
    if (target.oldPath) q.set('oldPath', target.oldPath);
    if (symbol) {
      q.set('symbol', symbol.qualified);
      q.set('kind', symbol.kind);
    }
    const url = target.unchanged
      ? `/api/codespace/source?ref=${encodeURIComponent(target.to)}&path=${encodeURIComponent(target.path)}${symbol ? `&symbol=${encodeURIComponent(symbol.qualified)}` : ''}`
      : `/api/diff?${q}`;
    api(url)
      .then((d) => !stale && setData(d))
      .catch((err) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [target, symbol]);

  const focusNotFound = !target.unchanged && symbol && data?.symbol && !data.symbol.found;

  return createPortal(
    // Escape closes this window only, not the review or code map window under it.
    <Modal onCancel={onClose} className="diff-panel" backdropClassName="diff-backdrop" label={`Changes in ${target.path}`} flexBody escapeFirst>
        <h2>
          {target.unchanged
            ? <>The code of <code>{target.symbol && !wholeFile ? target.symbol.label : target.path.slice(target.path.lastIndexOf('/') + 1)}</code></>
            : target.symbol && !wholeFile ? <>Changes to <code>{target.symbol.label}</code></> : 'Changes'}
        </h2>
        <p className="muted small diff-meta">
          in <code>{target.path}</code>
          {target.oldPath && <> (moved from <code>{target.oldPath}</code>)</>}
          {target.folder && <> · since the last saved version</>}
          {' · '}
          {target.unchanged
            ? <span>not changed here</span>
            : <><span className="diff-key del">taken out</span> <span className="diff-key add">put in</span></>}
          {target.symbol && (
            <>
              {' · '}
              <button className="link" onClick={() => setWholeFile((w) => !w)}>
                {wholeFile ? `Only ${target.symbol.label}` : 'Whole file'}
              </button>
            </>
          )}
          {onComment && (
            <>
              {' · '}
              <button className="link" onClick={() => { onComment(target.symbol && !wholeFile ? `\`${target.path}\` › \`${target.symbol.label}\`` : `\`${target.path}\``); onClose(); }}>
                Comment on this
              </button>
            </>
          )}
        </p>
        <div className="diff-scroll">
          {target.unchanged && data && <SourceLines source={data} />}
          {!data && !error && <p className="activity"><span className="spinner" />{target.unchanged ? 'Getting the code…' : 'Getting the changes…'}</p>}
          {error && <p className="error small">{error}</p>}
          {focusNotFound && (
            <p className="muted small">Couldn't find exactly where {target.symbol.label} is, so these are all the changes in the file.</p>
          )}
          {!target.unchanged && data?.binary && <p className="muted">This isn't a text file, so its changes can't be shown.</p>}
          {!target.unchanged && data && !data.binary && data.hunks.length === 0 && (
            <p className="muted">{target.status === 'renamed' ? 'The file was only moved; its contents are the same.' : target.folder ? 'No changes to show: only its permissions or line endings changed, or it was put back meanwhile.' : 'No changes to show.'}</p>
          )}
          {!target.unchanged && data && data.hunks.length > 0 && <Hunks hunks={data.hunks} focused={!!symbol && data.symbol?.found} />}
          {data?.truncated && <p className="muted small">{target.unchanged ? 'The file is long; only the first part is shown.' : 'The changes are long; only the first part is shown.'}</p>}
        </div>
    </Modal>,
    document.body,
  );
}

/** Code as it is, with line numbers (`source` from GET /api/codespace/source). */
function SourceLines({ source }) {
  const lines = String(source.text ?? '').split('\n');
  return (
    <table className="diff-table">
      <tbody>
        {lines.map((l, i) => (
          <tr key={i} className="diff-line same">
            <td className="diff-no">{source.line + i}</td>
            <td className="diff-text">{l}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Hunks({ hunks, focused }) {
  return (
    <table className="diff-table">
      {hunks.map((h, i) => (
        <tbody key={i}>
          <tr className="diff-gap">
            <td colSpan={3}>
              {i > 0 && '⋯ '}
              {h.context ? <>near <code>{h.context}</code></> : `from line ${h.newStart}`}
            </td>
          </tr>
          {h.lines.map((l, j) => (
            <tr key={j} className={`diff-line ${l.t}${focused && !l.inside ? ' outside' : ''}`}>
              <td className="diff-no">{l.old ?? ''}</td>
              <td className="diff-no">{l.new ?? ''}</td>
              <td className="diff-text"><span className="diff-sign">{l.t === 'add' ? '+' : l.t === 'del' ? '−' : ' '}</span>{l.text}</td>
            </tr>
          ))}
        </tbody>
      ))}
    </table>
  );
}
