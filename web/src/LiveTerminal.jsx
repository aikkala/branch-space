import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { apiUrl, projectIdFromPath } from './api.js';
import { usePhone } from './Window.jsx';
import { TERMINAL_KEYS, consoleFilePath, fullEndedWords, fullTerminalUrl } from './consoles.js';
import { ReplayGate, Transcript, endWords, findUrls, linkTarget } from './termBlocks.js';

// A console as a real terminal (see server/shell.js): the person's own shell, drawn by xterm.js and shared with
// Claude's approved commands, which Branch Space types into it while it is free. Loaded only when a console is shown.
//
// Over the terminal sits a thin margin (the gutter) with a coloured bar beside each command block, in the colour of
// who ran it (Claude's or the person's), and, once it ended, a fold button. The command lines themselves are coloured
// the same way; output keeps its own colours. Folding rebuilds the view with the block's output swapped for one
// summary line (see termBlocks.js for why that is sturdy). Web addresses in the terminal, and the pages a command made,
// are links that open beside the console (`onOpenPage`); pictures a command made go to the chat.

/** A CSS colour variable of the page (for the terminal's own colours), or `fallback`. */
function cssVar(el, name, fallback) {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

function themeOf(el) {
  const background = cssVar(el, '--c-console-bg', '#0a0d18');
  return {
    background,
    foreground: cssVar(el, '--c-console-text', '#c9d1e8'),
    cursor: cssVar(el, '--c-term-you', '#2dd4bf'),
    cursorAccent: background,
    selectionBackground: cssVar(el, '--c-fullterm-selection', 'rgba(125, 211, 252, 0.3)'),
  };
}

/** The terminal's rows, in pixels on the page: { top, height } of its screen inside the box. */
function screenBox(term) {
  const screen = term.element?.querySelector('.xterm-screen');
  if (!screen) return null;
  return { top: screen.offsetTop, height: screen.clientHeight / term.rows };
}

/**
 * Console `t`'s real terminal. `onOpenPage({ url, title })` opens a web page beside the console.
 */
export default function LiveTerminal({ t, toast, onOpenPage }) {
  const box = useRef(null);
  const termRef = useRef(null);
  const socket = useRef(null);
  const transcript = useRef(null);
  const folded = useRef(new Set());
  const marks = useRef(new Map()); // block key -> { top, end, endX } markers in the terminal
  const rebuildRef = useRef(null); // writes the whole view again (see rebuild)
  const [state, setState] = useState({ phase: 'connecting' });
  const [round, setRound] = useState(0);
  const [gutter, setGutter] = useState([]);
  const phone = usePhone();
  const openPage = useRef(onOpenPage);
  openPage.current = onOpenPage;

  /** Where each block shows now, for the margin (only those on screen). */
  const layout = useCallback(() => {
    const term = termRef.current;
    const tr = transcript.current;
    if (!term || !tr) return;
    const buf = term.buffer.active;
    const dims = screenBox(term);
    if (!dims || buf.type === 'alternate') {
      setGutter([]);
      return;
    }
    const rows = [];
    const blocks = tr.blocks;
    blocks.forEach((b, i) => {
      const m = marks.current.get(b.key);
      if (!m?.top || m.top.isDisposed || m.top.line < 0) return;
      let last;
      if (b.end == null) last = buf.baseY + buf.cursorY;
      else if (m.end && !m.end.isDisposed && m.end.line >= 0) last = m.end.line - (m.endX === 0 ? 1 : 0);
      else {
        const next = marks.current.get(blocks[i + 1]?.key);
        last = next?.top && !next.top.isDisposed ? next.top.line - 1 : m.top.line;
      }
      last = Math.max(m.top.line, last);
      const from = m.top.line - buf.viewportY;
      const to = last - buf.viewportY;
      if (to < 0 || from >= term.rows) return;
      rows.push({
        key: b.key, who: b.who, top: dims.top + Math.max(0, from) * dims.height, height: (Math.min(term.rows - 1, to) - Math.max(0, from) + 1) * dims.height,
        rowHeight: dims.height, startsHere: from >= 0, foldable: Transcript.foldable(b), folded: folded.current.has(b.key),
        failed: b.end != null && b.code != null && b.code !== 0 && b.code !== 130, title: blockTitle(b),
      });
    });
    setGutter(rows);
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: phone ? 12 : 13,
      cursorBlink: true,
      scrollback: 10000,
      theme: themeOf(el),
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: (_e, uri) => openLink(uri),
      },
    });
    termRef.current = term;
    const tr = new Transcript({ colours: { claude: cssVar(el, '--c-term-claude', '#c4a5ff'), you: cssVar(el, '--c-term-you', '#2dd4bf') } });
    transcript.current = tr;
    folded.current = new Set();
    marks.current = new Map();
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      /* not laid out yet */
    }

    function openLink(uri) {
      const target = linkTarget(uri);
      if (target?.kind === 'file') openPage.current?.({ url: apiUrl(consoleFilePath(target.run, { path: target.path, mtime: Date.now() })), title: target.path });
      else if (target?.kind === 'web') openPage.current?.({ url: target.url, title: target.url });
    }

    // The markers, as the terminal reads them: where each block starts and ends in its lines (for the margin).
    let top = null;
    const osc133 = term.parser.registerOscHandler(133, (data) => {
      const [kind, ...rest] = data.split(';');
      if (kind === 'A') {
        // (A prompt where nothing ran: its marker isn't needed.)
        if (top && ![...marks.current.values()].some((m) => m.top === top)) top.dispose();
        top = term.registerMarker(0);
      } else if (kind === 'C') {
        const run = rest.map((p) => p.split('=')).find((p) => p[0] === 'run')?.[1];
        const key = run || tr.blocks.at(-1)?.key;
        if (key) marks.current.set(key, { top: top ?? term.registerMarker(0), end: null, endX: 0 });
      } else if (kind === 'D') {
        const last = [...marks.current.values()].at(-1);
        if (last && !last.end) {
          last.end = term.registerMarker(0);
          last.endX = term.buffer.active.cursorX;
        }
      }
      return true;
    });
    const osc633 = term.parser.registerOscHandler(633, () => true);
    // Web addresses a program prints (a server's "Listening on http://localhost:3000") are links too.
    // (A long address wraps onto the next rows: the rows of one line are read together.)
    const links = term.registerLinkProvider({
      provideLinks(y, callback) {
        const buf = term.buffer.active;
        let first = y - 1;
        while (first > 0 && buf.getLine(first)?.isWrapped) first--;
        let last = y - 1;
        while (buf.getLine(last + 1)?.isWrapped) last++;
        const cols = term.cols;
        let text = '';
        for (let i = first; i <= last; i++) text += buf.getLine(i)?.translateToString(i === last) ?? '';
        const at = (i) => ({ x: (i % cols) + 1, y: first + Math.floor(i / cols) + 1 });
        callback(findUrls(text)
          .map(({ url, index }) => ({ url, start: at(index), end: at(index + url.length - 1) }))
          .filter((l) => l.start.y <= y && l.end.y >= y)
          .map(({ url, start, end }) => ({
            range: { start, end },
            text: url,
            decorations: { underline: true, pointerCursor: true },
            activate: () => openLink(url),
          })));
      },
    });

    const keep = (e) => e.stopPropagation();
    el.addEventListener('keydown', keep);
    setState({ phase: 'connecting' });
    const ws = new WebSocket(fullTerminalUrl({ project: projectIdFromPath(), t, cols: term.cols, rows: term.rows }));
    socket.current = ws;
    const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
    const gate = new ReplayGate();
    let frame = 0;
    const relayout = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        layout();
      });
    };
    /** Write the whole view again (opened, cleared, or a block folded): the long blocks start folded. */
    const rebuild = (replay, { autoFold = false } = {}) => {
      if (replay != null) {
        tr.reset();
        tr.push(replay);
      }
      if (autoFold) folded.current = tr.longBlocks();
      marks.current = new Map();
      top = null;
      term.reset();
      // (Old questions programs asked the terminal are in the kept text: their answers mustn't reach the shell again.)
      gate.hold();
      term.write(tr.render(folded.current, { cols: term.cols }), () => {
        gate.release();
        relayout();
      });
    };
    rebuildRef.current = rebuild;
    let over = false;
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        rebuild(msg.replay ?? '', { autoFold: true });
        setState({ phase: msg.ended ? 'ended' : 'open' });
        if (!msg.fresh) send({ type: 'redraw', cols: term.cols, rows: term.rows });
        else if (msg.cols !== term.cols || msg.rows !== term.rows) send({ type: 'resize', cols: term.cols, rows: term.rows });
      } else if (msg.type === 'output') {
        const { show } = tr.push(msg.data);
        term.write(show, relayout);
      } else if (msg.type === 'reset') {
        folded.current = new Set();
        rebuild(msg.replay ?? '');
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
    const typed = term.onData((data) => {
      if (gate.pass(data)) send({ type: 'input', data });
    });
    const resized = term.onResize(({ cols, rows }) => {
      send({ type: 'resize', cols, rows });
      relayout();
    });
    const scrolled = term.onScroll(relayout);
    const rendered = term.onRender(relayout);
    const watch = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* hidden for now */
      }
      relayout();
    });
    watch.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      typed.dispose();
      resized.dispose();
      scrolled.dispose();
      rendered.dispose();
      osc133.dispose();
      osc633.dispose();
      links.dispose();
      el.removeEventListener('keydown', keep);
      ws.onclose = null;
      ws.close();
      socket.current = null;
      termRef.current = null;
      rebuildRef.current = null;
      term.dispose();
    };
    // (A new connection only for another console, or a new terminal after one ended.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.id, t.branch, round]);

  /** Fold or unfold block `key`, keeping it in view. */
  const toggle = (key) => {
    const term = termRef.current;
    if (!term) return;
    if (term.buffer.active.type === 'alternate') {
      toast?.('Folding works again once the full-screen program in this console ends.', 'info');
      return;
    }
    const next = new Set(folded.current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    folded.current = next;
    const atBottom = term.buffer.active.viewportY >= term.buffer.active.baseY;
    rebuildRef.current?.(null);
    // (Scrolled to the block, unless the person was following along at the bottom.)
    term.write('', () => {
      const m = marks.current.get(key);
      if (!atBottom && m?.top && !m.top.isDisposed) term.scrollToLine(Math.max(0, m.top.line - 2));
      else term.scrollToBottom();
      layout();
      term.focus();
    });
  };
  const foldAll = (fold) => {
    const term = termRef.current;
    const tr = transcript.current;
    if (!term || !tr) return;
    if (term.buffer.active.type === 'alternate') return;
    folded.current = fold ? new Set(tr.blocks.filter((b) => Transcript.foldable(b)).map((b) => b.key)) : new Set();
    rebuildRef.current?.(null);
    term.write('', () => {
      term.scrollToBottom();
      layout();
    });
  };

  const key = (data) => {
    const ws = socket.current;
    if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'input', data }));
    box.current?.querySelector('textarea')?.focus();
  };
  const live = state.phase === 'open' || state.phase === 'connecting';
  const anyFoldable = transcript.current?.blocks.some((b) => Transcript.foldable(b));
  return (
    <div className="fullterm liveterm">
      <div className="liveterm-wrap">
        <div className="liveterm-gutter" aria-hidden={!gutter.length}>
          {gutter.map((g) => (
            <div key={g.key} className={`liveterm-block ${g.who}${g.failed ? ' failed' : ''}`} style={{ top: g.top, height: g.height }} title={g.title}>
              {g.foldable && (
                <button type="button" className="liveterm-fold" style={{ height: g.rowHeight, lineHeight: `${g.rowHeight}px` }}
                        onClick={() => toggle(g.key)} title={g.folded ? 'Show this command\'s output again' : 'Fold this command\'s output into one line'}
                        aria-label={g.folded ? 'Unfold the output' : 'Fold the output'} aria-expanded={!g.folded}>
                  {g.folded ? '▸' : '▾'}
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="fullterm-screen liveterm-screen" ref={box} onPointerDown={() => box.current?.querySelector('textarea')?.focus()} />
      </div>
      {state.phase === 'connecting' && <p className="fullterm-note small"><span className="spinner" />Opening the terminal…</p>}
      {!live && (
        <p className={`fullterm-note small${state.phase === 'error' ? ' error' : ''}`} role="status">
          {state.phase === 'ended' && (t.gone ? 'This is what the console showed last.' : fullEndedWords(state.code))}
          {state.phase === 'error' && state.message}
          {state.phase === 'lost' && 'The connection to the terminal was lost (the app may have restarted).'}
          {!t.gone && (
            <>
              {' '}
              <button type="button" className="link small" onClick={() => setRound((n) => n + 1)}>{state.phase === 'lost' ? 'Connect again' : 'Open a new one'}</button>
            </>
          )}
        </p>
      )}
      {anyFoldable && live && (
        <p className="liveterm-tools small">
          <button type="button" className="link small" onClick={() => foldAll(true)} title="Fold every finished command's output into one line each">Fold all</button>
          {' · '}
          <button type="button" className="link small" onClick={() => foldAll(false)}>Unfold all</button>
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

/** What a block's bar in the margin says when pointed at. */
function blockTitle(b) {
  const who = b.who === 'claude' ? 'Claude ran this' : 'You ran this';
  if (b.end == null) return `${who} · still running`;
  return `${who} · ${endWords(b)} · ${b.lines} ${b.lines === 1 ? 'line' : 'lines'} of output`;
}
