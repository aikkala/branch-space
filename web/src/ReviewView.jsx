import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, apiUrl } from './api.js';
import { DiffDialog } from './DiffDialog.jsx';
import { Modal } from './Dialogs.jsx';
import { Markdown } from './Markdown.jsx';
import { safeLink } from './markdown.js';
import { reviewSteps, CHANGE_WORD, ROLE_WORD, itemLabel, mismatchGroups, totalsText, TRUST_WORD, TRUST_HINT, VERDICT, evidenceSummary, workflowGroups, stepTarget, designSummary, lookCloselyTop, reviewVerdict } from './reviewSteps.js';
import { WorkflowTour, WORKFLOW_STATUS } from './WorkflowTour.jsx';
import { reviewTourSteps } from './workflowTour.js';

/**
 * The review view of a branch or PR, read from the top down: (1) what was asked, (2) evidence, (3) what
 * changed in the design (a short summary, with Code Space's map doing the rest), (4) where to look closely (the few
 * spots most worth a look, each opening on the map), (5) the changes line by line. Steps 3 and 4 keep their full
 * lists behind a "Show every …" switch. Every file, class and function in the lists opens its changes (or, for unchanged
 * code that may be affected, its code) in the diff window with one click.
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

/**
 * The workflows the change touches (system.yaml's named step-by-step routes), first in the design step: each with
 * what happened to it and its marked steps; clicking one opens its step-by-step view right here, where clicking a
 * step opens its changed lines. Untouched workflows are named briefly at the end.
 */
function Workflows({ workflows, claimsOf, onOpen }) {
  const [openId, setOpenId] = useState(null);
  const touched = workflows.filter((w) => w.status !== 'same');
  const same = workflows.filter((w) => w.status === 'same');
  const shown = openId ? workflows.find((w) => w.id === openId) : null;
  const tourSteps = useMemo(() => (shown ? reviewTourSteps(shown) : []), [shown]);
  if (shown) {
    const openStep = (i) => {
      const target = stepTarget(tourSteps[i]);
      if (target) onOpen(target);
    };
    return (
      <div className="rl-wf-panel">
        <button className="link small" onClick={() => setOpenId(null)}>← All workflows</button>
        <WorkflowTour workflow={shown} steps={tourSteps} current={null} change={shown} inReview
                      onStep={openStep} onClose={() => setOpenId(null)} />
      </div>
    );
  }
  return (
    <>
      {!touched.length && <p className="muted small">This change doesn’t touch any of the project’s workflows.</p>}
      {touched.length > 0 && (
        <ul className="rl-workflows">
          {touched.map((w) => {
            const marked = w.steps.filter((st) => st.code || st.fileChanged || st.list).slice(0, 12);
            const claims = claimsOf.get(w.id) ?? [];
            return (
              <li key={w.id} className={`wf-${w.status}`}>
                <button className="link" onClick={() => setOpenId(w.id)} title="See this workflow step by step, with the changed steps marked">
                  <span aria-hidden="true">⇢</span> <b>{w.name}</b>
                </button>
                {WORKFLOW_STATUS[w.status] && <span className={`cs-tour-chip wf-${w.status}`}>{WORKFLOW_STATUS[w.status]}</span>}
                {w.words.length > 0 && <div className="small">This change {w.words.join('; ')}.</div>}
                {w.status !== 'new' && w.status !== 'removed' && marked.length > 0 && (
                  <div className="rl-wf-steps">
                    {marked.map((st) => {
                      const kind = st.list === 'removed' ? 'removed' : st.list === 'added' ? 'new' : st.code ?? 'changed';
                      const what = st.list === 'removed' ? 'taken out of the workflow' : st.list === 'added' ? 'added' : st.list === 'moved' && !st.code ? 'moved'
                        : st.code ? CHANGE_WORD[st.code].toLowerCase() : 'its file changed';
                      return (
                        <span key={st.key} className={`rl-wf-step ${kind}`}>
                          {st.number ?? `was ${st.oldNumber}`} · {st.name} {what}
                        </span>
                      );
                    })}
                  </div>
                )}
                {claims.length > 0 && <div className="muted small">Evidence: claim{claims.length === 1 ? '' : 's'} {claims.join(', ')}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {same.length > 0 && (
        <p className="muted small rl-wf-untouched">
          Not touched: {same.map((w, i) => (
            <span key={w.id}>{i > 0 && ', '}<button className="link small" onClick={() => setOpenId(w.id)}>{w.name}</button></span>
          ))}
        </p>
      )}
    </>
  );
}

// The one name for opening this comparison in Code Space (the button in step 3 and the link at the top).
const CODE_SPACE_WORDS = 'Show in Code Space';
// Step 4 when no Code Space description lags behind its code.
const NOTHING_STANDS_OUT = 'Nothing stands out: wherever the code changed, its Code Space description was updated along with it.';

/** A "Show …" switch with the full lists it names under it, folded away to begin with. */
function Everything({ label, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rl-everything">
      <button className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {open ? 'Hide the full lists' : label}
      </button>
      {open && <div className="rl-everything-body">{children}</div>}
    </div>
  );
}

/**
 * Step 3: a short summary of what the change touches (its workflows and parts of the app, each opening on the map),
 * the button to see the whole comparison in Code Space, and the full lists behind "Show every changed …".
 */
function Design({ design, onOpen, claimsOf, onMap }) {
  const sum = designSummary(design);
  return (
    <>
      <p className="rl-summary">{sum.text}</p>
      {sum.workflows.length > 0 && (
        <p className="rl-chips">
          <span className="muted small">Workflows:</span>
          {sum.workflows.map((w) => (
            <button key={w.id} className={`rl-chip wf-${w.status}`} disabled={!onMap} onClick={() => onMap?.({ workflow: w.id })}
                    title={onMap ? 'Follow this workflow step by step on the map, with the changed steps marked' : undefined}>
              <span aria-hidden="true">⇢</span> {w.name}
            </button>
          ))}
        </p>
      )}
      {sum.parts.length > 0 && (
        <p className="rl-chips">
          <span className="muted small">Parts of the app:</span>
          {sum.parts.map((pt) => (
            <button key={pt.id} className="rl-chip" disabled={!onMap} onClick={() => onMap?.({ id: pt.id })}
                    title={onMap ? 'Fly to this part on the map' : undefined}>{pt.name}</button>
          ))}
        </p>
      )}
      {onMap && (
        <div className="rl-map-cta">
          <button className="primary" onClick={() => onMap({})}>{CODE_SPACE_WORDS}</button>
          <span className="muted small">
            Opens Code Space comparing this work: new code glows green, changed amber, taken out red, and a dashed ring
            marks unchanged code that may be affected.
          </span>
        </div>
      )}
      <Everything label="Show every changed workflow, part, file, class and function">
        <DesignDetails design={design} onOpen={onOpen} claimsOf={claimsOf} />
      </Everything>
    </>
  );
}

/**
 * Step 4: at most five spots most worth a look, each with one sentence on why; clicking one opens Code Space on it
 * (or, with no Code Space, its changes). The full lists are behind "Show every description …".
 */
function LookClosely({ closer, onOpen, byId, onMap }) {
  const { items, more } = useMemo(() => lookCloselyTop(closer, { byId }), [closer, byId]);
  return (
    <>
      {!items.length && <p className="muted">{NOTHING_STANDS_OUT} No other code uses what changed.</p>}
      {items.length > 0 && (
        <ul className="rl-top">
          {items.map((it) => (
            <li key={it.key} className={it.affected ? 'affected' : `reason-${it.reason}`}>
              <button className="rl-top-go" onClick={() => (onMap ? onMap({ id: it.id }) : onOpen(it))}
                      title={onMap ? 'Show this in Code Space' : 'See its changes'}>
                <span className="rl-top-name">{it.kind && it.kind !== 'file' ? itemLabel(it) : it.path}</span>
                {it.kind && it.kind !== 'file' && <span className="muted small"> in {basename(it.path)}</span>}
                <span className="rl-top-why">{it.why}</span>
              </button>
              <button className="link small" onClick={() => onOpen(it)}>{it.affected ? 'See its code' : 'See the lines'}</button>
            </li>
          ))}
        </ul>
      )}
      {more > 0 && <p className="muted small">{more.toLocaleString()} more in the full lists below.</p>}
      <Everything label="Show every description that may be out of date, and all code that may be affected">
        <Closer closer={closer} onOpen={onOpen} byId={byId} />
      </Everything>
    </>
  );
}

/** Step 3's full lists: the workflows, parts of the project, files, classes and functions, and the other files. */
function DesignDetails({ design, onOpen, claimsOf }) {
  const t = design.totals;
  const byPart = useMemo(() => {
    const m = new Map();
    for (const f of design.files) {
      if (!m.has(f.subsystem)) m.set(f.subsystem, []);
      m.get(f.subsystem).push(f);
    }
    return m;
  }, [design]);
  const workflows = design.workflows ?? [];
  const workflowPart = workflows.length > 0 && (
    <>
      <h4>Workflows it touches</h4>
      <Workflows workflows={workflows} claimsOf={claimsOf} onOpen={onOpen} />
    </>
  );
  if (!design.files.length && !design.others.length) return <><p className="muted">Nothing in the code is changed.</p>{workflowPart}</>;
  return (
    <>
      <p className="rl-totals">{totalsText(t)}</p>
      {workflowPart}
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
      {!groups.length && <p className="muted small">{NOTHING_STANDS_OUT}</p>}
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

function TrustTag({ trust }) {
  return <span className={`ev-trust ${trust}`} title={TRUST_HINT[trust]}>{TRUST_WORD[trust]}</span>;
}

/** One piece of evidence: what it is, the command to rerun it, its picture or table, and what Branch Space saw. */
function EvidenceItem({ e, onOpen }) {
  const [showOutput, setShowOutput] = useState(false);
  const outputs = (e.checked ?? []).filter((r) => r.output || r.test);
  return (
    <li className={`ev-item ${e.trust}`}>
      <div>
        <span className="ev-kind">{e.kind}</span> {e.what && <b>{e.what}</b>} <TrustTag trust={e.trust} />
      </div>
      {e.tests.length > 0 && (
        <div className="small">Test{e.tests.length === 1 ? '' : 's'}: {e.tests.map((t) => <Item key={t} item={{ id: t, kind: 'file', path: t, change: 'changed' }} onOpen={onOpen} showPath />)}</div>
      )}
      {e.command && <div className="small">Can be run again with <code>{e.command}</code>{e.expect && <> (its output should say “{e.expect}”)</>}</div>}
      {e.result && <div className="small muted">Claude saw: {e.result}</div>}
      {/* (Only a web address is a link: a branch's or PR's evidence file is written by Claude or the PR's author.) */}
      {e.url && (safeLink(e.url) ? <div className="small"><a href={e.url} target="_blank" rel="noreferrer">{e.url}</a></div> : <div className="small">{e.url}</div>)}
      {e.stored?.url && e.stored.show === 'picture' && (
        <a href={apiUrl(e.stored.url)} target="_blank" rel="noreferrer"><img className="ev-picture" src={apiUrl(e.stored.url)} alt={e.what ?? e.stored.name} /></a>
      )}
      {e.stored?.url && e.stored.show === 'video' && <video className="ev-picture" src={apiUrl(e.stored.url)} controls loop muted />}
      {e.stored?.url && e.stored.show === 'file' && <div className="small"><a href={apiUrl(e.stored.url)} target="_blank" rel="noreferrer">{e.stored.name}</a></div>}
      {e.file && !e.stored && (e.projectFile
        ? <div className="small">File: <Item item={{ id: e.projectFile, kind: 'file', path: e.projectFile, change: 'changed' }} onOpen={onOpen} showPath /></div>
        : <div className="small muted">File: {e.file} ({e.cleaned ? 'cleaned up to free space' : 'not found here'})</div>)}
      {e.table && <div className="ev-table"><Markdown text={e.table} /></div>}
      {e.text && <div className="ev-text"><Markdown text={e.text} /></div>}
      {outputs.length > 0 && (
        <div className="small">
          <button className="link small" onClick={() => setShowOutput((v) => !v)}>{showOutput ? 'Hide' : 'Show'} what Branch Space saw</button>
          {showOutput && outputs.map((r, i) => <pre key={i} className="ev-output">{r.output ?? r.test?.afterOutput ?? ''}</pre>)}
        </div>
      )}
    </li>
  );
}

/** One of Claude's claims with its evidence. */
function Claim({ c, onOpen }) {
  return (
    <li className={`ev-claim ${c.trust}`}>
      <div className="ev-claim-top">
        <span className="rl-step-no">{c.id}</span> <b>{c.text}</b> <TrustTag trust={c.trust} />
        {c.done.length > 0 && <span className="muted small"> meets {c.done.length === 1 ? 'done-condition' : 'done-conditions'} {c.done.join(', ')}</span>}
      </div>
      {c.files.length > 0 && <div className="muted small">Accounts for: {c.files.map((f) => <code key={f}>{f}</code>).reduce((a, b) => [a, ', ', b])}</div>}
      {c.evidence.length
        ? <ul className="ev-items">{c.evidence.map((e, i) => <EvidenceItem key={i} e={e} onOpen={onOpen} />)}</ul>
        : <p className="rl-note warn small">No evidence given for this claim.</p>}
    </li>
  );
}

/** Whether a check is still going (running, or waiting for another check to finish). */
const checkRunning = (check) => check?.status === 'running' || check?.status === 'waiting';

/** What "Checked by Branch Space" does, in a few words; for PRs, the warning that it runs the PR's commands. */
function checkIntro(kind) {
  const what = 'In fresh copies of the project, Branch Space runs the tests this work added or changed on the old code and the new (failing before and passing now is the strongest proof), and reruns Claude’s commands.';
  return kind === 'pr'
    ? `${what} This runs commands from the PR on this computer, so only do it for work from someone you trust.`
    : `${what} It does this by itself when Claude finishes.`;
}

/** The end of what a failed test or command printed, folded away. */
function RunOutput({ output }) {
  return (
    <details className="small">
      <summary className="muted">What it printed</summary>
      <pre className="ev-output">{output.slice(-1500)}</pre>
    </details>
  );
}

/**
 * Step 2: Claude's claims with their evidence, the done-conditions with none (gaps), the changes no claim accounts
 * for, and Branch Space's own checks (the new tests on the old code and the new; the evidence commands rerun).
 */
function Evidence({ ev, compared, kind, branch, onOpen, onReload, workflows = [] }) {
  const [check, setCheck] = useState(ev?.check ?? null);
  const [byWorkflow, setByWorkflow] = useState(true);
  const groups = useMemo(() => workflowGroups(ev?.claims, workflows), [ev, workflows]);
  const [error, setError] = useState(null);
  const [starting, setStarting] = useState(false);
  useEffect(() => setCheck(ev?.check ?? null), [ev]);
  const running = checkRunning(check);
  useEffect(() => {
    if (!running) return undefined;
    const q = `/api/evidence/check?from=${compared.from}&to=${compared.to}`;
    let misses = 0;
    const timer = setInterval(() => {
      api(q).then((r) => {
        misses = 0;
        if (!r.check) {
          setError('Branch Space lost track of the check. Press “Check again” to start it once more.');
          setCheck(null);
          return;
        }
        setCheck(r.check);
        if (!checkRunning(r.check)) onReload?.();
      }).catch((err) => {
        misses += 1;
        if (misses >= 3) setError(`Branch Space can't say how the check is going just now: ${err.message}`);
      });
    }, 2000);
    return () => clearInterval(timer);
  }, [running, compared.from, compared.to]);
  if (!ev) return <p className="muted small">Evidence couldn’t be read just now.</p>;
  const start = () => {
    setStarting(true);
    setError(null);
    api('/api/evidence/check', { from: compared.from, to: compared.to, ...(kind === 'branch' && branch ? { branch } : {}) })
      .then((r) => {
        if (!r.check) throw new Error('Branch Space didn’t start the check. Try again; if it keeps happening, restart Branch Space.');
        setCheck(r.check);
      })
      .catch((err) => setError(`The check couldn’t start: ${err.message}`))
      .finally(() => setStarting(false));
  };
  const canCheck = ev.hasManifest || ev.testFiles.length > 0;
  const failedCommands = (check?.commands ?? []).filter((c) => !c.passed);
  return (
    <>
      <p className="rl-totals">{evidenceSummary(ev)}</p>
      {!ev.hasManifest && (
        <p className="muted small">
          Claude keeps its evidence in a small file in the branch as it works. This {kind === 'pr' ? 'PR' : 'branch'} has none, maybe because it
          was made before Branch Space asked for it, or by hand.
        </p>
      )}
      {ev.errors.map((e) => <p key={e.path} className="rl-note warn small">{e.error} (<code>{e.path}</code>)</p>)}

      <div className="ev-check">
        <h4>Checked by Branch Space</h4>
        <p className="muted small">{checkIntro(kind)}</p>
        {canCheck && !running && (
          <button onClick={start} disabled={starting}>{starting ? 'Starting…' : check ? 'Check again' : 'Let Branch Space check'}</button>
        )}
        {!canCheck && <p className="muted small">There is nothing to run: no tests were added or changed, and no evidence was written down.</p>}
        {running && <p className="activity small"><span className="spinner" />{check.step ?? 'Checking…'}</p>}
        {error && <p className="error small">{error}</p>}
        {check?.status === 'failed' && check.error && <p className="error small">The check stopped: {check.error}</p>}
        {!running && check?.summary && <p className="small">{check.summary}</p>}
        {check?.note && check.note.split('\n').map((n, i) => <p key={i} className="rl-note warn small">{n}</p>)}
        {check && !running && check.endedAt && (
          <p className="muted small">
            {check.auto ? 'Checked by itself when Claude finished, ' : 'Last checked '}{new Date(check.endedAt).toLocaleString()}
            {check.testCommand?.run && <> · tests run with <code>{check.testCommand.run}</code></>}
            {check.ranWith && <> · {check.ranWith}</>}.
          </p>
        )}
        {!check && canCheck && !running && kind !== 'pr' && <p className="muted small">Not checked yet.</p>}
        {ev.tests?.length > 0 && (
          <ul className="rl-list">
            {ev.tests.map((t) => (
              <li key={t.path} className={`ev-test ${t.verdict}`}>
                <span className={`ev-verdict ${t.verdict}`} title={VERDICT[t.verdict]?.hint}>{VERDICT[t.verdict]?.word ?? t.verdict}</span>{' '}
                <Item item={{ id: t.path, kind: 'file', path: t.path, change: 'changed' }} onOpen={onOpen} showPath />
                {t.timedOut && <span className="muted small"> took too long</span>}
                {t.why && <div className="muted small">Why: <code>{t.why}</code></div>}
                {t.after === 'failed' && t.afterOutput && <RunOutput output={t.afterOutput} />}
              </li>
            ))}
          </ul>
        )}
        {!running && failedCommands.length > 0 && (
          <ul className="rl-list">
            {failedCommands.map((c) => (
              <li key={c.command}>
                <span className="ev-verdict fails">Didn’t hold</span> <code>{c.command}</code>
                {c.missing && <div className="muted small">Its output didn’t contain: {c.missing.join(', ')}</div>}
                {c.why && <div className="muted small">Why: <code>{c.why}</code></div>}
                {c.output && <RunOutput output={c.output} />}
              </li>
            ))}
          </ul>
        )}
        {!ev.tests && ev.testFiles.length > 0 && !running && (
          <p className="muted small">Tests this work added or changed: {ev.testFiles.join(', ')}. Not run by Branch Space yet.</p>
        )}
      </div>

      {ev.conditions.length > 0 && (
        <>
          <h4>What counts as done{ev.conditions[0].from === 'claude' && <span className="muted small"> (as Claude read the task)</span>}</h4>
          <ol className="ev-conditions">
            {ev.conditions.map((c) => (
              <li key={c.n} className={c.gap ? 'gap' : ''}>
                {c.text}{' '}
                {c.gap
                  ? <span className="ev-gap" title="No claim with evidence says it meets this">No evidence</span>
                  : <span className="muted small">claim{c.claims.length === 1 ? '' : 's'} {c.claims.join(', ')}</span>}
              </li>
            ))}
          </ol>
        </>
      )}

      {ev.claims.length > 0 && (
        <>
          <h4>
            Claims
            {groups && <> <button className="link small" onClick={() => setByWorkflow((v) => !v)}>{byWorkflow ? 'Show them in order' : 'Group them by workflow'}</button></>}
          </h4>
          {groups && byWorkflow
            ? groups.map((g) => (
              <div key={g.id ?? '-'}>
                <p className="ev-workflow">{g.id ? <><span aria-hidden="true">⇢</span> <b>{g.name}</b></> : <span className="muted">Not tied to a workflow</span>}</p>
                <ul className="ev-claims">{g.claims.map((c) => <Claim key={c.id} c={c} onOpen={onOpen} />)}</ul>
              </div>
            ))
            : <ul className="ev-claims">{ev.claims.map((c) => <Claim key={c.id} c={c} onOpen={onOpen} />)}</ul>}
        </>
      )}

      {ev.hasManifest && (
        <>
          <h4>Unexplained changes</h4>
          {!ev.unexplained.length
            ? <p className="muted small">Every change is accounted for by some claim.</p>
            : (
              <>
                <p className="muted small">Changed files that no claim accounts for: worth a look to see why they changed.</p>
                <div className="rl-symbols">
                  {ev.unexplained.map((f) => <Item key={f.path} item={{ id: f.path, kind: 'file', path: f.path, change: f.change }} onOpen={onOpen} showPath />)}
                </div>
              </>
            )}
        </>
      )}

      {ev.stored.length > 0 && (
        <>
          <h4>Other pictures and files Claude kept</h4>
          <div className="ev-gallery">
            {ev.stored.map((f) => (f.show === 'picture'
              ? <a key={f.name} href={apiUrl(f.url)} target="_blank" rel="noreferrer" title={f.name}><img className="ev-thumb" src={apiUrl(f.url)} alt={f.name} /></a>
              : <a key={f.name} href={apiUrl(f.url)} target="_blank" rel="noreferrer">{f.name}</a>))}
          </div>
        </>
      )}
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
 * comment about a file or function from the diff window; `onCodeSpace(target)` (optional) opens the same comparison in
 * Code Space, aimed at `target` ({} for the whole of it, { id } for a part, file, class or function, { workflow } to
 * follow one); `onReload` (optional) loads the view again (after Branch Space checked the evidence); `at` (optional, a
 * step's id such as 'diffs') opens it scrolled to that step.
 */
export function ReviewLayers({ view, kind = 'branch', at = null, onComment, onCodeSpace, onReload, next = null }) {
  const [diff, setDiff] = useState(null);
  // Opened at a step (`at`, such as 'diffs' from the branch panel's "Go straight to the diff"): scrolled there once it shows.
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!at || opened.current) return;
    opened.current = true;
    document.getElementById(`rl-${at}`)?.scrollIntoView({ block: 'start' });
  }, [at]);
  // "Show in Code Space" and step 4's spots: Code Space comparing this work, aimed at `target` ({ id } or { workflow }).
  const toMap = onCodeSpace ? (target = {}) => {
    setDiff(null);
    onCodeSpace(target);
  } : null;
  const closeDiff = useCallback(() => setDiff(null), []);
  const byId = useMemo(() => {
    const m = new Map();
    for (const f of view.design.files) {
      m.set(f.id, { ...f, kind: 'file' });
      for (const s of f.symbols) m.set(s.id, { ...s, oldPath: f.oldPath });
    }
    for (const o of view.design.others) {
      if (!m.has(o.path)) m.set(o.path, { ...o, id: o.path, kind: 'file', change: o.status === 'added' ? 'new' : o.status === 'removed' ? 'removed' : 'changed' });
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
      status: (known?.change ?? item.change) === 'new' ? 'added' : (known?.change ?? item.change) === 'removed' ? 'removed' : 'changed',
      // Unchanged code (it may be affected): show its code rather than changes.
      unchanged: !item.change && !known?.change,
      symbol: isFile ? null : { qualified: item.qualified ?? item.name, kind: item.kind, label: itemLabel(item) },
    });
  };
  // Which of Claude's claims support each workflow (a claim's `workflow:` in the evidence file).
  const claimsOf = useMemo(() => {
    const m = new Map();
    for (const c of view.evidence?.claims ?? []) for (const w of c.workflows ?? []) m.set(w, [...(m.get(w) ?? []), c.id]);
    return m;
  }, [view]);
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
        picture, then the details. Open any file, class or function to see what changed in it.
        {toMap && <> <button className="link" onClick={() => toMap()}>{CODE_SPACE_WORDS}</button></>}
      </p>

      <section id="rl-asked" className="rl-section">
        <h3><span className="rl-step-no">1</span> What was asked</h3>
        <Asked asked={view.asked} kind={kind} />
      </section>

      <section id="rl-evidence" className="rl-section">
        <h3><span className="rl-step-no">2</span> Evidence</h3>
        <Evidence ev={view.evidence} compared={view.compared} kind={kind} branch={view.branch} onOpen={open} onReload={onReload} workflows={view.design.workflows} />
      </section>

      <section id="rl-design" className="rl-section">
        <h3><span className="rl-step-no">3</span> What changed in the design</h3>
        <Design design={view.design} onOpen={open} claimsOf={claimsOf} onMap={toMap} />
      </section>

      <section id="rl-closer" className="rl-section">
        <h3><span className="rl-step-no">4</span> Where to look closely</h3>
        <LookClosely closer={view.closer} onOpen={open} byId={byId} onMap={toMap} />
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

      <Verdict view={view} kind={kind}>{next}</Verdict>

      {diff && <DiffDialog target={diff} onClose={closeDiff} onComment={onComment} />}
    </div>
  );
}

/**
 * The end of the review: a short verdict summing up the evidence (step 2) and what to watch out for (step 4), then what
 * to do next (`children`: the branch's merge or PR button, see ReviewNext; a PR's review has its own accept below).
 */
function Verdict({ view, kind, children }) {
  const v = reviewVerdict(view, { what: kind === 'pr' ? 'accept' : 'merge' });
  return (
    <section id="rl-next" className={`rl-section rl-verdict ${v.tone}`}>
      <h3>What next</h3>
      <p className="rl-verdict-head"><b>{v.headline}</b></p>
      {v.lines.length > 0 && (
        <ul className="rl-verdict-lines">
          {v.lines.map((l) => <li key={l.text} className={l.tone}>{l.text}</li>)}
        </ul>
      )}
      {v.also.length > 0 && (
        <>
          <p className="rl-verdict-also muted small">Fine:</p>
          <ul className="rl-verdict-lines">
            {v.also.map((l) => <li key={l.text} className={l.tone}>{l.text}</li>)}
          </ul>
        </>
      )}
      {children}
    </section>
  );
}

/**
 * The button at the end of a branch's review: what to do with it now (see reviewNext in reviewSteps.js). `next.kind`
 * picks it: merge it here, make a PR (with merging here as the quieter choice), accept its open PR, or sort out a clash
 * first; nothing while Claude works or once it is merged.
 */
function ReviewNext({ next, defaultBranch, onMerge, onCreatePr, onReviewPr, onResolve }) {
  if (!next) return null;
  const into = defaultBranch ?? 'the main line';
  if (next.kind === 'running') return <p className="muted small">Claude is still working on this branch: merge it once it finishes.</p>;
  if (next.kind === 'merged') return <p className="muted small">Everything here is already in <b>{into}</b>.</p>;
  return (
    <div className="row rl-next-actions">
      {next.kind === 'pr' && onReviewPr && (
        <button className="primary" onClick={onReviewPr} title="Open the PR's review, where it can be approved and accepted on GitHub">
          Accept it through PR #{next.pr.number}…
        </button>
      )}
      {next.kind === 'create' && onCreatePr && (
        <button className="primary" onClick={onCreatePr} title={`This project takes changes in on GitHub: send this branch there as a PR to go into ${into}`}>
          ⇪ Create a PR…
        </button>
      )}
      {(next.kind === 'merge' || next.kind === 'create') && onMerge && (
        <button className={next.kind === 'merge' ? 'primary' : ''} onClick={onMerge} title={`Merge this branch into ${into} on this computer${next.kind === 'create' ? ', without a PR' : ''} (asks first)`}>
          Merge into {into} locally…
        </button>
      )}
      {next.kind === 'conflict' && onResolve && (
        <button className="primary" onClick={onResolve} title={`It clashes with ${into}: Claude merges the two on a new branch and sorts the clashes out`}>
          Clashes with {into}: resolve with Claude
        </button>
      )}
    </div>
  );
}

/**
 * The review view of a branch, in its own window (from the side panel or Code Space). `parked`: hidden but kept as
 * it is while Code Space shows it on the map, so "Back to the review" returns to the same place.
 */
export function BranchReviewDialog({ branch, at = null, onClose, onReviewPr, onCodeSpace, parked = false, next = null, defaultBranch = null, onMerge = null, onCreatePr = null, onResolve = null }) {
  const { view, error, loading, reload } = useReviewView(branch ? `/api/review-view?branch=${encodeURIComponent(branch)}` : null);
  return (
    <Modal onCancel={onClose} className="rv-panel" label={`Review ${branch}`} flexBody parked={parked}>
      <h2>Review · <span className="branch-name">{branch}</span></h2>
      {onReviewPr && <p className="muted small">This branch has a PR. <button className="link" onClick={onReviewPr}>Review the PR</button> to comment on it or accept it.</p>}
      <div className="rv-scroll">
        {loading && !view && <p className="activity"><span className="spinner" />Looking at the changes…</p>}
        {error && <p className="error small">{error} <button className="link" onClick={reload}>Try again</button></p>}
        {view && (
          <ReviewLayers view={view} kind="branch" at={at} onCodeSpace={onCodeSpace} onReload={reload}
                        next={<ReviewNext next={next} defaultBranch={defaultBranch} onMerge={onMerge} onCreatePr={onCreatePr} onReviewPr={onReviewPr} onResolve={onResolve} />} />
        )}
      </div>
    </Modal>
  );
}
