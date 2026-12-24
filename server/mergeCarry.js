// Carrying branches' merge checks over to a main line that moved on (see Repo.carryMergeChecks).
//
// When the main line moves from commit `from` to a later commit `target` (a merge, a fast-forward), every branch's
// "can it merge into the main line?" answer is asked again, one `git merge-tree` per branch: seconds with thousands of
// branches. But for most branches the answer can't change. With `base` the one commit where a branch split from the
// main line, the three-way merge of base, main line and branch gives the same clashes for `target` as for `from` when:
// - the branch has none of the commits the main line gained (so `base` is still where they split),
// - no file the branch changed since `base` is among the files the main line changed from `from` to `target`,
// - and nothing git's rename detection does could pair the branch's files differently now (see carryVerdict).
// A branch that merged the main line in since it split (say with "get newest") meets the main line at several
// commits; `base` is then the one all the others lead to, which is git's merge base for both merges (see latestPoints).
// Only then is the earlier answer reused; anything unclear means asking git again, as before.

const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The bare outcome of `git merge-tree` that an earlier merge check `was` stands for: { status: 'clean' | 'conflict',
 * files }, or null when it can't be carried over (no check, already merged, or no shared history).
 */
export function rawMergeOutcome(was) {
  if (!was || typeof was !== 'object') return null;
  if (was.status === 'clean') return { status: 'clean', files: [] };
  if (was.status !== 'conflict' || was.unrelated) return null;
  // Left-over clash marks (see Repo.leftoverConflicts) are found apart from merge-tree, which itself merged cleanly.
  if (was.unresolved) return { status: 'clean', files: [] };
  return Array.isArray(was.files) ? { status: 'conflict', files: [...was.files] } : null;
}

/** `git diff-tree --name-status -z` output as [{ status, path }]; with `--stdin`, a Map of commit id -> that list. */
export function parseNameStatus(out, { byCommit = false } = {}) {
  const parts = String(out ?? '').split('\0');
  if (parts.at(-1) === '') parts.pop();
  if (!byCommit) {
    const list = [];
    for (let i = 0; i + 1 < parts.length; i += 2) list.push({ status: parts[i][0], path: parts[i + 1] });
    return list;
  }
  const map = new Map();
  let list = null;
  for (let i = 0; i < parts.length; ) {
    // Where a status (one letter) is expected, a commit id starts the next commit's changes.
    if (SHA.test(parts[i])) {
      list = [];
      map.set(parts[i], list);
      i++;
    } else if (list && i + 1 < parts.length) {
      list.push({ status: parts[i][0], path: parts[i + 1] });
      i += 2;
    } else i++;
  }
  return map;
}

/** The folders `p` is in, nearest last ('a/b/c.txt' -> ['a', 'a/b']); the top folder itself is left out. */
export function foldersOf(p) {
  const out = [];
  let i = p.indexOf('/');
  while (i > 0) {
    out.push(p.slice(0, i));
    i = p.indexOf('/', i + 1);
  }
  return out;
}

/** `git rev-list --parents` lines ("commit parent…") as a Map of commit -> its parents. */
function parentsOf(lines) {
  const parents = new Map();
  for (const line of lines) {
    const [c, ...ps] = line.split(' ');
    if (c) parents.set(c, ps);
  }
  return parents;
}

/**
 * Where each branch split from the main line, from `git rev-list --parents ^from <tips>` (`lines`: "commit parent…",
 * every commit reachable from a tip but not from `from`): a Map of tip -> { base, points, gained } where `points` are
 * the commits outside that set its commits lead to (several when the branch merged the main line in since it split,
 * none for unrelated history), `base` the one of them when there is just one (else null; see latestPoints), and
 * `gained` whether any of its commits is in `range` (a Set of the commits the main line gained). At most `budget`
 * steps in all; tips not reached within it are left out.
 */
export function forkPoints(lines, tips, range, budget = 500000) {
  const parents = parentsOf(lines);
  const out = new Map();
  for (const tip of tips) {
    if (!parents.has(tip)) continue;
    const seen = new Set([tip]);
    const stack = [tip];
    const outside = new Set();
    let gained = false;
    while (stack.length && budget > 0) {
      budget--;
      const c = stack.pop();
      if (range.has(c)) gained = true;
      for (const p of parents.get(c)) {
        if (!parents.has(p)) outside.add(p);
        else if (!seen.has(p)) {
          seen.add(p);
          stack.push(p);
        }
      }
    }
    if (stack.length) break;
    out.set(tip, { base: outside.size === 1 ? [...outside][0] : null, points: [...outside], gained });
  }
  return out;
}

/**
 * For branches that meet the main line at several commits (`sets`: a Map of tip -> those commits, see forkPoints),
 * the one of them every other leads to: the merge base git's three-way merge goes from, before and after the main
 * line moved on (the branch holds none of its new commits, so they still share the same history). `lines`: `git
 * rev-list --parents <all those commits> ^floor` with `floor` a commit they all lead to (their octopus merge base).
 * Answers a Map of tip -> that commit; tips whose commits have no such one (criss-cross merges, where git first merges
 * the merge bases) are left out, as are ones not worked out within `budget` steps.
 */
export function latestPoints(lines, floor, sets, budget = 500000) {
  const parents = parentsOf(lines);
  // The commits each point leads to (itself among them), or null beyond the budget.
  const reached = new Map();
  const reach = (point) => {
    if (reached.has(point)) return reached.get(point);
    const seen = new Set([point]);
    const stack = [point];
    while (stack.length) {
      if (budget-- <= 0) return null;
      for (const p of parents.get(stack.pop()) ?? []) {
        if (!seen.has(p)) {
          seen.add(p);
          stack.push(p);
        }
      }
    }
    reached.set(point, seen);
    return seen;
  };
  const out = new Map();
  for (const [tip, points] of sets) {
    // A point neither walked nor the floor: the walk didn't cover it, so nothing can be said.
    if (points.length < 2 || points.some((p) => p !== floor && !parents.has(p))) continue;
    for (const q of points) {
      if (q === floor) continue;
      const seen = reach(q);
      if (!seen) return out;
      // (Every point leads to the floor.)
      if (points.every((p) => p === floor || seen.has(p))) {
        out.set(tip, q);
        break;
      }
    }
  }
  return out;
}

/**
 * Whether a branch's earlier merge check can stand for the moved main line, as far as the files go. `mainChanges`: what
 * the main line changed from `from` to `target`; `branchChanges`: what the branch changed since its base (both
 * [{ status, path }], renames as a delete and an add). Answers { ok: false } when they could meet, or { ok: true,
 * lookups } with the facts still to look up in git: [{ at: 'target' | 'from' | 'base', path, want }] where `want` is
 * true (must be there), false (must not be there) or 'tree-if-base' (a folder that, if it was there at the base, must
 * still be a folder at `from` and `target`).
 */
export function carryVerdict(mainChanges, branchChanges) {
  const mainPaths = new Set();
  const mainFolders = new Set();
  const mainGoneFolders = new Set();
  for (const { status, path } of mainChanges) {
    mainPaths.add(path);
    for (const f of foldersOf(path)) {
      mainFolders.add(f);
      if (status === 'D') mainGoneFolders.add(f);
    }
  }
  const lookups = [];
  const folders = new Set();
  for (const { status, path } of branchChanges) {
    // A name git's other commands can't be asked about: ask merge-tree itself.
    if (path.includes('\n')) return { ok: false };
    // Both changed the same file: whether they clash may differ now.
    if (mainPaths.has(path)) return { ok: false };
    const where = foldersOf(path);
    // A file taken away next to the other side's changes could be part of a folder moved as a whole, which git
    // follows (directory renames): the merge could put the other side's files somewhere else now.
    if (where.some((f) => mainGoneFolders.has(f))) return { ok: false };
    if (status === 'D' && where.some((f) => mainFolders.has(f))) return { ok: false };
    if (status === 'A') {
      // A new file: the main line mustn't have one there (that clash could be read differently now), and the folders
      // it goes into mustn't have been moved away on the main line (directory renames again).
      lookups.push({ at: 'target', path, want: false });
      for (const f of where) folders.add(f);
    } else {
      // A file the branch changed or took away must still be on the main line: had the main line taken it away, its
      // rename detection might now pair it with another file than before.
      lookups.push({ at: 'target', path, want: true });
    }
  }
  for (const f of folders) lookups.push({ at: 'base', path: f, want: 'tree-if-base' });
  return { ok: true, lookups };
}
