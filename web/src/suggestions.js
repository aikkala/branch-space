// What the page says about suggestions sent to the official Branch Space (see Suggest.jsx and server/contribute.js).
// Pure functions, tested in server/suggestions.test.js.
//
// A suggestion is { number, url, title, branch, state, sentSha, mine, included, … }: `branch` is null for the whole
// main line of the customised copy, `state` 'waiting' | 'accepted' | 'turned-down', `mine` says it was sent from the
// customisation in progress, `included` ('running' | 'update' | null) whether an accepted one has reached the Branch
// Space on this computer.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A short, plain name for a suggestion's state. */
export const suggestionLabel = (s) =>
  s?.state === 'accepted' ? 'Your suggestion was accepted'
  : s?.state === 'turned-down' ? 'Your suggestion was turned down'
  : 'Your suggestion is waiting for review';

/** The suggestion of `branch` sent from the customisation in progress, or null. */
export function branchSuggestion(customisation, branch) {
  return (customisation?.suggestions ?? []).findLast((r) => r.branch === branch && r.mine) ?? null;
}

/** Whether the branch (its tip now: `sha`) has changes made after its waiting suggestion was sent. */
export function hasNewChanges(record, sha) {
  return record?.state === 'waiting' && !!sha && !!record.sentSha && record.sentSha !== sha;
}

/**
 * Whether "Add my latest changes…" is worth offering: the suggestion waits, is the person's own, and its slot's tip
 * (the branch's, or the main line's: `sha`) moved after it was sent.
 */
export const canAddChanges = (record, sha) => !!record?.mine && hasNewChanges(record, sha);

/**
 * What the Suggest window should do with what the server's /prepare said: 'add' (a waiting suggestion gets the
 * changes made since), 'nothing-new' (it waits and nothing changed since: don't offer a second one) or 'new'.
 */
export function suggestOutcome(ready) {
  if (!ready?.waitingHere) return 'new';
  return ready.unsent ? 'add' : 'nothing-new';
}

/** The few words after a branch's name in the picture, or null. */
export function branchTag(record) {
  if (!record) return null;
  if (record.state === 'accepted') return record.included === 'running' ? 'suggestion accepted · in Branch Space now' : 'suggestion accepted';
  if (record.state === 'turned-down') return 'suggestion turned down';
  return 'suggested · waiting for review';
}

/** What to say about an accepted suggestion reaching this computer's Branch Space. */
export function includedText(record) {
  if (record?.state !== 'accepted') return null;
  if (record.included === 'running') return 'Your change is now included in the Branch Space you are using.';
  if (record.included === 'update') return 'It comes with the next official update: press "Update app" at the top of the page to get it.';
  return 'It reaches your Branch Space with an official update. Branch Space tells you when it has.';
}

/**
 * The top bar's summary of the branches' suggestions: { text, state, title }, or null when there are none. Says first
 * when an accepted one has arrived in the Branch Space running here.
 */
export function suggestionsSummary(list = []) {
  const branches = list.filter((r) => r.branch);
  if (!branches.length) return null;
  const arrived = branches.filter((r) => r.state === 'accepted' && r.included === 'running');
  if (arrived.length) {
    return {
      text: arrived.length === 1 ? 'Your change is in Branch Space now' : `${arrived.length} of your changes are in Branch Space now`,
      state: 'accepted',
      title: 'Suggestions of yours were accepted and are now included in the Branch Space you are using. Click to see them.',
    };
  }
  const count = (state) => branches.filter((r) => r.state === state).length;
  const waiting = count('waiting');
  const accepted = count('accepted');
  const turnedDown = count('turned-down');
  const parts = [waiting && `${waiting} waiting`, accepted && `${accepted} accepted`, turnedDown && `${turnedDown} turned down`].filter(Boolean);
  return {
    text: `${branches.length === 1 ? 'Suggestion' : 'Suggestions'}: ${parts.join(' · ')}`,
    state: waiting ? 'waiting' : accepted ? 'accepted' : 'turned-down',
    title: `${plural(branches.length, 'branch', 'branches')} suggested to the official Branch Space. Click to see how each stands.`,
  };
}

/**
 * The question asked before the customised copy is thrown away ("Discard this customisation"). `facts` comes from
 * the server (GET /api/launcher/customise/discard): { unsent, waiting, suggested }: how many changes were never
 * suggested, whether a suggestion still waits for review, and whether one was sent at all (it stays on GitHub).
 */
export function discardQuestion(facts = {}) {
  const parts = ['Throw away your customised copy of Branch Space? Its changes will be deleted from this computer.'];
  const unsent = Number(facts.unsent) || 0;
  if (unsent > 0) {
    parts.push(unsent === 1
      ? 'It has 1 commit that was never suggested to the official Branch Space.'
      : `It has ${unsent} commits that were never suggested to the official Branch Space.`);
  }
  if (facts.waiting) parts.push('Your suggestion is still waiting for review.');
  if (facts.suggested) parts.push('Your suggestion stays on GitHub.');
  return parts.join(' ');
}
