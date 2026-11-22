// Projects this one uses ("this project uses project B"): each branch whose work used B shows which branch of B it
// worked with, on its card and as a faint line drifting in from space to that branch (see server/deps.js for what
// the server sends as `depStatus`: branch -> [{ path, name, branch, from, created, state, newCommits, unmerged, … }]).

const changes = (n) => (n === 1 ? '1 new change' : `${n} new changes`);

/**
 * The words for one branch of B used by a branch here: { label, note, warn, title }. `label` is "bike-fit:
 * fix-saddle-search"; `note` (or null) says it is out of step: moved on, merged, removed. `branch`: the branch here.
 */
export function depText(dep, { branch = 'this branch', project = 'this project' } = {}) {
  const { name } = dep;
  const label = `${name}: ${dep.branch}`;
  const title = [
    dep.created
      ? `The task on ${branch} made a new branch of ${name}, ${dep.branch}${dep.from ? ` (from ${dep.from})` : ''}, and worked with it.`
      : `The task on ${branch} worked with ${name}'s branch ${dep.branch}.`,
    `Claude had its own copy of ${name} for it, so ${name}'s own folder was left as it was.`,
  ];
  let note = null;
  let warn = false;
  switch (dep.state) {
    case 'in-use':
      title.push(`Claude is working with it right now.`);
      break;
    case 'moved':
      note = dep.newCommits ? `${changes(dep.newCommits)} since` : 'changed since';
      warn = true;
      title.push(
        `${dep.branch} has ${dep.newCommits ? changes(dep.newCommits) : 'changed'} since Claude last worked with it, so ${branch} may not fit what is in ${name} now.`,
      );
      break;
    case 'merged':
      note = `in ${name}'s ${dep.defaultBranch ?? 'main line'} now`;
      title.push(`Its work has been put into ${name}'s ${dep.defaultBranch ?? 'main line'} since.`);
      break;
    case 'gone':
      note = 'branch removed';
      warn = true;
      title.push(`${name} has no branch called ${dep.branch} any more.`);
      break;
    case 'missing':
      note = "can't be found";
      warn = true;
      title.push(`${name} isn't in ${dep.path} any more.`);
      break;
    default:
      break;
  }
  if (dep.unsavedIn) {
    note ??= 'unsaved changes left';
    warn = true;
    title.push(`Claude left changes to ${name} that couldn't be saved on a branch; they are still in ${dep.unsavedIn}.`);
  }
  if (dep.unmerged && dep.state !== 'gone' && dep.state !== 'missing') {
    title.push(`${dep.branch} has work that isn't in ${name}'s ${dep.defaultBranch ?? 'main line'} yet: bring both in together, so ${project} and ${name} stay in step.`);
  }
  return { label, note, warn, title: title.join('\n') };
}

/**
 * Warnings for "Merge these branches?": `source` worked with a branch of another project that isn't in that
 * project's main line yet. Only when merging into this project's main line (`defaultBranch`).
 */
export function depMergeWarnings(source, target, { depStatus = {}, defaultBranch } = {}) {
  if (target !== defaultBranch) return [];
  return (depStatus[source] ?? [])
    .filter((d) => d.unmerged && d.state !== 'gone' && d.state !== 'missing')
    .map(
      (d) =>
        `${source} works with ${d.name}'s branch ${d.branch}, which isn't in ${d.name}'s ${d.defaultBranch ?? 'main line'} yet. ` +
        `Merge that one in ${d.name} too, or ${target} here may expect changes ${d.name}'s ${d.defaultBranch ?? 'main line'} doesn't have.`,
    );
}

/**
 * One faint line per branch here and project it used. `lines`: the layout's lines ({ name, remote, tip: { x, y } });
 * `depStatus`: see above. Returns [{ key, branch, tip, dep, slot, group, groups }]: `slot` is the dep's place among
 * the branch's own (so two lines to one branch don't overlap); lines for the same branch of the same project share
 * a `group` (0, 1, …), so they come from the same place in space; `groups` is how many there are.
 */
export function depLines(lines, depStatus = {}) {
  const out = [];
  const groups = [];
  for (const l of lines) {
    if (!l.name || l.remote || !l.tip) continue;
    (depStatus[l.name] ?? []).forEach((dep, slot) => {
      const key = `${dep.path}\u0000${dep.branch}`;
      let group = groups.indexOf(key);
      if (group < 0) group = groups.push(key) - 1;
      out.push({ key: `${l.name}\u0000${dep.path}`, branch: l.name, tip: l.tip, dep, slot, group });
    });
  }
  return out.map((d) => ({ ...d, groups: groups.length }));
}

/**
 * Where a group's lines come from, in screen coordinates: high up, to the right of the branches they go to
 * (`touches`: their touch points). Groups are spread out sideways.
 */
export function depOrigin(touches, group = 0) {
  const x = Math.max(...touches.map((t) => t.x));
  return { x: x + 220 + group * 130, y: -20 };
}

/** The point near a branch's end dot where the `slot`-th line touches it (screen coordinates). */
export function depTouch(tip, slot = 0) {
  return { x: tip.x, y: tip.y - 24 - slot * 7 };
}

/**
 * The shape of one line: from `origin` (in space) curving down to `touch`, where it ends.
 * Returns { d, label } (`label`: a point high on the curve for the group's words).
 */
export function depGeometry(origin, touch) {
  const c1 = { x: origin.x - 10, y: Math.max(origin.y + 40, touch.y - 140) };
  const c2 = { x: touch.x + 90, y: touch.y };
  const d = `M${origin.x},${origin.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${touch.x},${touch.y}`;
  const t = 0.3;
  const u = 1 - t;
  const label = {
    x: u * u * u * origin.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * touch.x,
    y: u * u * u * origin.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * touch.y,
  };
  return { d, label };
}
