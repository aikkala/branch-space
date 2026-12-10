/**
 * Which lines Code Space draws between parts, files, classes and functions: all of them, all but those to and
 * from tests, or only those of what is pointed at or picked. Pure, so it can be tested without the page.
 */

export const LINE_FILTERS = [
  { id: 'all', label: 'All lines', title: 'Draw every line between what uses what' },
  { id: 'no-tests', label: 'No lines to tests', title: 'Leave out the lines to and from tests, also for what you point at (it says how many test files test it). Point at a test to see what it tests' },
  { id: 'pointed', label: 'Only what I point at', title: 'Draw lines only for what you point at or pick' },
];

const STORE_KEY = 'branch-space.codespace.lines';

/** The filter kept from last time ('all' when none was kept, or it is not one of LINE_FILTERS). */
export function savedLineFilter(storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(STORE_KEY);
    return LINE_FILTERS.some((f) => f.id === v) ? v : 'all';
  } catch {
    return 'all';
  }
}

export function saveLineFilter(id, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE_KEY, id);
  } catch {
    // Not kept: nothing else to do.
  }
}

/**
 * The filter to show. `saved`: the person's kept choice; `comparing`: a branch's or PR's changes are being reviewed;
 * `reviewPick`: what they picked during a review since the page was opened, or null. A review starts without the
 * lines to tests when the kept choice is 'all', until they pick for themselves. Nothing is saved here.
 */
export function shownLineFilter(saved, { comparing = false, reviewPick = null } = {}) {
  if (!comparing) return saved;
  return reviewPick ?? (saved === 'all' ? 'no-tests' : saved);
}

/** Whether a node id (a file path, or `<path>#<name>` for a class or function) is in a test file. */
export function inTests(id, byId, testParts = null) {
  if (!id) return false;
  if (testParts?.has(id)) return true;
  return byId.get(String(id).split('#')[0])?.role === 'test';
}

/**
 * The ids of the parts (groups of files, drawn when zoomed out) that hold only test files, so the line to the tests
 * group is left out too under 'no-tests'. A part with no files is not one.
 */
export function testPartIds(nodes) {
  const all = new Map();
  for (const n of nodes) {
    if (n.kind !== 'file' || !n.parent) continue;
    const t = all.get(n.parent) ?? { files: 0, tests: 0 };
    t.files++;
    if (n.role === 'test') t.tests++;
    all.set(n.parent, t);
  }
  return new Set([...all].filter(([, t]) => t.files > 0 && t.files === t.tests).map(([id]) => id));
}

/**
 * Whether the line from `from` to `to` is drawn under `filter`. `on`: the line belongs to what is pointed at or
 * picked, `focus` (its id); those stay in every filter, except that 'no-tests' still leaves out their lines to and
 * from tests unless `focus` is itself in a test file. `byId`: Code Space's nodes by id.
 */
export function keepLine(filter, from, to, { on = false, focus = null, byId, testParts = null } = {}) {
  if (filter === 'no-tests') {
    if (on && inTests(focus, byId, testParts)) return true;
    return !inTests(from, byId, testParts) && !inTests(to, byId, testParts);
  }
  return on || filter !== 'pointed';
}

/**
 * The test files whose lines to and from `focus` (what is pointed at or picked; `links`: its { uses, usedBy }) are
 * left out under `filter`, sorted, each once. Empty unless the filter is 'no-tests' and `focus` isn't a test itself.
 */
export function hiddenTestFiles(filter, focus, links, byId) {
  if (filter !== 'no-tests' || !focus || inTests(focus, byId)) return [];
  const files = new Set();
  for (const id of [...(links?.uses ?? []), ...(links?.usedBy ?? [])]) {
    if (inTests(id, byId)) files.add(String(id).split('#')[0]);
  }
  return [...files].sort();
}

/** The note on what is pointed at when lines to `count` test files are left out ('tested by 2 files'), or null. */
export function testedByNote(count) {
  if (!count) return null;
  return `tested by ${count} ${count === 1 ? 'file' : 'files'}`;
}

/** Whether something is used only from tests: everything that uses it is in a test file, and it isn't. */
export function onlyTestsUse(node, usedBy, byId) {
  if (!node || !usedBy?.length || inTests(node.id, byId)) return false;
  return usedBy.every((id) => inTests(id, byId));
}
