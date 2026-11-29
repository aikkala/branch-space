// The branch panel's console (see JobConsole.jsx and server/console.js): keeping the view up to date from the
// live updates, within limits, and what to show for each step.

/** Like the server: at most this many lines of live output, and this many steps, are kept on the page. */
export const MAX_LINES = 3000;
export const MAX_CHARS = 200_000;
export const MAX_STEPS = 200;
/** A finished step's output shows only its last few lines until "Show all" is pressed. */
export const PREVIEW_LINES = 12;

export const emptyConsole = (jobId = null) => ({ jobId, steps: [], dropped: 0, live: null });

/** The last `lines` lines (at most `chars` characters) of `text`: { text, cut }. */
export function keepLast(text, { lines = MAX_LINES, chars = MAX_CHARS } = {}) {
  let s = String(text ?? '');
  let cut = false;
  if (s.length > chars) {
    s = s.slice(-chars);
    s = s.slice(s.indexOf('\n') + 1);
    cut = true;
  }
  let at = s.endsWith('\n') ? s.length - 1 : s.length;
  for (let n = 0; n < lines; n++) {
    at = at > 0 ? s.lastIndexOf('\n', at - 1) : -1;
    if (at < 0) break;
  }
  if (at >= 0) {
    s = s.slice(at + 1);
    cut = true;
  }
  return { text: s, cut };
}

/**
 * The console after a live update `msg` ({ jobId, reset?, steps?, dropped?, live? }). Returns `null` when the
 * update is about another job (or starts a new one), so the whole console should be loaded again.
 */
export function applyConsole(view, msg) {
  if (!msg || msg.reset || !view || msg.jobId !== view.jobId) return null;
  let { steps, dropped, live } = view;
  if (msg.steps?.length) {
    steps = [...steps];
    for (const step of msg.steps) {
      const i = steps.findIndex((s) => s.id === step.id);
      if (i >= 0) steps[i] = step;
      else steps.push(step);
    }
    if (steps.length > MAX_STEPS) {
      dropped += steps.length - MAX_STEPS;
      steps = steps.slice(-MAX_STEPS);
    }
    if (Number.isFinite(msg.dropped)) dropped = Math.max(dropped, msg.dropped);
  }
  if (msg.live) {
    if (msg.live.reset || !live || live.file !== msg.live.file) {
      live = { file: msg.live.file, text: msg.live.text ?? '', cut: !!msg.live.cut };
    } else {
      const kept = keepLast(live.text + (msg.live.text ?? ''));
      live = { file: live.file, text: kept.text, cut: live.cut || kept.cut || !!msg.live.cut };
    }
  }
  return { ...view, steps, dropped, live };
}

/** The step the live output belongs under: the last command still running, or null. */
export function runningStep(steps = []) {
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].kind === 'ran' && steps[i].running) return steps[i].id;
  }
  return null;
}

/** What a finished step's output shows when folded: its last PREVIEW_LINES lines, and how many lines it has. */
export function outputPreview(text, lines = PREVIEW_LINES) {
  const all = String(text ?? '').replace(/\n$/, '');
  const count = all ? all.split('\n').length : 0;
  if (count <= lines) return { text: all, hidden: 0, count };
  return { text: all.split('\n').slice(-lines).join('\n'), hidden: count - lines, count };
}

/** How many things Claude ran (commands, files read, searches), for the console's heading. */
export function stepCount(view) {
  return (view?.steps ?? []).filter((s) => s.kind === 'ran').length;
}
