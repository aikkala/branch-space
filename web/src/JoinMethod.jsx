import { JOIN_WORDS, normalJoin, otherJoin } from './joinMethod.js';

/**
 * The small, quiet switch next to a merge (or PR accept) button: says how the branch joins the main line now, saying
 * what the "steps" in the button's words are (its commits), and switches to the other way just for this merge (see
 * joinMethod.js). The project's usual way stays as it is.
 */
export function JoinSwitch({ method, onChange, disabled = false }) {
  const now = normalJoin(method);
  const other = otherJoin(now);
  return (
    <p className="join-switch muted small">
      {/* "Steps" are the branch's commits: said once here, next to the button that names them. */}
      {now === 'squash'
        ? 'As one step: its commits are squashed into a single new commit on the main line.'
        : 'All steps: each of its commits is kept in the main line\'s history, joined by a merge commit.'}{' '}
      {/* A small button rather than a link, so the other way isn't missed. */}
      <button type="button" className="join-switch-button" disabled={disabled} onClick={() => onChange(other)}
              title={`${JOIN_WORDS[other].hint} Just for this one; Settings → Project sets the usual way.`}>
        {other === 'squash' ? 'Combine into one step instead' : 'Keep all steps instead'}
      </button>
    </p>
  );
}
