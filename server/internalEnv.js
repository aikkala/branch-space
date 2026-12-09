// Branch Space's own internal settings (its list of projects to reopen, its restart file, which branch it runs from…)
// live in the environment of the running server. Anything Claude or a Console command runs inherits that environment,
// so without this, a program started from a job could act on the real Branch Space by mistake.

/** Internal settings that stay: where the app keeps its files, and the choice to use an API key. */
const KEPT = new Set(['BRANCH_SPACE_HOME', 'BRANCH_SPACE_USE_API_KEY']);

/**
 * A copy of `env` without Branch Space's internal settings (every BRANCH_SPACE_… one except the ones in KEPT, and
 * PORT, which the server's own port comes from), for the programs Claude's jobs and the Console start.
 */
export function withoutInternalEnv(env = process.env) {
  const out = { ...env };
  for (const k of Object.keys(out)) if (k.startsWith('BRANCH_SPACE_') && !KEPT.has(k)) delete out[k];
  delete out.PORT;
  return out;
}
