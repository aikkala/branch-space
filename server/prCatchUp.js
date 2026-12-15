// Bringing the main line here up to date right after a PR is accepted here (see runCatchUp in project.js): how it
// went, from the main line's comparison with GitHub's copy, and why GitHub couldn't be asked, in plain words.

/**
 * Where a main line stands after a catch-up. `cmp`: its comparison with GitHub's copy ({ ahead, behind, missing },
 * see compareWithRemote; null when there is no copy); `result`: what catchUpFromRemote said (or null); `busy`: Claude
 * works on it right now. Resolves to { state: 'done' } when it has everything GitHub's has, { state: 'diverged',
 * ahead } when it has changes of its own not sent yet (so it can't simply move on), else { state: 'held', reason }
 * ('busy', 'dirty' or 'failed'): it could simply move on, but not right now.
 */
export function catchUpState(cmp, result = null, { busy = false } = {}) {
  if (!cmp || cmp.missing || !(cmp.behind > 0)) return { state: 'done' };
  if (cmp.ahead > 0) return { state: 'diverged', ahead: cmp.ahead, reason: null, error: null };
  const reason = result === 'busy' || result === 'dirty' ? result : busy ? 'busy' : 'failed';
  return { state: 'held', ahead: 0, reason, error: null };
}

/** Why GitHub couldn't be reached, in plain words, from git's or `gh`'s message (may be empty). */
export function unreachedWords(message) {
  const m = String(message ?? '');
  if (!m || /resolve host|unable to access|could not read from remote|network|timed? ?out|connection|unreachable|offline/i.test(m)) {
    return "GitHub couldn't be reached. Is the internet connection working?";
  }
  if (/auth|denied|permission|credential|403|401/i.test(m)) return "GitHub didn't let Branch Space download from it. Check that you are signed in to GitHub.";
  return "GitHub couldn't be asked for its newest changes just now.";
}
