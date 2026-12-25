import { resetText } from './taskActions.js';
import { shortModel } from './taskModel.js';
import { signedOut, stoppedBySignIn } from './signInNotice.js';

// Work Claude's usage limit stopped (a job whose status is 'limit', see Jobs.finish in server/jobs.js): what the page
// says about it, and what "Continue" offers, depending on the Claude account the project uses now.

/** Whether Claude's usage limit stopped the work on a branch (`job`: its latest job). */
export const stoppedByLimit = (job) => job?.status === 'limit';

/**
 * The account to say: "the account Personal" (so a name such as "Default" isn't read as a model's), or "your Claude
 * account" when it isn't known.
 */
export const accountWords = (account) => (account?.name ? `the account ${account.name}` : 'your Claude account');

/** "13:10" (today) or "Fri 18 Dec 13:10", for when Claude's allowance starts over; null when not known. */
export function resetWords(resetsAt) {
  return resetsAt ? resetText(new Date(resetsAt)) : null;
}

/**
 * The reset time short enough for a button: "at 01:00" while it is less than a day away (the time alone can't be
 * mistaken then), else "Fri 09:00". The full date is in the button's hover text.
 */
export function buttonWhen(at, now = Date.now()) {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (date.getTime() - now < 24 * 3600 * 1000) return `at ${time}`;
  return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** "Claude ran out of usage on the account Personal · resets at 13:10": the whole line, for the branch panel and the tooltip. */
export function usageStopText(job) {
  const limit = job?.usageLimit ?? {};
  const at = resetWords(limit.resetsAt);
  return `Claude ran out of usage on ${accountWords(limit.account ?? job?.account)}${at ? ` · resets at ${at}` : ''}`;
}

/**
 * Whether a job's summary is only Claude's short stop message at the usage limit ("You've hit your 5-hour limit"), which
 * the out-of-usage box already says in its own words, rather than a summary of the work.
 */
export function limitMessageOnly(summary) {
  const text = String(summary ?? '').trim();
  return !!text && text.length <= 200 && !text.includes('\n');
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
 * The main way to carry on work Claude stopped (`job`: the branch's latest job), with `account` the account the project
 * uses now: the main part of the Continue split button, and the merge window's "Continue" button. When the usage limit
 * stopped it on the account still chosen and that limit hasn't reset (nor is carrying on at a time set already), carrying
 * on now would stop again at once, so the main way is to carry on by itself at the reset time:
 * { kind: 'later', at, label, title }. Otherwise { kind: 'now', label, title }, "↻ Continue this task" (or, for work
 * its account's sign-in stopped, { kind: 'signin' } while the account the project uses is still signed out; for work
 * the limit stopped, "↻ Continue on Work" when another account is chosen now, "↻ Continue now" when a time is set).
 */
export function continueMain(job, account, now = Date.now()) {
  if (stoppedBySignIn(job) && signedOut(account)) {
    return { kind: 'signin', label: `Sign in to ${account.name ?? 'Claude'}`, title: 'Claude can carry on here, in the same conversation, once this account is signed in again' };
  }
  if (stoppedByLimit(job)) {
    const choice = continueChoice(job, account, now);
    if (choice.waitUntil && !job.continueAt) {
      return {
        kind: 'later',
        at: choice.waitUntil,
        label: `Continue ${buttonWhen(choice.waitUntil, now)} by itself`,
        title: `${accountWords(account ?? job.usageLimit?.account ?? job.account)} is out of usage until ${resetWords(choice.waitUntil)}. Claude picks up the same conversation at that time and carries on where it stopped; nothing needs to stay open.`,
      };
    }
    if (job.continueAt) {
      return { kind: 'now', label: '↻ Continue now', title: 'Start Claude at once instead of at the time set; if the limit hasn\'t reset yet, it stops again straight away' };
    }
    if (!choice.sameAccount) {
      return { kind: 'now', label: `↻ Continue on ${account?.name ?? 'this account'}`, title: carryOverText(account?.name ?? 'the account this project uses now') };
    }
  }
  return {
    kind: 'now',
    label: '↻ Continue this task',
    title: 'Claude carries on right here, on this branch: it picks up its earlier conversation if it can, otherwise it gets the same task and finishes what\'s already done. The work so far is kept.',
  };
}

/**
 * The hint under "With another model…" in the Continue split button's menu (`choice`: what continueChoice gives): when
 * the account's limit is still used up, that another model shares it (or, when only one model's own limit ran out,
 * that another model can carry on now); otherwise what it does.
 */
export function anotherModelHint(job, choice) {
  const note = anotherModelNote(job, choice);
  if (note && !job?.limitedModel) return `Every model uses the same account's limit, so it would most likely stop again until ${resetWords(choice.waitUntil)}.`;
  return note ?? 'Pick another Claude model or reasoning level; Claude carries on with it on this branch now, and the task keeps it.';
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
    intro: !stopped.length ? null : switched.stopped.some((s) => s.signedOut) ? 'Stopped, and can carry on:' : 'Stopped by the usage limit:',
    stopped,
    label: stopped.length === 1 ? `Continue on ${on}` : `Continue all ${stopped.length} on ${on}`,
    carry: stopped.length ? carryOverText(to) : null,
    notNow: stopped.length ? 'The work stays stopped; you can continue it from each branch\'s panel.' : null,
  };
}
