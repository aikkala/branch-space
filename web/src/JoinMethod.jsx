import { JOIN_WORDS, normalJoin, otherJoin } from './joinMethod.js';

/**
 * The small, quiet switch next to a merge (or PR accept) button: says how the branch joins the main line now, and switches to the other way just for this merge (see
 * joinMethod.js). The project's usual way stays as it is.
 */
export function JoinSwitch({ method, onChange, disabled = false }) {
  const now = normalJoin(method);
  const other = otherJoin(now);
  return (
    <p className="join-switch muted small">
      {now === 'squash'
        ? 'Squash: its commits become a single new commit on the main line.'
        : 'Merge commit: each of its commits is kept in the main line\'s history.'}{' '}
      {/* A small button rather than a link, so the other way isn't missed. */}
      <button type="button" className="join-switch-button" disabled={disabled} onClick={() => onChange(other)}
              title={`${JOIN_WORDS[other].hint} Just for this one; Settings → Project sets the usual way.`}>
        {other === 'squash' ? 'Squash into one commit instead' : 'Keep all commits instead'}
      </button>
    </p>
  );
}
