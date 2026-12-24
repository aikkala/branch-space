import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, JOB_OUTPUT_EVENT } from './api.js';
import { JobScreen, outputFits, styleLook } from './jobScreen.js';
import { canTerminal } from './jobView.js';
import { draggedHeight, fitHeight, heldSpace, keepHeight, keptHeight } from './outputHeight.js';

/**
 * The output of job `jobId` (a command approved in the chat, see server/chatJobs.js), as its terminal showed it: with
 * colours, and progress bars redrawn in place. It fetches the end of what the job printed so far, then adds what it
 * prints next as it comes (JOB_OUTPUT_EVENT); it follows new lines unless the person scrolled up to read. `fallback`:
 * plain text to show when the job's output isn't kept any more. It is tall by default (growing with what is printed),
 * and the person can drag its bottom edge to make it taller or shorter (remembered for every job's output); `fill`: it
 * fills the space it is given instead (the Console's "Expand"), `big`: the same in the bigger window, without the edge.
 * `half`: it is in one half of a split Console, which has a remembered height of its own (see outputHeight.js).
 * In a Console tab, without a dragged height, it is made no taller than the room left in the tab (see fitHeight), so
 * it opens with its last lines in sight. When it holds more than it shows, a line over it says which way the rest is
 * ("↑ Earlier lines above", "↓ Later lines below"), and goes there when pressed.
 */
export function JobOutput({ jobId, running, big = false, fill = false, half = false, fallback = '' }) {
  const screen = useRef(null);
  const end = useRef(null);
  const queue = useRef([]);
  const box = useRef(null);
  const follow = useRef(true);
  const tall = useRef(null); // the box's height when its size was last looked at
  const [, setVersion] = useState(0);
  const [missing, setMissing] = useState(false);
  const view = half ? 'half' : 'full';
  const [kept, setKept] = useState(() => ({ view, height: keptHeight(view) }));
  // (The Console was split or unsplit: the height that goes with how it is now.)
  if (kept.view !== view) setKept({ view, height: keptHeight(view) });
  const { height } = kept;
  const setHeight = (h) => setKept({ view, height: h });
  const frame = useRef(0);
  const [fit, setFit] = useState(null); // the most it may be to fit into the Console tab it is in (see fitHeight)
  // Whether it holds more than it shows (`over`), and whether it is scrolled away from its first line (`above`).
  const [scroll, setScroll] = useState({ over: false, above: false });
  const seeScroll = (el) => {
    const next = { over: el.scrollHeight - el.clientHeight > 2, above: el.scrollTop > 2 };
    setScroll((old) => (old.over === next.over && old.above === next.above ? old : next));
  };

  useEffect(() => {
    let gone = false;
    const redraw = () => {
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (!gone) setVersion((v) => v + 1);
      });
    };
    const load = async () => {
      end.current = null;
      try {
        const out = await api(`/api/chat-jobs/${encodeURIComponent(jobId)}/output`);
        if (gone) return;
        screen.current = new JobScreen().write(out.text ?? '');
        end.current = out.end ?? 0;
        setMissing(false);
        const waiting = queue.current;
        queue.current = [];
        for (const d of waiting) take(d);
      } catch {
        if (!gone) setMissing(true);
      }
      redraw();
    };
    const take = ({ at, data }) => {
      const fits = outputFits(end.current, at, data.length);
      if (fits === 'wait') return queue.current.push({ at, data });
      if (fits === 'skip') return undefined;
      if (fits === 'reload') return load();
      screen.current.write(fits === 'part' ? data.slice(end.current - at) : data);
      end.current = at + data.length;
      return redraw();
    };
    const listen = (e) => {
      if (e.detail?.id === jobId) take(e.detail);
    };
    screen.current = new JobScreen();
    queue.current = [];
    window.addEventListener(JOB_OUTPUT_EVENT, listen);
    load();
    return () => {
      gone = true;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      window.removeEventListener(JOB_OUTPUT_EVENT, listen);
    };
  }, [jobId]);

  const s = screen.current;
  const empty = !s || s.version === 0;
  useLayoutEffect(() => {
    const el = box.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
    if (el) seeScroll(el);
  });
  const sized = !big && !fill;
  // (In a Console tab: no taller than the room left in it, so its end is in sight; the tab's size changes it again.)
  useLayoutEffect(() => {
    const el = box.current;
    const tab = el && sized && !half && !height ? el.closest('.console-tab') : null;
    if (!tab) {
      setFit(null);
      return undefined;
    }
    const measure = (first) => {
      const wrap = el.parentElement;
      const st = getComputedStyle(tab);
      let below = (parseFloat(st.paddingBottom) || 0) + (parseFloat(st.borderBottomWidth) || 0) + (wrap.querySelector('.job-output-grip')?.offsetHeight ?? 0);
      // (What comes right under it, such as the answer box, stays in sight too; the files it made may run on below.)
      for (let n = wrap.nextElementSibling; n; n = n.nextElementSibling) if (!n.matches('.msg-made')) below += n.offsetHeight;
      const f = fitHeight({ top: el.getBoundingClientRect().top, bottom: tab.getBoundingClientRect().bottom, below });
      setFit(f.height);
      if (first && f.scrollBy) tab.scrollTop += f.scrollBy;
    };
    measure(true);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure(false));
    watch?.observe(tab);
    return () => watch?.disconnect();
  }, [jobId, empty, sized, half, height, scroll.over]);
  // (Its size changes, with the window or the Console's divider: new lines stay in sight, unless scrolled up to read.)
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => {
      tall.current = el.clientHeight;
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // (Dragging the bottom edge: the output follows the pointer, and keeps that height. A press without moving keeps nothing.)
  const drag = (e) => {
    const el = box.current;
    if (!el || e.button > 0) return;
    e.preventDefault();
    const grip = e.currentTarget;
    const wrap = grip.parentElement;
    const tab = half ? el.closest('.console-tab') : null;
    const scrolled = tab?.scrollTop ?? 0;
    const below = tab ? tab.scrollHeight - tab.clientHeight - scrolled : 0;
    const from = e.clientY;
    const start = el.getBoundingClientRect().height;
    let now = null;
    try {
      grip.setPointerCapture?.(e.pointerId);
    } catch {
      /* (followed without it) */
    }
    const move = (ev) => {
      if (now == null && ev.clientY === from) return;
      now = draggedHeight(start, ev.clientY - from);
      wrap.style.paddingBottom = `${heldSpace(start - now, scrolled, below)}px`;
      setHeight(now);
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      wrap.style.paddingBottom = '';
      if (now != null) keepHeight(view, now);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  };
  return (
    <div className={`job-output-wrap${fill ? ' fill' : ''}${big ? ' big' : ''}${sized && height ? ' sized' : ''}`}>
      {/* (It holds more than it shows: which way the rest is, and a jump there.) */}
      {scroll.over && !empty && (
        <div className="job-output-more small">
          {scroll.above
            ? <button type="button" className="link" title="Earlier lines are above: go back to the first line" onClick={() => { if (box.current) box.current.scrollTop = 0; }}>↑ Earlier lines above</button>
            : <button type="button" className="link" title="Later lines are below: go to the last line" onClick={() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }}>↓ Later lines below</button>}
        </div>
      )}
      <pre
        ref={box}
        className={`run-output job-output${big ? ' big' : ''}${fill ? ' fill' : ''}`}
        style={sized && height ? { height, maxHeight: 'none' } : sized && fit ? { maxHeight: `min(70vh, 640px, ${fit}px)` } : undefined}
        onScroll={(e) => {
          const el = e.currentTarget;
          seeScroll(el);
          // (It just changed size, as when a picture under it came in: that isn't the person scrolling up.)
          if (tall.current != null && tall.current !== el.clientHeight) return;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {s?.dropped > 0 && <span className="muted job-output-dropped">(earlier output is in the job's saved output)</span>}
        {empty
          ? (missing && fallback ? fallback : running ? 'Nothing yet…' : missing ? 'Its output isn\'t kept any more.' : 'It printed nothing.')
          : s.lines.map((l, i) => <ScreenLine key={i + s.dropped} line={l} v={l.v} screen={s} last={i === s.lines.length - 1} />)}
      </pre>
      {sized && (
        <div className="job-output-grip" role="separator" aria-orientation="horizontal" aria-label="Drag to make the output taller or shorter"
             title="Drag to make the output taller or shorter (double-click: back to the usual height)"
             onPointerDown={drag}
             onDoubleClick={() => {
               setHeight(null);
               keepHeight(view, null);
             }} />
      )}
    </div>
  );
}


/** One line of a job's output (drawn again only when it changed: `v`). */
const ScreenLine = memo(function ScreenLine({ line, screen, last }) {
  const parts = screen.segments(line);
  return (
    <span className="job-line">
      {parts.map((p, i) => {
        const { className, css } = styleLook(p.style);
        return className || Object.keys(css).length ? <span key={i} className={className || undefined} style={css}>{p.text}</span> : p.text;
      })}
      {!last && '\n'}
    </span>
  );
}, (a, b) => a.line === b.line && a.v === b.v && a.last === b.last);

/** How long the answer box stays after the job stopped waiting, so it doesn't flicker while the job takes the answer. */
const LINGER_MS = 1500;

/**
 * Whether the person is in the middle of typing somewhere else on the page (a message to Claude, say): the answer box
 * then doesn't take their typing away (an empty box that merely has the focus doesn't count). One in the Console's other
 * half never takes it: the person is busy in the active half (see ConsoleSplit.jsx), maybe about to answer a job there.
 */
function typingElsewhere(own) {
  if (own?.closest('.console-half.other')) return true;
  const el = document.activeElement;
  if (!el || el === document.body || own?.contains(el)) return false;
  if (el.isContentEditable) return !!el.textContent;
  return ['INPUT', 'TEXTAREA'].includes(el.tagName) && !!el.value;
}

/**
 * Typing to a running job (`job`), answering its question: a y/n, a name, or the password sudo asks for. The answer
 * box shows only when the job seems to wait for something to be typed (see seemsWaiting in server/chatJobs.js) or asks
 * for a password, with its question (its last line) above it, and is ready to type in (unless the person is typing
 * somewhere else). Otherwise a quiet "Type to it" link opens the same box, for when that isn't noticed (only for a job that doesn't run in a
 * terminal, see canTerminal: one that does is typed to in its Terminal view). What is typed
 * goes to the job only: it is never kept in its output or given to Claude. An answer shows as typed while typing; a
 * password shows as dots. `quiet`: the job shows its Terminal view, where the person types to it directly: the box then
 * comes up by itself only for a password.
 */
export function JobInput({ job, quiet = false }) {
  const [text, setText] = useState('');
  const [manual, setManual] = useState(false);
  const [linger, setLinger] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const form = useRef(null);
  const box = useRef(null);
  const running = job?.status === 'running';
  const asks = running && !!job?.password;
  // (`quiet`: the job is in its Terminal view, typed to there, so only a password still brings the box up by itself.)
  const need = running && (asks || (!quiet && !!job?.waiting));
  const question = asks ? job.password.prompt : job?.waiting?.question ?? '';
  // (It asks: the box shows and is ready to type in; once it stops asking, it stays a moment longer.)
  useEffect(() => {
    if (need) {
      setLinger(true);
      // (After this render, once the box is there: brought into sight, and ready to type in.)
      const t = setTimeout(() => {
        form.current?.scrollIntoView?.({ block: 'nearest' });
        if (!typingElsewhere(form.current)) box.current?.focus({ preventScroll: true });
      }, 0);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => setLinger(false), LINGER_MS);
    return () => clearTimeout(t);
  }, [need]);
  useEffect(() => {
    if (manual) box.current?.focus();
  }, [manual]);
  if (!running) return null;
  const shown = need || linger || manual || text !== '';
  if (!shown) {
    // (A job with a Terminal view is typed to there, which does it better: no link for it. The box above still comes up
    // by itself when it seems to wait for an answer, and always for a password.)
    if (canTerminal(job)) return null;
    return (
      <button type="button" className="link small job-type-link" onClick={() => setManual(true)}
              title="Type something to this command, as if in a terminal (for when it waits for an answer and the box didn't show)">
        Type to it
      </button>
    );
  }
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const typed = text;
    setText('');
    try {
      await api(`/api/chat-jobs/${encodeURIComponent(job.id)}/input`, { text: typed });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      ref={form}
      className={`job-input${asks ? ' asks' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <span className="job-input-ask small" role={need ? 'status' : undefined}>
        {asks
          ? <>It asks for {question ? <q>{question}</q> : 'a password'}: type it here. It won't be shown or saved, and Claude never sees it.</>
          : need && question
            ? <>It seems to wait for an answer: <q>{question}</q></>
            : need ? 'It seems to wait for an answer.' : 'Type to the command:'}
      </span>
      <div className="job-input-row">
        <input
          ref={box}
          type={asks ? 'password' : 'text'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && manual && !need) {
              e.preventDefault();
              setText('');
              setManual(false);
            }
          }}
          placeholder={asks ? 'Password' : 'Your answer, then Enter'}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={asks ? 'Password for the running command' : 'Answer for the running command'}
        />
        <button type="submit" className="msg-build" disabled={busy} title="Send this to the command, as if typed and Enter pressed">Send</button>
        {manual && !need && (
          <button type="button" className="link small" onClick={() => {
            setText('');
            setManual(false);
          }} title="Put the box away">Close</button>
        )}
      </div>
      {!asks && <span className="muted small">What you type goes only to this command: it isn't kept in its output, and Claude never sees it.</span>}
      {error && <span className="error small">{error}</span>}
    </form>
  );
}
