// The words of Settings → Project → Code Space (CodeSpaceSettings.jsx), kept apart so tests can check them.

/** Hover text for both controls while the main line has no .branch-space/ folder. */
export const NO_MAP_TITLE = 'This project has no Code Space descriptions yet. They start once the project is described from the Code Space view (“Describe this project…”).';

/**
 * The confirmation's sentence about the other open branches with description changes not on the main line yet
 * (`touching`: their names), or null when there are none.
 */
export function clashWords(touching = []) {
  const n = touching.length;
  if (!n) return null;
  const which = n === 1 ? '1 other open branch has' : `${n} other open branches have`;
  return `${which} changes under .branch-space/ compared with the main line. Jobs on ${n === 1 ? 'it' : 'them'} keep updating descriptions, and merging ${n === 1 ? 'it' : 'them'} after the removal will conflict.`;
}
