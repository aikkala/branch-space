import { autopilotHolds } from './taskActions.js';

// What a project's page says about its Claude account's sign-in (see SignedOutNotice.jsx), and what is offered for
// work that stopped because the sign-in had ended (a job whose status is 'signedout', see Jobs.finish in
// server/jobs.js). `account`: { id, name, signedIn: true | false | null (not known), expiresAt } from the server.

/** How long before a sign-in ends the page says so. Keep in step with SOON_MS in server/accountWatch.js. */
export const SOON_MS = 3 * 24 * 60 * 60 * 1000;

export const stoppedBySignIn = (job) => job?.status === 'signedout';

/** Is `account` known to need signing in? */
export const signedOut = (account) => account?.signedIn === false;

const SIGN_IN_EVENT = 'branch-space:sign-in';
/** Open the sign-in window for `account` ({ id, name }) from anywhere on a project's page. */
export const openSignIn = (account) => window.dispatchEvent(new CustomEvent(SIGN_IN_EVENT, { detail: { id: account?.id ?? 'default', name: account?.name ?? 'Default' } }));
/** Hear when it is asked for; returns how to stop. */
export function onSignInAsked(fn) {
  const hear = (e) => fn(e.detail);
  window.addEventListener(SIGN_IN_EVENT, hear);
  return () => window.removeEventListener(SIGN_IN_EVENT, hear);
}

/** "in 3 days", "in 5 hours", "in less than an hour": how long until `at`. */
export function untilWords(at, now = Date.now()) {
  const hours = Math.floor((at - now) / 3600_000);
  if (hours < 1) return 'in less than an hour';
  if (hours < 48) return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `in ${Math.floor(hours / 24)} days`;
}

/** Whether a signed-in account's sign-in ends soon enough to say so. */
export const endsSoon = (account, now = Date.now()) => !!account?.signedIn && account.expiresAt != null && account.expiresAt - now <= SOON_MS;

/** "Claude was signed out of the account Work": why work stopped, for the branch panel and hover texts. */
export function signedOutText(job) {
  const name = job?.signedOut?.account?.name ?? job?.account?.name;
  return `Claude was signed out${name ? ` of the account ${name}` : ''}`;
}

/**
 * What the notice at the top of a project's page says, or null: { kind: 'out' | 'soon' | 'continue', key, ... }.
 * 'out': the account isn't signed in; 'soon': its sign-in ends within SOON_MS; 'continue': it is signed in, and
 * `branches` stopped when it wasn't (those autopilot carries on by itself are left out). `hidden`: the key of the
 * one the person put away ("Not now"): it stays away until there is something else to say; 'out' can't be put away.
 */
export function signInNotice({ account, jobs = {}, tasks = null, hidden = null, now = Date.now() }) {
  if (!account) return null;
  if (signedOut(account)) return { kind: 'out', key: 'out' };
  const branches = account.signedIn
    ? Object.values(jobs ?? {}).filter((j) => stoppedBySignIn(j) && !autopilotHolds(tasks, j.branch)).map((j) => j.branch)
    : [];
  const all = [];
  if (branches.length) all.push({ kind: 'continue', key: `continue:${branches.map((b) => `${b}@${jobs[b]?.endedAt ?? ''}`).sort().join(',')}`, branches });
  // (Put away, it is said again the next day.)
  if (endsSoon(account, now)) all.push({ kind: 'soon', key: `soon:${account.id}:${account.expiresAt}:${new Date(now).toDateString()}`, when: untilWords(account.expiresAt, now) });
  return all.find((n) => n.key !== hidden) ?? null;
}
