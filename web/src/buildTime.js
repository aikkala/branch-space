// Where the time went while Claude built a task, in plain words for the page (see server/buildTime.js, which counts
// it): the categories' names, how long each took and its share, for the bar and list in TimeBreakdown.jsx.

/**
 * The categories (the bar and list show them biggest first, see partsByTime), with their names (and `approx` for the one worked out from the gaps
 * between the entries of Claude's log); colours are `--c-time-<id>` in styles.css.
 */
export const TIME_CATEGORIES = [
  { id: 'tests', label: 'Running tests', hint: 'Commands that run the test suite: npm test, node --test, pytest, cargo test, go test and the like. Counted here, never under building and checking.' },
  { id: 'build', label: 'Building and checking', hint: 'Commands that build or check the code without running its tests: vite build, npm run build or lint, tsc, cargo build or clippy, make, eslint, ruff, mypy, node --check and the like.' },
  { id: 'install', label: 'Installing packages', hint: 'npm install or ci, pip install, uv sync, conda install, cargo fetch and the like.' },
  { id: 'screens', label: 'Phone tour and screenshots', hint: 'Taking screenshots of the app, and the phone tour.' },
  { id: 'commands', label: 'Other commands', hint: 'Every other command Claude ran (git, ls, running a script, …).' },
  { id: 'reading', label: 'Reading and searching files', hint: 'Claude reading files, searching them and reading web pages.' },
  { id: 'editing', label: 'Editing files', hint: 'Claude writing and changing files.' },
  { id: 'thinking', label: 'Claude thinking', approx: true, hint: 'The time between Claude\'s steps when nothing else was running: reading what came back, deciding and writing. Approximate.' },
  { id: 'setup', label: 'Getting ready and wrapping up', hint: 'Before Claude starts (getting the folder and other projects ready) and after it ends (saving the work, tidying up).' },
  { id: 'retry', label: 'Waiting/retrying', hint: 'Claude waiting to try again after an error from Claude\'s servers.' },
  { id: 'clashes', label: 'Sorting out clashes', hint: 'Commands that bring other work in and sort out where it clashes (git merge, rebase).' },
];

const BY_ID = Object.fromEntries(TIME_CATEGORIES.map((c) => [c.id, c]));

/** A time in plain words: "40 s", "3 min 20 s", "1 h 5 min". */
export function formatTime(ms) {
  const s = Math.round(Math.max(0, Number(ms) || 0) / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 && m < 10 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** A share in plain words: "42%", or "<1%" for a sliver. */
export function formatShare(pct) {
  return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

/** Whether a job's or attempt's time record holds anything to show. */
export function hasTime(time) {
  return !!time && typeof time === 'object' && time.ms > 0 && !!time.totals && Object.values(time.totals).some((v) => v > 0);
}

/**
 * The categories that took any time, from `totals` ({ [id]: ms }): [{ id, label, hint, ms, pct }] in the bar's order,
 * with their shares of the whole (adding up to 100). Unknown ids (from a newer server) count as other commands.
 */
export function timeParts(totals) {
  const sums = {};
  for (const [id, ms] of Object.entries(totals ?? {})) {
    if (!(ms > 0)) continue;
    const key = BY_ID[id] ? id : 'commands';
    sums[key] = (sums[key] ?? 0) + ms;
  }
  const total = Object.values(sums).reduce((a, b) => a + b, 0);
  if (!total) return [];
  return TIME_CATEGORIES.filter((c) => sums[c.id]).map((c) => ({ ...c, ms: sums[c.id], pct: (sums[c.id] / total) * 100 }));
}

/** The same parts, biggest first, for the bar and the list under it (so both are in the same order). */
export function partsByTime(parts) {
  return [...parts].sort((a, b) => b.ms - a.ms);
}

/**
 * A task's time records as one (all its attempts together, see mergeTimes in server/buildTime.js): `times` are the
 * records, older attempts first. Returns null when none has data.
 */
export function addTimes(times) {
  const list = (times ?? []).filter(hasTime);
  if (!list.length) return null;
  const totals = {};
  for (const t of list) for (const [id, ms] of Object.entries(t.totals)) totals[id] = (totals[id] ?? 0) + ms;
  const slowest = list.flatMap((t) => t.slowest ?? []).sort((a, b) => b.ms - a.ms).slice(0, 5);
  return { ms: list.reduce((s, t) => s + t.ms, 0), totals, slowest };
}

/**
 * What the branch panel's "Where the time went" can show for `job`: the choices ([{ id, label, time }], "All
 * attempts" first when more than one attempt has data), or [] when there is nothing (still running, or an older job
 * from before times were kept).
 */
export function jobTimeChoices(job) {
  if (!job || job.status === 'running') return [];
  const attempts = [...(job.attempts ?? []).map((a) => ({ n: a.n, time: a.time })), { n: job.attempt ?? (job.attempts?.length ?? 0) + 1, time: job.time }]
    .filter((a) => hasTime(a.time));
  if (!attempts.length) return [];
  if (attempts.length === 1) return [{ id: 'all', label: null, time: attempts[0].time }];
  return [
    { id: 'all', label: 'All attempts', time: addTimes(attempts.map((a) => a.time)) },
    ...attempts.map((a) => ({ id: `a${a.n}`, label: `Attempt ${a.n}`, time: a.time })),
  ];
}

/** The overview's line for a command that is often slow: "40 s on average, in 18 of 20 tasks". */
export function slowCommandText(c, tasks) {
  const runs = c.runs > c.tasks ? ` (${c.runs} runs)` : '';
  return `${formatTime(c.avgMs)} on average, in ${c.tasks} of ${tasks} ${tasks === 1 ? 'task' : 'tasks'}${runs}`;
}
