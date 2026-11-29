// Autopilot's note in the task list ("… The finished work is together on autopilot/2026-11-28-3."): which part of
// it is a branch name, so the task list can show that part as a link to the branch.

/**
 * Split the note into [before, branch, after] around the first branch in `branches` it names, or null when it names
 * none. A longer name wins over a shorter one it starts with (autopilot/x-2 over autopilot/x).
 */
export function noteBranch(note, branches = []) {
  if (!note) return null;
  let best = null;
  for (const b of branches) {
    if (!b) continue;
    const at = findName(note, b);
    if (at < 0) continue;
    if (!best || at < best.at || (at === best.at && b.length > best.branch.length)) best = { at, branch: b };
  }
  if (!best) return null;
  return [note.slice(0, best.at), best.branch, note.slice(best.at + best.branch.length)];
}

// Where `name` appears in `text` as a whole name (not inside a longer word or branch name), or -1.
function findName(text, name) {
  const edge = /[\w/.-]/;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text[at - 1];
    const after = text.slice(at + name.length);
    // A full stop right after the name ends the sentence unless more of a name follows it.
    const endsHere = !after || !edge.test(after[0]) || (after[0] === '.' && !edge.test(after[1] ?? ' '));
    if ((!before || !edge.test(before)) && endsHere) return at;
  }
  return -1;
}
