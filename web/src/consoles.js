// Plain-words helpers about running jobs (see server/chatJobs.js) for the chat and the page: how many still run from a
// chat, what is asked before removing one or merging into a branch where one runs, and the note on a command that uses
// the desktop or a container. Also what the branch panel shows of Claude's steps while building (see BuildSteps.jsx).

/**
 * How many jobs still run from chat `chat` (its id): its commands approved there (`jobs`, see server/chatJobs.js), not
 * counting those moved to the Console. "Earlier chats" marks such a chat ("1 running"), and removing it asks first.
 */
export function chatRunning(chat, jobs = []) {
  if (!chat) return 0;
  return jobs.filter((j) => j.status === 'running' && j.chat?.id === chat && !j.tab).length;
}

/** "1 running", "2 running": the mark by a chat in "Earlier chats" where a job still runs. */
export const runningMark = (n) => (n > 0 ? `${n} running` : '');

/** What the page asks before removing a chat where a program still runs (see RUNNING_QUESTION in server/chat.js). */
export const RUNNING_QUESTION = 'A program is still running in this chat. Stop it and remove the chat?';

/** The question before removing several chats at once (`n` of which still have a program running), or null. */
export function runningManyQuestion(n) {
  if (!n) return null;
  return n === 1
    ? 'A program is still running in one of these chats. Stop it and remove the chats?'
    : `Programs are still running in ${n} of these chats. Stop them and remove the chats?`;
}

/** The jobs still running on `branch`, from a chat or the Console (asked about before merging into it). */
export const runningOn = (branch, jobs = []) => jobs.filter((r) => r.status === 'running' && r.branch === branch);

/** The question asked before merging into a branch where something still runs: { title, text }. */
export function runningMergeWords(target, defaultBranch, running = []) {
  const where = target === defaultBranch ? 'the main line' : target;
  const what = running.length === 1 ? 'A command is' : `${running.length} commands are`;
  return {
    title: `${what} still running on ${where}`,
    text: `${what} still running on ${where}. Merge anyway, or wait until ${running.length === 1 ? 'it finishes' : 'they finish'}?`,
  };
}

// ---- where a command runs ------------------------------------------------------------------------------------------

/**
 * The line to show where a command runs, when that isn't an ordinary terminal: `when` is 'will' (before it runs),
 * 'now' (while it runs) or 'was' (after). Null for a terminal. The page never shows the desktop itself, it only says to
 * look at the screen.
 */
export function typeNote(type, when = 'now') {
  if (type === 'desktop') {
    if (when === 'will') return 'This will use your desktop: look at your screen once it runs.';
    if (when === 'was') return 'This used your desktop.';
    return 'This is using your desktop: look at your screen.';
  }
  if (type === 'container') {
    if (when === 'will') return 'This will run inside a container, not directly on your computer.';
    if (when === 'was') return 'This ran inside a container.';
    return 'This is running inside a container, not directly on your computer.';
  }
  return null;
}

// ---- Claude's steps while building, in the branch panel --------------------------------------------------------------------------------

/** Tools that read or search rather than run something: quiet steps, folded together (see consoleEntries). */
const READS = new Set(['Read', 'NotebookRead', 'LS']);
const SEARCHES = new Set(['Grep', 'Glob', 'WebSearch', 'WebFetch', 'ToolSearch']);
const CHANGES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** A step of Claude's that only reads, searches or edits: shown folded with its neighbours, not on a line of its own. */
export const isQuietStep = (step) => step?.kind === 'ran' && !step.command;

/** The one quiet line for a run of such steps, e.g. "looked at 12 files, searched 3 times". */
export function quietSummary(steps = []) {
  let read = 0;
  let searched = 0;
  let changed = 0;
  let other = 0;
  for (const s of steps) {
    if (READS.has(s.tool)) read++;
    else if (SEARCHES.has(s.tool)) searched++;
    else if (CHANGES.has(s.tool)) changed++;
    else other++;
  }
  const parts = [];
  if (read) parts.push(`looked at ${read === 1 ? '1 file' : `${read} files`}`);
  if (searched) parts.push(`searched ${searched === 1 ? 'once' : `${searched} times`}`);
  if (changed) parts.push(`changed ${changed === 1 ? '1 file' : `${changed} files`}`);
  if (other) parts.push(`${other === 1 ? '1 other step' : `${other} other steps`}`);
  return parts.join(', ') || 'nothing';
}

/**
 * What the branch panel shows of Claude's steps while building the branch, oldest first (`build`: see jobConsole.js;
 * `jobStart`: when that work began, for steps whose time isn't known; `task`: what it was asked). Commands each on a
 * line of their own (their output under "show output"), and runs of reading, searching and editing as one quiet line
 * ({ kind: 'quiet', steps }). Entries: { kind: 'claude-start'|'said'|'step'|'quiet', id, at, … }.
 */
export function consoleEntries({ build = null, jobStart = null, task = null } = {}) {
  const out = [];
  if (!build || !(build.steps?.length || build.live?.text)) return out;
  let last = jobStart ?? 0;
  out.push({ kind: 'claude-start', id: `claude-start-${build.jobId ?? ''}`, at: last, task, dropped: build.dropped ?? 0 });
  for (const step of build.steps ?? []) {
    // (Never before the step it followed: rebuilt steps have no time of their own.)
    const at = Math.max(step.at ?? last, last);
    last = at;
    if (step.kind !== 'said' && isQuietStep(step)) {
      const prev = out[out.length - 1];
      if (prev?.kind === 'quiet') prev.steps.push(step);
      else out.push({ kind: 'quiet', id: `quiet-${step.id}`, at, steps: [step] });
      continue;
    }
    out.push({ kind: step.kind === 'said' ? 'said' : 'step', id: `step-${step.id}`, at, step });
  }
  return out;
}
