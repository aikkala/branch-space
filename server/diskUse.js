import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { storeDir } from './evidence.js';
import { branchSlugs } from './branchFolder.js';

// How much room a project's data folder (~/.branch-space/<project-id>/) takes, in a few plain groups, and "Clean up":
// removing Claude's work logs (`logs/<branch>-<time>.jsonl`, see server/jobs.js) and the evidence kept for a branch
// (`evidence/<branch>/`, see storeDir in server/evidence.js) once the branch is finished (its work is in the main line)
// or removed. Nothing is ever cleaned by itself: only when the person presses the button in Settings → Project.
// Console jobs' saved output (`chat-jobs/`) goes too, for tabs closed a long time ago (see pickJobOutputs), and the
// untracked files from Claude's copy of a removed branch (`outputs/<branch>/`, see server/outputs.js: what its commands
// and Claude left in its folders that git doesn't track); a finished branch's stay, as they may still be moved into the
// project.
// Other projects' copies and setups (`dep-copies/`, `dep-setups/`, see runDeps.js) have their own row; Clean up removes
// the ones nothing runs with right now (they are made again when needed).
// Files Claude made for the person (`made/`, see deliverables.js) are measured but never cleaned up here: they go only when
// the person removes them.
// Anything that belongs to a branch still in progress, to Claude's running work or to the main line is kept.

/**
 * The groups the data folder is shown in, in this order; the last one ("Other") is everything else: the project's
 * lists and records (tasks, chats, jobs, settings) and anything not named here. `about`: what a group holds, for
 * its hover text.
 */
export const DISK_GROUPS = [
  { id: 'logs', label: "Claude's work logs", dir: 'logs', about: 'What Claude did step by step on each branch (one log per run).' },
  { id: 'evidence', label: 'Evidence from checks', dir: 'evidence', about: 'The pictures, tables and files Claude kept to show its work does what was asked.' },
  { id: 'checks', label: 'Copies for evidence checks', dir: 'evidence-checks', about: 'The copies of the old and new code Branch Space makes to rerun a branch’s tests and commands; one being checked now, and any a check left behind.' },
  { id: 'outputs', label: "Untracked files from Claude's copies", dir: 'outputs', about: 'What branches’ commands and Claude left in their folders that git doesn’t track.' },
  { id: 'made', label: 'Files Claude made for you', dir: 'made', about: 'Decks, reports and other files Claude made without a branch; they go only when you remove them.' },
  { id: 'consoleOutput', label: 'Console output', dir: 'chat-jobs', about: 'What the Console’s jobs printed, kept for their tabs.' },
  { id: 'worktrees', label: 'Working copies', dir: 'worktrees', about: 'The copies of the project where Claude builds each branch.' },
  { id: 'deps', label: "Other projects' copies and setups", dirs: ['dep-copies', 'dep-setups'], about: 'Copies of the projects this one uses, at the branch a task picked, and their installed packages.' },
  { id: 'other', label: 'Other', dir: null, about: 'The project’s lists and records: tasks, chats and the files attached to them, jobs, reviews, build times, settings and the git answers kept for the branch picture.' },
];

// How many files are looked at at once while measuring (so a big folder never holds up the server for long).
const AT_ONCE = 64;

/**
 * The bytes taken by a file or folder (with everything in it), walked without following links (a shared item in a
 * working copy links to the person's own folder, which isn't ours to count). Missing or unreadable: 0.
 * A file with several hard links (another copy's reused node_modules, see reuseNodeModules in server/nodeInstall.js)
 * counts once: `seen` remembers the device and inode of each such file, and can be shared between calls so a file
 * reached from two folders counts only in the first.
 */
export async function sizeOf(p, seen = new Set()) {
  let st;
  try {
    st = await fsp.lstat(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.isFile() ? fileBytes(st, seen) : 0;
  let entries;
  try {
    entries = await fsp.readdir(p, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  const dirs = [];
  for (let i = 0; i < entries.length; i += AT_ONCE) {
    const sizes = await Promise.all(entries.slice(i, i + AT_ONCE).map(async (e) => {
      const full = path.join(p, e.name);
      if (e.isDirectory()) {
        dirs.push(full);
        return 0;
      }
      if (!e.isFile()) return 0;
      try {
        return fileBytes(await fsp.lstat(full), seen);
      } catch {
        return 0;
      }
    }));
    for (const s of sizes) total += s;
  }
  for (const d of dirs) total += await sizeOf(d, seen);
  return total;
}

// A file's size, or 0 when another hard link to it was counted already (only files with more than one link are
// remembered, so `seen` stays small).
function fileBytes(st, seen) {
  if (st.nlink > 1) {
    const key = `${st.dev}:${st.ino}`;
    if (seen.has(key)) return 0;
    seen.add(key);
  }
  return st.size;
}

/**
 * How much removing all of `paths` (files or folders) together really frees, and how much of that each one accounts
 * for: a Map path -> bytes whose values add up to the total. A file with hard links outside `paths` (a copy that stays
 * shares its reused node_modules) frees nothing, so it counts nowhere; one whose every link is inside `paths` counts
 * once, for the first path it was found in. Walked like sizeOf (links never followed). Paths should not overlap.
 */
export async function freedBytes(paths) {
  const per = new Map();
  const shared = new Map(); // dev:ino -> { size, nlink, found, owner }
  const walk = async (p, owner) => {
    let st;
    try {
      st = await fsp.lstat(p);
    } catch {
      return;
    }
    if (st.isFile()) {
      if (st.nlink <= 1) per.set(owner, per.get(owner) + st.size);
      else {
        const key = `${st.dev}:${st.ino}`;
        const f = shared.get(key) ?? { size: st.size, nlink: st.nlink, found: 0, owner };
        f.found += 1;
        shared.set(key, f);
      }
      return;
    }
    if (!st.isDirectory()) return;
    let names;
    try {
      names = await fsp.readdir(p);
    } catch {
      return;
    }
    for (let i = 0; i < names.length; i += AT_ONCE) {
      await Promise.all(names.slice(i, i + AT_ONCE).map((n) => walk(path.join(p, n), owner)));
    }
  };
  for (const p of paths) {
    if (per.has(p)) continue;
    per.set(p, 0);
    await walk(p, p);
  }
  for (const f of shared.values()) if (f.found >= f.nlink) per.set(f.owner, per.get(f.owner) + f.size);
  return per;
}

/**
 * Sets every size in a cleanup (from pickCleanup, pickJobOutputs, leftoverTestCopies and RunDeps.idleParts) to what it
 * frees when all of it goes together (see freedBytes), so a copy whose node_modules are hard links shared with a copy
 * that stays no longer claims its full size; a plan's totals and per-branch sizes are worked out again. Changes them in
 * place and returns them.
 */
export async function exactCleanupSizes({ plan = null, outputs = [], testCopies = [], depParts = [], checkCopies = [] } = {}) {
  const paths = [
    ...(plan?.remove ?? []).map((r) => r.path),
    ...outputs.flatMap((o) => o.files ?? []),
    ...testCopies.map((c) => c.path),
    ...checkCopies.map((c) => c.path),
    ...depParts.map((d) => d.path),
  ];
  const per = await freedBytes(paths);
  const sizeOfPath = (p) => per.get(p) ?? 0;
  if (plan) {
    for (const r of plan.remove) r.bytes = sizeOfPath(r.path);
    Object.assign(plan, sumPlan(plan.remove));
  }
  for (const o of outputs) if (o.files) o.bytes = o.files.reduce((sum, f) => sum + sizeOfPath(f), 0);
  for (const c of testCopies) c.bytes = sizeOfPath(c.path);
  for (const c of checkCopies) c.bytes = sizeOfPath(c.path);
  for (const d of depParts) d.bytes = sizeOfPath(d.path);
  return { plan, outputs, testCopies, depParts, checkCopies };
}

/**
 * How much room the data folder takes: `{ total, groups: [{ id, label, about, bytes }] }` in DISK_GROUPS' order, "Other"
 * being every other file and folder in it; it also has `biggest`, its largest few entries ({ name, bytes }), so the
 * page can say what takes the room there.
 */
export async function measureDataDir(dataDir) {
  const named = new Set(DISK_GROUPS.flatMap((g) => g.dirs ?? [g.dir]).filter(Boolean));
  let others = [];
  try {
    others = (await fsp.readdir(dataDir)).filter((n) => !named.has(n));
  } catch {
    /* no data folder yet */
  }
  const groups = [];
  const seen = new Set(); // shared, so a file hard-linked into two groups counts once, in the first
  for (const g of DISK_GROUPS) {
    let bytes = 0;
    if (g.dirs) for (const d of g.dirs) bytes += await sizeOf(path.join(dataDir, d), seen);
    else if (g.dir) bytes = await sizeOf(path.join(dataDir, g.dir), seen);
    else {
      const parts = [];
      for (const n of others) {
        const b = await sizeOf(path.join(dataDir, n), seen);
        bytes += b;
        if (b > 0) parts.push({ name: n, bytes: b });
      }
      groups.push({ id: g.id, label: g.label, about: g.about, bytes, biggest: parts.sort((a, b) => b.bytes - a.bytes).slice(0, 3) });
      continue;
    }
    groups.push({ id: g.id, label: g.label, about: g.about, bytes });
  }
  return { total: groups.reduce((sum, g) => sum + g.bytes, 0), groups };
}

// A job's log is named after its branch and the time it started (see Jobs.start in server/jobs.js); the full log of a
// command Claude handed over is kept beside it, named after the branch, the command's number and when it ran (see
// Jobs.handOver).
const LOG_NAME = /^(.+)-\d+\.jsonl$/;
const HAND_OVER_LOG_NAME = /^(.+)-run-after-\d+-\d+\.log$/;

/**
 * What Clean up could remove: each job log, each branch's evidence folder and each branch's results folder, with the
 * branch it belongs to (as it appears in the file's name) and its size: [{ kind: 'log' | 'evidence' | 'outputs', path,
 * slug, bytes }]. Files named some other way are left out (and so never removed).
 */
export async function cleanableItems(dataDir) {
  const items = [];
  const logs = path.join(dataDir, 'logs');
  for (const name of await fsp.readdir(logs).catch(() => [])) {
    const m = name.match(LOG_NAME) ?? name.match(HAND_OVER_LOG_NAME);
    if (!m) continue;
    const p = path.join(logs, name);
    items.push({ kind: 'log', path: p, slug: m[1], bytes: await sizeOf(p) });
  }
  const evidence = path.join(dataDir, 'evidence');
  for (const e of await fsp.readdir(evidence, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const p = path.join(evidence, e.name);
    items.push({ kind: 'evidence', path: p, slug: e.name, bytes: await sizeOf(p) });
  }
  const outputs = path.join(dataDir, 'outputs');
  for (const e of await fsp.readdir(outputs, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const p = path.join(outputs, e.name);
    items.push({ kind: 'outputs', path: p, slug: e.name, bytes: await sizeOf(p) });
  }
  return items;
}

/**
 * Every log file a job record names: its own, its earlier attempts' and its earlier tasks', and the full logs of the
 * commands Claude handed over in it (see Jobs.handOver).
 */
export function jobLogs(job) {
  return [
    job?.log, ...(job?.attempts ?? []).map((a) => a?.log), ...(job?.earlier ?? []).map((t) => t?.log),
    ...(job?.handOvers ?? []).flatMap((h) => [h?.kept, h?.log]),
  ].filter(Boolean);
}

/** Jobs that are still going: Claude works on them or waits for the person's answer. */
const IN_PROGRESS = new Set(['running', 'question']);

/**
 * Picks what Clean up removes. Pure, so it can be tested on its own.
 * - `items`: from cleanableItems();
 * - `defaultBranch`: the main line, always kept;
 * - `branches`: [{ name, finished }] for every branch here and on the shared copy (a name may come twice; it is kept
 *   when any copy of it is not finished: `finished` means its work is all in the main line already);
 * - `inProgress`: names of branches something is still going on in (kept even when finished, e.g. a branch Claude
 *   just started on);
 * - `jobs`: the job records (see server/jobs.js), whose running or waiting jobs are kept, and whose logs are kept
 *   with their branch.
 * Anything whose branch is gone (removed) or finished is picked, apart from a finished branch's results folder (its
 * results may still be moved into the project; only a removed branch's go). Returns
 * `{ remove: [item & { branch, why: 'finished' | 'removed' }], bytes, branches: [{ name, why, bytes }] }`.
 */
export function pickCleanup({ items = [], defaultBranch = null, branches = [], inProgress = [], jobs = [] } = {}) {
  const keep = new Set([defaultBranch, ...inProgress].filter(Boolean));
  const finished = new Map(); // slug -> branch name
  for (const b of branches) {
    if (!b?.name) continue;
    // (By the name its folders have now and, for folders made before branchSlug added its hash, the old one.)
    if (b.finished) for (const slug of branchSlugs(b.name)) finished.set(slug, b.name);
    else keep.add(b.name);
  }
  for (const j of jobs) if (IN_PROGRESS.has(j?.status) && j.branch) keep.add(j.branch);
  const keptSlugs = new Set([...keep].flatMap(branchSlugs));
  // Logs a kept branch's job still names (a job that carries on may keep an older log), and which branch a log is of.
  const keptLogs = new Set();
  const logBranch = new Map();
  for (const j of jobs) {
    for (const log of jobLogs(j)) {
      const p = path.resolve(log);
      if (!logBranch.has(p)) logBranch.set(p, j.branch);
      if (keep.has(j.branch) || IN_PROGRESS.has(j.status)) keptLogs.add(p);
    }
  }
  const remove = [];
  for (const item of items) {
    if (keptSlugs.has(item.slug)) continue;
    if (item.kind === 'log' && keptLogs.has(path.resolve(item.path))) continue;
    if (item.kind === 'outputs' && finished.has(item.slug)) continue;
    const owner = finished.get(item.slug) ?? logBranch.get(path.resolve(item.path)) ?? item.slug;
    remove.push({ ...item, branch: owner, why: finished.has(item.slug) ? 'finished' : 'removed' });
  }
  return { remove, ...sumPlan(remove) };
}

// A plan's total and its sizes per branch, from the sizes of what it removes.
function sumPlan(remove) {
  const per = new Map();
  for (const r of remove) {
    const b = per.get(r.slug) ?? { name: r.branch, why: r.why, bytes: 0 };
    b.bytes += r.bytes;
    if (r.kind === 'outputs') b.results = r.bytes;
    else b.records = true;
    per.set(r.slug, b);
  }
  return {
    bytes: remove.reduce((sum, r) => sum + r.bytes, 0),
    branches: [...per.values()].sort((a, b) => b.bytes - a.bytes),
  };
}

/** How long a Console tab must have been closed before Clean up offers its jobs' saved output. */
export const CLOSED_TAB_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Picks the saved output of Console jobs (`chat-jobs/` in the data folder) Clean up may remove: every run of a tab that
 * was closed more than `olderThanMs` ago and where no run still goes. Pure apart from measuring the files.
 * - `tabs`: the Console's tabs ([{ id, name, runs: [job ids], closed, closedAt }]);
 * - `isRunning(jobId)`: whether that job still runs;
 * - `filesOf(jobId)`: the saved files of a job (its output and its plain text copy).
 * Returns [{ tab, name, runs: [job ids], bytes }], the biggest first.
 */
export async function pickJobOutputs({ tabs = [], isRunning = () => false, filesOf = () => [], now = Date.now(), olderThanMs = CLOSED_TAB_MS } = {}) {
  const picked = [];
  for (const t of tabs) {
    if (!t?.closed || !t.closedAt || now - t.closedAt < olderThanMs) continue;
    if ((t.runs ?? []).some((id) => isRunning(id))) continue;
    let bytes = 0;
    const files = (t.runs ?? []).flatMap((id) => filesOf(id));
    for (const f of files) bytes += await sizeOf(f);
    picked.push({ tab: t.id, name: t.name ?? null, runs: [...(t.runs ?? [])], files, bytes });
  }
  return picked.sort((a, b) => b.bytes - a.bytes);
}

/** Where "Try in a test copy" (a feature that is gone) kept its folders, inside Branch Space's own folder (home). */
export const TEST_COPIES_DIR = 'test-copies';

/**
 * The folders old test copies left in `home`/test-copies/ (settings and Claude's working copies nothing uses any more):
 * [{ path, name, bytes }], the biggest first. Only real folders directly inside it; links are never followed or listed.
 */
export async function leftoverTestCopies(home) {
  const root = path.join(home, TEST_COPIES_DIR);
  const found = [];
  for (const e of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const p = path.join(root, e.name);
    found.push({ path: p, name: e.name, bytes: await sizeOf(p) });
  }
  return found.sort((a, b) => b.bytes - a.bytes);
}

/**
 * Removes the folders `leftoverTestCopies` found (again looked up, never trusting an older list). Returns `{ removed, bytes }`.
 * `sizes`: what each folder frees by path (see exactCleanupSizes), used instead of its own size where given.
 */
export async function removeTestCopies(home, sizes = null) {
  let removed = 0;
  let bytes = 0;
  for (const c of await leftoverTestCopies(home)) {
    try {
      await fsp.rm(c.path, { recursive: true, force: true });
    } catch {
      continue;
    }
    removed += 1;
    bytes += sizes?.get(c.path) ?? c.bytes;
  }
  if (removed) await fsp.rmdir(path.join(home, TEST_COPIES_DIR)).catch(() => {});
  return { removed, bytes };
}

/**
 * The folders evidence checks left in their copies folder (`checks`: an EvidenceChecks, which lists none while a check
 * runs or waits): [{ path, name, bytes }], the biggest first.
 */
export async function leftoverCheckCopies(checks) {
  const found = [];
  for (const c of checks?.leftoverCopies() ?? []) found.push({ ...c, bytes: await sizeOf(c.path) });
  return found.sort((a, b) => b.bytes - a.bytes);
}

/** Removes what `leftoverCheckCopies` found (looked up again; none if a check started meanwhile). Returns `{ removed, bytes }`. */
export async function removeCheckCopies(checks, sizes = null) {
  const sized = new Map((await leftoverCheckCopies(checks)).map((c) => [c.path, c.bytes]));
  const before = checks.leftoverCopies().length;
  const removed = await checks.sweep();
  const bytes = [...sized].reduce((sum, [p, b]) => sum + (sizes?.get(p) ?? b), 0);
  return { removed: Math.min(removed, before), bytes: removed ? bytes : 0 };
}

/** What the page is told about a plan: how much it frees and for which branches (not the file paths). `outputs`: from pickJobOutputs; `testCopies`: from leftoverTestCopies; `depParts`: from RunDeps.idleParts (other projects' copies and setups nothing runs with). */
export function planView(plan, outputs = [], testCopies = [], depParts = [], checkCopies = []) {
  const depBytes = depParts.reduce((sum, d) => sum + d.bytes, 0);
  const copiesBytes = testCopies.reduce((sum, c) => sum + c.bytes, 0);
  const checkBytes = checkCopies.reduce((sum, c) => sum + c.bytes, 0);
  return {
    bytes: plan.bytes + outputs.reduce((sum, o) => sum + o.bytes, 0) + copiesBytes + depBytes + checkBytes,
    deps: { copies: depParts.filter((d) => d.kind === 'copy').length, setups: depParts.filter((d) => d.kind === 'setup').length, bytes: depBytes },
    testCopies: { count: testCopies.length, bytes: copiesBytes },
    checkCopies: { count: checkCopies.length, bytes: checkBytes },
    jobOutputs: { tabs: outputs.length, runs: outputs.reduce((sum, o) => sum + o.runs.length, 0), bytes: outputs.reduce((sum, o) => sum + o.bytes, 0) },
    logs: plan.remove.filter((r) => r.kind === 'log').length,
    evidence: plan.remove.filter((r) => r.kind === 'evidence').length,
    // (Branches whose logs or evidence go, and the removed ones whose kept results go.)
    recordBranches: plan.branches.filter((b) => b.records).length,
    results: { branches: plan.branches.filter((b) => b.results != null).length, bytes: plan.remove.filter((r) => r.kind === 'outputs').reduce((sum, r) => sum + r.bytes, 0) },
    branches: plan.branches,
    finished: plan.branches.filter((b) => b.why === 'finished').length,
    removed: plan.branches.filter((b) => b.why === 'removed').length,
  };
}

const CLEANED_FILE = 'cleaned.json';

/** The branches (by the name their folders have) whose evidence was cleaned up, so the review can say so. */
export function cleanedEvidence(dataDir) {
  try {
    return new Set(JSON.parse(fs.readFileSync(path.join(dataDir, CLEANED_FILE), 'utf8')).evidence ?? []);
  } catch {
    return new Set();
  }
}

/** Whether `branch`'s evidence pictures and files were cleaned up (rather than never kept), and none came since. */
export const evidenceWasCleaned = (dataDir, branch) =>
  !!branch && branchSlugs(branch).some((slug) => cleanedEvidence(dataDir).has(slug)) && !fs.existsSync(storeDir(dataDir, branch));

/**
 * Removes what `plan` picked, asking `stillFree(slug)` again just before each (something may have started on that
 * branch since). Only ever removes inside the data folder's logs/, evidence/ and outputs/ folders. Remembers whose evidence
 * went (see evidenceWasCleaned). Returns `{ removed: [path], bytes }`.
 */
export async function applyCleanup(dataDir, plan, { stillFree = () => true } = {}) {
  const roots = ['logs', 'evidence', 'outputs'].map((d) => path.join(path.resolve(dataDir), d) + path.sep);
  const removed = [];
  const evidence = new Set();
  let bytes = 0;
  for (const item of plan.remove) {
    const p = path.resolve(item.path);
    if (!roots.some((r) => p.startsWith(r))) continue;
    if (!stillFree(item.slug)) continue;
    try {
      await fsp.rm(p, { recursive: true, force: true });
    } catch {
      continue;
    }
    removed.push(p);
    bytes += item.bytes;
    if (item.kind === 'evidence') evidence.add(item.slug);
  }
  if (evidence.size) {
    const all = [...new Set([...cleanedEvidence(dataDir), ...evidence])];
    fs.writeFileSync(path.join(dataDir, CLEANED_FILE), JSON.stringify({ evidence: all }, null, 2));
  }
  return { removed, bytes };
}
