import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, apiUrl, CONSOLE_EVENT } from './api.js';
import { Window } from './Window.jsx';
import { OutputBox } from './ChatRun.jsx';
import { TypeBadge, TypeNote } from './ConsoleType.jsx';
import { outputLines } from './chatRun.js';
import { applyConsole, emptyConsole, runningStep } from './jobConsole.js';
import {
  activeTerminal, asksSecret, chatTerminals, consoleEntries, consoleFilePath, consoleState, consolesButtonText, followOutput,
  historyStep, isLong, isOwnRun, MAX_OWN_COMMAND, promptText, quietSummary, runWho, runningPrograms, seenWords, shareWords, terminalBusy,
  terminalRuns, typeOf, withHistory, needsFullTerminal,
} from './consoles.js';

// (The terminals, with their terminal drawing, are loaded only when one is shown.)
const FullTerminal = lazy(() => import('./FullTerminal.jsx'));
const LiveTerminal = lazy(() => import('./LiveTerminal.jsx'));

// Consoles: each chat has its own, shown as tabs in a panel inside the chat window (ChatConsoles; see
// server/consoles.js). Where the computer has real terminals, each console is one (LivePane, drawn by
// LiveTerminal.jsx): the person's own shell, which they type straight into and which Claude's approved commands are
// typed into while it is free, with each command line coloured by who ran it and each command's output foldable. Web
// pages open beside it (BrowserPane); pictures go to the chat. Otherwise a console shows, in order, everything run from its chat: the commands approved there (always in
// full, with their live output, the pictures and pages they make, Stop, and a password box when sudo asks), notes such
// as "work from another branch was added here", and the commands the person types into its input line (CommandLine),
// run in their own shell and drawn in their own colour (OwnEntry). Claude's commands show in Claude's colour as
// read-only blocks beside them, so it is always clear who did what. Every tab says whether Claude can see what is run
// there ("Claude sees" or "Private"); a new console is shared, and the switch under it turns that off.
//
// For programs that need a real terminal (vim, top, ssh asking for a password), a console can also show its full
// terminal (FullTerminal.jsx): typing such a program into the input line opens it there, and so does "Full terminal".
//
// Claude's steps while building a branch belong to no chat: the branch panel shows them (BuildSteps). The top bar's
// button (ConsolesButton) opens an overview of every program still running in any chat's consoles (RunningList), from
// where each one's chat and console can be opened.

/** The time now, ticking every second while `on`. */
function useNow(on) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/**
 * The top bar's button, shown while something runs in a chat's console: how many programs run, and that one waits for
 * a password. It opens the overview of them (RunningList).
 */
export function ConsolesButton({ consoles = [], terminals = [], open, onClick }) {
  const asking = consoles.some((c) => c.status === 'running' && c.password);
  const full = terminals.filter((t) => t.full).length;
  return (
    <button
      className={`fit consoles-toggle busy${open ? ' active' : ''}${asking ? ' asking' : ''}`}
      onClick={onClick}
      title="Programs still running in your chats' consoles: see them, stop them, or go to their chat"
    >
      {consolesButtonText(consoles, full)}
    </button>
  );
}

/** Stop (as Ctrl+C would), then, once pressed, Force stop. */
function StopButtons({ c, className = '' }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  if (c.status !== 'running') return null;
  const act = async (what) => {
    setBusy(what);
    setError(null);
    try {
      await api(`/api/consoles/${encodeURIComponent(c.id)}/${what}`, {});
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {!c.stopping ? (
        <button className={className} onClick={(e) => { e.stopPropagation(); act('stop'); }} disabled={!!busy}
                title="Ask the command to stop, as Ctrl+C would. It may take a while to finish up.">
          {busy === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
      ) : (
        <button className={className} onClick={(e) => { e.stopPropagation(); act('force'); }} disabled={!!busy}
                title="End the command right away, without letting it finish up">
          {busy === 'force' ? 'Ending…' : 'Force stop'}
        </button>
      )}
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/**
 * The box sudo's password goes in. What is typed goes to the command's sudo only: the box empties itself at once, and
 * the password is never shown, kept or given to Claude.
 */
function PasswordBox({ c }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.focus();
  }, [c.password?.attempt]);
  // (Over plain http to another computer, the password crosses the network unencrypted.)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  const insecure = !window.isSecureContext && !local;
  const send = async (e) => {
    e.preventDefault();
    if (!text || busy) return;
    const password = text;
    setText('');
    setBusy(true);
    setError(null);
    try {
      await api(`/api/consoles/${encodeURIComponent(c.id)}/password`, { password });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    setText('');
    try {
      await api(`/api/consoles/${encodeURIComponent(c.id)}/password-cancel`, {});
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form className="console-password" onSubmit={send} role="alert">
      <strong>This command is asking for your computer password:</strong>
      <code className="console-password-command">{c.command}</code>
      {c.password.prompt && <span className="muted small">It asks: “{c.password.prompt}”</span>}
      {c.password.attempt > 1 && <span className="error small">That password didn't work. Try again.</span>}
      <input ref={ref} type="password" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off"
             aria-label="Your computer password" placeholder="Your computer password" disabled={busy} />
      <span className="muted small">
        It goes only to this command. Claude never sees it, and it isn't saved anywhere.
      </span>
      {insecure && (
        <span className="console-password-warn small">
          This page isn't using a secure connection, so the password travels over the network unprotected. Only go on if
          you trust this network.
        </span>
      )}
      {error && <span className="error small">{error}</span>}
      <div className="actions">
        <button type="submit" className="primary" disabled={!text || busy}>{busy ? 'Sending…' : 'Send password'}</button>
        <button type="button" onClick={cancel} disabled={busy} title="Don't give the password: the command carries on without it and will probably fail">Cancel</button>
      </div>
    </form>
  );
}

/** The pictures and web pages the command made or changed, updating as they change. */
function Pictures({ c }) {
  const [shown, setShown] = useState(null); // the page shown, by its path
  const pictures = c.pictures ?? [];
  if (!pictures.length) return null;
  const images = pictures.filter((p) => p.kind === 'image');
  const pages = pictures.filter((p) => p.kind === 'page');
  const page = pages.find((p) => p.path === shown) ?? pages[0];
  const url = (p) => apiUrl(consoleFilePath(c.id, p));
  return (
    <div className="console-pictures">
      <h3>What it made</h3>
      {images.length > 0 && (
        <div className="console-images">
          {images.map((p) => (
            <figure key={p.path}>
              <a href={url(p)} target="_blank" rel="noreferrer" title="Open it on its own">
                <img src={url(p)} alt={p.path} loading="lazy" />
              </a>
              <figcaption className="small muted">{p.path}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {page && (
        <div className="console-page">
          <div className="console-page-head small">
            {pages.length > 1 ? (
              <select value={page.path} onChange={(e) => setShown(e.target.value)} aria-label="Which page to show">
                {pages.map((p) => <option key={p.path} value={p.path}>{p.path}</option>)}
              </select>
            ) : <span className="muted">{page.path}</span>}
            <a href={url(page)} target="_blank" rel="noreferrer">Open in a new tab</a>
          </div>
          {/* (Sandboxed: the page's scripts run, but it can't reach Branch Space.) */}
          <iframe key={`${page.path}:${page.mtime}`} src={url(page)} sandbox="allow-scripts" title={page.path} />
        </div>
      )}
    </div>
  );
}

/**
 * The output of command `c` (from the live list, with only the end of its output): while it runs, the whole output
 * is fetched once and then followed from the live updates (fetched again, at most every two seconds, when an update
 * doesn't follow on); once it ended, its end is shown until `all` asks for the rest.
 */
function useRunOutput(c, all) {
  const [output, setOutput] = useState(null);
  const [error, setError] = useState(null);
  const lastFetch = useRef(0);
  const pending = useRef(null);
  const want = all || c.status === 'running';
  const fetchAll = () => {
    clearTimeout(pending.current);
    const wait = Math.max(0, 2000 - (Date.now() - lastFetch.current));
    pending.current = setTimeout(() => {
      lastFetch.current = Date.now();
      api(`/api/consoles/${encodeURIComponent(c.id)}`)
        .then((res) => {
          setOutput(res.console.output ?? '');
          setError(null);
        })
        .catch((err) => setError(err.message));
    }, wait);
  };
  useEffect(() => () => clearTimeout(pending.current), []);
  useEffect(() => {
    if (!want) return;
    if (output == null) {
      fetchAll();
      return;
    }
    const next = followOutput(output, c);
    if (next == null) fetchAll();
    else if (next !== output) setOutput(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, c.outputSize, c.tail, c.status]);
  const text = want && output != null ? output : c.tail ?? '';
  const more = !want && (c.outputSize ?? 0) > (c.tail ?? '').length;
  return { text, more, error };
}

/**
 * Claude's steps while building `branch` (its latest work, `job`), kept up to date from the live updates; null until
 * loaded, or when Claude never worked there. See server/console.js.
 */
function useBuildConsole(branch, job) {
  const [view, setView] = useState(null);
  const current = useRef(null);
  current.current = view;
  const on = !!(branch && job?.log);
  const load = useCallback(() => {
    api(`/api/console?branch=${encodeURIComponent(branch)}`)
      .then((v) => setView({ ...emptyConsole(v.jobId), ...v }))
      .catch(() => {});
  }, [branch]);
  // Load for another branch or job, and once the job has ended (its last output is in).
  const running = job?.status === 'running';
  useEffect(() => {
    if (on) load();
    else setView(null);
  }, [on, load, job?.id, running]);
  useEffect(() => {
    if (!on) return undefined;
    const listen = (ev) => {
      const msg = ev.detail;
      if (msg?.branch !== branch) return;
      const next = applyConsole(current.current, msg);
      if (next) setView(next);
      else load();
    };
    window.addEventListener(CONSOLE_EVENT, listen);
    return () => window.removeEventListener(CONSOLE_EVENT, listen);
  }, [on, branch, load]);
  return view;
}

const CUT_NOTE = '(earlier output cut)';

/** How a command is doing, small in its upper right corner (grey once it ended well). */
function RunState({ state, tone, running }) {
  return <span className={`console-state term-when ${tone}`}>{running && <span className="spinner" />}{state}</span>;
}

/**
 * A command Claude asked for in the chat and the person approved (or set up there to run by itself): always shown in
 * full, in Claude's colour, read-only (nothing can be typed to it).
 */
function RunEntry({ c, now }) {
  const [all, setAll] = useState(false);
  const { text, more, error } = useRunOutput(c, all);
  const { state, tone } = consoleState(c, now);
  const running = c.status === 'running';
  return (
    <div className={`term-entry term-run ${tone}`}>
      <div className="term-line">
        <span className="term-who claude" title={runWho(c)}>Claude</span>
        <span className="term-prompt claude">$</span>
        <code className="term-command claude">{c.command}</code>
        <RunState state={state} tone={tone} running={running} />
      </div>
      <div className="term-meta small">
        {isLong(c, now) && <span className="console-long">Running a long time</span>}
        <span className="muted">{runWho(c)}</span>
        <StopButtons c={c} className="small-button" />
      </div>
      {c.password && running && <PasswordBox c={c} />}
      {c.passwordCancelled && !c.password && <p className="muted small">You cancelled the password, so the command carried on without it.</p>}
      <OutputBox text={text} live={running} className="term-output" />
      <div className="term-meta small muted">
        {outputLines(text)}{c.truncated ? ', only the end is kept' : ''}
        {more && <> · <button className="link small" onClick={() => setAll(true)}>Show all output</button></>}
        {error && <span className="error small"> · {error}</span>}
      </div>
      <Pictures c={c} />
    </div>
  );
}

/**
 * Typing to the person's own command while it runs (answering a program's question). When the program seems to ask
 * for a password (or the person ticks "Hide"), what is typed shows as dots and never appears in the output.
 */
function TypeInto({ c, text: output }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [hide, setHide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const secret = hide || asksSecret(output);
  if (c.status !== 'running' || c.input === false) return null;
  const post = async (what, body) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/consoles/${encodeURIComponent(c.id)}/${what}`, body);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = async (e) => {
    e.preventDefault();
    if (busy) return;
    const typed = text;
    setText('');
    await post('input', { text: typed, hidden: secret });
  };
  if (!open) {
    return (
      <div className="term-meta small">
        <button type="button" className="link small" onClick={() => setOpen(true)}
                title="Answer a question the program asks, as you would by typing in a terminal">Type to it</button>
      </div>
    );
  }
  return (
    <form className="term-typeinto" onSubmit={send}>
      <input type={secret ? 'password' : 'text'} value={text} onChange={(e) => setText(e.target.value)} autoFocus autoComplete="off"
             autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="send"
             aria-label="Type to the running command" placeholder={secret ? 'Hidden: it won\'t show anywhere' : 'Your answer, then Enter'} />
      <button type="submit" className="small-button" disabled={busy}>Send</button>
      <label className="small term-hide" title="Hide what you type here, for a password: it shows only as dots and Claude never sees it">
        <input type="checkbox" checked={secret} disabled={!hide && asksSecret(output)} onChange={(e) => setHide(e.target.checked)} /> Hide
      </label>
      <button type="button" className="link small" disabled={busy} onClick={() => post('input-end', {})}
              title="Tell the program nothing more is coming (like Ctrl+D in a terminal)">Done typing</button>
      {error && <span className="error small">{error}</span>}
    </form>
  );
}

/**
 * A command the person typed into the console themselves: in their own colour, like a terminal's prompt and output,
 * with Stop, the password box when sudo asks, typing to it while it runs, and what it made.
 */
function OwnEntry({ c, now }) {
  const [all, setAll] = useState(false);
  const { text, more, error } = useRunOutput(c, all);
  const { state, tone } = consoleState(c, now);
  const running = c.status === 'running';
  return (
    <div className={`term-entry term-own ${tone}`}>
      <div className="term-line">
        <span className="term-who you" title={runWho(c)}>you</span>
        {c.here && <span className="term-here">{c.here}</span>}
        <span className="term-prompt you">$</span>
        <code className="term-command you">{c.command}</code>
        <RunState state={state} tone={tone} running={running} />
      </div>
      {c.password && running && <PasswordBox c={c} />}
      {c.passwordCancelled && !c.password && <p className="muted small">You cancelled the password, so the command carried on without it.</p>}
      {(text || running) && <OutputBox text={text} live={running} className="term-output term-own-output" />}
      <div className="term-meta small">
        {isLong(c, now) && <span className="console-long">Running a long time</span>}
        <StopButtons c={c} className="small-button" />
        {c.truncated && <span className="muted">only the end is kept</span>}
        {more && <button className="link small" onClick={() => setAll(true)}>Show all output</button>}
        {error && <span className="error small">{error}</span>}
      </div>
      <TypeInto c={c} text={text} />
      <Pictures c={c} />
    </div>
  );
}

// The commands the person typed per console, for the up and down keys (kept while the page is open).
const typedHistory = new Map();
// The consoles showing their full terminal (by console id), so going to another tab and back keeps it on show, and
// the command still to type into it ({ run }) when it opens.
const fullShown = new Map();

/**
 * The input line at the foot of a console: the person types a command and runs it (Enter, or Run, which is always
 * there for a phone), as in a terminal; up and down bring back earlier ones. Below it, "Let Claude see what I run here"
 * (on for a new console), which says plainly when Claude can see.
 */
function CommandLine({ t, toast, onFull }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const pos = useRef({ at: null, draft: '' });
  const key = t.id ?? `first:${t.branch}`;
  const share = shareWords(!!t.share);
  const run = async (e) => {
    e?.preventDefault();
    const command = text.trim();
    if (!command || busy) return;
    // (A program that needs a real terminal, such as vim or top, opens in the full terminal instead.)
    if (onFull && needsFullTerminal(command)) {
      typedHistory.set(key, withHistory(typedHistory.get(key), command));
      pos.current = { at: null, draft: '' };
      setText('');
      onFull(command);
      return;
    }
    setBusy(true);
    try {
      await api('/api/terminals/run', { id: t.id ?? null, branch: t.branch, command });
      typedHistory.set(key, withHistory(typedHistory.get(key), command));
      pos.current = { at: null, draft: '' };
      setText('');
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const history = typedHistory.get(key) ?? [];
    if (!history.length) return;
    e.preventDefault();
    const draft = pos.current.at == null ? text : pos.current.draft;
    const next = historyStep(history, pos.current.at, e.key === 'ArrowUp' ? -1 : 1, draft);
    pos.current = { at: next.at, draft };
    setText(next.text);
  };
  const toggleShare = async (on) => {
    try {
      await api('/api/terminals/share', { id: t.id, on });
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  return (
    <div className="term-input-area">
      <form className="term-input" onSubmit={run}>
        <label className="term-input-prompt" htmlFor={`term-in-${key}`} title="Where your commands run: the branch's folder, or where you moved to with cd">
          {promptText(t.here)}
        </label>
        <input id={`term-in-${key}`} value={text} maxLength={MAX_OWN_COMMAND} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
               autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" disabled={busy}
               placeholder="Type a command to run here" aria-label={`Type a command to run in ${t.name}`} />
        <button type="submit" className="small-button" disabled={!text.trim() || busy}>{busy ? 'Starting…' : 'Run'}</button>
        {onFull && (
          <button type="button" className="small-button term-full-button" onClick={() => onFull(null)}
                  title="Open a real terminal here, for programs that need one: full-screen ones (vim, top, less) and ones that ask for a password on the keyboard (ssh). Typing such a program above opens it there by itself.">
            {t.full ? 'Show full terminal' : 'Full terminal'}
          </button>
        )}
      </form>
      {t.id ? (
        <label className={`term-share small${t.share ? ' on' : ''}`} title={share.title}>
          <input type="checkbox" checked={!!t.share} onChange={(e) => toggleShare(e.target.checked)} /> {share.label}
        </label>
      ) : (
        <span className="term-share small on" title={`${shareWords(true).title} (This console is made when you run something in it; you can switch this off then.)`}>
          Claude can see what you run here
        </span>
      )}
    </div>
  );
}

/** One of Claude's commands while building: the command in full, in Claude's colour, its output under "show output". */
function ClaudeCommand({ step, live, building }) {
  const [open, setOpen] = useState(false);
  const output = String(step.output ?? '').replace(/\n$/, '');
  const lines = output ? output.split('\n').length : 0;
  return (
    <div className={`term-entry term-claude${step.error ? ' failed' : ''}`}>
      {step.title && <div className="term-comment claude"># {step.title}</div>}
      <div className="term-line">
        <span className="term-who claude" title="Claude ran this by itself while building the branch">Claude</span>
        <span className="term-prompt claude">$</span>
        <code className="term-command claude">{step.command}</code>
      </div>
      {step.running ? (
        <>
          <div className="term-label">{building ? <><span className="spinner" />Still running…</> : 'Ended without output'}</div>
          {live && (
            <>
              <div className="term-label">Live output · {live.file}</div>
              <pre className="term-output term-live">{live.cut ? `${CUT_NOTE}\n` : ''}{live.text}</pre>
            </>
          )}
        </>
      ) : lines ? (
        <>
          <button type="button" className="link term-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? '▾ hide output' : `▸ show output (${lines === 1 ? '1 line' : `${lines} lines`})`}{step.error ? ' · it failed' : ''}
          </button>
          {open && <pre className="term-output">{step.cut ? `${CUT_NOTE}\n` : ''}{output}</pre>}
        </>
      ) : (
        <div className="term-label">{step.error ? 'Failed, without output' : 'No output'}</div>
      )}
    </div>
  );
}

/** A run of Claude reading, searching and editing, as one quiet line ("looked at 12 files") that can be opened. */
function QuietSteps({ steps, building }) {
  const [open, setOpen] = useState(false);
  const busy = building && steps.some((s) => s.running);
  return (
    <div className="term-entry term-quiet">
      <button type="button" className="term-quiet-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}
              title="What Claude read, searched for and changed here">
        <span className="term-arrow">{open ? '▾' : '▸'}</span> Claude {quietSummary(steps)}{busy && <span className="spinner" />}
      </button>
      {open && (
        <ul className="term-quiet-list">
          {steps.map((s) => <li key={s.id} className={s.error ? 'failed' : ''}>{s.title ?? s.tool}{s.error ? ' (failed)' : ''}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Something Claude wrote while building: one line, opened in full with a click. */
function ClaudeSaid({ step }) {
  const [open, setOpen] = useState(false);
  const text = String(step.text ?? '');
  const long = text.includes('\n') || text.length > 140;
  return (
    <button type="button" className={`term-entry term-said${open ? ' open' : ''}`} onClick={() => long && setOpen((o) => !o)}
            aria-expanded={long ? open : undefined}>
      <span className="term-who claude">Claude</span> {open || !long ? text : `${text.split('\n')[0].slice(0, 140)}…`}
    </button>
  );
}

/** A note in the console: work merged in, the branch closed, the console cleared. */
function NoteLine({ note }) {
  return (
    <div className={`term-entry term-note ${note.kind ?? 'note'}`} role="note">
      <span aria-hidden="true">※</span> {note.text}
    </div>
  );
}

/**
 * One console of a chat, shown under its tab: everything that happened there in order, newest at the bottom, following
 * along unless the person scrolled up, and its input line. It can show its full terminal instead (kept on show when the
 * person switches tabs and back), and says when that is still open behind the console's view.
 */
function TerminalPane({ t, runs, toast, onLook, onPage }) {
  if (t.live) return <LivePane t={t} runs={runs} toast={toast} onPage={onPage} />;
  return <RunsPane t={t} runs={runs} toast={toast} onLook={onLook} />;
}

/**
 * A console that is a real terminal: the terminal itself, with the console's notes above it ("work from another branch
 * was added here") and, while a command there asks for a password, a line saying to type it into the terminal.
 */
function LivePane({ t, runs, toast, onPage }) {
  const own = terminalRuns(t, runs);
  const busy = own.find((r) => r.status === 'running') ?? null;
  const asking = own.find((r) => r.status === 'running' && r.password) ?? null;
  const notes = (t.notes ?? []).slice(-3);
  return (
    <section className={`term live${t.gone ? ' gone' : ''}`} aria-label={`Console ${t.name}`}>
      {busy && <TypeNote type={typeOf(t)} when="now" />}
      {notes.length > 0 && (
        <div className="liveterm-notes">
          {notes.map((n) => <NoteLine key={n.id} note={n} />)}
        </div>
      )}
      {asking && (
        <p className="liveterm-ask small" role="alert">
          {asking.password.prompt || 'It asks for a password'}: type it into the terminal below and press Enter. It doesn't show as you type, and Claude never sees it.
        </p>
      )}
      <Suspense fallback={<p className="fullterm-note small"><span className="spinner" />Opening the terminal…</p>}>
        <LiveTerminal t={t} toast={toast} onOpenPage={onPage} />
      </Suspense>
    </section>
  );
}

/**
 * A web page beside the console (`page`: { url, title }): one a command made, or a server's address printed in the
 * terminal, with a way to open it in a tab of its own and back to the console. An address of this computer
 * (localhost) is shown at the address the app itself was reached at, so it also works from another device.
 */
export function BrowserPane({ page, onClose }) {
  const [round, setRound] = useState(0);
  const url = reachable(page.url);
  let same = true;
  try {
    same = new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    /* kept sandboxed */
  }
  return (
    <div className="browser-pane" role="region" aria-label="Web page">
      <div className="browser-bar small">
        <span className="browser-address" title={url}>{page.title ?? url}</span>
        <span className="term-buttons">
          <button type="button" className="link small" onClick={() => setRound((n) => n + 1)} title="Load the page again">Reload</button>
          <a href={url} target="_blank" rel="noreferrer">Open in a new tab</a>
          <button type="button" className="link small" onClick={onClose}>Back to the console</button>
        </span>
      </div>
      {/* (The app's own pages run sandboxed, so they can't reach Branch Space; another program's server keeps its own.) */}
      <iframe key={`${url}:${round}`} src={url} title={page.title ?? url}
              sandbox={same ? 'allow-scripts allow-forms' : 'allow-scripts allow-forms allow-same-origin allow-popups'} />
    </div>
  );
}

/** `url` with "localhost" swapped for the host the app was reached at, when the page isn't on this computer. */
function reachable(url) {
  try {
    const u = new URL(url, window.location.href);
    const here = window.location.hostname;
    const local = (h) => h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]';
    if (local(u.hostname) && !local(here)) u.hostname = here;
    else if (u.hostname === '0.0.0.0') u.hostname = 'localhost';
    return u.href;
  } catch {
    return url;
  }
}

/**
 * A console without a real terminal: its runs in order, its input line, and its full terminal when opened.
 */
function RunsPane({ t, runs, toast, onLook }) {
  const fullKey = t.id ?? `first:${t.branch}:${t.chat ?? ''}`;
  const [full, setFull] = useState(() => fullShown.get(fullKey) ?? null);
  useEffect(() => setFull(fullShown.get(fullKey) ?? null), [fullKey]);
  const showFull = (run = null, { look = true } = {}) => {
    const next = { run };
    fullShown.set(fullKey, next);
    setFull(next);
    if (look) onLook?.(t.id);
  };
  const hideFull = () => {
    fullShown.delete(fullKey);
    setFull(null);
  };
  const own = terminalRuns(t, runs);
  const busy = own.find((r) => r.status === 'running') ?? null;
  const now = useNow(!!busy);
  const box = useRef(null);
  const stick = useRef(true);
  const entries = consoleEntries({ runs: own, notes: t.notes ?? [], clearedAt: t.clearedAt ?? null });

  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };
  const endFull = async () => {
    try {
      await api('/api/terminals/full-end', { id: t.id });
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  return (
    <section className={`term${t.gone ? ' gone' : ''}`} aria-label={`Console ${t.name}`}>
      {busy && <TypeNote type={typeOf(t)} when="now" />}
      {full && !t.gone ? (
        <>
          {busy && (
            <p className="fullterm-note small" role="note">
              <span className="spinner" />Something runs in this console's own view: <code>{busy.command}</code>.{' '}
              <button type="button" className="link small" onClick={hideFull}>Back to the console</button> to see it.
            </p>
          )}
          <Suspense fallback={<p className="fullterm-note small"><span className="spinner" />Opening the terminal…</p>}>
            <FullTerminal t={t} run={full.run} toast={toast} onBack={hideFull}
                          onRunUsed={() => showFull(null, { look: false })} />
          </Suspense>
        </>
      ) : (
        <>
          <div className="term-body" ref={box} onScroll={onScroll}>
            {!entries.length && (
              <div className="term-label">
                Nothing has run here yet. Type a command below to run it here. Commands you approve in this chat show here
                too.
              </div>
            )}
            {entries.map((e) => {
              if (e.kind === 'note') return <NoteLine key={e.id} note={e.note} />;
              if (e.kind !== 'run') return null;
              if (isOwnRun(e.run)) return <OwnEntry key={e.id} c={e.run} now={now} />;
              return <RunEntry key={e.id} c={e.run} now={now} />;
            })}
          </div>
          {t.full && !t.gone && (
            <p className="fullterm-note small" role="note">
              This console's full terminal is still open.{' '}
              <button type="button" className="link small" onClick={() => showFull(null)}>Show it</button>
              {t.id && <>{' · '}<button type="button" className="link small" onClick={endFull}
                                        title="End it and everything running in it, as closing a terminal window would">End it</button></>}
            </p>
          )}
          {!t.gone && <CommandLine t={t} toast={toast} onFull={showFull} />}
        </>
      )}
    </section>
  );
}

/**
 * One console's tab, the only line about it: its name, its type label, whether Claude can see it, and "busy" while
 * something runs there. On the tab on show, the name can be clicked to change it and the type label to change the type;
 * clicking anywhere on another tab goes to it.
 */
function ConsoleTab({ t, active, busy, onPick, toast }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(t.name);
  const seen = seenWords(!!t.share);
  const post = (what, body) => api(`/api/terminals${what}`, body).catch((err) => toast?.(err.message, 'error'));
  const rename = async (e) => {
    e.preventDefault();
    if (name.trim() && name.trim() !== t.name) await post('/rename', { id: t.id, branch: t.branch, name: name.trim() });
    setRenaming(false);
  };
  const doing = busy ? `Running: ${busy.command}` : t.full ? 'Its full terminal is open' : null;
  return (
    <div className={`term-tab${active ? ' active' : ''}${busy ? ' busy' : ''}`} onClick={active ? undefined : () => onPick(t.id)}
         title={active ? undefined : doing ?? 'Show this console'}>
      {renaming && active ? (
        <form onSubmit={rename} className="term-rename">
          <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={rename}
                 aria-label="The console's name" onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)} />
        </form>
      ) : (
        <button type="button" role="tab" aria-selected={active} className="term-name"
                onClick={active ? () => { setName(t.name); setRenaming(true); } : undefined}
                title={active ? 'Rename this console (for example "server" or "tests")' : undefined}>
          <span className="term-tab-name">{t.name}</span>
          {active && <span className="term-edit" aria-hidden="true"> ✎</span>}
        </button>
      )}
      <TypeBadge t={t} onPick={active ? (type) => post('/type', { id: t.id, type }) : undefined} />
      <span className={`term-seen-mark${seen.on ? ' on' : ''}`} title={seen.title}>{seen.label}</span>
      {busy && <span className="term-busy" title={doing}><span className="spinner" />busy</span>}
    </div>
  );
}

/**
 * The consoles of one chat (`chat`: its id, about `branch`), in the panel inside the chat window: one row with a tab for
 * each (see ConsoleTab), "+ New console", and Clear and Close for the one on show, which is below. `look`: the console
 * tab on show (new commands from the chat go there first; `onLook(id)` changes it).
 */
export function ChatConsoles({ branch, chat, terminals = [], live = false, runs = [], look = null, onLook, toast, page = null, onPage }) {
  const list = chatTerminals(terminals, branch, chat, { live });
  const shown = activeTerminal(list, look);
  const [adding, setAdding] = useState(false);
  const pick = (id) => {
    if (id && id !== look) onLook?.(id);
  };
  const add = async () => {
    setAdding(true);
    try {
      const { terminal } = await api('/api/terminals', { branch });
      onLook?.(terminal.id);
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      setAdding(false);
    }
  };
  return (
    <div className="chat-consoles-body">
      <div className="term-bar">
        <div className="term-tabs" role="tablist" aria-label="This chat's consoles">
          {list.map((t) => (
            <ConsoleTab key={t.id ?? 'first'} t={t} active={t === shown} busy={terminalBusy(t, runs)} onPick={pick} toast={toast} />
          ))}
          <button type="button" className="term-add" onClick={add} disabled={adding}
                  title="Open another console in this chat, for example to keep a server running in one and run the tests in another">
            + New console
          </button>
        </div>
        {shown && <TabButtons t={shown} runs={runs} toast={toast} />}
      </div>
      <div className="chat-consoles-view">
        {shown && <TerminalPane key={shown.id ?? 'first'} t={shown} runs={runs} toast={toast} onLook={pick} onPage={onPage} />}
        {page && <BrowserPane page={page} onClose={() => onPage?.(null)} />}
      </div>
    </div>
  );
}

/** At the end of the tab row: Clear and Close for the console on show, when there is something to clear or close. */
function TabButtons({ t, runs, toast }) {
  const own = terminalRuns(t, runs);
  const busy = own.some((r) => r.status === 'running');
  const post = (what, body) => api(`/api/terminals${what}`, body).catch((err) => toast?.(err.message, 'error'));
  const canClear = t.id && (t.live || own.some((r) => r.status !== 'running') || t.notes?.length > 0);
  const canClose = !busy && !t.full && !t.first && t.id;
  if (!canClear && !canClose) return null;
  return (
    <span className="term-buttons">
      {canClear && (
        <button type="button" className="link small" onClick={() => post('/clear', { id: t.id, branch: t.branch })}
                title={t.live ? 'Clear what the terminal showed before its current prompt, and the notes' : 'Take the finished commands and notes out of this console'}>Clear</button>
      )}
      {canClose && (
        <button type="button" className="link small" onClick={() => post('/close', { id: t.id })} title="Close this console">Close</button>
      )}
    </span>
  );
}

/**
 * Claude's steps while building `branch` (its latest work, `job`), in the branch panel: commands each on a line of
 * their own (output folded under "show output"), reading and searching folded into one quiet line, and Claude's short
 * messages. This work belongs to no chat; what is run from a chat shows in that chat's consoles.
 */
export function BuildSteps({ branch, job }) {
  const build = useBuildConsole(branch, job);
  const building = job?.status === 'running';
  const box = useRef(null);
  const stick = useRef(true);
  const entries = consoleEntries({
    build,
    jobStart: job?.startedAt ?? null,
    task: job ? String(job.originalPrompt ?? job.prompt ?? '').split('\n')[0].slice(0, 160) : null,
  });
  const under = building ? runningStep(build?.steps) : null;
  const live = build?.live?.text ? build.live : null;
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };
  return (
    <section className="term build-steps" aria-label="Claude's steps while building">
      <div className="term-body" ref={box} onScroll={onScroll}>
        {!entries.length && <div className="term-label">{build ? 'No steps yet.' : 'Loading…'}</div>}
        {entries.map((e) => {
          switch (e.kind) {
            case 'claude-start':
              return (
                <div key={e.id} className="term-entry term-start">
                  {e.dropped > 0 && <div className="term-label">(earlier steps not shown)</div>}
                  <span className="term-who claude">Claude</span> {building ? 'is building this branch' : 'built this branch'}{e.task ? `: ${e.task}` : ''}
                </div>
              );
            case 'said':
              return <ClaudeSaid key={e.id} step={e.step} />;
            case 'quiet':
              return <QuietSteps key={e.id} steps={e.steps} building={building} />;
            case 'step':
              return <ClaudeCommand key={e.id} step={e.step} building={building} live={e.step.id === under ? live : null} />;
            default:
              return null;
          }
        })}
        {live && !under && building && (
          <div className="term-entry term-claude">
            <div className="term-label">Live output · {live.file}</div>
            <pre className="term-output term-live">{live.cut ? `${CUT_NOTE}\n` : ''}{live.text}</pre>
          </div>
        )}
      </div>
    </section>
  );
}

/** One program in the overview: what runs, where (console, branch and chat), how it is doing, Stop and Show. */
function RunningRow({ row, now, onShow }) {
  const { t, run, chat } = row;
  const state = run ? consoleState(run, now) : { state: 'Full terminal open', tone: 'running' };
  const long = run && isLong(run, now);
  const where = chat.how === 'open' ? 'in its chat' : chat.how === 'closed' ? 'in an earlier chat' : 'in a chat removed since';
  return (
    <li className={`console-row ${state.tone}${long ? ' long' : ''}`}>
      <button className="console-row-main" onClick={() => onShow(row)} disabled={chat.how === 'none'}
              title={chat.how === 'none' ? 'Its chat isn\'t there any more; you can still stop it here' : 'Go to its chat and console'}>
        <span className="console-row-name">
          <b>{t?.name ?? 'Console'}</b> <span className="muted small">· {chat.branch ?? run?.branch} · {where}</span>{t && <TypeBadge t={t} />}
        </span>
        {run ? <code className="console-row-command">{run.command}</code> : <span className="muted small">A full terminal is open in this console.</span>}
        <span className="console-row-state small">
          {run && <span className="spinner" />}
          {long && <span className="console-long">Running a long time</span>}
          {state.state}{run ? ` · ${runWho(run)}` : ''}
        </span>
      </button>
      <span className="console-row-buttons">
        {run && <StopButtons c={run} className="small-button" />}
      </span>
    </li>
  );
}

/**
 * The overview of every program still running in any chat's consoles (and full terminals open), oldest first: each
 * with Stop and a way to its chat's console (`onShow(row)`; a chat among the earlier ones is opened again).
 */
export function RunningList({ terminals = [], runs = [], chats, archive, onShow, onClose }) {
  const rows = runningPrograms(terminals, runs, chats, archive);
  const now = useNow(rows.length > 0);
  return (
    <Window className="consoles-list-win" name="consoles" id="consoles-list" title="Running programs" onClose={onClose} flexBody>
      <h2>Running programs</h2>
      <p className="muted small">
        What still runs in your chats' consoles. Each chat has its own consoles, shown beside the chat: click a program to go there.
      </p>
      <div className="consoles-list">
        {!rows.length && <p className="muted">Nothing is running right now.</p>}
        {rows.length > 0 && <ul className="console-rows">{rows.map((row) => <RunningRow key={row.key} row={row} now={now} onShow={onShow} />)}</ul>}
      </div>
    </Window>
  );
}
