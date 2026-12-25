// How well each task's work held up, kept per project so the model picks can be judged (Settings → Claude models,
// the task model chip, the branch panel, and the planner's model rules). One record per task (or per branch for work
// started without the task list), in <dataDir>/model-outcomes.json with the project's two switches:
//
// - track ("Track how model picks hold up", on by default): off, nothing is collected or measured and nothing is shown;
//   what was collected is kept until "Clear collected data".
// - suggest ("Use in model suggestions", on by default): off, the numbers are still kept and shown but the planner
//   gets none of them.
//
// The four signals (see outcomeStats.js for how they are added up):
// 1. rework: the branch was discarded without being merged (its PR closed on GitHub unmerged, or the branch removed), the model was switched partway (not when a usage limit or
//    a sign-out forced it), or the task was started over / built again;
// 2. follow-up fixes: later work on the same branch, or a task started within a week of the merge that changed the
//    same functions (found from git alone with codemap.js, no Claude);
// 3. line survival: of the lines the branch added or changed, how many `git blame` still gives to its commits on the
//    main line 14 and 30 days after the merge. Measured in the background (a couple of branches per round), cached
//    on the record, never when the page loads;
// 4. effort during the job: continue rounds, answers to Claude's questions, failed test runs (counted by BuildTimer),
//    failures in Branch Space's check of the work, and rounds fixing review findings.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { parseDiff, languageOf, fileRole, findDefinitions, definitionAt } from './codemap.js';
import { SURVIVAL_DAYS, summarize, plannerLines, areaOf, pickKey } from './outcomeStats.js';

const FILE = 'model-outcomes.json';
const DAY = 24 * 60 * 60 * 1000;
/** At most this many records are kept (the oldest go first). */
export const MAX_RECORDS = 1000;
// Limits that keep the git work small: files read for their functions, files blamed, the size of a file read.
const MAX_CODE_FILES = 60;
const MAX_BLAME_FILES = 40;
const MAX_FILE_BYTES = 400_000;
const MAX_LISTED_FILES = 100;
const MAX_TARGETS = 400;
/** Line survival measured per refresh at most (each is two `git blame`s per changed file). */
export const SURVIVAL_BUDGET = 2;

// Files that never count: Branch Space's own descriptions and evidence, and lock files.
const LOCKFILES = /^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|pixi\.lock|go\.sum|composer\.lock|Gemfile\.lock|conda-lock\.yml)$/;
export const skipFile = (p) => !p || p.startsWith('.branch-space/') || LOCKFILES.test(path.basename(p));
// Non-code files whose whole file counts as one "function" for follow-ups; styles, docs, settings and assets are
// shared by too many tasks to mean anything.
const WHOLE_FILE_ROLES = new Set(['page', 'script', 'other']);

/** The project's two switches, both on unless switched off. */
export function cleanOutcomeSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { track: r.track !== false, suggest: r.suggest !== false };
}

/** Failed test runs a job counted (its attempts and itself, see BuildTimer in buildTime.js). */
export function failedTestsOf(job) {
  return [...(job?.attempts ?? []).map((a) => a.time), job?.time].reduce((n, t) => n + (Number(t?.failedTests) || 0), 0);
}

/** What failed in Branch Space's check of the work (EvidenceChecks): tests failing on the new code, commands that didn't hold. */
export function checkFailuresOf(check) {
  const tests = (check?.tests ?? []).filter((t) => t.verdict === 'fails' || t.verdict === 'broke').length;
  const commands = (check?.commands ?? []).filter((c) => !c.passed && !c.missing).length;
  return tests + commands;
}

// Statuses of a run that end it without saying anything about the work: switching model after them isn't rework.
const NOT_THE_WORK = new Set(['limit', 'signedout']);

/**
 * Whether the runs of a task (its earlier attempts, then the job itself) switched model partway, other than after a
 * run a usage limit or a sign-out stopped.
 */
export function switchedModel(job) {
  const runs = [...(job?.attempts ?? []), job].filter((r) => r?.ranWith);
  for (let i = 1; i < runs.length; i++) {
    const a = runs[i - 1];
    const b = runs[i];
    if (pickKey(a.ranWith.model, a.ranWith.effort) !== pickKey(b.ranWith.model, b.ranWith.effort) && !NOT_THE_WORK.has(a.status)) return true;
  }
  return false;
}

const firstLine = (text) => String(text ?? '').split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 100) ?? null;

/** Count the lines of a `git blame --porcelain` whose commit is in `own`. */
export function countOwnLines(porcelain, own) {
  let n = 0;
  for (const line of String(porcelain).split('\n')) {
    const m = /^([0-9a-f]{40,64}) \d+ \d+/.exec(line);
    if (m && own.has(m[1])) n++;
  }
  return n;
}

export class ModelOutcomes extends EventEmitter {
  /**
   * `repo`: the project's Repo; `dataDir`: its Branch Space folder. `prOf(branch)`: the PR followed for a branch. `mainBranch()`: the main line's name (Repo's
   * defaultBranch by default). `now()`: the clock (tests).
   */
  constructor(repo, dataDir, { mainBranch = null, now = () => Date.now(), prOf = () => null } = {}) {
    super();
    this.prOf = prOf; // a branch's PR record as followed on GitHub (see prs.js), or null
    this.repo = repo;
    this.file = dataDir ? path.join(dataDir, FILE) : null;
    this.now = now;
    this.mainBranch = mainBranch ?? (() => repo.defaultBranch());
    this.data = { settings: cleanOutcomeSettings(null), records: {} };
    this.isNew = true;
    this.refreshing = null;
    this.soonTimer = null;
    this.measured = 0; // line survival measurements made (tests)
    if (!this.file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.data = { settings: cleanOutcomeSettings(raw?.settings), records: raw?.records && typeof raw.records === 'object' ? raw.records : {} };
      this.isNew = false;
    } catch {
      /* none yet */
    }
  }

  get settings() {
    return this.data.settings;
  }

  /** Whether outcomes are collected now. */
  get tracking() {
    return this.data.settings.track;
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
      this.isNew = false;
    } catch {
      /* kept in memory until the next save */
    }
  }

  changed() {
    this.trim();
    this.save();
    this.emit('change');
  }

  trim() {
    const keys = Object.keys(this.data.records);
    if (keys.length <= MAX_RECORDS) return;
    keys.sort((a, b) => (this.data.records[a].endedAt ?? 0) - (this.data.records[b].endedAt ?? 0));
    for (const k of keys.slice(0, keys.length - MAX_RECORDS)) delete this.data.records[k];
  }

  /** Change the switches (`changes`: { track, suggest }); returns them. */
  setSettings(changes = {}) {
    const c = changes && typeof changes === 'object' ? changes : {};
    const next = { ...this.data.settings };
    if ('track' in c) next.track = !!c.track;
    if ('suggest' in c) next.suggest = !!c.suggest;
    this.data.settings = next;
    if (!next.track) this.cancelSoon();
    this.changed();
    return next;
  }

  /** "Clear collected data": every record goes; the switches stay. */
  clear() {
    this.data.records = {};
    this.changed();
  }

  /** The records (tests and the summary). */
  records() {
    return this.data.records;
  }

  /**
   * What the page gets: { settings, collected (how many records are kept), total, rows, branches } (see summarize);
   * with tracking off, no rows or branches, so nothing shows.
   */
  view() {
    const collected = Object.keys(this.data.records).length;
    if (!this.tracking) return { settings: this.settings, collected, total: 0, rows: [], branches: {} };
    return { settings: this.settings, collected, ...summarize(this.data.records, { now: this.now() }) };
  }

  /** The planner's lines about earlier picks (see plannerLines), only while both switches are on. */
  plannerLines() {
    if (!this.settings.track || !this.settings.suggest) return [];
    return plannerLines(summarize(this.data.records, { now: this.now() }));
  }

  // ---- collecting ----------------------------------------------------------------------------------------------

  /**
   * Claude's work on a branch ended (`job`, any end but running and skipped); `task`: the task it was for, or null for
   * work started without the task list. Makes or updates the task's record (its pick, rounds, failed test runs,
   * switches of model, and the change's shape and functions from git) and notes later work on a branch as a
   * follow-up of the records made there before. Resolves to the record (null when nothing was noted).
   */
  async noteJob(job, task = null) {
    if (!this.tracking || !job || job.kind !== 'task' || !job.branch) return null;
    if (job.status === 'running' || job.status === 'skipped') return null;
    const earlierCount = job.earlier?.length ?? 0;
    const key = task ? `task:${task.id}` : `branch:${job.branch}@${String(job.baseSha ?? '').slice(0, 12)}`;
    const followed = job.followUp ? this.noteBranchFollowUp(job, task, key, earlierCount) : false;
    // Later work on a branch without a task of its own is only a follow-up of what was built there before.
    if (job.followUp && !task) {
      if (followed) this.changed();
      return null;
    }
    const first = job.attempts?.[0];
    const firstRan = first?.ranWith ?? job.ranWith ?? null;
    const ran = job.ranWith ?? firstRan ?? { model: '', effort: '' };
    const ranKey = pickKey(ran.model, ran.effort);
    let rec = this.data.records[key];
    if (!rec) {
      rec = {
        key,
        taskId: task?.id ?? null,
        branch: job.branch,
        title: task?.title ?? firstLine(job.originalPrompt ?? job.prompt),
        by: ['plan', 'person', 'chat'].includes(job.model?.by) ? job.model.by : 'settings',
        model: firstRan?.model ?? '',
        effort: firstRan?.effort ?? '',
        startedAt: first?.startedAt ?? job.startedAt ?? this.now(),
        earlierCount,
        baseSha: job.baseSha ?? null,
        outcome: null,
      };
    }
    if (task?.title) rec.title = task.title;
    if (switchedModel(job) || (rec.lastRan && rec.lastRan !== ranKey && !NOT_THE_WORK.has(rec.lastStatus))) rec.switchedModel = true;
    rec.lastRan = ranKey;
    rec.lastStatus = job.status;
    rec.status = job.status;
    rec.endedAt = job.endedAt ?? this.now();
    rec.continues = job.attempts?.length ?? 0;
    rec.answers = job.questions?.length ?? 0;
    rec.failedTests = failedTestsOf(job);
    this.data.records[key] = rec;
    try {
      const tip = await this.repo.resolve(`refs/heads/${job.branch}`);
      if (tip && /^[0-9a-f]{40,64}$/.test(tip)) {
        rec.tipSha = tip;
        Object.assign(rec, await this.changeOf(rec.baseSha, tip));
      }
    } catch {
      /* the branch is gone already: what is known so far is kept */
    }
    this.changed();
    return rec;
  }

  /**
   * Later work on `job.branch` (a task built right on it, or "Keep working on this branch"): a follow-up fix of each
   * record made there before, or, for work fixing a review's findings, one more review fix round. Counted once per
   * piece of work (its place in the branch's history). Returns whether anything changed.
   */
  noteBranchFollowUp(job, task, ownKey, earlierCount) {
    const id = `${job.branch}#${earlierCount}`;
    const review = job.purpose === 'review-fix';
    let changed = false;
    for (const r of Object.values(this.data.records)) {
      if (r.branch !== job.branch || r.key === ownKey || (r.earlierCount ?? 0) >= earlierCount) continue;
      if (review) {
        r.reviewFixIds ??= [];
        if (r.reviewFixIds.includes(id)) continue;
        r.reviewFixIds.push(id);
        r.reviewFixes = r.reviewFixIds.length;
      } else {
        r.branchFollowUps ??= [];
        if (r.branchFollowUps.some((f) => f.id === id)) continue;
        r.branchFollowUps.push({ id, title: task?.title ?? firstLine(job.originalPrompt ?? job.prompt), at: job.startedAt ?? this.now() });
      }
      changed = true;
    }
    return changed;
  }

  /**
   * A task was started over (`branch`: "Start over from scratch…") or put back to be built again (`taskId`): its
   * record counts as needing rework and is kept apart, so the new build gets a record of its own.
   */
  rebuilt({ taskId = null, branch = null } = {}) {
    if (!this.tracking) return null;
    let rec = taskId != null ? this.data.records[`task:${taskId}`] : null;
    if (!rec && branch) {
      rec = Object.values(this.data.records).filter((r) => r.branch === branch && !r.outcome && !r.rebuilt).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0] ?? null;
    }
    if (!rec) return null;
    delete this.data.records[rec.key];
    let n = 1;
    while (this.data.records[`${rec.key}#${n}`]) n++;
    rec.key = `${rec.key}#${n}`;
    rec.rebuilt = true;
    this.data.records[rec.key] = rec;
    this.changed();
    return rec;
  }

  /** Branch Space finished checking a comparison (EvidenceChecks): its failures go on the record of the work it checked. */
  noteCheck(check) {
    if (!this.tracking || check?.status !== 'done' || !check.to) return;
    const rec = Object.values(this.data.records).find((r) => r.tipSha === check.to);
    if (!rec) return;
    const failures = checkFailuresOf(check);
    if (rec.checkFailures === failures) return;
    rec.checkFailures = failures;
    this.changed();
  }

  /**
   * The first time a project is tracked: records from the work its jobs list still holds (`jobs`: job records;
   * `taskFor(job)`: its task or null), so the table doesn't start empty.
   */
  async seed(jobs, taskFor = () => null) {
    if (!this.tracking || !this.isNew) return;
    this.isNew = false;
    for (const job of jobs) {
      if (job?.kind !== 'task' || job.status === 'running') continue;
      await this.noteJob(job, taskFor(job)).catch(() => {});
    }
    this.save();
  }

  // ---- git ------------------------------------------------------------------------------------------------------

  /**
   * The shape of the change a branch made (from where it left the main line to `tip`): { from, shape: { files,
   * lines, area }, files (changed paths), targets (the functions it changed, 'path#Class.method', and whole non-code
   * files, for follow-ups) }. Lock files and Branch Space's own folder don't count.
   */
  async changeOf(baseSha, tip) {
    const repo = this.repo;
    let from = null;
    try {
      const main = await this.mainBranch();
      const mb = await repo.run(['merge-base', main, tip], { allowFail: true });
      from = mb.stdout.trim() || null;
    } catch {
      /* no main line to compare with */
    }
    if (!from || from === tip) from = baseSha;
    if (!from || from === tip) return {};
    const { stdout, code } = await repo.run(['diff', '-U0', '--find-renames', '--no-color', '--no-ext-diff', from, tip], { allowFail: true });
    if (code !== 0) return {};
    const changed = parseDiff(stdout).filter((f) => !skipFile(f.path) && f.status !== 'removed');
    const files = changed.filter((f) => !f.binary);
    const targets = new Set();
    for (const f of files.filter((x) => languageOf(x.path) && x.newLines.length).slice(0, MAX_CODE_FILES)) {
      const text = await this.fileAt(tip, f.path);
      if (text == null) continue;
      const defs = findDefinitions(text, languageOf(f.path));
      for (const line of f.newLines) {
        const d = definitionAt(defs, line);
        if (d) targets.add(`${f.path}#${d.qualified ?? d.name}`);
      }
    }
    for (const f of files) if (!languageOf(f.path) && WHOLE_FILE_ROLES.has(fileRole(f.path))) targets.add(f.path);
    return {
      from,
      shape: { files: changed.length, lines: changed.reduce((n, f) => n + f.added + f.removed, 0), area: areaOf(changed.map((f) => f.path)) },
      files: files.map((f) => f.path).slice(0, MAX_LISTED_FILES),
      targets: [...targets].slice(0, MAX_TARGETS),
    };
  }

  /** A file's text at `rev`, or null when it isn't there or is too big. */
  async fileAt(rev, file) {
    const size = await this.repo.run(['cat-file', '-s', `${rev}:${file}`], { allowFail: true });
    if (size.code !== 0 || Number(size.stdout.trim()) > MAX_FILE_BYTES) return null;
    const r = await this.repo.run(['show', `${rev}:${file}`], { allowFail: true });
    return r.code === 0 ? r.stdout : null;
  }

  /** Lines of `file` at `rev` whose commit is in `own` (null when the file isn't there). */
  async ownLinesAt(rev, file, own) {
    const r = await this.repo.run(['blame', '--porcelain', '-w', '-M', rev, '--', file], { allowFail: true });
    if (r.code !== 0) return null;
    return countOwnLines(r.stdout, own);
  }

  /**
   * Line survival of a merged record `days` after its merge: { kept, total, at, days }. `total`: the lines git blame
   * gives to the branch's own commits at its tip, in the files it changed; `kept`: how many of those it still gives
   * to them (or to the combined step it went in as) on the main line as it was then. A line a later branch rewrote
   * counts as superseded (total − kept). Null when it can't be measured.
   */
  async survivalOf(rec, days, main) {
    const repo = this.repo;
    if (!rec.tipSha || !rec.from || !rec.files?.length) return null;
    const at = rec.mergedAt + days * DAY;
    const own = new Set((await repo.run(['rev-list', '--first-parent', `${rec.from}..${rec.tipSha}`], { allowFail: true })).stdout.split('\n').filter(Boolean));
    if (!own.size) return null;
    // The main line as it was `days` after the merge (or now, when git can't say), holding the work.
    const then = (await repo.run(['rev-list', '-1', '--first-parent', `--before=${Math.floor(at / 1000)}`, main], { allowFail: true })).stdout.trim();
    const landed = rec.squashCommit ?? rec.tipSha;
    const snap = then && (await repo.isAncestor(landed, then)) ? then : main;
    const onMain = new Set(own);
    if (rec.squashCommit) onMain.add(rec.squashCommit);
    let kept = 0;
    let total = 0;
    for (const file of rec.files.slice(0, MAX_BLAME_FILES)) {
      const mine = await this.ownLinesAt(rec.tipSha, file, own);
      if (!mine) continue;
      total += mine;
      kept += Math.min(mine, (await this.ownLinesAt(snap, file, onMain)) ?? 0);
    }
    this.measured++;
    return { kept, total, at: this.now(), days };
  }

  /**
   * Has the work landed? Merged when its tip (or the combined step it went in as) is on the main line; discarded when
   * its PR was closed on GitHub without merging, or its branch is gone and no branch holds its work. A discarded record comes back when its branch does (undo).
   */
  async outcomeOf(rec, main, mainSha) {
    const repo = this.repo;
    if (await repo.isAncestor(rec.tipSha, mainSha)) return { outcome: 'merged' };
    for (const s of repo.squashes?.matching(rec.branch, rec.tipSha) ?? []) {
      if (await repo.isAncestor(s.commit, mainSha)) return { outcome: 'merged', squashCommit: s.commit };
    }
    // A PR closed on GitHub without merging (for this very work) is discarded at once, the branch still there or not.
    const pr = this.prOf(rec.branch);
    if (pr?.state === 'closed' && (!pr.headSha || pr.headSha === rec.tipSha)) return { outcome: 'discarded' };
    if (await repo.branchExists(rec.branch)) return { outcome: null };
    const holders = await repo.run(['branch', '-a', '--contains', rec.tipSha, '--format=%(refname:short)'], { allowFail: true });
    if (holders.code === 0 && holders.stdout.trim()) return { outcome: null };
    return { outcome: 'discarded' };
  }

  /**
   * The background round: which records' work was merged or discarded since, then line survival for merged ones whose
   * day has come (at most `budget` measurements, oldest merges first). Does nothing while tracking is off. Resolves
   * when done (a round already going on is shared).
   */
  refresh({ budget = SURVIVAL_BUDGET } = {}) {
    if (!this.tracking) return Promise.resolve(false);
    this.refreshing ??= this.doRefresh(budget).finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  async doRefresh(budget) {
    const repo = this.repo;
    const main = await this.mainBranch().catch(() => null);
    if (!main) return false;
    const mainSha = await repo.resolve(`refs/heads/${main}`).catch(() => null);
    if (!mainSha) return false;
    const now = this.now();
    let changed = false;
    for (const rec of Object.values(this.data.records)) {
      if (!this.tracking) return changed;
      if (!rec.tipSha || rec.outcome === 'merged') continue;
      if (rec.outcome === 'discarded' && now - (rec.decidedAt ?? 0) > 30 * DAY) continue;
      const got = await this.outcomeOf(rec, main, mainSha).catch(() => null);
      if (!got || got.outcome === rec.outcome) continue;
      rec.outcome = got.outcome;
      rec.decidedAt = now;
      if (got.outcome === 'merged') rec.mergedAt = now;
      if (got.squashCommit) rec.squashCommit = got.squashCommit;
      changed = true;
    }
    const due = [];
    for (const rec of Object.values(this.data.records)) {
      if (rec.outcome !== 'merged' || !rec.mergedAt) continue;
      for (const d of SURVIVAL_DAYS) {
        if (!rec.survival?.[d] && !rec.survivalTried?.[d] && now >= rec.mergedAt + d * DAY) due.push({ rec, d });
      }
    }
    due.sort((a, b) => a.rec.mergedAt - b.rec.mergedAt || a.d - b.d);
    for (const { rec, d } of due.slice(0, Math.max(0, budget))) {
      if (!this.tracking) break;
      const s = await this.survivalOf(rec, d, main).catch(() => null);
      if (s) (rec.survival ??= {})[d] = s;
      else (rec.survivalTried ??= {})[d] = now; // can't be measured: not tried again every round
      changed = true;
    }
    if (changed) this.changed();
    return changed;
  }

  /** Run a background round in a few seconds (after a merge or finished work); nothing while tracking is off. */
  soon(ms = 5000) {
    if (!this.tracking) return;
    this.cancelSoon();
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null;
      this.refresh().catch(() => {});
    }, ms);
    this.soonTimer.unref?.();
  }

  cancelSoon() {
    if (this.soonTimer) clearTimeout(this.soonTimer);
    this.soonTimer = null;
  }
}
