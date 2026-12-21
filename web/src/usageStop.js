import { resetText } from './taskActions.js';
import { shortModel } from './taskModel.js';

// Work Claude's usage limit stopped (a job whose status is 'limit', see Jobs.finish in server/jobs.js): what the page
// says about it, and what "Continue" offers, depending on the Claude account the project uses now.

/** Whether Claude's usage limit stopped the work on a branch (`job`: its latest job). */
export const stoppedByLimit = (job) => job?.status === 'limit';

/** The account's name to say ("Personal"), or "your Claude account" when it isn't known. */
const accountWords = (account) => (account?.name ? account.name : 'your Claude account');

/** "13:10" (today) or "Fri 18 Dec 13:10", for when Claude's allowance starts over; null when not known. */
export function resetWords(resetsAt) {
  return resetsAt ? resetText(new Date(resetsAt)) : null;
}

/** "Claude ran out of usage on Personal · resets at 13:10": the whole line, for the branch panel and the tooltip. */
export function usageStopText(job) {
  const limit = job?.usageLimit ?? {};
  const at = resetWords(limit.resetsAt);
  return `Claude ran out of usage on ${accountWords(limit.account ?? job?.account)}${at ? ` · resets at ${at}` : ''}`;
}

/** The short label next to the branch in the picture: "Out of usage · resets 13:10". */
export function usageStopLabel(job) {
  const at = resetWords(job?.usageLimit?.resetsAt);
  return `Out of usage${at ? ` · resets ${at}` : ''}`;
}

/**
 * What "Continue" can do for work the usage limit stopped, with `current` the account the project uses now
 * ({ id, name }): { sameAccount, waitUntil, account }. `waitUntil` (ms) is set when the account now chosen is the one
 * that ran out and its allowance hasn't started over yet: carrying on now would most likely stop again at once, so
 * the page offers to carry on by itself then. `account`: the account Claude would carry on with.
 */
export function continueChoice(job, current, now = Date.now()) {
  const ranOn = job?.usageLimit?.account ?? job?.account ?? null;
  const currentId = current?.id ?? 'default';
  const sameAccount = !ranOn || (ranOn.id ?? 'default') === currentId;
  const resetsAt = job?.usageLimit?.resetsAt ?? null;
  return { sameAccount, waitUntil: sameAccount && resetsAt && resetsAt > now ? resetsAt : null, account: current ?? null };
}

/**
 * Whether carrying on with another model would stop again at once, for the box under "out of usage" (`choice`: what
 * continueChoice gives). Models share the account's limit, so on the account that ran out another model stops again
 * straight away, unless Claude's stop message named one model whose own limit ran out (job.limitedModel). One short
 * sentence, or null when the account's limit has started over or the work ran on another account (nothing to warn of).
 */
export function anotherModelNote(job, choice) {
  if (!choice?.waitUntil) return null;
  const only = shortModel(job?.limitedModel);
  return only
    ? `Only ${only}'s own limit ran out, so another model can carry on now.`
    : 'Another model uses the same account\'s limit, so it would stop again at once.';
}

/**
 * What carrying stopped work on on another Claude account (`to`: its name) does with Claude's conversation: one
 * short line for wherever that is offered. (Branch Space copies the conversation over to that account first, see
 * server/carryConversation.js.)
 */
export function carryOverText(to) {
  return `Claude picks up its earlier conversation on ${to ?? 'the new account'}; if it can't, it starts fresh but keeps all the work on the branch.`;
}

/**
 * After the person chose another Claude account (`switched`, from POST /api/accounts/project: { from, running,
 * stopped }): what to tell them, or null when nothing is going on. { text, intro, stopped, carry, label, notNow }:
 * `text` says Claude work already going keeps the account it started with (empty when none is); `stopped` lists the
 * branches the usage limit stopped, with `intro` the short line before them (a sentence naming the branch when
 * there is one); `label` is the Continue button's text (`to`: the new account's name), `carry` its hover text (what
 * then happens to Claude's conversation) and `notNow` the hover text of the button that only closes the note.
 */
export function switchNote(switched, to) {
  if (!switched) return null;
  const running = switched.running ?? 0;
  const stopped = (switched.stopped ?? []).map((s) => s.branch);
  if (!running && !stopped.length) return null;
  const from = switched.from?.name ?? 'the old account';
  const text = running
    ? `${running === 1 ? 'Work already going keeps' : `The ${running} pieces of work already going keep`} using ${from}; only new work uses ${to ?? 'the new account'}.`
    : '';
  const on = to ?? 'this account';
  return {
    text,
    intro: stopped.length ? 'Stopped by the usage limit:' : null,
    stopped,
    label: stopped.length === 1 ? `Continue on ${on}` : `Continue all ${stopped.length} on ${on}`,
    carry: stopped.length ? carryOverText(to) : null,
    notNow: stopped.length ? 'The work stays stopped; you can continue it from each branch\'s panel.' : null,
  };
}
