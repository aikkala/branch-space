// "Ask Claude" on a Console job's tab (Console.jsx, AskClaude.jsx): opens a chat with a removable chip naming the run on
// show ("Job 3 · run 2 · failed (exit 1)") in its message box. On send the server gives Claude a note about that run
// (see server/runAsk.js). These are the pure parts: which chat opens, the chip's words, and the list of chips.

/** How many runs one message may ask about (the server keeps to the same, see MAX_RUN_ASKS in server/runAsk.js). */
export const MAX_ASKS = 5;

/** How a run stands, in the chip's few words (as runAskStatus in server/runAsk.js). */
export function askStatus(j) {
  if (!j) return 'unknown';
  if (j.status === 'queued') return 'waiting in the queue';
  if (j.status === 'running') return 'running';
  if (j.status === 'done') return 'finished OK';
  if (j.status === 'stopped') return j.exitCode != null && j.exitCode !== 0 ? `stopped (exit ${j.exitCode})` : 'stopped';
  if (j.status === 'failed') return j.exitCode == null ? "couldn't start" : `failed (exit ${j.exitCode})`;
  return String(j.status ?? 'unknown');
}

/** A run's chip: the job's name (or "Job 3"), the run's number and how it stands ("Job 3 · run 2 · failed (exit 1)"). */
export function askLabel({ run, tab = null, runN = 1 }) {
  const job = tab?.name || (tab?.n ? `Job ${tab.n}` : run?.name || 'A job');
  return `${job} · run ${runN} · ${askStatus(run)}`;
}

/**
 * Whether run `j` went wrong, so "Ask Claude" is the button that stands out on its tab: it failed (or couldn't start),
 * or was stopped with an error.
 */
export function askWentWrong(j) {
  return j?.status === 'failed' || (j?.status === 'stopped' && !!j.error);
}

/**
 * The branch of the chat "Ask Claude" opens for run `run` of Console tab `tab` (`runs`: the tab's runs, oldest first):
 * the chat the job came from (a job remembers it: the run's own `chat`, or the tab's `from` / its first run's chat for a
 * run again on that same branch), else, for a job started in the Console or a run again on another branch, the branch
 * the run ran on. Always the current chat on that branch, never an earlier, closed one. A branch that is gone falls back
 * to the run's branch, then to the main line (`defaultBranch`). `branches`: the branches the page has ({ name }).
 */
export function askChatBranch(run, { tab = null, runs = [], branches = [], defaultBranch = null } = {}) {
  if (!run) return defaultBranch;
  const first = runs[0] ?? run;
  const origin = tab?.from?.branch ?? first?.chat?.branch ?? null;
  const want = run.chat?.branch ?? (origin && run.branch === first.branch ? origin : null) ?? run.branch ?? null;
  const known = (b) => !!b && (!branches.length || branches.some((x) => x.name === b));
  if (known(want)) return want;
  if (known(run.branch)) return run.branch;
  return defaultBranch;
}

/** The chip for run `run` of tab `tab` (its `runN`), as the chat's message box keeps it: { job, tab, label }. */
export function askChip({ run, tab = null, runN = 1 }) {
  return { job: run.id, tab: tab?.id ?? run.tab ?? null, label: askLabel({ run, tab, runN }) };
}

/**
 * The chips in the message box with `chip` added, as attached files are: several may go with one message; the same run
 * again replaces its chip (its words may have changed), and the oldest goes when there are more than MAX_ASKS.
 */
export function withAsk(list = [], chip) {
  if (!chip?.job) return list;
  const at = list.findIndex((c) => c.job === chip.job);
  if (at >= 0) return list.map((c, i) => (i === at ? chip : c));
  return [...list, chip].slice(-MAX_ASKS);
}

/** The hover text of "Ask Claude" on a run's tab, saying which chat opens (`branch`) and what Claude gets. */
export function askTitle(branch, run) {
  const what = askWentWrong(run) ? 'why this run went wrong' : 'about this run';
  return `Ask Claude ${what}: opens the chat about ${branch} with this run attached to your message. Claude then gets its command, variables, branch and commit, how it ended, the end of its output and its whole log.`;
}
