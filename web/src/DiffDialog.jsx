import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';

/**
 * A window showing the changes to one file of a code map, or only those to one class or function in it (lines
 * taken out in red, lines put in in green). Opens on top of the code map; Escape or clicking outside closes only
 * this window.
 *
 * `target`: { from, to, path, oldPath, status, symbol: { qualified, kind, label } | null }.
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
    const q = new URLSearchParams({ from: target.from, to: target.to, path: target.path });
    if (target.oldPath) q.set('oldPath', target.oldPath);
    if (symbol) {
      q.set('symbol', symbol.qualified);
      q.set('kind', symbol.kind);
    }
    api(`/api/diff?${q}`)
      .then((d) => !stale && setData(d))
      .catch((err) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [target, symbol]);

  // Escape closes this window only, not the review or code map window under it.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const focusNotFound = symbol && data?.symbol && !data.symbol.found;
  const close = (e) => {
    e.stopPropagation();
    onClose();
  };

  return createPortal(
    <div className="backdrop diff-backdrop" onClick={close}>
      <div className="modal diff-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Changes in ${target.path}`}>
        <button className="close" onClick={close} aria-label="Close" title="Close">×</button>
        <h2>
          {target.symbol && !wholeFile ? <>Changes to <code>{target.symbol.label}</code></> : 'Changes'}
        </h2>
        <p className="muted small diff-meta">
          in <code>{target.path}</code>
          {target.oldPath && <> (moved from <code>{target.oldPath}</code>)</>}
          {' · '}
          <span className="diff-key del">taken out</span> <span className="diff-key add">put in</span>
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
          {!data && !error && <p className="activity"><span className="spinner" />Getting the changes…</p>}
          {error && <p className="error small">{error}</p>}
          {focusNotFound && (
            <p className="muted small">Couldn't find exactly where {target.symbol.label} is, so these are all the changes in the file.</p>
          )}
          {data?.binary && <p className="muted">This isn't a text file, so its changes can't be shown.</p>}
          {data && !data.binary && data.hunks.length === 0 && (
            <p className="muted">{target.status === 'renamed' ? 'The file was only moved; its contents are the same.' : 'No changes to show.'}</p>
          )}
          {data && data.hunks.length > 0 && <Hunks hunks={data.hunks} focused={!!symbol && data.symbol?.found} />}
          {data?.truncated && <p className="muted small">The changes are long; only the first part is shown.</p>}
        </div>
      </div>
    </div>,
    document.body,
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
