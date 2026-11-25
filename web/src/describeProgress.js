// How far along describing each part of the project is, for Code Space's "Describe the rest…" (see
// docs/code-space.md, "Describing an existing project"). Pure, so the tests can check it.

/**
 * The code files of a part of the project that are still there (not files such as styles.css or package.json, which
 * Code Space can't read classes and functions from), with how many of them Claude has described, and which have
 * descriptions that may be out of date (the code changed since they were written).
 * Returns { total, described, missing: [paths of code files with no description from Claude],
 * stale: [paths of code files with out-of-date descriptions], staleCount: how many descriptions are out of date }.
 */
export function partProgress(files = []) {
  const code = files.filter((f) => f.kind === 'file' && f.language && f.change !== 'removed');
  const missing = code.filter((f) => f.descriptionSource !== 'claude').map((f) => f.path);
  const outdated = code.filter((f) => f.staleCount > 0);
  return {
    total: code.length,
    described: code.length - missing.length,
    missing,
    stale: outdated.map((f) => f.path),
    staleCount: outdated.reduce((n, f) => n + f.staleCount, 0),
  };
}

/**
 * The parts of the project that still have code files without a description from Claude, or descriptions that may
 * be out of date, each as { group, total, described, missing, stale, staleCount }, in the order given.
 */
export function partsToDescribe(groups, filesOf) {
  return groups
    .map((group) => ({ group, ...partProgress(filesOf.get(group.id) ?? []) }))
    .filter((p) => p.missing.length > 0 || p.stale.length > 0);
}

/** How far along a part is, in plain words: "12 of 14 files described, 3 may be out of date". */
export function progressText({ total, described, staleCount = 0 }) {
  if (!total) return 'no code files';
  const done = described === total
    ? (total === 1 ? 'its file is described' : `all ${total} files described`)
    : `${described} of ${total} ${total === 1 ? 'file' : 'files'} described`;
  return staleCount > 0 ? `${done}, ${staleCount} may be out of date` : done;
}

/** The label of Code Space's button for describing more: what it will mostly do, given partsToDescribe(). */
export function describeMoreLabel(parts = []) {
  const missing = parts.some((p) => p.missing.length > 0);
  const stale = parts.some((p) => p.stale.length > 0);
  if (missing && stale) return 'Describe the rest and update…';
  if (stale) return 'Update out-of-date descriptions…';
  return 'Describe the rest…';
}
