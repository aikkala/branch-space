/**
 * The review view of a branch or PR: what it changes, laid out to read from the big picture down to the code.
 *
 * 1. What was asked: the task (or the PR's description) and what counts as done.
 * 2. Evidence: Claude's claims and Branch Space's checks, added by the routes (see server/evidence.js).
 * 3. What changed in the design: the workflows (system.yaml) it touches and how, the parts of the project it
 *    touches, and the files, classes and functions that are new, changed or taken out, from Code Space's comparison
 *    (CodeSpace.model with a `base`).
 * 4. Where to look closely: descriptions that don't match how much the code changed, and what may be affected
 *    (unchanged code that uses the changed code, Code Space's `affected` marks).
 * 5. The changes themselves: every file, class and function carries what the page needs to show its diff
 *    (`compared.from`/`compared.to`, the same as GET /api/diff takes).
 *
 * Worked out without Claude, so it is quick and always the same for the same change.
 */

export const BIG_SYMBOL_CHANGE = 10; // changed lines that make a class or function "changed a lot"
export const BIG_FILE_CHANGE = 60; // changed lines that make a file "changed a lot"
export const SMALL_HELPER = 5; // new functions shorter than this aren't asked to have a description
const MAX_LIST = 200;
const MAX_TEXT = 6000;

const isSymbol = (n) => n.kind === 'class' || n.kind === 'function' || n.kind === 'method';
const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length > max ? `${s.slice(0, max).trimEnd()} […]` : s;
};

/**
 * What counts as done, from a task's or PR's text: the points under a heading such as "Done when",
 * "Acceptance criteria" or "Definition of done", else a checklist (`- [ ] …`). [] when the text doesn't say.
 */
export function doneCriteria(text) {
  const lines = String(text ?? '').split('\n');
  const heading = /^\s*(?:#{1,6}\s*|\*\*|__)?\s*(?:it is |this is |it's )?(done when|acceptance criteria|definition of done|success criteria|what counts as done)\b(.*)$/i;
  const point = /^\s*(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = heading.exec(lines[i]);
    if (!m) continue;
    const out = [];
    const rest = m[2].replace(/^[\s*_:]+/, '').trim();
    if (rest) out.push(rest);
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (!line.trim()) {
        if (out.length) break;
        continue;
      }
      if (/^\s*#/.test(line)) break;
      const p = point.exec(line);
      if (p) out.push(p[1].trim());
      else if (out.length && /^\s+\S/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
      else if (!out.length) out.push(line.trim());
      else break;
    }
    if (out.length) return out.slice(0, 30);
  }
  const checks = lines.map((l) => /^\s*[-*+]\s+\[[ xX]\]\s+(.+)$/.exec(l)?.[1]?.trim()).filter(Boolean);
  return checks.slice(0, 30);
}

/**
 * Step 1 for a branch Claude worked on (`job` from Jobs), or one without a task (`commits`: the saves on it,
 * newest first, from Repo.details).
 */
export function askedForBranch({ job = null, commits = [] } = {}) {
  const text = job ? job.originalPrompt ?? job.prompt ?? '' : '';
  if (text.trim()) {
    return {
      source: 'task',
      title: text.trim().split('\n')[0].slice(0, 200),
      text: clip(text, MAX_TEXT),
      done: doneCriteria(text),
      outcome: { status: job.status ?? null, unfinished: job.unfinishedReason ?? null, question: job.status === 'question' },
    };
  }
  return {
    source: 'commits',
    title: null,
    text: null,
    done: [],
    commits: commits.slice(0, 20).map((c) => c.subject).filter(Boolean),
    outcome: null,
  };
}

/** Step 1 for a PR (`pr` from GithubOverview.prForReview). */
export function askedForPr(pr) {
  const body = String(pr?.body ?? '');
  return {
    source: 'pr',
    title: pr?.title ?? null,
    text: clip(body, MAX_TEXT),
    done: doneCriteria(body),
    outcome: pr?.state ? { status: pr.state } : null,
  };
}

const symbolItem = (n) => ({
  id: n.id, kind: n.kind, name: n.name, qualified: n.qualified, path: n.path, change: n.change ?? null,
  linesChanged: n.linesChanged ?? null, description: n.description ?? null,
});

/** Why a part's description may not match its code, or null (see reviewLayers). */
export function mismatchOf(n, { hasFolder = true } = {}) {
  const described = n.descriptionSource === 'claude';
  if (n.change === 'changed' && described && !n.descriptionChanged) {
    const size = n.kind === 'file' ? (n.added ?? 0) + (n.removed ?? 0) : n.linesChanged ?? 0;
    const big = size >= (n.kind === 'file' ? BIG_FILE_CHANGE : BIG_SYMBOL_CHANGE);
    if (big || (isSymbol(n) && n.status === 'stale')) return { reason: 'code', size, stale: n.status === 'stale' };
  }
  if (!n.change && n.descriptionChanged && n.previousDescription) return { reason: 'description', size: 0, stale: false };
  // New code with no description (small helpers of a few lines don't need one).
  if (hasFolder && n.change === 'new' && !described && (n.kind === 'file' || n.kind === 'class' || n.kind === 'function') && n.role !== 'test') {
    const size = n.kind === 'file' ? n.added ?? 0 : n.linesChanged ?? 0;
    if (n.kind === 'file' || size >= SMALL_HELPER) return { reason: 'undescribed', size, stale: false };
  }
  return null;
}

const MISMATCH_ORDER = { code: 0, description: 1, undescribed: 2 };

const WORKFLOW_ORDER = { touched: 0, new: 1, removed: 2, same: 3 };

/**
 * The workflows for the design step (from Code Space's `compare.workflows`, see server/workflowChanges.js): the ones
 * the change touches first (most touched steps first), then new and taken-out ones, then the untouched ones, which
 * the page lists briefly.
 */
export function designWorkflows(list = []) {
  const weight = (w) => w.counts.code + w.counts.added + w.counts.removed + w.counts.moved + w.counts.reworded;
  return [...(list ?? [])].sort((a, b) => WORKFLOW_ORDER[a.status] - WORKFLOW_ORDER[b.status] || weight(b) - weight(a));
}

/**
 * Steps 3 to 5 from a Code Space model made with a base (CodeSpace.model(ref, { base })). Resolves to
 * { compared: { base, from, to }, design: { totals, workflows, subsystems, files, others }, closer: { mismatches, affected,
 * affectedCount } }.
 */
export function reviewLayers(model) {
  const compare = model?.compare;
  if (!compare) throw new Error('There is nothing to compare this with');
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const files = model.nodes.filter((n) => n.kind === 'file');
  const symbolsOf = new Map();
  for (const n of model.nodes) {
    if (!isSymbol(n) || !n.change) continue;
    if (!symbolsOf.has(n.path)) symbolsOf.set(n.path, []);
    symbolsOf.get(n.path).push(n);
  }
  const changedFiles = files.filter((f) => f.change || symbolsOf.has(f.path))
    .sort((a, b) => String(a.parent).localeCompare(String(b.parent)) || a.path.localeCompare(b.path));

  // The parts of the project it touches, biggest change first.
  const parts = new Map();
  for (const f of changedFiles) {
    const sub = byId.get(f.parent);
    if (!sub) continue;
    if (!parts.has(sub.id)) {
      parts.set(sub.id, {
        id: sub.id, name: sub.name, description: sub.description ?? null, fromSystem: sub.id.startsWith('subsystem:'),
        files: { new: 0, changed: 0, removed: 0 }, symbols: { new: 0, changed: 0, removed: 0 }, lines: 0,
      });
    }
    const p = parts.get(sub.id);
    if (f.change) p.files[f.change]++;
    p.lines += (f.added ?? 0) + (f.removed ?? 0);
    for (const s of symbolsOf.get(f.path) ?? []) p.symbols[s.change]++;
  }
  const subsystems = [...parts.values()].sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name));

  const fileItems = changedFiles.slice(0, MAX_LIST).map((f) => ({
    id: f.id, path: f.path, oldPath: f.oldPath ?? null, change: f.change ?? null, subsystem: f.parent ?? null,
    added: f.added ?? 0, removed: f.removed ?? 0, description: f.description ?? null, role: f.role ?? null,
    symbols: (symbolsOf.get(f.path) ?? []).sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map(symbolItem),
  }));

  const mismatches = [];
  for (const n of model.nodes) {
    if (n.kind !== 'file' && !isSymbol(n)) continue;
    const m = mismatchOf(n, { hasFolder: model.hasFolder !== false });
    if (!m) continue;
    mismatches.push({
      id: n.id, kind: n.kind, name: n.name, qualified: n.qualified ?? null, path: n.path, change: n.change ?? null,
      oldPath: n.kind === 'file' ? n.oldPath ?? null : byId.get(n.path)?.oldPath ?? null,
      description: n.description ?? null, previousDescription: n.previousDescription ?? null, ...m,
    });
  }
  mismatches.sort((a, b) => MISMATCH_ORDER[a.reason] - MISMATCH_ORDER[b.reason] || b.size - a.size || a.id.localeCompare(b.id));

  // What may be affected: the files first, each with its affected classes and functions.
  const affectedNodes = model.nodes.filter((n) => n.affected);
  const affectedFiles = new Map();
  for (const n of affectedNodes) {
    const p = n.kind === 'file' ? n.path : n.path ?? n.id.split('#')[0];
    if (!affectedFiles.has(p)) affectedFiles.set(p, { path: p, id: p, file: false, because: [], symbols: [] });
    const entry = affectedFiles.get(p);
    if (n.kind === 'file') {
      entry.file = true;
      for (const b of n.affectedBy ?? []) if (!entry.because.includes(b)) entry.because.push(b);
    } else {
      entry.symbols.push({ id: n.id, kind: n.kind, name: n.name, qualified: n.qualified, because: n.affectedBy ?? [] });
    }
  }
  const affected = [...affectedFiles.values()].sort((a, b) => b.symbols.length - a.symbols.length || a.path.localeCompare(b.path)).slice(0, MAX_LIST);

  return {
    compared: { base: compare.base, from: compare.mergeBase, to: model.sha },
    design: {
      totals: { files: compare.files, symbols: compare.symbols, descriptions: compare.descriptions, lines: compare.lines ?? null },
      workflows: designWorkflows(compare.workflows),
      subsystems,
      files: fileItems,
      moreFiles: Math.max(0, changedFiles.length - fileItems.length),
      others: compare.others ?? [],
    },
    closer: {
      mismatches: mismatches.slice(0, MAX_LIST),
      moreMismatches: Math.max(0, mismatches.length - MAX_LIST),
      affected,
      affectedCount: compare.affected ?? { files: 0, symbols: 0 },
    },
    omitted: model.omitted?.symbols ?? 0,
  };
}

/** The whole review view: `asked` (step 1) and steps 3–5 from Code Space comparing `ref` with `base`. */
export async function reviewView(codeSpace, { ref, base, baseLabel = null, asked = null }) {
  const model = await codeSpace.model(ref, { base, baseLabel });
  return { ref, asked, ...reviewLayers(model) };
}

const label = (s) => (s.kind === 'class' ? s.qualified ?? s.name : `${s.qualified ?? s.name}()`);
const CHANGE = { new: 'new', changed: 'changed', removed: 'taken out' };

/** A few lines describing the review view's steps 3 and 4, for Claude (the review prompt). */
export function reviewLayersText(layers, { maxFiles = 60 } = {}) {
  const { design, closer } = layers;
  const t = design.totals;
  const out = [];
  out.push(`Files: ${t.files.new} new, ${t.files.changed} changed, ${t.files.removed} removed${t.lines ? ` (+${t.lines.added} −${t.lines.removed} lines)` : ''}. Classes and functions: ${t.symbols.new} new, ${t.symbols.changed} changed, ${t.symbols.removed} removed.`);
  const touched = (design.workflows ?? []).filter((w) => w.status !== 'same');
  if (touched.length) {
    out.push('Workflows (named step-by-step routes through the code, in .branch-space/system.yaml) touched:');
    for (const w of touched) {
      const steps = w.steps.filter((st) => st.list !== 'removed' && (st.code || st.fileChanged || st.list)).slice(0, 8)
        .map((st) => `step ${st.number} ${st.name}${st.code ? ` (code ${CHANGE[st.code]})` : st.fileChanged ? ' (its file changed)' : ''}`);
      out.push(`- ${w.name}: ${w.words.join('; ')}${steps.length ? ` [${steps.join(', ')}]` : ''}`);
    }
  }
  if (design.subsystems.length) {
    out.push('Parts of the project touched:');
    for (const s of design.subsystems) out.push(`- ${s.name}: ${s.files.new + s.files.changed + s.files.removed} file(s)`);
  }
  out.push('Changed code files:');
  for (const f of design.files.slice(0, maxFiles)) {
    const syms = f.symbols.map((s) => `${label(s)} ${CHANGE[s.change]}`).join(', ');
    out.push(`- ${f.path} [${f.change ? CHANGE[f.change] : 'changed inside'}${f.oldPath ? ` from ${f.oldPath}` : ''}, +${f.added} −${f.removed}]${syms ? `: ${syms}` : ''}`);
  }
  if (design.files.length > maxFiles || design.moreFiles) out.push(`(and ${design.files.length - Math.min(maxFiles, design.files.length) + design.moreFiles} more code files)`);
  if (design.others.length) out.push(`Other files changed: ${design.others.slice(0, 30).map((o) => o.path).join(', ')}${design.others.length > 30 ? ', …' : ''}`);
  if (closer.mismatches.length) {
    out.push('Descriptions that may not match the code:');
    const why = { code: 'code changed but its description did not', description: 'description reworded but the code did not change', undescribed: 'new, with no description' };
    for (const m of closer.mismatches.slice(0, 20)) out.push(`- ${m.qualified ? `${m.path} ${m.qualified}` : m.path}: ${why[m.reason]}`);
  }
  const a = closer.affectedCount;
  if (a.files || a.symbols) {
    out.push(`Unchanged code that uses the changed code (may be affected): ${a.files} file(s), ${a.symbols} class(es) or function(s).`);
    for (const f of closer.affected.slice(0, 15)) {
      const syms = f.symbols.slice(0, 6).map(label).join(', ');
      out.push(`- ${f.path}${syms ? `: ${syms}` : ''}`);
    }
  }
  return out.join('\n');
}
