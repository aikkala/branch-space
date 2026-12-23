import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api, apiUrl, JOB_OUTPUT_EVENT } from './api.js';
import { outputFits } from './jobScreen.js';
import { canTerminal, jobViewOf, keySender, LOG, newViewer, onJobViews, setJobView, TERMINAL, termTheme, usualView } from './jobView.js';
import { PHONE_QUERY } from './touch.js';

/**
 * Which view job `jobId` shows ('log' or 'terminal'), the same wherever it is on the page; and a way to change it.
 * `usual`: the view it shows until the person picks another (see usualView: Terminal for a terminal).
 */
export function useJobView(jobId, usual = LOG) {
  const view = useSyncExternalStore(onJobViews, () => jobViewOf(jobId, undefined, usual), () => usual);
  return [view, (v) => setJobView(jobId, v, undefined, usual)];
}

/**
 * The small switch between a job's two views: "Plain log" (its whole run, from the start) and "Live screen" (its
 * terminal screen, typed to directly; "Screen" once it ended). Not called "Terminal", which in the Console means only a
 * shell of the person's own. Only for a job that runs (or ran) in a pseudo-terminal (see canTerminal).
 */
export function ViewSwitch({ job }) {
  const [view, setView] = useJobView(job?.id, usualView(job));
  if (!canTerminal(job)) return null;
  const running = job.status === 'running';
  return (
    <span className="job-view-switch" role="group" aria-label="How to show this job">
      <button type="button" className={view === LOG ? 'on' : ''} aria-pressed={view === LOG} onClick={() => setView(LOG)}
              title="Show the whole run as plain text, from the start">Plain log</button>
      <button type="button" className={view === TERMINAL ? 'on' : ''} aria-pressed={view === TERMINAL} onClick={() => setView(TERMINAL)}
              title={running
                ? 'Show its live terminal screen: what you type there goes straight to it (for programs such as htop, vim or less). It keeps running either way.'
                : 'Show its terminal screen as it ended (nothing can be typed to it any more)'}>{running ? 'Live screen' : 'Screen'}</button>
    </span>
  );
}

/** The page's terminal font size: a little smaller on a phone, so more of a full-screen program fits. */
const fontSize = () => (typeof window !== 'undefined' && window.matchMedia?.(PHONE_QUERY).matches ? 11 : 12);

/**
 * Job `jobId`'s Terminal view: a live terminal screen (xterm.js) of the same program its Log view shows. It starts
 * with the end of what the job printed so far (the same output the Log view has, secret values already hidden), then
 * adds what it prints as it comes. While it runs, what the person types there goes straight to the program (keys as a
 * terminal sends them, so full-screen programs, tab completion and prompts that redraw work), and the job's terminal
 * takes this view's size (back to the usual size once no Terminal view of it is open, see ChatJobs.terminalSize). A
 * finished job's screen shows how it ended, read-only. `fill`, `big`: it fills the space it is given, as JobOutput does.
 * `shell`: it is the person's own terminal (a Console terminal tab, see TerminalTab in Console.jsx), not a job, and the
 * note under it says so.
 */
export function JobTerminal({ jobId, running, fill = false, big = false, shell = false }) {
  const host = useRef(null);
  const live = useRef(running);
  const term = useRef(null);
  // ('loading', 'ready', 'empty': it printed nothing yet, 'missing': its output isn't kept, 'failed': xterm.js didn't load)
  const [state, setState] = useState('loading');
  live.current = running;

  useEffect(() => {
    let gone = false;
    const viewer = newViewer();
    let told = false;
    let end = null;
    let queue = [];
    let cleanup = [];
    const enc = encodeURIComponent(jobId);
    const sender = keySender((data) => api(`/api/chat-jobs/${enc}/keys`, { data }));
    // (The job's terminal takes this view's size while it runs; a finished one has none to change.)
    const tellSize = (t) => {
      if (!live.current || gone || !t.cols || !t.rows) return;
      told = true;
      api(`/api/chat-jobs/${enc}/size`, { viewer, cols: t.cols, rows: t.rows }).catch(() => {});
    };
    const closed = () => {
      if (!told) return;
      told = false;
      try {
        // (Also when the page itself goes away.)
        fetch(apiUrl(`/api/chat-jobs/${enc}/size`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viewer, close: true }), keepalive: true }).catch(() => {});
      } catch {
        /* the server hears nothing: the next view's size, or the usual one, takes over later */
      }
    };
    (async () => {
      let Terminal;
      let FitAddon;
      try {
        [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]);
      } catch {
        if (!gone) setState('failed');
        return;
      }
      if (gone || !host.current) return;
      const el = host.current;
      const read = (name) => getComputedStyle(el).getPropertyValue(name);
      const t = new Terminal({
        theme: termTheme(read),
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: fontSize(),
        scrollback: 5000,
        cursorBlink: !!live.current,
        disableStdin: !live.current,
        allowProposedApi: false,
      });
      const fit = new FitAddon();
      t.loadAddon(fit);
      t.open(el);
      term.current = t;
      const refit = () => {
        if (!el.clientWidth || !el.clientHeight) return;
        try {
          fit.fit();
        } catch {
          /* not laid out yet */
        }
      };
      refit();
      let sizeTimer = 0;
      const sized = t.onResize(() => {
        clearTimeout(sizeTimer);
        sizeTimer = setTimeout(() => tellSize(t), 120);
      });
      const typed = t.onData((d) => live.current && sender.push(d));
      const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refit);
      watch?.observe(el);
      const retheme = () => {
        t.options.theme = termTheme(read);
      };
      window.addEventListener('branch-space-theme', retheme);
      const leave = () => closed();
      window.addEventListener('pagehide', leave);
      tellSize(t);
      // (Still open: said every so often, so the server can forget a view whose page went away without saying so.)
      const still = setInterval(() => tellSize(t), 20_000);
      // (What the job printed so far, then what comes next, each piece where it fits: see outputFits.)
      const take = ({ at, data }) => {
        const fits = outputFits(end, at, data.length);
        if (fits === 'wait') return queue.push({ at, data });
        if (fits === 'skip') return undefined;
        if (fits === 'reload') return load();
        t.write(fits === 'part' ? data.slice(end - at) : data);
        end = at + data.length;
        return undefined;
      };
      const load = async () => {
        end = null;
        try {
          const out = await api(`/api/chat-jobs/${enc}/output`);
          if (gone) return;
          t.reset();
          t.write(out.text ?? '');
          end = out.end ?? 0;
          const waiting = queue;
          queue = [];
          for (const d of waiting) take(d);
          setState(out.text ? 'ready' : 'empty');
        } catch {
          if (!gone) setState('missing');
        }
      };
      const listen = (e) => {
        if (e.detail?.id !== jobId) return;
        take(e.detail);
        setState((s) => (s === 'empty' ? 'ready' : s));
      };
      window.addEventListener(JOB_OUTPUT_EVENT, listen);
      load();
      cleanup = [
        () => window.removeEventListener(JOB_OUTPUT_EVENT, listen),
        () => window.removeEventListener('branch-space-theme', retheme),
        () => window.removeEventListener('pagehide', leave),
        () => watch?.disconnect(),
        () => clearTimeout(sizeTimer),
        () => clearInterval(still),
        () => sized.dispose(),
        () => typed.dispose(),
      ];
    })();
    return () => {
      gone = true;
      sender.stop();
      for (const fn of cleanup) fn();
      closed();
      term.current?.dispose();
      term.current = null;
    };
  }, [jobId]);

  // (It ended while shown: the screen stays as it was, and takes no more typing.)
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.disableStdin = !running;
    t.options.cursorBlink = !!running;
  }, [running]);

  return (
    <div className={`job-terminal-wrap${fill ? ' fill' : ''}${big ? ' big' : ''}`}>
      <div ref={host} className="job-terminal" aria-label={shell ? (running ? 'Your terminal: what you type here runs in your shell' : 'Your terminal as it ended')
        : running ? 'The job\'s terminal: what you type here goes straight to it' : 'The job\'s terminal screen as it ended'}
           onClick={() => running && term.current?.focus()} />
      {state === 'failed' && <span className="error small">The live screen couldn't be shown here. The plain log still has the whole run.</span>}
      {state === 'missing' && <span className="muted small">Its output isn't kept any more.</span>}
      {state === 'empty' && !running && <span className="muted small">It printed nothing.</span>}
      {running && (
        <span className="muted small job-terminal-note">
          {shell ? 'This is your own terminal: what you type here runs in your shell, as in any terminal.'
            : 'What you type here goes straight to the job, as in a terminal.'}
        </span>
      )}
    </div>
  );
}

/**
 * Job `job`'s output (`jobId`: its id, also while the page doesn't have the job itself yet) in the view picked for it
 * (see ViewSwitch): the Terminal view, or `children`, its Log view (JobOutput). `logOnly`: always the Log view, whatever
 * was picked (a chat's command card once it has ended, where the switch is gone).
 */
export function JobView({ job, jobId, running, children, fill = false, big = false, logOnly = false }) {
  const [view] = useJobView(jobId, usualView(job));
  if (!logOnly && view === TERMINAL && canTerminal(job)) return <JobTerminal key={jobId} jobId={jobId} running={running} fill={fill} big={big} shell={!!job?.terminal} />;
  return children;
}
