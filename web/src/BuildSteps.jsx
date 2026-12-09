import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, CONSOLE_EVENT } from './api.js';
import { applyConsole, emptyConsole, runningStep } from './jobConsole.js';
import { consoleEntries, quietSummary } from './consoles.js';

// Claude's steps while building a branch, in the branch panel (BuildSteps; see server/console.js): commands each on a
// line of their own with their output folded away, reading and searching folded into one quiet line, and Claude's short
// messages. This work belongs to no chat; what is run from a chat shows in its cards, or in the shared Console.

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
 * Claude's steps while building `branch` (its latest work, `job`), in the branch panel: commands each on a line of
 * their own (output folded under "show output"), reading and searching folded into one quiet line, and Claude's short
 * messages. This work belongs to no chat; what is run from a chat shows in its cards, or in the Console.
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
        {build?.cleaned && (
          <div className="term-label">This log was cleaned up to free space (Settings → Project → Disk use). The work itself is still on the branch.</div>
        )}
        {!entries.length && !build?.cleaned && <div className="term-label">{build ? 'No steps yet.' : 'Loading…'}</div>}
        {entries.map((e) => {
          switch (e.kind) {
            case 'claude-start':
              return (
                <div key={e.id} className="term-entry term-start">
                  {e.dropped > 0 && <div className="term-label">(earlier steps not shown)</div>}
                  Claude {building ? 'is building this branch' : 'built this branch'}{e.task ? `: ${e.task}` : ''}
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
      </div>
    </section>
  );
}

/**
 * One of Claude's commands while building: why Claude ran it, the command in full in Claude's colour, and its output
 * folded under "show output". While a long command still runs, what it printed so far (`live`, from the log file
 * Claude was asked to write) is folded the same way, under "show output so far".
 */
function ClaudeCommand({ step, live, building }) {
  const [open, setOpen] = useState(false);
  const output = String(step.output ?? '').replace(/\n$/, '');
  const lines = output ? output.split('\n').length : 0;
  const soFar = live ? String(live.text).replace(/\n$/, '') : '';
  const soFarLines = soFar ? soFar.split('\n').length : 0;
  return (
    <div className={`term-entry term-claude${step.error ? ' failed' : ''}`}>
      {step.title && <div className="term-comment claude"># {step.title}</div>}
      <div className="term-line" title="Claude ran this by itself while building the branch">
        <span className="term-prompt claude">$</span>
        <code className="term-command claude">{step.command}</code>
      </div>
      {step.running ? (
        <>
          <div className="term-label">{building ? <><span className="spinner" />Still running…</> : 'Ended without output'}</div>
          {building && soFarLines > 0 && (
            <>
              <button type="button" className="link term-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                {open ? '▾ hide output so far' : `▸ show output so far (${soFarLines === 1 ? '1 line' : `${soFarLines} lines`})`}
              </button>
              {open && <pre className="term-output">{live.cut ? `${CUT_NOTE}\n` : ''}{soFar}</pre>}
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
          {steps.map((s) => <li key={s.id} className={s.error ? 'failed' : ''} title={s.detail}>{s.title ?? s.tool}{s.error ? ' (failed)' : ''}</li>)}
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
      {open || !long ? text : `${text.split('\n')[0].slice(0, 140)}…`}
    </button>
  );
}

