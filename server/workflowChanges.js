/**
 * What a branch or PR changes in the project's workflows (the named step-by-step routes in .branch-space/system.yaml,
 * see docs/code-space.md, "Workflows"), worked out from Code Space's comparison without Claude.
 *
 * For each workflow, on the branch or only at the base: whether it is new, taken out or touched; which of its steps
 * point at code that is new, changed or taken out; which steps were added to it, taken out of it or moved in
 * system.yaml; and whether a step's own words were reworded.
 */

const SYMBOL_KINDS = new Set(['class', 'function', 'method']);

/** The file path a step id points into, or null for a part of the project. */
const pathOf = (id) => {
  const s = String(id ?? '');
  if (s.startsWith('subsystem:') || s.startsWith('folder:')) return null;
  const hash = s.indexOf('#');
  return hash >= 0 ? s.slice(0, hash) : s;
};

/** A short name for a step: `run()`, `Manager`, `manager.py`, or the part's name. */
function nameOf(id, node) {
  if (node) {
    if (node.kind === 'class') return node.qualified ?? node.name;
    if (SYMBOL_KINDS.has(node.kind)) return `${node.qualified ?? node.name}()`;
    return node.name;
  }
  const s = String(id ?? '');
  if (s.startsWith('subsystem:')) return s.slice('subsystem:'.length);
  const hash = s.indexOf('#');
  if (hash >= 0) return s.slice(hash + 1);
  return s.slice(s.lastIndexOf('/') + 1) || s;
}

/** Steps keyed so a step listed twice matches its own repeat: `id`, `id ~2`, … */
function keyed(steps) {
  const seen = new Map();
  return (steps ?? []).map((s) => {
    const n = (seen.get(s.id) ?? 0) + 1;
    seen.set(s.id, n);
    return { ...s, key: n === 1 ? s.id : `${s.id} ~${n}` };
  });
}

/** The keys in a longest common run (in order) of `a` and `b`: the steps that didn't move. */
function stayed(a, b) {
  const m = a.length;
  const n = b.length;
  const t = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = new Set();
  for (let i = 0, j = 0; i < m && j < n;) {
    if (a[i] === b[j]) {
      out.add(a[i]);
      i++;
      j++;
    } else if (t[i + 1][j] > t[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/**
 * What happened to the code a step points at: { code: new|changed|removed|null, fileChanged, state: found|removed|
 * missing, node }. A part of the project counts as changed when any of its files did. A class or function that
 * wasn't looked at (big projects) has `fileChanged` when its file changed.
 */
function stepCode(id, { byId, changedParts }) {
  const node = byId.get(id) ?? null;
  if (!node) {
    const file = pathOf(id) ? byId.get(pathOf(id)) : null;
    const fileChanged = !!(file && String(id).includes('#') && (file.change || file.changedInside));
    if (file?.change === 'removed') return { code: 'removed', fileChanged: false, state: 'removed', node: null, file };
    return { code: null, fileChanged, state: file && fileChanged ? 'found' : 'missing', node: null, file };
  }
  const file = node.kind === 'file' ? node : pathOf(id) ? byId.get(pathOf(id)) ?? null : null;
  if (node.change === 'removed') return { code: 'removed', fileChanged: false, state: 'removed', node, file };
  let code = null;
  if (node.change === 'new' || node.change === 'changed') code = node.change;
  else if (node.kind === 'file' && node.changedInside) code = 'changed';
  else if (node.kind === 'subsystem' && changedParts.has(node.id)) code = 'changed';
  return { code, fileChanged: false, state: 'found', node, file };
}

/**
 * The workflows of `system` (at the branch) compared with `baseSystem` (where it started), against the comparing
 * model's `nodes`. Resolves to [{ id, name, description, status: new|removed|touched|same, previousName,
 * previousDescription, reordered, steps: [{ key, id, text, previousText, number, oldNumber, list: added|removed|
 * moved|null, code: new|changed|removed|null, fileChanged, textChanged, state, name, kind, path, part,
 * description, descriptionChanged }], counts: { code, added, removed, moved, reworded }, words (workflowChangeWords) }],
 * the branch's workflows
 * in order, then the ones taken out. Steps taken out of a workflow come right after the step they followed.
 */
export function workflowChanges({ system = null, baseSystem = null, nodes = [] } = {}) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const changedParts = new Set();
  for (const n of nodes) {
    if (n.kind === 'file' && (n.change || n.changedInside) && n.parent) changedParts.add(n.parent);
  }
  const ctx = { byId, changedParts };
  const now = system?.workflows ?? [];
  const before = baseSystem?.workflows ?? [];
  const beforeById = new Map(before.map((w) => [w.id, w]));
  const nowIds = new Set(now.map((w) => w.id));

  const stepOut = (s, extra) => {
    const c = stepCode(s.id, ctx);
    const partNode = c.node?.kind === 'subsystem' ? null : c.file?.parent ? byId.get(c.file.parent) : null;
    return {
      key: s.key,
      id: s.id,
      text: s.text ?? null,
      previousText: null,
      textChanged: false,
      number: null,
      oldNumber: null,
      list: null,
      code: c.code,
      fileChanged: c.fileChanged,
      state: c.state,
      name: nameOf(s.id, c.node),
      kind: c.node?.kind ?? (String(s.id).startsWith('subsystem:') ? 'subsystem' : String(s.id).includes('#') ? 'function' : 'file'),
      path: c.node?.kind === 'subsystem' ? null : c.file?.path ?? pathOf(s.id),
      oldPath: c.file?.oldPath ?? null,
      part: partNode ? partNode.name : null,
      description: c.node?.description ?? null,
      descriptionChanged: !!c.node?.descriptionChanged,
      ...extra,
    };
  };

  const one = (w, old) => {
    const cur = keyed(w?.steps);
    const prev = keyed(old?.steps);
    const prevByKey = new Map(prev.map((s, i) => [s.key, { s, i }]));
    const curKeys = new Set(cur.map((s) => s.key));
    const common = cur.filter((s) => prevByKey.has(s.key)).map((s) => s.key);
    const commonBefore = prev.filter((s) => curKeys.has(s.key)).map((s) => s.key);
    const kept = stayed(commonBefore, common);
    const steps = [];
    if (w) {
      cur.forEach((s, i) => {
        const p = prevByKey.get(s.key);
        const list = !old ? null : !p ? 'added' : kept.has(s.key) ? null : 'moved';
        const previousText = p ? p.s.text ?? null : null;
        const textChanged = !!p && (p.s.text ?? null) !== (s.text ?? null);
        steps.push(stepOut(s, { number: i + 1, oldNumber: p ? p.i + 1 : null, list, previousText: textChanged ? previousText : null, textChanged }));
      });
      // Steps taken out of the workflow, placed after the step they followed (by the base's order).
      if (old) {
        prev.forEach((s, i) => {
          if (curKeys.has(s.key)) return;
          let at = 0;
          for (let j = i - 1; j >= 0; j--) {
            const k = steps.findIndex((x) => x.key === prev[j].key);
            if (k >= 0) {
              at = k + 1;
              break;
            }
          }
          while (at < steps.length && steps[at].list === 'removed') at++;
          steps.splice(at, 0, stepOut(s, { oldNumber: i + 1, list: 'removed' }));
        });
      }
    } else {
      prev.forEach((s, i) => steps.push(stepOut(s, { oldNumber: i + 1 })));
    }
    const counts = {
      code: steps.filter((s) => s.list !== 'removed' && (s.code || s.fileChanged)).length,
      added: steps.filter((s) => s.list === 'added').length,
      removed: steps.filter((s) => s.list === 'removed').length,
      moved: steps.filter((s) => s.list === 'moved').length,
      reworded: steps.filter((s) => s.textChanged).length,
    };
    const base = w ?? old;
    const previousName = w && old && old.name !== w.name ? old.name : null;
    const previousDescription = w && old && (old.description ?? null) !== (w.description ?? null) ? old.description ?? null : null;
    const descriptionReworded = !!(w && old && (old.description ?? null) !== (w.description ?? null));
    const status = !old ? 'new' : !w ? 'removed'
      : counts.code || counts.added || counts.removed || counts.moved || counts.reworded || previousName || descriptionReworded ? 'touched' : 'same';
    const out = {
      id: base.id, name: base.name, description: base.description ?? null, status, previousName, previousDescription,
      descriptionReworded, reordered: counts.moved > 0, steps, counts,
    };
    out.words = workflowChangeWords(out);
    return out;
  };

  return [
    ...now.map((w) => one(w, beforeById.get(w.id) ?? null)),
    ...before.filter((w) => !nowIds.has(w.id)).map((w) => one(null, w)),
  ];
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const listOf = (nums) => (nums.length === 1 ? `${nums[0]}` : `${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]}`);

/**
 * What happened to one workflow, in a few plain phrases: ["changes step 2", "step 4 is new", …]. Empty for a
 * workflow the change doesn't touch.
 */
export function workflowChangeWords(w) {
  if (w.status === 'new') return [`new workflow, ${plural(w.steps.length, 'step', 'steps')}`];
  if (w.status === 'removed') return ['taken out of the project’s workflows'];
  const out = [];
  const by = (code) => w.steps.filter((s) => s.list !== 'removed' && s.list !== 'added' && s.code === code).map((s) => s.number);
  const changed = [...by('changed'), ...w.steps.filter((s) => s.list !== 'removed' && s.list !== 'added' && !s.code && s.fileChanged).map((s) => s.number)].sort((a, b) => a - b);
  if (changed.length) out.push(`changes ${changed.length === 1 ? 'step' : 'steps'} ${listOf(changed)}`);
  const fresh = by('new');
  if (fresh.length) out.push(`new code in ${fresh.length === 1 ? 'step' : 'steps'} ${listOf(fresh)}`);
  const gone = by('removed');
  if (gone.length) out.push(`takes out the code of ${gone.length === 1 ? 'step' : 'steps'} ${listOf(gone)}`);
  const added = w.steps.filter((s) => s.list === 'added').map((s) => s.number);
  if (added.length) out.push(`adds ${added.length === 1 ? 'step' : 'steps'} ${listOf(added)}`);
  const dropped = w.steps.filter((s) => s.list === 'removed').map((s) => s.oldNumber);
  if (dropped.length) out.push(`drops what ${dropped.length === 1 ? 'was step' : 'were steps'} ${listOf(dropped)}`);
  if (w.reordered) out.push('puts steps in a new order');
  const reworded = w.steps.filter((s) => s.textChanged && s.list !== 'removed').map((s) => s.number);
  if (reworded.length) out.push(`rewords ${reworded.length === 1 ? 'step' : 'steps'} ${listOf(reworded)}`);
  if (w.previousName) out.push(`renamed from “${w.previousName}”`);
  if (w.descriptionReworded) out.push('rewords what the workflow is for');
  return out;
}
