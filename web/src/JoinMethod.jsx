import { JOIN_WORDS, normalJoin, otherJoin } from './joinMethod.js';

/**
 * The small, quiet switch next to a merge (or PR accept) button: says how the branch joins the main line now and
 * switches to the other way just for this merge (see joinMethod.js). The project's usual way stays as it is.
 */
export function JoinSwitch({ method, onChange, disabled = false }) {
  const now = normalJoin(method);
  const other = otherJoin(now);
  return (
    <p className="join-switch muted small">
      {now === 'squash' ? 'Its steps are combined into one.' : 'All its steps are kept.'}{' '}
      <button type="button" className="link" disabled={disabled} onClick={() => onChange(other)}
              title={`${JOIN_WORDS[other].hint} Just for this one; Settings → Project sets the usual way.`}>
        {other === 'squash' ? 'Combine into one step instead' : 'Keep all steps instead'}
      </button>
    </p>
  );
}
