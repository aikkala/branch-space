import { useEffect, useRef, useState } from 'react';
import { api, apiUrl } from './api.js';
import { Window } from './Window.jsx';
import { OutputBox } from './ChatRun.jsx';
import { outputLines } from './chatRun.js';
import { consoleChat, consoleFilePath, consoleGroups, consoleState, consolesButtonText, followOutput, isLong, runningCount } from './consoles.js';

// Consoles: a live window for each command the person approved in a chat (see server/consoles.js). They are separate
// from the chats: closing a chat or starting a new one leaves them running. The top bar's Consoles button opens the
// list of them all; each one opens in a window of its own with the command's output as it comes, the pictures and web
// pages it makes, Stop, and a password box when sudo asks for the person's password.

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

/** The top bar's button: how many consoles run, and that one waits for a password. */
export function ConsolesButton({ consoles = [], open, onClick }) {
  const asking = consoles.some((c) => c.status === 'running' && c.password);
  const running = runningCount(consoles);
  return (
    <button
      className={`fit consoles-toggle${open ? ' active' : ''}${running ? ' busy' : ''}${asking ? ' asking' : ''}`}
      onClick={onClick}
      title="The commands you let Claude run, each in a console of its own: watch them, stop them, or go back to the chat they came from"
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

/** One console in the list: its command, how it is doing and where it came from, with Open and Stop or Close. */
function ConsoleRow({ c, now, chats, archive, onOpen, onRemove }) {
  const { state, tone } = consoleState(c, now);
  const from = consoleChat(c, chats, archive);
  const long = isLong(c, now);
  return (
    <li className={`console-row ${tone}${long ? ' long' : ''}`}>
      <button className="console-row-main" onClick={() => onOpen(c.id)} title="Open this console">
        <code className="console-row-command">{c.command}</code>
        <span className="console-row-state small">
          {c.status === 'running' && <span className="spinner" />}
          {long && <span className="console-long">Running a long time</span>}
          {state}
        </span>
        <span className="muted small console-row-from">{from.words}</span>
      </button>
      <span className="console-row-buttons">
        <StopButtons c={c} className="small-button" />
        {c.status !== 'running' && (
          <button className="link small" onClick={() => onRemove(c.id)} title="Take this console off the list">Close</button>
        )}
      </span>
    </li>
  );
}

/** The list of every console: running ones first (long-running ones marked), then finished, then earlier ones. */
export function ConsolesList({ consoles = [], chats, archive, onOpen, onClose, toast, front = false, onFront }) {
  const [showEarlier, setShowEarlier] = useState(false);
  const now = useNow(consoles.some((c) => c.status === 'running'));
  const { running, recent, earlier } = consoleGroups(consoles, now);
  const remove = async (id) => {
    try {
      await api(`/api/consoles/${encodeURIComponent(id)}/close`, {});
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
  const row = (c) => <ConsoleRow key={c.id} c={c} now={now} chats={chats} archive={archive} onOpen={onOpen} onRemove={remove} />;
  return (
    <Window className={`consoles-list-win${front ? ' front' : ''}`} name="consoles" id="consoles-list" title="Consoles" onClose={onClose} flexBody
            onPointerDownCapture={onFront}>
      <h2>Consoles</h2>
      <p className="muted small">
        Each command you let Claude run opens in a console of its own. It keeps running when you close the chat or start
        a new one.
      </p>
      <div className="consoles-list">
        {!consoles.length && <p className="muted">No consoles yet. When you let Claude run a command in a chat, it shows here.</p>}
        {running.length > 0 && (
          <section>
            <h3>Running ({running.length})</h3>
            <ul className="console-rows">{running.map(row)}</ul>
          </section>
        )}
        {recent.length > 0 && (
          <section>
            <h3>Finished</h3>
            <ul className="console-rows">{recent.map(row)}</ul>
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
      {recent.length + earlier.length > 0 && (
        <div className="actions">
          <button onClick={removeFinished} title="Take every finished console off the list">Close all finished</button>
        </div>
      )}
    </Window>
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
 * One console in a window of its own: the command, where it came from (with a way back to that chat), its output as
 * it comes, what it made, and Stop or Close. `c` is the console from the live list (with only the end of its output);
 * the whole output is fetched once and then followed. `index` staggers several open consoles; the one last opened or
 * clicked (`front`, see `onFront`) is drawn over the others and the list.
 */
export function ConsoleWindow({ c, index = 0, chats, archive, onClose, onGoToChat, onRemove, front = false, onFront }) {
  const [output, setOutput] = useState(null);
  const [fetchError, setFetchError] = useState(null);
  const lastFetch = useRef(0);
  const pending = useRef(null);
  const now = useNow(c.status === 'running');

  // The whole output: fetched when the window opens, then followed from the live updates (fetched again, at most
  // every two seconds, when an update doesn't follow on, e.g. once the start of a very long output is cut off).
  const fetchAll = () => {
    clearTimeout(pending.current);
    const wait = Math.max(0, 2000 - (Date.now() - lastFetch.current));
    pending.current = setTimeout(() => {
      lastFetch.current = Date.now();
      api(`/api/consoles/${encodeURIComponent(c.id)}`)
        .then((res) => {
          setOutput(res.console.output ?? '');
          setFetchError(null);
        })
        .catch((err) => setFetchError(err.message));
    }, wait);
  };
  useEffect(() => () => clearTimeout(pending.current), []);
  useEffect(() => {
    if (output == null) {
      fetchAll();
      return;
    }
    const next = followOutput(output, c);
    if (next == null) fetchAll();
    else if (next !== output) setOutput(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.outputSize, c.tail, c.status]);

  const { state, tone } = consoleState(c, now);
  const from = consoleChat(c, chats, archive);
  const text = output ?? c.tail ?? '';
  const where = c.where === 'project' ? 'Runs in your project folder.' : c.where === 'copy' ? "Runs in the branch's own copy." : '';
  return (
    <Window className={`console-win ${tone}${front ? ' front' : ''}`} name={`console-${c.id}`} title={`Console: ${c.command}`} onClose={onClose}
            onPointerDownCapture={onFront} style={{ '--console-offset': `${(index % 6) * 26}px` }}>
      <h2>Console <span className={`console-state ${tone}`}>{c.status === 'running' && <span className="spinner" />}{state}</span></h2>
      <code className="console-command">{c.command}</code>
      <p className="muted small console-from">
        {from.words}.{where ? ` ${where}` : ''}{' '}
        {from.how !== 'gone' && (
          <button className="link small" onClick={() => onGoToChat(c)}>
            {from.how === 'closed' ? 'Open that chat again' : 'Go to that chat'}
          </button>
        )}
      </p>
      {c.password && c.status === 'running' && <PasswordBox c={c} />}
      {c.passwordCancelled && !c.password && <p className="muted small">You cancelled the password, so the command carried on without it.</p>}
      <div className="console-output-head small muted">
        Output ({outputLines(text)}{c.truncated ? ', only the end is kept' : ''})
        {fetchError && <span className="error small"> · {fetchError}</span>}
      </div>
      <OutputBox text={text} live={c.status === 'running'} className="console-output" />
      <Pictures c={c} />
      <div className="actions">
        <StopButtons c={c} />
        {c.status !== 'running' && (
          <button onClick={() => onRemove(c.id)} title="Take this console off the list of consoles">Close console</button>
        )}
      </div>
    </Window>
  );
}
