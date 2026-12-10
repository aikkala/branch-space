/**
 * Which lines Code Space draws between parts, files, classes and functions: all of them, all but those to and
 * from tests, or only those of what is pointed at or picked. Pure, so it can be tested without the page.
 */

export const LINE_FILTERS = [
  { id: 'all', label: 'All lines', title: 'Draw every line between what uses what' },
  { id: 'no-tests', label: 'No lines to tests', title: 'Leave out the lines to and from tests (what you point at still shows all of its lines)' },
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
export function inTests(id, byId) {
  if (!id) return false;
  return byId.get(String(id).split('#')[0])?.role === 'test';
}

/**
 * Whether the line from `from` to `to` is drawn under `filter`. `on`: the line belongs to what is pointed at or
 * picked (those stay in every filter); `byId`: Code Space's nodes by id.
 */
export function keepLine(filter, from, to, { on = false, byId } = {}) {
  if (on) return true;
  if (filter === 'pointed') return false;
  if (filter === 'no-tests') return !inTests(from, byId) && !inTests(to, byId);
  return true;
}

/** Whether something is used only from tests: everything that uses it is in a test file, and it isn't. */
export function onlyTestsUse(node, usedBy, byId) {
  if (!node || !usedBy?.length || inTests(node.id, byId)) return false;
  return usedBy.every((id) => inTests(id, byId));
}
