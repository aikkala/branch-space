import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, JOB_OUTPUT_EVENT } from './api.js';
import { JobScreen, outputFits, styleLook } from './jobScreen.js';

/**
 * The output of job `jobId` (a command approved in the chat, see server/chatJobs.js), as its terminal showed it: with
 * colours, and progress bars redrawn in place. It fetches the end of what the job printed so far, then adds what it
 * prints next as it comes (JOB_OUTPUT_EVENT); it follows new lines unless the person scrolled up to read. `fallback`:
 * plain text to show when the job's output isn't kept any more.
 */
export function JobOutput({ jobId, running, big = false, fallback = '' }) {
  const screen = useRef(null);
  const end = useRef(null);
  const queue = useRef([]);
  const box = useRef(null);
  const follow = useRef(true);
  const [, setVersion] = useState(0);
  const [missing, setMissing] = useState(false);
  const frame = useRef(0);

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
  });
  return (
    <pre
      ref={box}
      className={`run-output job-output${big ? ' big' : ''}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {s?.dropped > 0 && <span className="muted job-output-dropped">(earlier output is in the job's saved output)</span>}
      {empty
        ? (missing && fallback ? fallback : running ? 'Nothing yet…' : missing ? 'Its output isn\'t kept any more.' : 'It printed nothing.')
        : s.lines.map((l, i) => <ScreenLine key={i + s.dropped} line={l} v={l.v} screen={s} last={i === s.lines.length - 1} />)}
    </pre>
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

/**
 * The line where the person types to a running job (`job`), answering its question: a y/n, or the password sudo asks
 * for. When the job asks for a password (or the person ticks "Hide what I type"), what is typed shows as dots and goes
 * to the job only: it is never shown in the card, kept or given to Claude. "No more input" is Ctrl+D in a terminal.
 */
export function JobInput({ job }) {
  const [text, setText] = useState('');
  const [hide, setHide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const asks = !!job?.password;
  const hidden = hide || asks;
  // (Asked for a password: the box is ready for it.)
  useEffect(() => {
    if (asks) box.current?.focus();
  }, [asks]);
  if (!job || job.status !== 'running') return null;
  const send = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const typed = text;
    setText('');
    try {
      await api(`/api/chat-jobs/${encodeURIComponent(job.id)}/input`, { text: typed, hidden });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const noMore = async () => {
    setError(null);
    try {
      await api(`/api/chat-jobs/${encodeURIComponent(job.id)}/input-end`, {});
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <form
      className={`job-input${asks ? ' asks' : ''}`}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      {asks && <span className="job-input-ask small" role="alert">It asks for {job.password.prompt ? <q>{job.password.prompt}</q> : 'a password'}: type it here. It won't be shown or saved, and Claude never sees it.</span>}
      <div className="job-input-row">
        <input
          ref={box}
          type={hidden ? 'password' : 'text'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={asks ? 'Password' : 'Type an answer for it, then Enter'}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={hidden ? 'Hidden answer for the running command' : 'Answer for the running command'}
        />
        <button type="submit" className="msg-build" disabled={busy} title="Send this to the command, as if typed and Enter pressed">Send</button>
      </div>
      <div className="job-input-row small">
        <label className="muted" title="What you type shows as dots, and is never shown in the chat, saved or given to Claude">
          <input type="checkbox" checked={hidden} disabled={asks} onChange={(e) => setHide(e.target.checked)} /> Hide what I type
        </label>
        <button type="button" className="link small" onClick={noMore} title="Tell the command nothing more will be typed (Ctrl+D in a terminal)">No more input</button>
      </div>
      {error && <span className="error small">{error}</span>}
    </form>
  );
}
