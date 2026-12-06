import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api, projectIdFromPath } from './api.js';
import { usePhone } from './Window.jsx';
import { TERMINAL_KEYS, fullEndedWords, fullTerminalUrl } from './consoles.js';

// A console's full terminal: a real terminal (drawn by xterm.js) connected to the person's shell on the computer (see
// server/pty.js), for programs that need one: full-screen ones (vim, top, less) and ones that ask on the keyboard
// (ssh, su). Loaded only when first opened, so the page stays light for everyone else.

/** The terminal's colours, from the console's (so it follows the theme). */
function themeOf(el) {
  const css = getComputedStyle(el);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  const background = v('--c-console-bg', '#0a0d18');
  return {
    background,
    foreground: v('--c-console-you-output', '#e2f3ff'),
    cursor: v('--c-console-you', '#7dd3fc'),
    cursorAccent: background,
    selectionBackground: v('--c-fullterm-selection', 'rgba(125, 211, 252, 0.3)'),
  };
}

/**
 * The full terminal of console `t`. `run`: a command to type into it if it opens just now (a program the person typed
 * into the input line that needs a real terminal); `onRunUsed` is called once it was sent. `onBack` goes back to the
 * console's own view (the terminal stays open).
 */
export default function FullTerminal({ t, run = null, onRunUsed, onBack, toast }) {
  const box = useRef(null);
  const socket = useRef(null);
  const [state, setState] = useState({ phase: 'connecting' }); // connecting, open, ended, error or lost
  const [round, setRound] = useState(0); // a new terminal after the last one ended
  const [skipped, setSkipped] = useState(null);
  const phone = usePhone();
  const pending = useRef(run);
  pending.current = run;

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: phone ? 12 : 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: themeOf(el),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      /* not laid out yet: the default size until it is */
    }
    // (Keys typed here are the terminal's: Escape in vim mustn't also close a window of the page.)
    const keep = (e) => e.stopPropagation();
    el.addEventListener('keydown', keep);
    const command = pending.current;
    if (command) onRunUsed?.();
    setState({ phase: 'connecting' });
    setSkipped(null);
    const ws = new WebSocket(fullTerminalUrl({ project: projectIdFromPath(), t, cols: term.cols, rows: term.rows, run: command }));
    socket.current = ws;
    const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
    let over = false;
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        if (msg.replay) term.write(msg.replay);
        setSkipped(msg.skipped ?? null);
        setState({ phase: 'open' });
        // (Back to a terminal already open: what runs in it draws its screen again, at this size.)
        if (!msg.fresh) send({ type: 'redraw', cols: term.cols, rows: term.rows });
        else if (msg.cols !== term.cols || msg.rows !== term.rows) send({ type: 'resize', cols: term.cols, rows: term.rows });
        term.focus();
      } else if (msg.type === 'output') {
        term.write(msg.data);
      } else if (msg.type === 'exit') {
        over = true;
        setState({ phase: 'ended', code: msg.code });
      } else if (msg.type === 'error') {
        over = true;
        setState({ phase: 'error', message: msg.message });
      }
    };
    ws.onclose = () => {
      if (!over) setState((s) => (s.phase === 'ended' || s.phase === 'error' ? s : { phase: 'lost' }));
    };
    const typed = term.onData((data) => send({ type: 'input', data }));
    const resized = term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));
    const watch = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* hidden for now */
      }
    });
    watch.observe(el);
    return () => {
      watch.disconnect();
      typed.dispose();
      resized.dispose();
      el.removeEventListener('keydown', keep);
      ws.onclose = null;
      ws.close();
      socket.current = null;
      term.dispose();
    };
    // (A new connection only for another console, or a new terminal after one ended.)
  }, [t.id, t.branch, round]);

  const key = (data) => {
    const ws = socket.current;
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'input', data }));
    box.current?.querySelector('textarea')?.focus();
  };
  const end = async () => {
    const ws = socket.current;
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'end' }));
    else if (t.id) {
      try {
        await api('/api/terminals/full-end', { id: t.id });
      } catch (err) {
        toast?.(err.message, 'error');
      }
    }
  };
  const live = state.phase === 'open' || state.phase === 'connecting';
  return (
    <div className="fullterm">
      <div className="fullterm-bar small">
        <span className="fullterm-title" title="A real terminal running your own shell, for programs that need one (vim, top, ssh asking for a password). It stays open when you go back to the console or close the page, until you end it or type exit.">
          Full terminal
        </span>
        <span className="muted" title="What happens in the full terminal is never shown to Claude, also when Claude may see what you run in the console.">Claude doesn't see this</span>
        <span className="term-buttons">
          {live && <button type="button" className="link small" onClick={end} title="End this terminal and everything running in it, as closing a terminal window would">End</button>}
          <button type="button" className="link small" onClick={onBack} title="Back to the console's commands and Claude's steps. The terminal stays open.">Back to the console</button>
        </span>
      </div>
      {skipped && (
        <p className="fullterm-note small" role="note">
          A full terminal was already open here, so <code>{skipped}</code> wasn't typed into it (something else may be running there). Type it in yourself when it's ready.
        </p>
      )}
      <div className="fullterm-screen" ref={box} onPointerDown={() => box.current?.querySelector('textarea')?.focus()} />
      {state.phase === 'connecting' && <p className="fullterm-note small"><span className="spinner" />Opening the terminal…</p>}
      {state.phase !== 'open' && state.phase !== 'connecting' && (
        <p className={`fullterm-note small${state.phase === 'error' ? ' error' : ''}`} role="status">
          {state.phase === 'ended' && fullEndedWords(state.code)}
          {state.phase === 'error' && state.message}
          {state.phase === 'lost' && 'The connection to the terminal was lost (the app may have restarted).'}
          {' '}
          <button type="button" className="link small" onClick={() => setRound((n) => n + 1)}>{state.phase === 'lost' ? 'Connect again' : 'Open a new one'}</button>
          {' · '}
          <button type="button" className="link small" onClick={onBack}>Back to the console</button>
        </p>
      )}
      {phone && live && (
        <div className="fullterm-keys" role="toolbar" aria-label="Keys a phone's keyboard lacks">
          {TERMINAL_KEYS.map((k) => (
            <button key={k.label} type="button" className="small-button" title={k.title} onPointerDown={(e) => e.preventDefault()} onClick={() => key(k.data)}>{k.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
