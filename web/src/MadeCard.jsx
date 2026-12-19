import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { AttachButton, AttachedFiles, AttachmentList, useAttachments } from './Attachments.jsx';
import { ClaudeCommand, ClaudeSaid, QuietSteps } from './BuildSteps.jsx';
import { TabLink } from './ChatRun.jsx';
import { consoleEntries } from './consoles.js';
import { filesTabWords } from './consoleTabs.js';
import { formatBytes } from './diskUse.js';
import { Markdown } from './Markdown.jsx';
import { RemoveTabDialog } from './RemoveTab.jsx';
import { RepairedNote } from './RepairedNote.jsx';
import { SendKeyHint, useSendKeys } from './SendKeyHint.jsx';
import { changeFrom, fromWords, isMaking, lastRun, limitWords, madeFileUrl, onThisComputer, previewsOf, runWords, shownRun, startable } from './made.js';

// Files Claude makes for the person by itself (a deck, a report), with no branch (see server/deliverables.js): the card in the
// chat, from "may I?" to the finished files, and the same inside a Console tab. The result comes first (the files, with
// Open and Show in folder, and pictures of them), then Claude's short summary and what it knows isn't right; what it did
// step by step is folded away. Every change the person asks for is a new run, and any earlier run can be looked at, or
// started from, again.

/** The time now, ticking every second while `on`. */
function useNow(on) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** Runs one thing at a time for a card's buttons: { busy: what, error, act(what, fn) }. */
function useAct() {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const act = async (what, fn) => {
    setBusy(what);
    setError(null);
    try {
      return (await fn()) ?? true;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, act };
}

/**
 * A chat message about files Claude makes (`m`, role 'files'): first a card saying what it would make, which nothing has
 * been done about until the person presses Start; then the files' own card (`made`: them as the page has them, or null
 * when they were removed). A later message about the same files carries the card along (`here` false: this one only says
 * so), and files moved to the Console leave one line that opens their tab (`onShowTab(id)`), or offers to open it again
 * once it was closed. `tab`: that tab, { n, closed }.
 */
export function FilesMessage(props) {
  // What is being removed, as it was: its window stays to say how it went, also once the card has nothing to show.
  const [removing, setRemoving] = useState(null);
  return (
    <>
      <FilesCard {...props} onRemove={setRemoving} />
      {removing && createPortal(
        <RemoveTabDialog tab={{ id: removing.id }} url={`/api/made/${encodeURIComponent(removing.id)}`} files title={removing.name} runs={removing.runs.length} onClose={() => setRemoving(null)} />,
        document.body,
      )}
    </>
  );
}

/** The card itself (see FilesMessage); `onRemove(made)` asks about removing them. */
function FilesCard({ m, made = null, here = true, branch, tab = null, onShowTab, onRemove }) {
  const { busy, error, act } = useAct();
  const [inConsole, setInConsole] = useState(!!m.toConsole);
  const answer = (action, body = {}) => act(action, async () => {
    await api(`/api/chat/files/${action}`, { branch, id: m.id, ...body });
  });
  const change = !!m.change;
  if (m.status === 'asking') {
    return (
      <div className="msg run made-ask" data-msg={m.id}>
        <span className="msg-run-label">{change ? 'Claude can make this change for you' : 'Claude can make this for you'}</span>
        <b>{m.name}</b>
        <RepairedNote m={m} />
        <div className="made-request"><Markdown text={m.prompt} /></div>
        {m.change?.from != null && <span className="muted small">It starts from the files of run {m.change.from}.</span>}
        <p className="muted small made-honest">
          If you press Start, Claude works on this by itself: it writes files and runs commands on this computer without asking you about each
          one, as it does when building a branch. It uses a separate copy of the project, so your project and its branches stay as they
          are, and it may download helper packages into its own scratch folder. You get the finished files here{change ? ', as a new run; the earlier ones are kept' : ''}.
        </p>
        <div className="msg-task-buttons">
          <button className="msg-build primary" disabled={!!busy} onClick={() => answer('start', { inConsole })}>{busy === 'start' ? 'Starting…' : 'Start'}</button>
          <button className="msg-build" disabled={!!busy} onClick={() => answer('decline')} title="Nothing is made">No thanks</button>
          {!made?.tab && (
            <label className="msg-run-in-console small" title="Show it in a tab of the Console beside the chat, instead of on this card">
              <input type="checkbox" checked={inConsole} onChange={(e) => setInConsole(e.target.checked)} disabled={!!busy} />
              In the Console
            </label>
          )}
        </div>
        {error && <span className="error small">{error}</span>}
      </div>
    );
  }
  if (m.status === 'declined' || m.status === 'failed') {
    return (
      <div className={`msg run made-ask ${m.status === 'failed' ? 'failed' : 'off'}`} data-msg={m.id}>
        <span className="msg-run-label">{m.status === 'failed' ? 'Couldn\'t do this' : change ? 'You chose not to have this changed' : 'You chose not to have this made'}</span>
        <b>{m.name}</b>
        {m.error && <span className="small">{m.error}</span>}
      </div>
    );
  }
  const line = (words, link = null) => (
    <div className="msg run moved" data-msg={m.id}>
      {link ?? <span className="small">{words}</span>}
    </div>
  );
  if (!made) return line(`“${m.name}” was removed from Branch Space.`);
  if (made.tab) {
    return line(null, (
      <TabLink words={filesTabWords(made.name, m.run, tab)} state={tab?.closed ? 'closed' : 'open'} tabId={made.tab} onShowTab={onShowTab} title="Show these files in the Console" />
    ));
  }
  if (!here) return line(`Run ${m.run} of “${made.name}”: see its card further down.`);
  const tone = runWords(lastRun(made)).tone;
  return (
    <div className={`msg run made-card ${tone}`} data-msg={m.id}>
      <b className="made-name">{made.name}</b>
      <MadeFilesView d={made} onMoved={onShowTab} onRemove={() => onRemove(made)} />
    </div>
  );
}

/**
 * The files `d` with their runs: how the run on show stands, its result, and what can be done. On a card in the chat also
 * "Move to Console" (`onMoved(tabId)` shows that tab) and "Remove…" (`onRemove()`); `extra`: more buttons, beside the first ones.
 */
export function MadeFilesView({ d, onMoved = null, onRemove = null, extra = null }) {
  const [picked, setPicked] = useState(null);
  const [asking, setAsking] = useState(false);
  const { busy, error, act } = useAct();
  // (A new run shows at once.)
  const count = d.runs.length;
  const seen = useRef(count);
  useEffect(() => {
    if (count > seen.current) setPicked(null);
    seen.current = count;
  }, [count]);
  const r = shownRun(d, picked);
  const making = isMaking(d);
  const now = useNow(r.status === 'running');
  const words = runWords(r, now);
  const url = `/api/made/${encodeURIComponent(d.id)}`;
  return (
    <>
      <div className="console-run-top">
        <span className="msg-run-label">Run {r.n}{count > 1 && r === lastRun(d) ? ' (latest)' : ''}:</span>
        <span className={`msg-run-state small${r.status === 'running' ? ' live' : ''} ${words.tone}`}>
          {r.status === 'running' && <span className="spinner" />}
          {words.state}
        </span>
        <span className="msg-task-buttons console-buttons">
          {r.status === 'running' && (
            <button className="msg-build stop-btn" disabled={!!busy || r.stopping} onClick={() => act('stop', () => api(`${url}/stop`, {}))}
                    title="Stop Claude. Earlier runs and their files stay as they are.">{r.stopping || busy === 'stop' ? 'Stopping…' : 'Stop'}</button>
          )}
          {!making && r.status !== 'running' && r.status !== 'done' && (
            <button className="msg-build primary" disabled={!!busy} onClick={() => act('retry', () => api(`${url}/retry`, { run: r.n }))}
                    title="Claude carries on from what it had, as a new run">{busy === 'retry' ? 'Starting…' : 'Try again'}</button>
          )}
          {!making && (
            <button className={`msg-build${r.status === 'done' ? ' primary' : ''}${asking ? ' active' : ''}`} disabled={!!busy} aria-expanded={asking} onClick={() => setAsking((a) => !a)}
                    title="Say what should be different: Claude makes it as a new run, and this one is kept">Ask for a change</button>
          )}
          {extra}
          {onMoved && (
            <button className="msg-build" disabled={!!busy} title="Put this in a tab of the Console beside the chat, with its later runs"
                    onClick={() => act('move', async () => onMoved((await api(`${url}/console`, {})).tab.id))}>{busy === 'move' ? 'Moving…' : 'Move to Console'}</button>
          )}
        </span>
      </div>
      {error && <span className="error small">{error}</span>}
      {asking && !making && (
        <ChangeForm d={d} run={r} onCancel={() => setAsking(false)} onSend={async (body) => {
          const ok = await act('change', () => api(`${url}/change`, body));
          if (ok) setAsking(false);
          return ok;
        }} />
      )}
      {count > 1 && (
        <div className="console-runs" role="tablist" aria-label="Runs">
          {d.runs.map((x) => (
            <button key={x.n} type="button" role="tab" aria-selected={x === r} className={`console-run-pick ${runWords(x, now).tone}${x === r ? ' active' : ''}`}
                    onClick={() => setPicked(x.n)} title={x.request.slice(0, 300)}>
              Run {x.n}{x.status === 'running' && <span className="spinner" />}
            </button>
          ))}
        </div>
      )}
      <RunResult key={r.n} d={d} r={r} />
      {onRemove && !making && (
        <button type="button" className="link small made-remove" onClick={onRemove} title="Remove this from Branch Space for good (it asks about its files first)">Remove…</button>
      )}
    </>
  );
}

/** One run `r` of `d`: its files and pictures first, then what Claude says, then the request and its steps, folded. */
function RunResult({ d, r }) {
  const running = r.status === 'running';
  const limit = limitWords(r.limit);
  return (
    <div className="made-run">
      {running && <p className="activity made-activity" aria-live="polite">{r.activity || 'Claude is working…'}</p>}
      {r.error && <p className={`small ${r.status === 'stopped' ? 'muted' : 'made-error'}`}>{r.error}{limit && ` ${limit}`}</p>}
      {typeof r.codeWarning === 'string' && r.codeWarning && <span className="msg-run-warning small">{r.codeWarning}</span>}
      {r.needs && <p className="made-note"><b>What it needs:</b> {r.needs}</p>}
      {r.files?.length > 0 && <FileList d={d} r={r} />}
      {!running && <Previews d={d} r={r} />}
      {r.summary && <Markdown text={r.summary} />}
      {r.problems?.length > 0 && (
        <div className="made-note">
          <b>Not right yet, as far as Claude knows:</b>
          <ul>{r.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </div>
      )}
      {r.notChecked && <p className="made-note"><b>How it looks wasn't checked:</b> {r.notChecked} Have a look yourself before you use it.</p>}
      {r.checked && <p className="muted small">Claude looked at the result: {r.checked}</p>}
      <details className="made-details">
        <summary>What was asked{r.hasLog ? ', and what Claude did' : ''}</summary>
        {fromWords(r) && <p className="muted small">{fromWords(r)}</p>}
        <div className="made-request"><Markdown text={r.request} /></div>
        <AttachedFiles attachments={r.attachments} />
        {r.branch && r.sha && <p className="muted small">Made with a copy of the project as it was on {r.branch}, version {r.sha.slice(0, 7)}.</p>}
        {r.hasLog && <Steps d={d} r={r} />}
      </details>
    </div>
  );
}

/** The finished files of run `r`: each with Open and Show in folder (and Download, for a page on another device). */
function FileList({ d, r }) {
  const { busy, error, act } = useAct();
  const here = onThisComputer();
  const go = (what, file) => act(`${what}:${file}`, () => api(`/api/made/${encodeURIComponent(d.id)}/${what}`, { run: r.n, file }));
  const where = here ? '' : ', on the computer Branch Space runs on';
  return (
    <>
      <ul className="made-files" aria-label="Finished files">
        {r.files.map((f) => (
          <li key={f.path}>
            <span className="made-file-name">{f.path}</span>
            <span className="muted small">{formatBytes(f.size)}</span>
            <span className="made-file-buttons">
              {!here && <a className="made-download" href={madeFileUrl(d.id, r.n, f.path)} download>Download</a>}
              <button type="button" className={`msg-build${here ? ' primary' : ''}`} disabled={!!busy} onClick={() => go('open', f.path)} title={`Open it with its usual program${where}`}>
                {busy === `open:${f.path}` ? 'Opening…' : 'Open'}
              </button>
              <button type="button" className="msg-build" disabled={!!busy} onClick={() => go('show', f.path)} title={`Show it in its folder${where}`}>Show in folder</button>
            </span>
          </li>
        ))}
      </ul>
      {r.moreFiles > 0 && <span className="muted small">and {r.moreFiles} more in the same folder</span>}
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/** Pictures of the finished files (slides, pages), in a row that scrolls; each opens on its own. One that can't be shown goes. */
function Previews({ d, r }) {
  const [broken, setBroken] = useState(() => new Set());
  const pictures = previewsOf(d, r).filter((p) => !broken.has(p.key));
  if (!pictures.length) return null;
  return (
    <div className="made-previews" role="group" aria-label="Preview" tabIndex={0}>
      {pictures.map((p) => (
        <a key={p.key} href={p.url} target="_blank" rel="noreferrer" title={`${p.label}: open it on its own`}>
          <img src={p.url} alt={p.label} loading="lazy" onError={() => setBroken((b) => new Set(b).add(p.key))} />
        </a>
      ))}
    </div>
  );
}

/** What Claude did in run `r`, step by step, as for a branch; fetched when shown, and again every few seconds while it works. */
function Steps({ d, r }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(null);
  const running = r.status === 'running';
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    const load = () => api(`/api/made/${encodeURIComponent(d.id)}/runs/${r.n}/steps`).then((v) => live && setView(v)).catch(() => live && setView((v) => v ?? { steps: [], dropped: 0 }));
    load();
    const t = running ? setInterval(load, 2500) : null;
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [open, running, d.id, r.n]);
  const entries = consoleEntries({ build: view });
  return (
    <>
      <button type="button" className="link small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? '▾ Hide what Claude did' : '▸ Show what Claude did'}</button>
      {open && (
        <section className="term build-steps" aria-label="What Claude did">
          <div className="term-body">
            {!entries.length && <div className="term-label">{view ? 'No steps.' : 'Loading…'}</div>}
            {entries.map((e) => (e.kind === 'said' ? <ClaudeSaid key={e.id} step={e.step} />
              : e.kind === 'quiet' ? <QuietSteps key={e.id} steps={e.steps} building={running} />
                : e.kind === 'step' ? <ClaudeCommand key={e.id} step={e.step} building={running} live={null} />
                  : e.dropped > 0 ? <div key={e.id} className="term-label">(earlier steps not shown)</div> : null))}
          </div>
        </section>
      )}
    </>
  );
}

/**
 * "Ask for a change": what should be different, with any pictures or files to go with it (attached, pasted or dropped),
 * and which run's files to start from (the one on show, when it finished).
 */
function ChangeForm({ d, run, onSend, onCancel }) {
  const [text, setText] = useState('');
  const [from, setFrom] = useState(() => changeFrom(d, run));
  const [sending, setSending] = useState(false);
  const box = useRef(null);
  const attach = useAttachments();
  const choices = startable(d);
  useEffect(() => box.current?.focus(), []);
  // (Another run was picked to look at meanwhile: the change is about that one.)
  useEffect(() => setFrom(changeFrom(d, run)), [run.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async (e) => {
    e?.preventDefault();
    if (!text.trim() || sending || attach.busy) return;
    setSending(true);
    if (!(await onSend({ request: text, from, attachments: attach.ready }))) setSending(false);
  };
  // (Shift+Enter, or Ctrl+Enter, sends the request, as a message is sent everywhere else; see SendKeyHint.jsx.)
  const keys = useSendKeys(send);
  return (
    <form className="console-form" onSubmit={send}>
      <textarea ref={box} className="made-change" value={text} rows={3} aria-label="What should be different?" placeholder="What should be different? For example: make the title shorter and add a slide with the costs"
                onChange={(e) => setText(e.target.value)}
                onPaste={attach.onPaste}
                onDrop={attach.onDrop}
                onDragOver={attach.onDragOver}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') keys.onKeyDown(e);
                  else {
                    e.preventDefault();
                    e.stopPropagation();
                    onCancel();
                  }
                }} />
      <div className="task-attach made-attach">
        <AttachButton onFiles={attach.add} disabled={sending} className="msg-build" />
        {!attach.items.length && <span className="muted small">Pictures or files to go with it, such as a logo or a corrected table.</span>}
      </div>
      <AttachmentList attach={attach} />
      {choices.length > 1 && (
        <label className="small console-form-branch">
          Start from the files of{' '}
          <select value={from ?? ''} onChange={(e) => setFrom(Number(e.target.value))}>
            {choices.map((r, i) => <option key={r.n} value={r.n}>run {r.n}{i === 0 ? ' (the latest)' : ''}</option>)}
          </select>
        </label>
      )}
      <span className="muted small">Claude starts on it when you press the button, by itself as before. It becomes run {lastRun(d).n + 1}; the files of every earlier run stay as they are.</span>
      <div className="msg-task-buttons">
        <button type="submit" className="msg-build primary" disabled={sending || attach.busy || !text.trim()} title={attach.busy ? 'Waiting for the attached files to be sent' : undefined}>
          {sending ? 'Starting…' : attach.busy ? 'Attaching…' : 'Make this change'}
        </button>
        <button type="button" className="msg-build" onClick={onCancel} disabled={sending}>Cancel</button>
        <SendKeyHint />
      </div>
    </form>
  );
}

/** A Console tab with files Claude made (`tab`: { id, n }, `d`: them): as their card in the chat, with "Close tab". */
export function MadeTab({ tab, d }) {
  const { busy, error, act } = useAct();
  if (!d) return <div className="console-empty muted small">These files were removed.</div>;
  return (
    <section className="console-tab made-tab" aria-label={`Console tab ${tab.n}`}>
      <MadeFilesView d={d} extra={!isMaking(d) && (
        <button className="msg-build" disabled={!!busy} onClick={() => act('close', () => api(`/api/console/tabs/${encodeURIComponent(tab.id)}/close`, {}))}
                title="Close this tab. It is kept under Closed, with its files, from where you can open it again.">Close tab</button>
      )} />
      {error && <span className="error small">{error}</span>}
    </section>
  );
}
