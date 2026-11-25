// The tall buttons at the page's sides for going between the branches and Code Space (see EdgeSwitch.jsx).

/** How close (in pixels) the pointer has to come to the side before its button shows. */
export const EDGE_REACH = 56;

/**
 * Whether the pointer at `x` (from the window's left) is close enough to the `side` ('left' or 'right') of a window
 * `width` wide for that side's button to show.
 */
export function nearEdge(x, width, side, reach = EDGE_REACH) {
  if (!Number.isFinite(x) || !Number.isFinite(width)) return false;
  return side === 'left' ? x <= reach : x >= width - reach;
}

/**
 * Which branch Code Space shows when opened from the side button: the branch picked in the picture, else the one
 * the project's own folder is on, else the branch Code Space showed last, else the main line. `branches`: the names
 * that can be shown (local and remote); a name not among them is skipped.
 */
export function codeSpaceBranch({ selected, checkout, last, branches, defaultBranch }) {
  const known = (name) => !!name && (!branches || branches.includes(name));
  for (const name of [selected, checkout?.branch, last]) if (known(name)) return name;
  return defaultBranch;
}
