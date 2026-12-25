import { JOIN_WORDS, normalJoin, otherJoin, otherJoinLabel, otherJoinTitle } from './joinMethod.js';
import { SplitButton } from './SplitButton.jsx';

/**
 * The button that merges (or accepts a PR) as a split button: the main part says how the branch joins now (its hover
 * text explains that way) and the ▾ offers the other way, just for this merge (see joinMethod.js); the project's usual
 * way stays as it is. Without a choice (`method` empty) it is a plain button. `variant`: 'primary', 'danger' or 'warning'.
 */
export function JoinButton({ method, onChange, label, onClick, disabled = false, variant = 'primary', title }) {
  const items = method
    ? [{ key: 'other', label: otherJoinLabel(method), title: otherJoinTitle(method), onClick: () => onChange(otherJoin(method)) }]
    : [];
  return (
    <SplitButton label={label} onClick={onClick} disabled={disabled} variant={variant} items={items}
                 title={title ?? (method ? JOIN_WORDS[normalJoin(method)].hint : undefined)} menuLabel="Merge the other way, just this once" />
  );
}
