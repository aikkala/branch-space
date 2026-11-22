import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { codeMapLayout } from './codemapLayout.js';
import { DiffDialog } from './DiffDialog.jsx';

/**
 * The code map of a change: a diagram of the changed files (arrows show which file uses which), and under it each
 * file with the classes, functions and methods the change adds, changes or removes.
 */

export const STATUS_TEXT = { added: 'New', changed: 'Changed', removed: 'Removed', renamed: 'Moved' };
const KIND_ICON = { class: '◆', function: 'ƒ', method: '·' };
const KIND_TEXT = { class: 'class (a group of related code)', function: 'function', method: 'method (a function inside a class)' };
const ROLE_TEXT = { test: 'tests', docs: 'text / docs', style: 'looks (styles)', settings: 'settings', asset: 'picture or file', script: 'script', page: 'web page', other: '' };

const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
const symbolLabel = (s) => (s.kind === 'class' ? s.qualified : `${s.qualified}()`);

/** Load a code map from `url` (null: don't load). Returns { map, error, loading, reload }. */
export function useCodeMap(url) {
  const [map, setMap] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return undefined;
    let stale = false;
    setLoading(true);
    setError(null);
    api(url)
      .then((m) => !stale && setMap(m))
      .catch((err) => !stale && setError(err.message))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [url, tick]);
  return { map, error, loading, reload: () => setTick((t) => t + 1) };
}

function Diagram({ files, selected, onSelect }) {
  const g = useMemo(() => codeMapLayout(files), [files]);
  if (!g.nodes.length) return null;
  const linked = selected
    ? new Set(g.edges.filter((e) => e.from === selected || e.to === selected).flatMap((e) => [e.from, e.to]))
    : null;
  return (
    <div className="cm-diagram">
      <svg width={g.width} height={g.height} role="img" aria-label="Changed files and which ones use each other">
        <defs>
          <marker id="cm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="cm-arrowhead" />
          </marker>
        </defs>
        {g.looseTop != null && (
          <text x={12} y={g.looseTop - 10} className="cm-section-label">Changed files that don't use each other</text>
        )}
        {g.edges.map((e) => (
          <path key={`${e.from}>${e.to}`} d={e.d} markerEnd="url(#cm-arrow)"
                className={`cm-edge${selected && (e.from === selected || e.to === selected) ? ' on' : ''}${selected && !(e.from === selected || e.to === selected) ? ' dim' : ''}`} />
        ))}
        {g.nodes.map((n) => {
          const f = n.file;
          const dim = linked && f.path !== selected && !linked.has(f.path);
          const total = f.added + f.removed;
          const addShare = total ? f.added / total : 0;
          return (
            <g key={f.path} transform={`translate(${n.x},${n.y})`} className={`cm-node status-${f.status}${f.path === selected ? ' on' : ''}${dim ? ' dim' : ''}`}
               onClick={() => onSelect(f.path === selected ? null : f.path)} role="button" tabIndex={0}
               onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && onSelect(f.path === selected ? null : f.path)}>
              <title>{`${f.path}\n${STATUS_TEXT[f.status]} · +${f.added} −${f.removed}${f.symbols.length ? `\n${f.symbols.map(symbolLabel).join(', ')}` : ''}`}</title>
              <rect width={n.w} height={n.h} rx={9} className="cm-box" />
              <rect width={5} height={n.h} rx={2} className="cm-stripe" />
              <text x={14} y={19} className="cm-name">{clipText(basename(f.path), 24)}</text>
              <text x={14} y={35} className="cm-folder">{clipText(f.folder || '(top folder)', 20)}{f.symbols.length ? ` · ${f.symbols.length + f.moreSymbols} part${f.symbols.length + f.moreSymbols === 1 ? '' : 's'}` : ''}</text>
              <rect x={n.w - 46} y={30} width={36} height={4} rx={2} className="cm-bar-removed" />
              <rect x={n.w - 46} y={30} width={36 * addShare} height={4} rx={2} className="cm-bar-added" />
              {f.usedByOthers > 0 && (
                <g transform={`translate(${n.w - 30},6)`}>
                  <rect width={24} height={16} rx={8} className="cm-users" />
                  <text x={12} y={12} className="cm-users-text">{f.usedByOthers > 99 ? '99+' : f.usedByOthers}</text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      {g.hidden > 0 && <p className="muted small">Only the {g.nodes.length} files with the biggest changes are drawn; all are listed below.</p>}
    </div>
  );
}

const clipText = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function FileCard({ file, selected, onSelect, onComment, onDiff }) {
  const label = ROLE_TEXT[file.role];
  return (
    <li className={`cm-file status-${file.status}${selected ? ' on' : ''}`} id={`cm-${file.path}`}>
      <div className="cm-file-top" onClick={() => onSelect(selected ? null : file.path)}>
        <span className={`cm-status status-${file.status}`}>{STATUS_TEXT[file.status]}</span>
        <code className="cm-path" title={file.path}>{basename(file.path)}</code>
        {label && <span className="muted small">{label}</span>}
        <span className="cm-counts"><span className="plus">+{file.added}</span> <span className="minus">−{file.removed}</span></span>
        {onDiff && (
          <button className="link cm-see" onClick={(ev) => { ev.stopPropagation(); onDiff(file, null); }}
                  title="See the lines this change takes out and puts in">See changes</button>
        )}
        {onComment && (
          <button className="link cm-comment" onClick={(ev) => { ev.stopPropagation(); onComment(`\`${file.path}\``); }}
                  title="Start a comment about this file">Comment</button>
        )}
      </div>
      {file.oldPath && <p className="muted small cm-moved">moved from <code>{file.oldPath}</code></p>}
      {file.symbols.length > 0 && (
        <ul className="cm-symbols">
          {file.symbols.map((s) => (
            <li key={`${s.kind}:${s.qualified}`} className={`cm-symbol status-${s.status}`} title={`${KIND_TEXT[s.kind]} · ${STATUS_TEXT[s.status].toLowerCase()} · +${s.added} −${s.removed}`}>
              <i>{KIND_ICON[s.kind]}</i>
              {onDiff ? (
                <button className="cm-symbol-name" onClick={() => onDiff(file, s)} title={`See the changes to ${symbolLabel(s)}`}>{symbolLabel(s)}</button>
              ) : (
                <span>{symbolLabel(s)}</span>
              )}
              {onComment && (
                <button className="link cm-comment" onClick={() => onComment(`\`${file.path}\` › \`${symbolLabel(s)}\``)} title="Start a comment about this">
                  ✎
                </button>
              )}
            </li>
          ))}
          {file.moreSymbols > 0 && <li className="muted small">and {file.moreSymbols} more</li>}
        </ul>
      )}
      {file.other && file.language && (
        <p className="muted small cm-other">{file.symbols.length ? 'Also changes' : 'Changes'} lines outside any function (for example what the file brings in from other files).</p>
      )}
      {!file.language && !file.binary && file.role === 'code' && <p className="muted small cm-other">Can't list the parts of this kind of file.</p>}
      {(file.imports.length > 0 || file.usedBy.length > 0 || file.usedByOthers > 0) && (
        <p className="cm-deps small">
          {file.imports.length > 0 && <span>Uses {file.imports.map((p) => <code key={p}>{basename(p)}</code>)}</span>}
          {file.usedBy.length > 0 && <span>Used by {file.usedBy.map((p) => <code key={p}>{basename(p)}</code>)}</span>}
          {file.usedByOthers > 0 && (
            <span title={file.usedByOtherFiles.join('\n')}>
              Used by {file.usedByOthers} unchanged file{file.usedByOthers === 1 ? '' : 's'}
              {' '}<span className="muted">({file.usedByOtherFiles.slice(0, 3).map(basename).join(', ')}{file.usedByOthers > 3 ? ', …' : ''})</span>
            </span>
          )}
        </p>
      )}
    </li>
  );
}

/**
 * The code map itself. `map` from the server's codeMap(); `onComment(reference)` (optional) starts a comment about
 * a file or a function (shown as a "Comment" link).
 */
export function CodeMap({ map, onComment }) {
  const [selected, setSelected] = useState(null);
  const [diff, setDiff] = useState(null); // what the diff window shows
  const closeDiff = useCallback(() => setDiff(null), []);
  // The map says which two versions it compares; without them (an older server) there is no diff window.
  const onDiff = map.mergeBase && map.headSha
    ? (file, s) => setDiff({
      from: map.mergeBase, to: map.headSha, path: file.path, oldPath: file.oldPath, status: file.status,
      symbol: s ? { qualified: s.qualified, kind: s.kind, label: symbolLabel(s) } : null,
    })
    : null;
  const select = (p) => {
    setSelected(p);
    if (p) document.getElementById(`cm-${p}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const folders = useMemo(() => {
    const groups = new Map();
    for (const f of map.files) {
      if (!groups.has(f.folder)) groups.set(f.folder, []);
      groups.get(f.folder).push(f);
    }
    return [...groups];
  }, [map]);
  if (!map.files.length) return <p className="muted">Nothing is changed.</p>;
  const counts = map.files.reduce((c, f) => {
    for (const s of f.symbols) c[s.status] = (c[s.status] ?? 0) + 1;
    return c;
  }, {});
  return (
    <div className="codemap">
      <p className="cm-totals">
        <b>{map.totals.files}</b> file{map.totals.files === 1 ? '' : 's'} · <span className="plus">+{map.totals.added}</span>{' '}
        <span className="minus">−{map.totals.removed}</span> lines
        {map.totals.symbols > 0 && (
          <> · {['added', 'changed', 'removed'].filter((k) => counts[k]).map((k) => `${counts[k]} ${STATUS_TEXT[k].toLowerCase()}`).join(', ')} classes and functions</>
        )}
      </p>
      <div className="cm-legend small muted">
        <span><i className="cm-key status-added" />new</span>
        <span><i className="cm-key status-changed" />changed</span>
        <span><i className="cm-key status-removed" />removed</span>
        <span><i className="cm-key status-renamed" />moved</span>
        <span>→ uses</span>
        <span><i className="cm-key-users">3</i> used by unchanged files</span>
        <span>◆ class · ƒ function · · method</span>
      </div>
      <Diagram files={map.files} selected={selected} onSelect={select} />
      <div className="cm-files">
        {folders.map(([folder, files]) => (
          <section key={folder || '.'}>
            <h4>{folder || 'Top folder'}</h4>
            <ul>
              {files.map((f) => <FileCard key={f.path} file={f} selected={f.path === selected} onSelect={select} onComment={onComment} onDiff={onDiff} />)}
            </ul>
          </section>
        ))}
      </div>
      {map.skipped > 0 && <p className="muted small">{map.skipped} more changed file{map.skipped === 1 ? '' : 's'} not shown (only the biggest changes are looked at in detail).</p>}
      {diff && <DiffDialog target={diff} onClose={closeDiff} onComment={onComment} />}
      <p className="muted small">
        Worked out from the changes themselves. Classes and functions are found with simple patterns, so unusual code can
        be missed.
      </p>
    </div>
  );
}

/** The code map of a branch, in its own window (from the side panel). */
export function CodeMapDialog({ branch, onClose, onReview }) {
  const { map, error, loading } = useCodeMap(branch ? `/api/codemap?branch=${encodeURIComponent(branch)}` : null);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="backdrop" onClick={onClose}>
      <div className="modal cm-panel" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Code map of ${branch}`}>
        <button className="close" onClick={onClose} aria-label="Close" title="Close">×</button>
        <h2>Code map · <span className="branch-name">{branch}</span></h2>
        <p className="muted small">
          What this branch's work touches{map?.comparedTo ? <> compared with <b>{map.comparedTo}</b></> : ''}: the files, and inside them
          the classes and functions that are new, changed or removed. Click a file to see what it is connected to, or a
          function (or “See changes”) to see the lines that changed.
          {onReview && <> {' '}<button className="link" onClick={onReview}>Review its PR</button></>}
        </p>
        <div className="cm-scroll">
          {loading && !map && <p className="activity"><span className="spinner" />Looking at the changes…</p>}
          {error && <p className="error small">{error}</p>}
          {map && <CodeMap map={map} />}
        </div>
      </div>
    </div>
  );
}
