// What Code Space's workflow tour shows (see docs/code-space.md, "Workflows"): a workflow from system.yaml worked out
// against the code in view, step by step, and the route drawn through the space. Kept apart from the page so it can
// be tested.

const SYMBOL_KINDS = new Set(['class', 'function', 'method']);

/** The file path a step id points into (`src/a.py#run` → `src/a.py`), or null for a part of the project. */
export function stepPath(id) {
  const s = String(id ?? '');
  if (s.startsWith('subsystem:') || s.startsWith('folder:')) return null;
  const hash = s.indexOf('#');
  return hash >= 0 ? s.slice(0, hash) : s;
}

/** A short name for a step: `run()`, `Manager`, `manager.py`, or the part's name; also for code that isn't there. */
export function stepName(id, node) {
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

/**
 * The steps of `workflow` ({ steps: [{ id, text }] }, or plain ids) worked out against `index` ({ byId, symbolsOf }):
 * [{ number, id, text, node, name, kind, file, part, state, change, descriptionChanged }].
 *
 * `state`: 'found'; 'loading' (a class or function in a file whose classes and functions haven't been sent yet, in
 * big projects); 'missing' (no such code here); 'removed' (comparing: the code was taken out on this branch).
 * `file`: the file node it is in (or is); `part`: the part of the project it is in. `change`: when `comparing`,
 * 'new' or 'changed' for the step's own code (or a file with changes to its classes and functions: 'changed').
 */
export function workflowSteps(workflow, index, { comparing = false } = {}) {
  const steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
  return steps.map((raw, i) => {
    const id = typeof raw === 'string' ? raw : raw?.id;
    const text = typeof raw === 'string' ? null : raw?.text ?? null;
    const node = index.byId.get(id) ?? null;
    const path = node ? (node.kind === 'subsystem' ? null : node.path) : stepPath(id);
    const file = path ? index.byId.get(path) ?? null : null;
    const partId = node?.kind === 'subsystem' ? null : file?.parent ?? null;
    const part = partId ? index.byId.get(partId) ?? null : null;
    let state = 'found';
    if (!node) {
      const waiting = file && String(id).includes('#') && file.change !== 'removed'
        && (file.symbolCount ?? 0) > 0 && !index.symbolsOf.has(file.id);
      state = waiting ? 'loading' : 'missing';
    } else if (node.change === 'removed') {
      state = 'removed';
    }
    let change = null;
    if (comparing && node && state === 'found') {
      if (node.change === 'new' || node.change === 'changed') change = node.change;
      else if (node.kind === 'file' && node.changedInside) change = 'changed';
    }
    return {
      number: i + 1,
      id,
      text,
      node,
      name: stepName(id, node),
      kind: node?.kind ?? (String(id).startsWith('subsystem:') ? 'subsystem' : String(id).includes('#') ? 'function' : 'file'),
      file,
      part,
      state,
      change,
      descriptionChanged: !!(comparing && node?.descriptionChanged),
    };
  });
}

/** Files whose classes and functions a workflow needs but that weren't sent yet (big projects load them on request). */
export function filesToLoad(steps) {
  return [...new Set(steps.filter((s) => s.state === 'loading').map((s) => s.file.id))];
}

/** The step to go to from `current` in direction `dir` (+1 next, -1 previous), kept within the steps. */
export function stepAfter(steps, current, dir) {
  if (!steps.length) return null;
  if (current == null) return dir < 0 ? steps.length - 1 : 0;
  return Math.max(0, Math.min(steps.length - 1, current + dir));
}

/**
 * The route through the space: [{ from, to, gap }] between consecutive steps that can be drawn (`positionOf(id)`
 * gives a position, or null). Steps that can't be drawn are jumped over; `gap` says one or more were.
 */
export function routeSegments(steps, positionOf) {
  const out = [];
  let prev = null;
  let skipped = false;
  for (const s of steps) {
    const at = s.state === 'found' ? positionOf(s.id) : null;
    if (!at) {
      if (prev) skipped = true;
      continue;
    }
    if (prev && prev.step.id !== s.id) out.push({ from: prev.step, to: s, a: prev.at, b: at, gap: skipped });
    prev = { step: s, at };
    skipped = false;
  }
  return out;
}

/** A few words for a step that can't be shown: why, gently. Null for a step that is there. */
export function stepTrouble(step) {
  if (step.state === 'missing') return 'This step’s code wasn’t found here. It may have been renamed, moved or taken out.';
  if (step.state === 'removed') return 'This step’s code is taken out on this branch.';
  if (step.state === 'loading') return 'Looking for this step’s code…';
  return null;
}
