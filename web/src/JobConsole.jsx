import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, CONSOLE_EVENT } from './api.js';
import { applyConsole, emptyConsole, outputPreview, runningStep, stepCount } from './jobConsole.js';

const OPEN_KEY = 'branch-space.console-open';
const CUT_NOTE = '(earlier output cut)';

/**
 * The branch panel's console: what Claude ran during the branch's latest job and what it printed, newest at the
 * bottom. It follows along by itself unless the person scrolled up. Folded away by default (remembered).
 */
export function JobConsole({ branch, job }) {
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) === '1');
  const [view, setView] = useState(null);
  const [error, setError] = useState(null);
  const box = useRef(null);
  const stick = useRef(true); // scrolled to the bottom: keep following
  const current = useRef(null);
  current.current = view;

  const load = useCallback(() => {
    api(`/api/console?branch=${encodeURIComponent(branch)}`)
      .then((v) => {
        setView({ ...emptyConsole(v.jobId), ...v });
        setError(null);
      })
      .catch((e) => setError(e.message));
  }, [branch]);

  // Load when opened, for another branch or job, and once the job has ended (its last output is in).
  const running = job?.status === 'running';
  useEffect(() => {
    if (open) load();
  }, [open, load, job?.id, running]);

  useEffect(() => {
    if (!open) return undefined;
    const on = (ev) => {
      const msg = ev.detail;
      if (msg?.branch !== branch) return;
      const next = applyConsole(current.current, msg);
      if (next) setView(next);
      else load();
    };
    window.addEventListener(CONSOLE_EVENT, on);
    return () => window.removeEventListener(CONSOLE_EVENT, on);
  }, [open, branch, load]);

  useEffect(() => {
    stick.current = true;
  }, [branch]);

  // Follow along at the bottom, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [view, open]);

  const onScroll = () => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  const toggle = () => {
    setOpen((o) => {
      localStorage.setItem(OPEN_KEY, o ? '0' : '1');
      return !o;
    });
  };

  const count = stepCount(view);
  return (
    <div className="job-console">
      <button type="button" className="console-toggle" aria-expanded={open} onClick={toggle} title="What Claude ran while working on this branch, and what it printed">
        <span className="console-arrow">{open ? '▾' : '▸'}</span> What Claude ran{open && view ? ` (${count})` : ''}
      </button>
      {open && (
        <div className="console" ref={box} onScroll={onScroll}>
          {error && <div className="console-note">Couldn't load this: {error}</div>}
          {!error && !view && <div className="console-note">Loading…</div>}
          {view && <ConsoleSteps view={view} running={running} />}
        </div>
      )}
    </div>
  );
}

function ConsoleSteps({ view, running }) {
  const live = view.live?.text ? view.live : null;
  const under = running ? runningStep(view.steps) : null;
  const liveShown = live && under;
  return (
    <>
      {view.dropped > 0 && <div className="console-note">(earlier steps not shown)</div>}
      {view.steps.length === 0 && !live && <div className="console-note">{running ? 'Nothing run yet…' : 'Nothing was run.'}</div>}
      {view.steps.map((step) =>
        step.kind === 'said' ? (
          <div key={step.id} className="console-said">{step.text}</div>
        ) : (
          <ConsoleStep key={step.id} step={step} running={running} live={step.id === under ? live : null} />
        ),
      )}
      {live && !liveShown && (
        <div className="console-step">
          <div className="console-label">{running ? 'Live output' : 'Last live output'} · {live.file}</div>
          <LiveOutput live={live} />
        </div>
      )}
    </>
  );
}

function ConsoleStep({ step, running, live }) {
  const [all, setAll] = useState(false);
  const preview = outputPreview(step.output);
  const shown = all ? { text: String(step.output ?? '').replace(/\n$/, ''), hidden: 0 } : preview;
  return (
    <div className={`console-step${step.error ? ' failed' : ''}`}>
      {step.command ? (
        <>
          {step.title && <div className="console-label">{step.title}</div>}
          <pre className="console-command">$ {step.command}</pre>
        </>
      ) : (
        <div className="console-command">{step.title}</div>
      )}
      {step.running ? (
        <>
          <div className="console-label">{running ? 'Still running…' : 'Ended without output'}</div>
          {live && (
            <>
              <div className="console-label">Live output · {live.file}</div>
              <LiveOutput live={live} />
            </>
          )}
        </>
      ) : shown.text ? (
        <>
          {preview.hidden > 0 && (
            <button type="button" className="link console-more" onClick={() => setAll((a) => !a)}>
              {all ? 'Show only the end' : `Show all output${preview.hidden ? ` (${preview.count} lines)` : ''}`}
            </button>
          )}
          <pre className="console-output">
            {step.cut && !shown.hidden ? `${CUT_NOTE}\n` : ''}
            {shown.text}
          </pre>
        </>
      ) : (
        <div className="console-label">{step.error ? 'Failed, without output' : 'No output'}</div>
      )}
    </div>
  );
}

function LiveOutput({ live }) {
  return (
    <pre className="console-output live">
      {live.cut ? `${CUT_NOTE}\n` : ''}
      {live.text}
    </pre>
  );
}
