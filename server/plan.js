// Claude's plan for a job, for the progress bar on the branch: a short checklist Claude writes at the start in its
// job's RUN_FOLDER (ignored by git, see server/console.js) and ticks off as it goes. The server reads it again while
// Claude works (see Jobs.onEvent) and keeps the last one read on the job, so it outlasts the job's folder.
import fs from 'node:fs';
import path from 'node:path';
import { RUN_FOLDER } from './console.js';

export const PLAN_FILE = 'plan.md';
/** At most this many steps are kept, each cut to MAX_STEP_CHARS characters. */
export const MAX_STEPS = 30;
export const MAX_STEP_CHARS = 160;

/** The plan file in a job's folder. */
export function planPath(worktree) {
  return path.join(worktree, RUN_FOLDER, PLAN_FILE);
}

/**
 * The plan in a checklist's text: `{ steps: [{ text, done }], done, total }`, or null when it has no steps.
 * Steps are Markdown task lines (`- [ ] step`, `- [x] step`, also with `*` or `1.`); other lines are ignored.
 */
export function parsePlan(text) {
  const steps = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX✓~>-]?)\]\s+(.+?)\s*$/.exec(line);
    if (!m || steps.length >= MAX_STEPS) continue;
    steps.push({ text: m[2].slice(0, MAX_STEP_CHARS), done: m[1] === 'x' || m[1] === 'X' || m[1] === '✓' });
  }
  if (!steps.length) return null;
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length };
}

/** A plan written back as the checklist Claude keeps (to put it back in a new folder when the work carries on). */
export function planText(plan) {
  return `${(plan?.steps ?? []).map((s) => `- [${s.done ? 'x' : ' '}] ${s.text}`).join('\n')}\n`;
}

/**
 * Reads the plan file in `worktree` when it changed since `seen` (its last modification time, or null).
 * Returns { mtimeMs, plan } when it changed (plan null when the file has no steps), or null when it didn't or is not there.
 */
export function readPlanIfChanged(worktree, seen = null) {
  if (!worktree) return null;
  const file = planPath(worktree);
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > 64 * 1024 || st.mtimeMs === seen) return null;
  try {
    return { mtimeMs: st.mtimeMs, plan: parsePlan(fs.readFileSync(file, 'utf8')) };
  } catch {
    return null;
  }
}

/** Put a kept plan back into a job's folder (work carrying on in a new folder), unless a plan file is there already. */
export function restorePlan(worktree, plan) {
  if (!worktree || !plan?.steps?.length) return false;
  const file = planPath(worktree);
  try {
    if (fs.existsSync(file)) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, planText(plan));
    return true;
  } catch {
    return false;
  }
}

/** What a job is told about keeping its plan, so the person sees how far along the work is. */
export function planPrompt() {
  const file = `${RUN_FOLDER}/${PLAN_FILE}`;
  return [
    '',
    'Progress: the person sees a progress bar of your plan. Once you know what the work involves (early on, after a',
    `first look), write your plan as a short checklist of 3 to 10 plain-language steps to \`${file}\` in this worktree,`,
    'one step per line as `- [ ] step`, in the order you expect to do them (include checking and committing). Tick',
    'each step (`- [x] step`) as soon as it is done. If the plan changes (a bug, a step that turns out not to be',
    'needed, more work than expected), edit the list so it stays honest. If that file is already there (work carrying',
    'on), keep using it. It is ignored by git: never commit it.',
  ];
}
