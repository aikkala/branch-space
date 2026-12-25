// "Continue this task": when Claude's job on a branch failed or was interrupted, Claude carries on on the same
// branch. It first resumes its saved conversation (so it remembers what it was doing, see resumeMessage); if that
// conversation can't be picked up, it gets the original task again plus a note to look at what is already done
// (continuePrompt). The earlier attempts are kept on the job record (see attemptRecord).

export const PICK_UP = 'Pick up where the last attempt stopped.';

/**
 * Can Claude's job be continued? (It didn't finish, also when Claude's usage limit or a sign-in that ended stopped it, and it was a task, not a
 * PR catch-up.)
 */
export function canContinue(job) {
  return !!job && (job.status === 'failed' || job.status === 'interrupted' || job.status === 'stopped' || job.status === 'limit' || job.status === 'signedout') && job.kind !== 'catch-up';
}

/**
 * Can Claude's job be started over from another branch ("Start over from…")? Like canContinue, but only for a plain
 * task: a clash fix or catch-up only makes sense on its own branch.
 */
export function canRestart(job) {
  return canContinue(job) && job.kind === 'task';
}

/**
 * What the other projects this one uses (see deps.js) were set to for `job`, as choices for starting it over: the
 * same branch where it used an existing one, a fresh branch from the same place where it made its own. Linked
 * projects (`linked`: their folders) the job didn't use are left out again.
 */
export function restartChoices(job, linked = []) {
  const used = (job?.deps ?? []).map((d) => (d.created && d.from ? { path: d.path, from: d.from, create: true } : { path: d.path, branch: d.branch }));
  return [...used, ...linked.filter((p) => !used.some((u) => u.path === p)).map((p) => ({ path: p, skip: true }))];
}

/** The task as first asked, also when `job` was itself a continuation of an earlier attempt. */
export function originalTask(job) {
  return job.originalPrompt ?? job.prompt;
}

/** Why the last attempt stopped, in a few words: `reason` 'limit' when Claude ran into its usage limit. */
function howItStopped(job, reason) {
  if (reason === 'limit' || job.status === 'limit') return 'was stopped because Claude reached its usage limit';
  if (job.status === 'signedout') return 'was stopped because Claude\'s sign-in had run out';
  if (job.unfinishedReason) return `ended with Claude saying it was not finished (${job.unfinishedReason.replace(/\.$/, '')})`;
  if (job.status === 'stopped') return 'was stopped part-way by the person who asked for it';
  return job.status === 'interrupted' ? 'was interrupted before it finished' : 'failed part-way';
}

/**
 * What Claude is asked when its saved conversation can't be resumed: the original task, the pick-up note and what
 * the last attempt said. The work goes on on the same branch, which already has the earlier attempt's work.
 */
export function continuePrompt(job, { reason } = {}) {
  const parts = [
    originalTask(job).trim(),
    '',
    '---',
    `${PICK_UP} An earlier attempt at this task, on this same branch (\`${job.branch}\`), ${howItStopped(job, reason)}. ` +
      'Its work is already here, so look at what is already done (git log, the code, the tests, any uncommitted ' +
      'changes) and finish the task from there instead of starting over.',
  ];
  const said = job.summary?.trim();
  if (said) parts.push('', 'The last attempt ended with:', said.length > 2000 ? `…${said.slice(-2000)}` : said);
  return parts.join('\n');
}

/** The message that carries on Claude's own saved conversation ("you were stopped, please finish"). */
export function resumeMessage(job, { reason } = {}) {
  return [
    `Your work on this task ${howItStopped(job, reason)}. ${PICK_UP}`,
    `You are still on branch \`${job.branch}\`, and everything you did so far is there (anything you had not ` +
      'committed yet was saved in a commit). Check where you got to (git log, git status, the tests), then finish ' +
      'the task, commit your work, and end with the short plain-language summary as before.',
  ].join('\n\n');
}

/** What is kept of an earlier, unfinished attempt when the task carries on on the same branch. */
export function attemptRecord(job, n) {
  return {
    n,
    id: job.id ?? null,
    status: job.status,
    prompt: job.prompt ?? null,
    summary: job.summary ?? null,
    log: job.log ?? null,
    sessionId: job.sessionId ?? null,
    resumed: job.resumed ?? null,
    startSha: job.startSha ?? null,
    startedAt: job.startedAt ?? null,
    endedAt: job.endedAt ?? null,
    costUsd: job.costUsd ?? null,
    ranWith: job.ranWith ?? null,
    modelUsed: job.modelUsed ?? null,
    unfinishedReason: job.unfinishedReason ?? null,
    time: job.time ?? null, // where this attempt's time went (see buildTime.js)
  };
}

/**
 * What is kept of the last job on a branch when Claude starts a new request on that same branch ("Keep working on
 * this branch"): the task as asked, how it ended and its record, so the branch's history still shows it.
 */
export function earlierTask(job) {
  return {
    id: job.id ?? null,
    kind: job.kind ?? 'task',
    status: job.status,
    prompt: job.kind === 'catch-up' ? job.prompt ?? null : originalTask(job) ?? null,
    summary: job.summary ?? null,
    skipReason: job.skipReason ?? null,
    unfinishedReason: job.unfinishedReason ?? null,
    log: job.log ?? null,
    attempts: job.attempts?.length ?? 0,
    startedAt: job.startedAt ?? null,
    endedAt: job.endedAt ?? null,
    costUsd: job.costUsd ?? null,
    ranWith: job.ranWith ?? null,
    modelUsed: job.modelUsed ?? null,
  };
}

/** Which attempt `job` is: 1 for the first, 2 after one continuation, and so on. */
export function attemptNumber(job) {
  return job?.attempt ?? (job?.attempts?.length ?? 0) + 1;
}

const MODEL_FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'];

/**
 * Which Claude model's usage limit Claude's stop message says ran out ("You've reached your Opus limit",
 * "Fable 5 weekly limit reached · resets 3pm", "usage limit for Sonnet reached"), as the model's id in
 * Settings ('fable', 'opus', 'sonnet', 'haiku'), or null when the message doesn't name one (or isn't about a limit).
 * "Continue with another model…" says so and doesn't offer that model first.
 */
export function limitedModel(text) {
  const s = String(text ?? '');
  const name = MODEL_FAMILIES.join('|');
  // "<model> [4.5] [weekly|5-hour|usage] limit", within one sentence.
  const before = new RegExp(`\\b(${name})\\b[\\w .-]{0,30}?\\blimit`, 'i').exec(s);
  // "limit for/on [Claude] <model>".
  const after = new RegExp(`\\blimit\\s+(?:for|on|of)\\s+(?:claude\\s+)?(${name})\\b`, 'i').exec(s);
  const hit = [before, after].filter(Boolean).sort((a, b) => a.index - b.index)[0];
  return hit ? hit[1].toLowerCase() : null;
}
