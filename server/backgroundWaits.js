// Noticing when Claude piles up background commands while it waits.
//
// A job's Claude can start a long command (the phone tour, say) in the background. Such a command reports back by
// itself when it ends, and each report wakes Claude again. A Claude that starts one watcher after another ("re-arm",
// "wait for finish", polling in a loop) is woken once per watcher, long after its work was committed. This counts, from
// the events of the job's stream, how many different background commands it started and how often it was woken again
// after its first result, and says when either is far more than a normal run needs.

/** More background commands than this in one run is a pile-up (a few are normal: a build, a tour, a test run). */
export const MAX_BACKGROUND_TASKS = 5;
/** More wake-ups than this after the first result is a pile-up (the work is done; each one costs a turn). */
export const MAX_WAKE_UPS = 3;

/** The most task ids remembered (a stuck run can start thousands; only the count matters). */
const MAX_IDS = 5000;

/**
 * Counts the distinct background commands and the wake-ups in one run of Claude. Feed it each event of the stream
 * (parsed) with event(); it returns true when something it counts changed.
 */
export class BackgroundWaits {
  constructor() {
    this.ids = new Set();
    this.extra = 0; // started after the id list was full
    this.results = 0;
  }

  /** How many different background commands the run started. */
  get tasks() {
    return this.ids.size + this.extra;
  }

  /** How often Claude was woken again after its first result. */
  get wakeUps() {
    return Math.max(0, this.results - 1);
  }

  add(id) {
    if (typeof id !== 'string' || !id || this.ids.has(id)) return false;
    if (this.ids.size >= MAX_IDS) {
      this.extra++;
      return true;
    }
    this.ids.add(id);
    return true;
  }

  event(ev) {
    if (ev?.type === 'result') {
      this.results++;
      return this.results > 1;
    }
    if (ev?.type !== 'system') return false;
    if (ev.subtype === 'task_started' || ev.subtype === 'task_updated') return this.add(ev.task_id);
    if (ev.subtype === 'background_tasks_changed') {
      let changed = false;
      for (const t of Array.isArray(ev.tasks) ? ev.tasks : []) if (this.add(t?.task_id)) changed = true;
      return changed;
    }
    return false;
  }

  /** { tasks, wakeUps } so far. */
  counts() {
    return { tasks: this.tasks, wakeUps: this.wakeUps };
  }
}

/** Whether `counts` ({ tasks, wakeUps }) is past the limits. */
export function tooManyWaits(counts, { maxTasks = MAX_BACKGROUND_TASKS, maxWakeUps = MAX_WAKE_UPS } = {}) {
  return (counts?.tasks ?? 0) > maxTasks || (counts?.wakeUps ?? 0) > maxWakeUps;
}

/** The counts of a whole stream of parsed events. */
export function countWaits(events) {
  const w = new BackgroundWaits();
  for (const ev of events) w.event(ev);
  return w.counts();
}

/**
 * What a job keeps when a run piled up waits: { tasks, wakeUps, note } with the short plain-language note the branch
 * panel shows, or null when the counts are within the limits.
 */
export function waitsFlag(counts) {
  if (!tooManyWaits(counts)) return null;
  const { tasks, wakeUps } = counts;
  const parts = [];
  if (tasks > MAX_BACKGROUND_TASKS) parts.push(`Claude started ${tasks} background waits here (expected a few)`);
  if (wakeUps > MAX_WAKE_UPS) parts.push(`${parts.length ? 'and was' : 'Claude was'} woken ${wakeUps} times after its work was done`);
  return { tasks, wakeUps, note: `${parts.join(' ')}.` };
}

/** The line for the app log. */
export function waitsWarning(branch, counts) {
  return `Claude piled up background waits on ${branch}: ${counts.tasks} background commands started (more than ${MAX_BACKGROUND_TASKS} is unusual) and woken ${counts.wakeUps} times after its first result (more than ${MAX_WAKE_UPS} is unusual).`;
}
