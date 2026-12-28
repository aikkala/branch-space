// The words and remembered state of a run's "Ran with" block (RanWith in RunVars.jsx), at the top of a Console run and
// on a chat's command card: what its summary line shows (the Python environment, the run's own variables, the other
// projects it used) and whether there is more to unfold under it (every variable, the project's too, and which commit
// of each other project).

/** How many of a run's own variables its summary line shows before "+N more" (the rest are in the fold). */
export const FEW_OWN = 3;

/**
 * What a run's "Ran with" block shows, from `ran` (what it ran with, see ranWith on the server, or will run with, see
 * previewRanWith) and `deps` (the other projects it used, as the server records them):
 * `env`: what it ran in, such as conda environment “fit” (with "+ this branch’s own packages" for an overlay), or null;
 * `own`: how many variables it set itself; `shown`: how many of those the summary line shows; `more`: how many it
 * leaves to the fold ("+2 more"); `fromProject`: how many it got from the project's settings (or the .env file);
 * `overridden`: how many of its own took the place of the project's value; `deps`: how many other projects; `warned`:
 * one of those has a warning; `fold`: the fold holds something the summary line doesn't; `empty`: nothing to show.
 */
export function ranWithParts(ran, deps = [], { few = FEW_OWN } = {}) {
  const vars = ran?.vars ?? [];
  const own = vars.filter((v) => v.from === 'job');
  const fromProject = vars.length - own.length;
  const shown = Math.min(own.length, few);
  const more = own.length - shown;
  const list = (deps ?? []).filter(Boolean);
  const env = ran?.env ? `${ran.env}${ran.overlay ? ' + this branch’s own packages' : ''}` : null;
  return {
    env,
    own: own.length,
    shown,
    more,
    fromProject,
    overridden: own.filter((v) => v.replaced).length,
    deps: list.length,
    warned: list.some((d) => d.warning),
    fold: fromProject > 0 || more > 0 || list.length > 0,
    empty: !env && !vars.length && !list.length,
  };
}

/** The muted end of the summary line, for the variables only the fold lists: "+ 4 project variables", or ''. */
export function ranWithRestWords({ fromProject = 0 } = {}) {
  return fromProject ? `+ ${fromProject} project variable${fromProject === 1 ? '' : 's'}` : '';
}

/**
 * The hover text of the block's summary line: what it says and, when it opens (`fold`), what the fold holds.
 * `overridden`: how many the run set in place of the project's own value; `will`: it hasn't started yet.
 */
export function ranWithTitle({ fold = false, overridden = 0, will = false } = {}) {
  const ran = will ? 'will run' : 'ran';
  const lead = `What this ${ran} with: the Python environment, the environment variables set for this run only (in amber; where a name is also in the project's settings, this value wins) and the other projects it ${will ? 'will use' : 'used'}.`;
  if (!fold) return lead;
  const over = overridden ? ` Where the run sets a variable the project has too, the project's value is struck through and the run's follows it.` : '';
  return `${lead} Click to see every variable it ${ran} with, the project's too, and which branch and commit of each other project.${over}`;
}

const KEY = 'branch-space-console-tech-open';

/** Whether the person left a run's "Ran with" fold open last time (remembered in this browser for every run). */
export function techOpenAtFirst(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers whether the "Ran with" fold is open. */
export function rememberTechOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(KEY, open ? '1' : '0');
  } catch {
    // (A browser that keeps nothing: it simply starts folded each time.)
  }
}
