import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { DiffDialog } from './DiffDialog.jsx';
import { Modal } from './Dialogs.jsx';
import { Markdown } from './Markdown.jsx';
import { reviewSteps, CHANGE_WORD, ROLE_WORD, itemLabel, mismatchGroups, totalsText } from './reviewSteps.js';

/**
 * The review view of a branch or PR, read from the top down: (1) what was asked, (2) evidence (later), (3) what
 * changed in the design, (4) where to look closely, (5) the changes line by line. Every file, class and function in
 * it opens its changes (or, for unchanged code that may be affected, its code) in the diff window with one click.
 * The data comes from GET /api/review-view (a branch) or /api/prs/<n>/review-view (see server/reviewView.js).
 */

/** Load the review view from `url` (null: don't load). Returns { view, error, loading, reload }. */
export function useReviewView(url) {
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return undefined;
    let stale = false;
    setLoading(true);
    setError(null);
    api(url)
      .then((v) => !stale && setView(v))
      .catch((err) => !stale && setError(err.message))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [url, tick]);
  return { view, error, loading, reload: () => setTick((t) => t + 1) };
}

const basename = (p) => p.slice(p.lastIndexOf('/') + 1);

/** A file, class or function that opens its changes when clicked. */
function Item({ item, onOpen, showPath = false }) {
  const isFile = item.kind === 'file' || !item.kind;
  return (
    <button className={`rl-item change-${item.change ?? 'none'}${item.affected ? ' affected' : ''}`} onClick={() => onOpen(item)}
            title={`${item.change ? CHANGE_WORD[item.change] : item.affected ? 'May be affected' : 'Unchanged'} · ${item.path}${item.description ? `\n${item.description}` : ''}\nClick to see ${item.change ? 'what changed' : 'its code'}`}>
      {!isFile && <i className={`rl-kind ${item.kind}`}>{item.kind === 'class' ? '◆' : '●'}</i>}
      <span className="rl-name">{isFile ? (showPath ? item.path : basename(item.path)) : itemLabel(item)}</span>
      {!isFile && showPath && <span className="muted small"> {basename(item.path)}</span>}
    </button>
  );
}

function ChangeTag({ change }) {
  return change ? <span className={`rl-tag change-${change}`}>{CHANGE_WORD[change]}</span> : null;
}

function Asked({ asked, kind }) {
  if (!asked) return <p className="muted">Couldn't get the {kind === 'pr' ? "PR's description from GitHub" : 'task'} just now.</p>;
  if (asked.source === 'commits') {
    return (
      <>
        <p className="muted">No task was written down for this branch, so here is what its saved steps say:</p>
        {asked.commits?.length ? <ul className="rl-commits">{asked.commits.map((c, i) => <li key={i}>{c}</li>)}</ul> : <p className="muted small">Nothing saved on it yet.</p>}
      </>
    );
  }
  const o = asked.outcome;
  return (
    <>
      {asked.source === 'pr' && asked.title && <p><b>{asked.title}</b></p>}
      <div className="rl-asked-text">{asked.text ? <Markdown text={asked.text} /> : <p className="muted">No description.</p>}</div>
      <h4>What counts as done</h4>
      {asked.done?.length
        ? <ul className="rl-done">{asked.done.map((d, i) => <li key={i}>{d}</li>)}</ul>
        : <p className="muted small">The {asked.source === 'pr' ? 'description' : 'task'} doesn't spell this out, so judge by the text above.</p>}
      {o?.unfinished && <p className="rl-note warn small">Claude said it isn't finished: {o.unfinished}</p>}
      {o?.question && <p className="rl-note small">Claude stopped to ask a question and is waiting for the answer.</p>}
      {o?.status === 'running' && <p className="rl-note small">Claude is still working on this, so it may change.</p>}
    </>
  );
}

function Design({ design, onOpen }) {
  const t = design.totals;
  const byPart = useMemo(() => {
    const m = new Map();
    for (const f of design.files) {
      if (!m.has(f.subsystem)) m.set(f.subsystem, []);
      m.get(f.subsystem).push(f);
    }
    return m;
  }, [design]);
  if (!design.files.length && !design.others.length) return <p className="muted">Nothing in the code is changed.</p>;
  return (
    <>
      <p className="rl-totals">{totalsText(t)}</p>
      {design.subsystems.length > 0 && (
        <>
          <h4>Parts of the project it touches</h4>
          <ul className="rl-parts">
            {design.subsystems.map((s) => (
              <li key={s.id}>
                <b>{s.name}</b>
                <span className="muted small"> · {[
                  ['new', 'new'], ['changed', 'changed'], ['removed', 'taken out'],
                ].filter(([k]) => s.files[k]).map(([k, w]) => `${s.files[k]} file${s.files[k] === 1 ? '' : 's'} ${w}`).join(', ') || 'changes inside its files'}</span>
                {s.description && <div className="muted small rl-part-desc">{s.description}</div>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h4>Files, classes and functions</h4>
      <div className="rl-files">
        {design.subsystems.map((s) => (byPart.get(s.id) ?? []).length > 0 && (
          <section key={s.id}>
            <h5>{s.name}</h5>
            <ul>
              {byPart.get(s.id).map((f) => (
                <li key={f.id} className={`rl-file change-${f.change ?? 'inside'}`}>
                  <div className="rl-file-top">
                    <ChangeTag change={f.change} />
                    <Item item={{ ...f, kind: 'file' }} onOpen={onOpen} showPath />
                    {(f.added > 0 || f.removed > 0) && <span className="rl-counts"><span className="plus">+{f.added}</span> <span className="minus">−{f.removed}</span></span>}
                  </div>
                  {f.oldPath && <p className="muted small rl-sub">moved from <code>{f.oldPath}</code></p>}
                  {f.description && <p className="muted small rl-sub">{f.description}</p>}
                  {f.symbols.length > 0 && (
                    <div className="rl-symbols">
                      {f.symbols.map((sym) => <Item key={sym.id} item={{ ...sym, oldPath: f.oldPath }} onOpen={onOpen} />)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {design.moreFiles > 0 && <p className="muted small">and {design.moreFiles} more changed code files.</p>}
      {design.others.length > 0 && (
        <>
          <h4>Other files (not code)</h4>
          <div className="rl-symbols">
            {design.others.map((o) => (
              <span key={o.path} className="rl-other">
                <Item item={{ ...o, kind: 'file', change: o.status === 'added' ? 'new' : o.status === 'removed' ? 'removed' : 'changed' }} onOpen={onOpen} showPath />
                {ROLE_WORD[o.role] && <span className="muted small"> {ROLE_WORD[o.role]}</span>}
              </span>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function Closer({ closer, onOpen, byId }) {
  const groups = mismatchGroups(closer.mismatches);
  const a = closer.affectedCount;
  return (
    <>
      <h4>Descriptions that may not match the code</h4>
      {!groups.length && <p className="muted small">Nothing stands out: where the code changed, its description kept up.</p>}
      {groups.map((g) => (
        <div key={g.reason} className="rl-group">
          <p className="small"><b>{g.title}</b> <span className="muted">{g.hint}</span></p>
          <ul className="rl-list">
            {g.items.map((m) => (
              <li key={m.id}>
                <Item item={m} onOpen={onOpen} showPath />
                {m.reason === 'code' && m.size > 0 && <span className="muted small"> {m.size} line{m.size === 1 ? '' : 's'} changed{m.stale ? ", description not checked since" : ''}</span>}
                {m.reason === 'code' && !m.size && m.stale && <span className="muted small"> description not checked since</span>}
                {m.reason === 'description' && m.previousDescription && (
                  <div className="muted small rl-sub">Before: “{m.previousDescription}” · Now: “{m.description}”</div>
                )}
                {m.reason === 'code' && m.description && <div className="muted small rl-sub">Says: “{m.description}”</div>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {closer.moreMismatches > 0 && <p className="muted small">and {closer.moreMismatches} more.</p>}

      <h4>May be affected</h4>
      <p className="muted small">
        Code that wasn't changed but uses something that was, so it may now behave differently. Only what uses the
        changes directly is listed.
      </p>
      {!a.files && !a.symbols && <p className="muted small">Nothing else uses the changed code.</p>}
      {(a.files > 0 || a.symbols > 0) && (
        <p className="small">
          {a.files > 0 && <>{a.files} file{a.files === 1 ? '' : 's'}</>}{a.files > 0 && a.symbols > 0 && ' and '}
          {a.symbols > 0 && <>{a.symbols} class{a.symbols === 1 ? '' : 'es'} or function{a.symbols === 1 ? '' : 's'}</>}
        </p>
      )}
      <ul className="rl-list">
        {closer.affected.map((f) => (
          <li key={f.path}>
            <Item item={{ id: f.path, kind: 'file', path: f.path, change: null, affected: true }} onOpen={onOpen} showPath />
            {f.file && f.because.length > 0 && (
              <span className="muted small"> uses {f.because.slice(0, 4).map((b) => <Because key={b} id={b} byId={byId} onOpen={onOpen} />)}</span>
            )}
            {f.symbols.length > 0 && (
              <div className="rl-symbols">
                {f.symbols.map((s) => (
                  <span key={s.id} className="rl-affected">
                    <Item item={{ ...s, path: f.path, change: null, affected: true }} onOpen={onOpen} />
                    <span className="muted small"> uses {s.because.slice(0, 3).map((b) => <Because key={b} id={b} byId={byId} onOpen={onOpen} />)}</span>
                  </span>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** A changed part named as the reason something may be affected; opens its changes. */
function Because({ id, byId, onOpen }) {
  const item = byId.get(id) ?? (id.includes('#')
    ? { id, kind: 'function', path: id.slice(0, id.indexOf('#')), qualified: id.slice(id.indexOf('#') + 1), change: 'changed' }
    : { id, kind: 'file', path: id, change: 'changed' });
  return <Item item={item} onOpen={onOpen} />;
}

/**
 * The five steps. `view` from useReviewView; `kind` 'pr' or 'branch'; `onComment(reference)` (optional) starts a
 * comment about a file or function from the diff window; `onCodeSpace` (optional) opens the same comparison in
 * Code Space.
 */
export function ReviewLayers({ view, kind = 'branch', onComment, onCodeSpace }) {
  const [diff, setDiff] = useState(null);
  const closeDiff = useCallback(() => setDiff(null), []);
  const byId = useMemo(() => {
    const m = new Map();
    for (const f of view.design.files) {
      m.set(f.id, { ...f, kind: 'file' });
      for (const s of f.symbols) m.set(s.id, { ...s, oldPath: f.oldPath });
    }
    return m;
  }, [view]);
  const open = (item) => {
    const isFile = item.kind === 'file' || !item.kind;
    const known = byId.get(item.id);
    setDiff({
      from: view.compared.from,
      to: view.compared.to,
      path: item.path,
      oldPath: item.oldPath ?? known?.oldPath ?? null,
      status: item.change === 'new' ? 'added' : item.change === 'removed' ? 'removed' : 'changed',
      // Unchanged code (it may be affected): show its code rather than changes.
      unchanged: !item.change && !known?.change,
      symbol: isFile ? null : { qualified: item.qualified ?? item.name, kind: item.kind, label: itemLabel(item) },
    });
  };
  const steps = reviewSteps(view);
  const jump = (id) => document.getElementById(`rl-${id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  return (
    <div className="rl">
      <nav className="rl-steps" aria-label="Steps of the review">
        {steps.map((s, i) => (
          <button key={s.id} className={`rl-step${s.attention ? ' attention' : ''}`} onClick={() => jump(s.id)} title={s.hint}>
            <span className="rl-step-no">{i + 1}</span> {s.title}{s.count != null && <span className="rl-step-count">{s.count}</span>}
          </button>
        ))}
      </nav>
      <p className="muted small">
        Compared with <b>{view.comparedTo ?? view.compared.base}</b>. Read from the top: what was wanted, then the big
        picture, then the details. Click any file, class or function to see what changed in it.
        {onCodeSpace && <> <button className="link" onClick={onCodeSpace}>See it in Code Space</button></>}
      </p>

      <section id="rl-asked" className="rl-section">
        <h3><span className="rl-step-no">1</span> What was asked</h3>
        <Asked asked={view.asked} kind={kind} />
      </section>

      <section id="rl-evidence" className="rl-section">
        <h3><span className="rl-step-no">2</span> Evidence</h3>
        <p className="muted small">
          Coming later: what shows the work does what was asked, such as checks that were run and what they found.
          Nothing is gathered here yet.
        </p>
      </section>

      <section id="rl-design" className="rl-section">
        <h3><span className="rl-step-no">3</span> What changed in the design</h3>
        <Design design={view.design} onOpen={open} />
      </section>

      <section id="rl-closer" className="rl-section">
        <h3><span className="rl-step-no">4</span> Where to look closely</h3>
        <Closer closer={view.closer} onOpen={open} byId={byId} />
      </section>

      <section id="rl-diffs" className="rl-section">
        <h3><span className="rl-step-no">5</span> The changes, line by line</h3>
        {!view.design.files.length && !view.design.others.length && <p className="muted small">No changes to show.</p>}
        <ul className="rl-list rl-diff-list">
          {[...view.design.files.map((f) => ({ ...f, kind: 'file' })), ...view.design.others.map((o) => ({
            ...o, id: o.path, kind: 'file', change: o.status === 'added' ? 'new' : o.status === 'removed' ? 'removed' : 'changed',
          }))].map((f) => (
            <li key={f.id}>
              <ChangeTag change={f.change} />
              <Item item={f} onOpen={open} showPath />
              {(f.added > 0 || f.removed > 0) && <span className="rl-counts"><span className="plus">+{f.added}</span> <span className="minus">−{f.removed}</span></span>}
              <button className="link small" onClick={() => open(f)}>See changes</button>
            </li>
          ))}
        </ul>
        {view.omitted > 0 && <p className="muted small">This project is big, so some classes and functions weren't looked at.</p>}
      </section>

      {diff && <DiffDialog target={diff} onClose={closeDiff} onComment={onComment} />}
    </div>
  );
}

/** The review view of a branch, in its own window (from the side panel or Code Space). */
export function BranchReviewDialog({ branch, onClose, onReviewPr, onCodeSpace }) {
  const { view, error, loading, reload } = useReviewView(branch ? `/api/review-view?branch=${encodeURIComponent(branch)}` : null);
  return (
    <Modal onCancel={onClose} className="rv-panel" label={`Review ${branch}`} flexBody>
      <h2>Review · <span className="branch-name">{branch}</span></h2>
      {onReviewPr && <p className="muted small">This branch has a PR. <button className="link" onClick={onReviewPr}>Review the PR</button> to comment on it or accept it.</p>}
      <div className="rv-scroll">
        {loading && !view && <p className="activity"><span className="spinner" />Looking at the changes…</p>}
        {error && <p className="error small">{error} <button className="link" onClick={reload}>Try again</button></p>}
        {view && <ReviewLayers view={view} kind="branch" onCodeSpace={onCodeSpace} />}
      </div>
    </Modal>
  );
}
