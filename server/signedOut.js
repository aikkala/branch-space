/**
 * Claude's sign-in running out: telling from what Claude says, or from `claude auth status`, that an account has to
 * be signed in again. A sign-in has a fixed end (about a month) that using it doesn't move, and only the person can
 * renew it, in a browser. Shared by claude.js (every run), jobs.js (a branch stopped by it gets its own state, see
 * Jobs.finish), accounts.js and accountWatch.js.
 */

/** Does Claude Code's own error text say its account isn't signed in, or its sign-in ran out or was withdrawn? */
export function looksSignedOut(text) {
  return typeof text === 'string' && /^\s*(not logged in\b|failed to authenticate\b)|please run \/login|run `?claude auth login/i.test(text);
}

/**
 * Whether one event of Claude's stream (stream-json) says the run ended because its account isn't signed in: only
 * its last word, an error `result` saying so (Claude's own work may well talk about signing in).
 */
export function signedOutOf(ev) {
  return !!ev && typeof ev === 'object' && ev.type === 'result' && !!ev.is_error && looksSignedOut(ev.result);
}

/** When the sign-in described by `claude auth status` ends (ms), or null when it doesn't say. */
export function signInEnds(status) {
  const at = status?.loginExpiresAt ? Date.parse(status.loginExpiresAt) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** Is `status` (from `claude auth status`) signed in now? Claude Code goes on saying "loggedIn" after the end. */
export function signedInNow(status, now = Date.now()) {
  const ends = signInEnds(status);
  return !!status?.loggedIn && (ends == null || ends > now);
}
