import fs from 'node:fs';
import path from 'node:path';
import { Repo } from './repo.js';

/**
 * Linked projects: "this project uses project B" (e.g. a library in a sibling folder). The graph shows which branch
 * or commit B's own folder has open, and warns when Claude is changing B somewhere else (in one of its job folders)
 * while B's folder, the one this project actually uses, is on something different.
 *
 * Links are saved per project in <dataDir>/links.json as a list of folder paths.
 */
export class Links {
  constructor(dataDir, selfPath = null) {
    this.file = path.join(dataDir, 'links.json');
    this.self = selfPath ? path.resolve(selfPath) : null;
    this.paths = this.load();
  }

  load() {
    try {
      const list = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(list) ? clean(list.map((e) => (typeof e === 'string' ? e : e?.path)), this.self) : [];
    } catch {
      return []; // no links yet
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.paths.map((p) => ({ path: p })), null, 2));
  }

  list() {
    return [...this.paths];
  }

  has(folder) {
    return this.paths.includes(path.resolve(folder));
  }

  /** Replace the links with `paths` (duplicates and this project itself are left out). Returns the new list. */
  set(paths) {
    this.paths = clean(paths, this.self);
    this.save();
    return this.list();
  }

  add(folder) {
    return this.set([...this.paths, folder]);
  }

  remove(folder) {
    const p = path.resolve(folder);
    return this.set(this.paths.filter((q) => q !== p));
  }
}

function clean(paths, self) {
  const out = [];
  for (const p of paths) {
    if (typeof p !== 'string' || !p.trim()) continue;
    const abs = path.resolve(p.trim());
    if (abs !== self && !out.includes(abs)) out.push(abs);
  }
  return out;
}

/**
 * What linked project `folder` has open right now, for the line drawn in this project's graph:
 * - `path`, `name`; `missing` when the folder isn't there or isn't a git project (any more);
 * - `checkout`: { sha, branch, unsaved, at, subject } (see Repo.checkout(): `unsaved` counts tracked files with
 *   uncommitted edits, not new untracked files; `subject` is the commit's message), or
 *   null when the folder has nothing to show (a bare repository, or no commits yet);
 * - `defaultBranch`: B's main line;
 * - `working`: [{ branch, activity }] for the branches Claude is changing in B's job folders right now.
 *
 * `jobs`: B's job list (branch -> job) when B is open in the app; when it isn't, Claude can't be working in it.
 */
export async function linkedCheckout(folder, { jobs = null } = {}) {
  const abs = path.resolve(folder);
  const base = { path: abs, name: path.basename(abs), checkout: null, defaultBranch: null, working: [] };
  if (!fs.existsSync(abs)) return { ...base, missing: true };
  const repo = new Repo(abs);
  const { code, stdout } = await repo.run(['rev-parse', '--git-dir'], { allowFail: true });
  if (code !== 0 || !stdout.trim()) return { ...base, missing: true };

  const defaultBranch = await repo.defaultBranch(await repo.branches()).catch(() => null);
  const here = await repo.checkout(defaultBranch).catch(() => null);
  let checkout = null;
  if (here) {
    const { stdout: subject } = await repo.run(['log', '-1', '--format=%s', here.sha], { allowFail: true });
    checkout = { sha: here.sha, branch: here.branch, unsaved: here.unsaved, at: here.at, subject: subject.trim() };
  }
  const working = Object.values(jobs ?? {})
    .filter((j) => j?.status === 'running' && j.branch && j.branch !== checkout?.branch)
    .map((j) => ({ branch: j.branch, activity: j.activity ?? null }))
    .sort((a, b) => a.branch.localeCompare(b.branch));
  return { ...base, defaultBranch, checkout, working };
}
