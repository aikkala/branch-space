// How far along describing each part of the project is, for Code Space's "Describe the rest…" (see
// docs/code-space.md, "Describing an existing project"). Pure, so the tests can check it.

/**
 * The code files of a part of the project that are still there (not files such as styles.css or package.json, which
 * Code Space can't read classes and functions from), with how many of them Claude has described.
 * Returns { total, described, missing: [paths of code files with no description from Claude] }.
 */
export function partProgress(files = []) {
  const code = files.filter((f) => f.kind === 'file' && f.language && f.change !== 'removed');
  const missing = code.filter((f) => f.descriptionSource !== 'claude').map((f) => f.path);
  return { total: code.length, described: code.length - missing.length, missing };
}

/**
 * The parts of the project that still have code files without a description from Claude, each as
 * { group, total, described, missing }, in the order given.
 */
export function partsToDescribe(groups, filesOf) {
  return groups
    .map((group) => ({ group, ...partProgress(filesOf.get(group.id) ?? []) }))
    .filter((p) => p.missing.length > 0);
}

/** How far along a part is, in plain words: "12 of 14 files described". */
export function progressText({ total, described }) {
  if (!total) return 'no code files';
  if (described === total) return total === 1 ? 'its file is described' : `all ${total} files described`;
  return `${described} of ${total} ${total === 1 ? 'file' : 'files'} described`;
}
