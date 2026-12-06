import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, apiUrl, CONSOLE_EVENT } from './api.js';
import { Window, usePhone } from './Window.jsx';
import { OutputBox } from './ChatRun.jsx';
import { TypeBadge, TypeNote } from './ConsoleType.jsx';
import { outputLines } from './chatRun.js';
import { applyConsole, emptyConsole, runningStep } from './jobConsole.js';
import {
  asksSecret, branchTerminals, consoleChat, consoleEntries, consoleFilePath, consoleLayout, consoleState, consolesButtonText, followOutput,
  historyStep, isLong, isOwnRun, MAX_OWN_COMMAND, promptText, quietSummary, runWho, runningCount, shareWords, sideBySide, terminalBusy,
  terminalGroups, terminalRuns, typeOf, withHistory, needsFullTerminal,
} from './consoles.js';

// (The full terminal, with its terminal drawing, is loaded only when someone opens one.)
const FullTerminal = lazy(() => import('./FullTerminal.jsx'));

// Consoles: one terminal-like view per branch (the main line too), and more when the person opens them (see
// server/consoles.js). A console shows, in order, everything happening on its branch: the commands approved in that
// branch's chats (always in full, with their live output, the pictures and pages they make, Stop, and a password box
// when sudo asks), notes such as "work from another branch was added here", and, in the branch's first console, the
// steps Claude takes while building it, folded so it isn't a firehose. Each console also has an input line where the
// person types commands of their own (CommandLine), run in their own shell and drawn in their own colour (OwnEntry);
// Claude's commands, approved in the chat or run while building, show in Claude's colour as read-only blocks beside
// them, so it is always clear who did what. Claude sees the person's commands only where they tick "Let Claude see
// what I run here".
//
// For programs that need a real terminal (vim, top, ssh asking for a password), a console can also show its full
// terminal (FullTerminal.jsx): typing such a program into the input line opens it there, and so does "Full terminal".
//
// The branch panel shows its branch's consoles (BranchConsoles); the top bar's Consoles button opens the list of all
// of them (ConsolesList), and each branch's consoles can also open in a bigger window of their own (ConsoleWindow).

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

/** The width of the element `ref` points at, kept up to date. */
function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** The top bar's button: how many commands run in consoles, and that one waits for a password. */
export function ConsolesButton({ consoles = [], open, onClick }) {
  const asking = consoles.some((c) => c.status === 'running' && c.password);
  const running = runningCount(consoles);
  return (
    <button
      className={`fit consoles-toggle${open ? ' active' : ''}${running ? ' busy' : ''}${asking ? ' asking' : ''}`}
      onClick={onClick}
      title="Every branch's consoles: what runs in them, and the consoles of branches merged and closed"
    >
      {consolesButtonText(consoles)}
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

/**
 * A command Claude asked for in the chat and the person approved (or set up there to run by itself): always shown in
 * full, in Claude's colour, read-only (nothing can be typed to it).
 */
function RunEntry({ c, now, chats, archive, onGoToChat }) {
  const [all, setAll] = useState(false);
  const { text, more, error } = useRunOutput(c, all);
  const { state, tone } = consoleState(c, now);
  const from = consoleChat(c, chats, archive);
  const running = c.status === 'running';
  return (
    <div className={`term-entry term-run ${tone}`}>
      <div className="term-line">
        <span className="term-who claude" title={runWho(c)}>Claude</span>
        <span className="term-prompt claude">$</span>
        <code className="term-command claude">{c.command}</code>
      </div>
      <div className="term-meta small">
        <span className={`console-state ${tone}`}>{running && <span className="spinner" />}{state}</span>
        {isLong(c, now) && <span className="console-long">Running a long time</span>}
        <span className="muted">
          {runWho(c)} {from.branch ? `in the chat about ${from.branch}` : 'in a chat'}{from.how === 'closed' ? ' (an earlier chat)' : from.how === 'gone' && from.branch ? ' (since closed for good)' : ''}
        </span>
        {from.how !== 'gone' && onGoToChat && (
          <button className="link small" onClick={() => onGoToChat(c)}>{from.how === 'closed' ? 'Open that chat again' : 'Go to that chat'}</button>
        )}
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
      </div>
      {c.password && running && <PasswordBox c={c} />}
      {c.passwordCancelled && !c.password && <p className="muted small">You cancelled the password, so the command carried on without it.</p>}
      {(text || running) && <OutputBox text={text} live={running} className="term-output term-own-output" />}
      <div className="term-meta small">
        <span className={`console-state ${tone}`}>{running && <span className="spinner" />}{state}</span>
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
 * (off by default), which says plainly when Claude can see.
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
        <span className="term-share small muted" title={shareWords(false).title}>Claude doesn't see what you run here.</span>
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
 * One console: its name (which can be changed), what runs in it, and everything that happened there in order, newest
 * at the bottom, following along unless the person scrolled up. `build`: Claude's steps (only in the branch's first
 * console), `job`: Claude's work on the branch, `task`: what it was asked.
 */
function TerminalPane({ t, runs, build, job, chats, archive, onGoToChat, toast, onLook, active = false, tabs = false }) {
  const fullKey = t.id ?? `first:${t.branch}`;
  const [full, setFull] = useState(() => fullShown.get(fullKey) ?? fullShown.get(`first:${t.branch}`) ?? null);
  const showFull = (run = null, { look = true } = {}) => {
    const next = { run };
    fullShown.set(fullKey, next);
    setFull(next);
    if (look) onLook?.(t.id);
  };
  const hideFull = () => {
    fullShown.delete(fullKey);
    fullShown.delete(`first:${t.branch}`);
    setFull(null);
  };
  const own = terminalRuns(t, runs);
  const busy = own.find((r) => r.status === 'running') ?? null;
  const building = job?.status === 'running';
  const now = useNow(!!busy);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(t.name);
  const box = useRef(null);
  const stick = useRef(true);
  const entries = consoleEntries({
    runs: own,
    notes: t.notes ?? [],
    build,
    jobStart: job?.startedAt ?? null,
    task: job ? String(job.originalPrompt ?? job.prompt ?? '').split('\n')[0].slice(0, 160) : null,
    clearedAt: t.clearedAt ?? null,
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

  const post = async (what, body) => {
    try {
      return await api(`/api/terminals${what}`, body);
    } catch (err) {
      toast?.(err.message, 'error');
      return null;
    }
  };
  const rename = async (e) => {
    e.preventDefault();
    if (name.trim() && name.trim() !== t.name) await post('/rename', { id: t.id, branch: t.branch, name: name.trim() });
    setRenaming(false);
  };
  const canClose = !busy && !t.full && (!t.first || t.gone) && t.id;
  return (
    <section className={`term${active ? ' active' : ''}${t.gone ? ' gone' : ''}`} onPointerDown={() => onLook?.(t.id)} aria-label={`Console ${t.name}`}>
      {!tabs && (
        <header className="term-head">
          {renaming ? (
            <form onSubmit={rename} className="term-rename">
              <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={rename}
                     aria-label="The console's name" onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)} />
            </form>
          ) : (
            <button type="button" className="term-name" onClick={() => { setName(t.name); setRenaming(true); }} disabled={!!t.gone}
                    title={t.gone ? undefined : 'Rename this console (for example "server" or "tests")'}>
              {t.name}{!t.gone && <span className="term-edit" aria-hidden="true"> ✎</span>}
            </button>
          )}
          <TypeBadge t={t} onPick={(type) => post('/type', { id: t.id, type })} />
          {t.share && <span className="term-seen small" title={shareWords(true).title}>Claude can see</span>}
          <span className="term-status small">
            {busy ? <span className="console-state running"><span className="spinner" />running</span> : t.gone ? <span className="muted">branch closed</span> : t.full ? <span className="muted" title="Its full terminal is open">full terminal open</span> : <span className="muted">free</span>}
          </span>
          <span className="term-buttons">
            {(own.some((r) => r.status !== 'running') || t.notes?.length > 0) && t.id && (
              <button type="button" className="link small" onClick={() => post('/clear', { id: t.id, branch: t.branch })}
                      title="Take the finished commands and notes out of this console (Claude's steps stay with its work)">Clear</button>
            )}
            {canClose && (
              <button type="button" className="link small" onClick={() => post('/close', { id: t.id })} title="Close this console">Close</button>
            )}
          </span>
        </header>
      )}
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
            {t.first ? 'Nothing has run here yet. Type a command below to run it here. Commands you approve in this branch\'s chat show here too, and so do the steps Claude takes while building it.' : 'Nothing has run here yet. Type a command below to run it here.'}
          </div>
        )}
        {entries.map((e) => {
          switch (e.kind) {
            case 'run':
              if (isOwnRun(e.run)) return <OwnEntry key={e.id} c={e.run} now={now} />;
              return <RunEntry key={e.id} c={e.run} now={now} chats={chats} archive={archive} onGoToChat={onGoToChat} />;
            case 'note':
              return <NoteLine key={e.id} note={e.note} />;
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
            default:
              return <ClaudeCommand key={e.id} step={e.step} building={building} live={e.step.id === under ? live : null} />;
          }
        })}
        {live && !under && building && (
          <div className="term-entry term-claude">
            <div className="term-label">Live output · {live.file}</div>
            <pre className="term-output term-live">{live.cut ? `${CUT_NOTE}\n` : ''}{live.text}</pre>
          </div>
        )}
      </div>
      {t.full && !t.gone && (
        <p className="fullterm-note small" role="note">
          This console's full terminal is still open.{' '}
          <button type="button" className="link small" onClick={() => showFull(null)}>Show it</button>
          {t.id && <>{' · '}<button type="button" className="link small" onClick={() => post('/full-end', { id: t.id })}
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
 * A branch's consoles (`branch`; the main line too): a row naming them with "+ New console", and the consoles
 * themselves, side by side when there is room (two or three on a computer), else as tabs (always on a phone).
 * `look`: the console the person looks at (commands go there first; `onLook(branch, id)` changes it). `onPopOut`
 * opens them in a bigger window.
 */
export function BranchConsoles({ branch, terminals = [], runs = [], job = null, look = null, onLook, chats, archive, onGoToChat, toast, onPopOut, className = '' }) {
  const ref = useRef(null);
  const width = useWidth(ref);
  const phone = usePhone();
  const list = branchTerminals(terminals, branch);
  const layout = consoleLayout(list, look, sideBySide(width, phone));
  const build = useBuildConsole(branch, job);
  const [adding, setAdding] = useState(false);
  const pick = (id) => {
    if (id && id !== look) onLook?.(branch, id);
  };
  const add = async () => {
    setAdding(true);
    try {
      const { terminal } = await api('/api/terminals', { branch });
      onLook?.(branch, terminal.id);
    } catch (err) {
      toast?.(err.message, 'error');
    } finally {
      setAdding(false);
    }
  };
  const busyOf = (t) => terminalBusy(t, runs);
  return (
    <div className={`branch-consoles ${className}`} ref={ref}>
      <div className="term-tabs" role={layout.tabs ? 'tablist' : undefined}>
        {layout.tabs && list.map((t) => (
          <button key={t.id ?? 'first'} type="button" role="tab" aria-selected={t.id === layout.active}
                  className={`term-tab${t.id === layout.active ? ' active' : ''}${busyOf(t) ? ' busy' : ''}`} onClick={() => pick(t.id)}
                  title={busyOf(t) ? `Running: ${busyOf(t).command}` : t.full ? 'Its full terminal is open' : 'Free'}>
            {busyOf(t) && <span className="term-dot" aria-hidden="true" />}{t.name}
            {typeOf(t) !== 'terminal' && <TypeBadge t={t} />}
          </button>
        ))}
        <button type="button" className="term-add" onClick={add} disabled={adding} title="Open another console for this branch, for example to keep a server running in one and run the tests in another">
          + New console
        </button>
        {onPopOut && (
          <button type="button" className="link small term-popout" onClick={() => onPopOut(branch, layout.active)} title="Show this branch's consoles in a bigger window, side by side">
            Bigger
          </button>
        )}
      </div>
      {layout.tabs && layout.shown[0] && <TabHead t={layout.shown[0]} runs={runs} toast={toast} />}
      <div className="term-panes" style={{ '--term-cols': layout.shown.length }}>
        {layout.shown.map((t) => (
          <TerminalPane key={t.id ?? 'first'} t={t} runs={runs} build={t.first ? build : null} job={t.first ? job : null}
                        chats={chats} archive={archive} onGoToChat={onGoToChat} toast={toast} onLook={pick}
                        active={!layout.tabs && list.length > 1 && t.id === layout.active} tabs={layout.tabs} />
        ))}
      </div>
    </div>
  );
}

/** Above a console shown as a tab: its name to change, and Clear and Close. */
function TabHead({ t, runs, toast }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(t.name);
  const own = terminalRuns(t, runs);
  const busy = own.some((r) => r.status === 'running');
  const post = async (what, body) => {
    try {
      await api(`/api/terminals${what}`, body);
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  const rename = async (e) => {
    e.preventDefault();
    if (name.trim() && name.trim() !== t.name) await post('/rename', { id: t.id, branch: t.branch, name: name.trim() });
    setRenaming(false);
  };
  return (
    <div className="term-head term-tab-head">
      {renaming ? (
        <form onSubmit={rename} className="term-rename">
          <input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={rename}
                 aria-label="The console's name" onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)} />
        </form>
      ) : (
        <button type="button" className="link small" onClick={() => { setName(t.name); setRenaming(true); }} title='Rename this console (for example "server" or "tests")'>
          Rename
        </button>
      )}
      <TypeBadge t={t} onPick={(type) => post('/type', { id: t.id, type })} />
      {t.share && <span className="term-seen small" title={shareWords(true).title}>Claude can see</span>}
      <span className="term-buttons">
        {(own.some((r) => r.status !== 'running') || t.notes?.length > 0) && t.id && (
          <button type="button" className="link small" onClick={() => post('/clear', { id: t.id, branch: t.branch })}
                  title="Take the finished commands and notes out of this console (Claude's steps stay with its work)">Clear</button>
        )}
        {!busy && !t.full && !t.first && t.id && (
          <button type="button" className="link small" onClick={() => post('/close', { id: t.id })} title="Close this console">Close</button>
        )}
      </span>
    </div>
  );
}

/** One console in the list: its name and branch, what runs there, and Open (and Close, for a closed branch's). */
function TerminalRow({ item, now, onOpen, onRemove }) {
  const { t, busy, count } = item;
  const state = busy ? consoleState(busy, now) : null;
  const long = busy && isLong(busy, now);
  return (
    <li className={`console-row ${state?.tone ?? (t.gone ? 'off' : 'ok')}${long ? ' long' : ''}`}>
      <button className="console-row-main" onClick={() => onOpen(t)} title="Open this console">
        <span className="console-row-name"><b>{t.name}</b> <span className="muted small">· {t.branch}{t.gone ? (t.gone.merged ? ' (merged and closed)' : ' (removed)') : ''}</span><TypeBadge t={t} /></span>
        {busy ? (
          <>
            <code className="console-row-command">{busy.command}</code>
            <span className="console-row-state small">
              <span className="spinner" />
              {long && <span className="console-long">Running a long time</span>}
              {state.state}
            </span>
          </>
        ) : (
          <span className="muted small">{count ? `${count === 1 ? '1 command' : `${count} commands`} · free` : 'Free'}</span>
        )}
      </button>
      <span className="console-row-buttons">
        {busy && <StopButtons c={busy} className="small-button" />}
        {t.gone && !busy && (
          <button className="link small" onClick={() => onRemove(t.id)} title="Take this console off the list">Close</button>
        )}
      </span>
    </li>
  );
}

/**
 * The list of every console: those where something runs first (long-running ones marked), then the other open ones,
 * then, under "Earlier", those of branches merged and closed.
 */
export function ConsolesList({ terminals = [], runs = [], onOpen, onClose, toast, front = false, onFront }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const now = useNow(runs.some((c) => c.status === 'running'));
  const { running, open, earlier } = terminalGroups(terminals, runs);
  const remove = async (id) => {
    try {
      await api('/api/terminals/close', { id });
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  const removeFinished = async () => {
    try {
      await api('/api/consoles/close-finished', {});
    } catch (err) {
      toast?.(err.message, 'error');
    }
  };
  const row = (item) => <TerminalRow key={item.t.id} item={item} now={now} onOpen={onOpen} onRemove={remove} />;
  return (
    <Window className={`consoles-list-win${front ? ' front' : ''}`} name="consoles" id="consoles-list" title="Consoles" onClose={onClose} flexBody
            onPointerDownCapture={onFront}>
      <h2>Consoles</h2>
      <p className="muted small">
        Each branch has a console showing everything that happens there: the commands you type into it yourself, the
        commands you approve in its chat and the steps Claude takes while building it. Open more with “+ New console”
        in a branch's panel.
      </p>
      <div className="consoles-list">
        {!terminals.length && <p className="muted">No consoles yet. When you let Claude run a command in a chat, it shows here.</p>}
        {running.length > 0 && (
          <section>
            <h3>Running ({running.length})</h3>
            <ul className="console-rows">{running.map(row)}</ul>
          </section>
        )}
        {open.length > 0 && (
          <section>
            <h3>Free</h3>
            <ul className="console-rows">{open.map(row)}</ul>
          </section>
        )}
        {earlier.length > 0 && (
          <section>
            <h3>
              <button className="link" onClick={() => setShowEarlier((s) => !s)} aria-expanded={showEarlier}>
                {showEarlier ? '▾' : '▸'} Earlier ({earlier.length})
              </button>
            </h3>
            {showEarlier && <ul className="console-rows">{earlier.map(row)}</ul>}
          </section>
        )}
      </div>
      {(earlier.length > 0 || runs.some((r) => r.status !== 'running')) && (
        <div className="actions">
          <button onClick={removeFinished} title="Take every finished command off the consoles, and close the consoles of closed branches">Clear all finished</button>
        </div>
      )}
    </Window>
  );
}

/**
 * A branch's consoles in a bigger window of their own (`branch`), side by side when there is room; or, for a console
 * of a branch merged and closed (`gone`), just that one. `index` staggers several open windows; the one last opened or
 * clicked (`front`, see `onFront`) is drawn over the others and the list.
 */
export function ConsoleWindow({ branch, gone = null, index = 0, terminals, runs, jobs, look, onLook, chats, archive, onClose, onGoToChat, toast, front = false, onFront }) {
  const job = gone ? null : jobs?.[branch] ?? null;
  const busy = gone ? terminalBusy(gone, runs) : runs.some((r) => r.branch === branch && r.status === 'running');
  const title = gone ? `Console: ${gone.name} · ${gone.branch}` : `Consoles: ${branch}`;
  return (
    <Window className={`console-win${busy ? ' running' : ''}${front ? ' front' : ''}`} name={gone ? `console-${gone.id}` : `consoles-${branch}`} title={title} onClose={onClose}
            onPointerDownCapture={onFront} style={{ '--console-offset': `${(index % 6) * 26}px` }} flexBody>
      <h2>{gone ? <>{gone.name} <span className="muted small">· {gone.branch} {gone.gone?.merged ? 'was merged and closed' : 'was removed'}</span></> : <>Consoles <span className="muted small">· {branch}</span></>}</h2>
      {gone ? (
        <div className="branch-consoles">
          <div className="term-panes" style={{ '--term-cols': 1 }}>
            <TerminalPane t={gone} runs={runs} chats={chats} archive={archive} onGoToChat={onGoToChat} toast={toast} />
          </div>
        </div>
      ) : (
        <BranchConsoles branch={branch} terminals={terminals} runs={runs} job={job} look={look} onLook={onLook}
                        chats={chats} archive={archive} onGoToChat={onGoToChat} toast={toast} className="wide" />
      )}
    </Window>
  );
}
