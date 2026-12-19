// Noticing when Claude piles up background commands while it waits.
//
// A job's Claude can start a long command (the phone tour, say) in the background. Such a command reports back by
// itself when it ends, and each report wakes Claude again. A Claude that starts one watcher after another ("re-arm",
// "wait for finish", polling in a loop) is woken once per watcher, long after its work was committed. This counts, from
// the events of the job's stream, how many different background commands it started and how often it was woken again
// after its first result, and says when either is far more than a normal run needs. It also notices a timer Claude
// sets to wake itself later (ScheduleWakeup, CronCreate: blocked in jobs, see NO_TIMER_TOOLS in claude.js), since a
// pending timer keeps its process open after its work is done, and which background commands are still running, so a
// job left open after its result with nothing running (or whose last command ended without waking it) can be ended
// (see Jobs.noteIdle). Long commands are handed over to Branch Space instead (RUN-AFTER, see jobs.js).

/** More background commands than this in one run is a pile-up (a few are normal: a build, a tour, a test run). */
export const MAX_BACKGROUND_TASKS = 5;
/** More wake-ups than this after the first result is a pile-up (the work is done; each one costs a turn). */
export const MAX_WAKE_UPS = 3;

/** Tools that leave a timer or watcher behind that wakes Claude later, keeping its process open until then. */
export const TIMER_TOOLS = Object.freeze(['ScheduleWakeup', 'CronCreate', 'Monitor']);

/** The system events that report on background commands (Claude Code's, not Claude's own doing). */
const TASK_EVENTS = new Set(['task_started', 'task_updated', 'task_notification', 'background_tasks_changed']);

/** Statuses of a background command that is still going (any other status it reports means it ended). */
const STILL_GOING = new Set(['running', 'pending']);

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
    this.timers = []; // the timer tools Claude used (each name once), see TIMER_TOOLS
    this.running = new Set(); // background commands started and not yet reported ended
    this.background = new Set(); // of those, the ones Claude Code lists as running in the background
    // Claude's turn ended (a result) and Claude did nothing since: no new turn, no new step.
    this.settled = false;
  }

  /**
   * Whether Claude is idle: its turn ended with a result, Claude did nothing after it, and no background command it
   * started is still running (one that is would wake it again when it ends). The last command having ended with no
   * new turn after it counts as idle too: Claude was left waiting.
   */
  get idle() {
    return this.settled && this.running.size === 0;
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
      this.settled = true;
      return this.results > 1;
    }
    // Anything Claude itself does after a result (a new turn starts with `init`, then its steps) means it isn't done
    // yet. Reports about background commands starting or ending aren't Claude's doing: a command ending normally wakes
    // Claude at once, and when nothing follows, it was left waiting. (Usage reports come and go by themselves.)
    if (ev && typeof ev === 'object' && ev.type !== 'rate_limit_event' && !(ev.type === 'system' && TASK_EVENTS.has(ev.subtype))) this.settled = false;
    if (ev?.type === 'assistant') return this.timerTools(ev);
    if (ev?.type !== 'system') return false;
    this.track(ev);
    if (ev.subtype === 'task_started' || ev.subtype === 'task_updated') return this.add(ev.task_id);
    if (ev.subtype === 'background_tasks_changed') {
      let changed = false;
      for (const t of Array.isArray(ev.tasks) ? ev.tasks : []) if (this.add(t?.task_id)) changed = true;
      return changed;
    }
    return false;
  }

  /** Notes the timer tools (see TIMER_TOOLS) an assistant message uses; true when one is new. */
  timerTools(ev) {
    let changed = false;
    for (const part of Array.isArray(ev.message?.content) ? ev.message.content : []) {
      if (part?.type !== 'tool_use' || !TIMER_TOOLS.includes(part.name) || this.timers.includes(part.name)) continue;
      this.timers.push(part.name);
      changed = true;
    }
    return changed;
  }

  /** Keeps which background commands are still running, from a system event about them. */
  track(ev) {
    const id = typeof ev.task_id === 'string' && ev.task_id ? ev.task_id : null;
    const status = ev.subtype === 'task_updated' ? ev.patch?.status ?? ev.status : ev.status;
    if (ev.subtype === 'task_started' && id) {
      this.running.add(id);
      if (ev.is_backgrounded) this.background.add(id);
    } else if ((ev.subtype === 'task_updated' || ev.subtype === 'task_notification') && id && typeof status === 'string') {
      if (STILL_GOING.has(status)) this.running.add(id);
      else this.running.delete(id);
    } else if (ev.subtype === 'background_tasks_changed' && Array.isArray(ev.tasks)) {
      // The full list of what runs in the background now: those no longer on it have ended.
      const now = new Set(ev.tasks.map((t) => t?.task_id).filter((t) => typeof t === 'string' && t));
      for (const t of this.background) if (!now.has(t)) this.running.delete(t);
      this.background = now;
      for (const t of now) this.running.add(t);
    }
  }

  /** { tasks, wakeUps } so far, and `timers` (the timer tools used) once Claude set one. */
  counts() {
    return { tasks: this.tasks, wakeUps: this.wakeUps, ...(this.timers.length ? { timers: [...this.timers] } : {}) };
  }
}

/** Whether `counts` ({ tasks, wakeUps, timers }) is past the limits; any timer Claude set to wake itself is. */
export function tooManyWaits(counts, { maxTasks = MAX_BACKGROUND_TASKS, maxWakeUps = MAX_WAKE_UPS } = {}) {
  return (counts?.tasks ?? 0) > maxTasks || (counts?.wakeUps ?? 0) > maxWakeUps || (counts?.timers?.length ?? 0) > 0;
}

const timerNames = (timers) => timers.join(' and ');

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
  const { tasks, wakeUps, timers = [] } = counts;
  const parts = [];
  if (tasks > MAX_BACKGROUND_TASKS) parts.push(`Claude started ${tasks} background waits here (expected a few)`);
  if (wakeUps > MAX_WAKE_UPS) parts.push(`${parts.length ? 'and was' : 'Claude was'} woken ${wakeUps} times after its work was done`);
  const piled = parts.length ? `${parts.join(' ')}.` : '';
  const timer = timers.length ? `Claude set a timer to wake itself later (${timerNames(timers)}), which keeps it open after its work is done.` : '';
  return { tasks, wakeUps, ...(timers.length ? { timers: [...timers] } : {}), note: [piled, timer].filter(Boolean).join(' ') };
}

/** The line for the app log. */
export function waitsWarning(branch, counts) {
  const timers = counts.timers ?? [];
  const timer = timers.length ? `Claude set a timer to wake itself later on ${branch} (${timerNames(timers)}); a pending timer keeps its process open after its work is done.` : '';
  if (timer && !tooManyWaits({ ...counts, timers: [] })) return timer;
  const piled = `Claude piled up background waits on ${branch}: ${counts.tasks} background commands started (more than ${MAX_BACKGROUND_TASKS} is unusual) and woken ${counts.wakeUps} times after its first result (more than ${MAX_WAKE_UPS} is unusual).`;
  return [piled, timer].filter(Boolean).join(' ');
}
