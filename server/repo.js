import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { releaseBroughtAlong } from './bringAlong.js';
import { notesBetween, withNotes } from './releaseNotes.js';

const SEP = '\x1f';
const MAIN_LINE_KEY = 'branchspace.mainline';
const MERGE_METHOD_KEY = 'branchspace.mergemethod';

/**
 * `message` with a "Fixes #N" line for each GitHub issue number in `issues` that it doesn't already close, so GitHub
 * closes those issues by itself once the step reaches the project's main line there.
 * Why the merge's own message, and not only asking Claude to write it in its commits: Branch Space writes this
 * message itself, every time, whatever Claude remembered; it is the step that brings the work into the main line, so
 * it gets there exactly when the fix does (a branch that is never merged never closes anything); and it survives
 * combining a branch into one step, which drops the branch's own commit messages.
 */
export function withFixesLines(message, issues = []) {
  const text = String(message ?? '').trimEnd();
  const numbers = [...new Set((issues ?? []).map(Number))].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const missing = numbers.filter((n) => !new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s*:?\\s+#${n}(?!\\d)`, 'i').test(text));
  if (!missing.length) return String(message ?? '');
  return `${text}\n\n${missing.map((n) => `Fixes #${n}`).join('\n')}`;
}

/**
 * A branch's oldest reflog line (`sha SEP name@{time} SEP message`) as where it was made: { sha, time, from }, or null
 * when that line isn't the branch's making ("branch: Created from …"; older lines may have expired). `from` is the
 * branch named there (refs/heads/ dropped), or null for a commit id or HEAD.
 */
export function parseBranchStart(line) {
  const [sha, selector = '', message = ''] = String(line ?? '').split(SEP);
  const made = message.match(/^branch: Created from (.+)$/);
  const time = Number(selector.match(/@\{(\d+)\}$/)?.[1]);
  if (!made || !/^[0-9a-f]{7,}$/.test(sha) || !Number.isFinite(time)) return null;
  let from = made[1].trim().replace(/^refs\/heads\//, '');
  if (from === 'HEAD' || /^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(from)) from = null;
  return { sha, time, from };
}

/** The error code the page recognises a move refused for unsaved changes by (it then opens a window, not a toast). */
export const UNSAVED_CODE = 'unsaved-changes';
/** At most this many changed files are sent to the page (the rest are only counted). */
export const UNSAVED_SHOWN = 500;
/**
 * At most this many new (untracked) files, or, beyond it, this many folders with their counts and sizes, are sent to the
 * page for the "unsaved changes" window's tree of new files (see Repo.untrackedTree).
 */
export const UNTRACKED_SHOWN = 20000;
/** How many files are measured at once when listing the new files with their sizes. */
const STAT_AT_ONCE = 64;

/**
 * `paths` (relative to `dir`, sorted) as what the "unsaved changes" window shows of the new files: { files: [{ path,
 * size }], folders: [] } while there are at most `cap` of them; beyond that { files: [], folders: [{ path, count, size }] },
 * each folder with all files directly in it (path '' for the project folder itself), and folders beyond `cap` rolled up
 * into the folder they are in, so the counts and sizes always add up to everything. A file that can't be measured
 * (gone meanwhile) counts as size 0.
 */
export async function untrackedTree(dir, paths, cap = UNTRACKED_SHOWN) {
  const sizes = new Array(paths.length).fill(0);
  let next = 0;
  const worker = async () => {
    while (next < paths.length) {
      const i = next++;
      try {
        sizes[i] = (await fs.promises.lstat(path.join(dir, paths[i]))).size;
      } catch {
        sizes[i] = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STAT_AT_ONCE, paths.length) }, worker));
  if (paths.length <= cap) return { files: paths.map((p, i) => ({ path: p, size: sizes[i] })), folders: [] };
  const folders = new Map();
  paths.forEach((p, i) => {
    const d = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    const f = folders.get(d) ?? { path: d, count: 0, size: 0 };
    f.count += 1;
    f.size += sizes[i];
    folders.set(d, f);
  });
  const depth = (d) => (d ? d.split('/').length : 0);
  while (folders.size > cap) {
    // Fold the deepest folders into the ones they are in (until few enough remain).
    const deepest = Math.max(...[...folders.keys()].map(depth));
    if (deepest === 0) break;
    for (const [d, f] of [...folders]) {
      if (depth(d) !== deepest) continue;
      folders.delete(d);
      const up = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
      const g = folders.get(up) ?? { path: up, count: 0, size: 0 };
      g.count += f.count;
      g.size += f.size;
      folders.set(up, g);
    }
  }
  return { files: [], folders: [...folders.values()].sort((a, b) => a.path.localeCompare(b.path)) };
}

/**
 * The tracked files listed by `git status --porcelain=v1 -z --untracked-files=no` (`out`), each { path, kind } with
 * `kind` 'changed', 'deleted', 'renamed' (then also `oldPath`) or 'added' (a new file put in git's list but never
 * committed). New files git doesn't track aren't in this output at all.
 */
export function parseUnsaved(out) {
  const parts = String(out ?? '').split('\0');
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    const file = entry.slice(3);
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      const oldPath = parts[++i] ?? null;
      if (x === 'C' || y === 'C') files.push({ path: file, kind: 'added' });
      else files.push({ path: file, oldPath, kind: 'renamed' });
    } else if (x === 'D' || y === 'D') files.push({ path: file, kind: 'deleted' });
    else if (x === 'A') files.push({ path: file, kind: 'added' });
    else files.push({ path: file, kind: 'changed' });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** A short fingerprint of a list of changed files, so a choice made on one list isn't carried out on another. */
export function unsavedStamp(files) {
  const text = (files ?? []).map((f) => `${f.kind}\t${f.oldPath ?? ''}\t${f.path}`).join('\n');
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/**
 * The error a move refused for unsaved changes throws: a plain message, plus `unsaved` ({ sha, branch, files, total,
 * stamp }) the server sends along with UNSAVED_CODE so the page can show the files and offer to resolve it.
 */
export function unsavedError(files, here, message = null) {
  const n = files.length;
  const err = new Error(message ?? (
    `${n === 1 ? '1 file' : `${n} files`} in your project folder ${n === 1 ? 'has' : 'have'} ` +
      'changes that aren\'t saved as a commit yet. Save them as a commit (or put them aside) first, then move the pin.'));
  err.unsaved = unsavedDetails(files, here);
  return err;
}

/** The `unsaved` details the page's "unsaved changes" window shows: { sha, branch, files, total, stamp }. */
export function unsavedDetails(files, here) {
  return { sha: here?.sha ?? null, branch: here?.branch ?? null, files: files.slice(0, UNSAVED_SHOWN), total: files.length, stamp: unsavedStamp(files) };
}

/** The name for a branch keeping edits saved on day `now`: saved/2026-12-13. */
export function savedBranchBase(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `saved/${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const NO_IDENTITY = /identity unknown|tell me who you are|unable to auto-detect|empty ident/i;

/** Everything the server needs to know about the target repository. */
export class Repo {
  constructor(path) {
    this.path = path;
    this.mergeCache = new Map(); // `${targetSha}:${sourceSha}` -> result
    // Branch Space's record of branches that joined a line as one combined step (a Squashes, see squash.js); set by
    // the project. Without it only git's own history counts.
    this.squashes = null;
  }

  run(args, opts = {}) {
    return git(args, { cwd: this.path, ...opts });
  }

  async validate() {
    const { code } = await this.run(['rev-parse', '--git-dir'], { allowFail: true });
    if (code !== 0) throw new Error(`${this.path} is not a git repository`);
  }

  async branches() {
    const { stdout } = await this.run([
      'for-each-ref',
      'refs/heads',
      // (lstrip=2, not refname:short, which writes heads/v1 for a branch that has the same name as a tag.)
      `--format=%(refname:lstrip=2)${SEP}%(objectname)${SEP}%(committerdate:unix)`,
    ]);
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [name, sha, time] = line.split(SEP);
        return { name, sha, time: Number(time) };
      });
  }

  /**
   * Branches as last seen on the remotes (e.g. `origin/feature`), shown separately from the local ones.
   * Each: { name: 'origin/feature', remote: 'origin', branch: 'feature', sha, time }.
   */
  async remoteBranches() {
    const { stdout } = await this.run([
      'for-each-ref',
      'refs/remotes',
      `--format=%(refname)${SEP}%(objectname)${SEP}%(committerdate:unix)${SEP}%(symref)`,
    ]);
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [ref, sha, time, symref] = line.split(SEP);
        if (symref) return null; // origin/HEAD just points at another remote branch
        const name = ref.replace(/^refs\/remotes\//, '');
        const slash = name.indexOf('/');
        if (slash < 0) return null;
        return { name, remote: name.slice(0, slash), branch: name.slice(slash + 1), sha, time: Number(time) };
      })
      .filter(Boolean);
  }

  /**
   * Can each remote branch be brought into the main line? { [remoteName]: mergeCheck result }, keyed by the name the
   * picture draws it under (e.g. `origin/feature`), so branches that exist only on GitHub (such as a PR opened there)
   * have a comparison too. Checked against the local main line, or, when there is none, against its copy on the
   * remote (that copy itself is then left out). A branch that can't be checked is simply left out.
   */
  async remoteVsDefault(remoteBranches, branches, defaultBranch) {
    let target = null;
    if (branches.some((b) => b.name === defaultBranch)) target = defaultBranch;
    else target = remoteBranches.find((r) => r.branch === defaultBranch && r.remote === 'origin')?.name ?? null;
    const out = {};
    if (!target) return out;
    await Promise.all(
      remoteBranches
        .filter((r) => r.name !== target)
        .map(async (r) => {
          try {
            out[r.name] = await this.mergeCheck(target, r.sha);
          } catch {
            // e.g. git couldn't work it out: no comparison rather than a broken picture
          }
        }),
    );
    return out;
  }

  /**
   * How each remote branch compares with the local branch of the same name:
   * { [remoteName]: { local: 'feature' | null, ahead, behind } } where `ahead` counts commits only on the remote
   * and `behind` commits only on the local branch. `local` is null when there is no local branch of that name.
   */
  async remoteComparison(remoteBranches, branches) {
    this.compareCache ??= new Map(); // `${localSha}:${remoteSha}` -> { ahead, behind }
    const local = new Map(branches.map((b) => [b.name, b.sha]));
    const out = {};
    await Promise.all(
      remoteBranches.map(async (r) => {
        const localSha = local.get(r.branch);
        if (!localSha) {
          out[r.name] = { local: null, ahead: 0, behind: 0 };
          return;
        }
        const key = `${localSha}:${r.sha}`;
        if (!this.compareCache.has(key)) {
          let counts = { ahead: 0, behind: 0 };
          if (localSha !== r.sha) {
            const { stdout } = await this.run(['rev-list', '--left-right', '--count', `${localSha}...${r.sha}`]);
            const [behind, ahead] = stdout.trim().split(/\s+/).map(Number);
            counts = { ahead: ahead || 0, behind: behind || 0 };
          }
          this.compareCache.set(key, counts);
          if (this.compareCache.size > 5000) this.compareCache.delete(this.compareCache.keys().next().value);
        }
        out[r.name] = { local: r.branch, ...this.compareCache.get(key) };
      }),
    );
    return out;
  }

  /**
   * A cheap fingerprint of all branch heads (local and remote), used to detect outside changes. With `head`, it also
   * covers what the project's own folder has open (which branch, or which commit when on none), so switching there
   * shows up even when no branch moves.
   */
  async refsFingerprint({ head = false } = {}) {
    const [{ stdout }, here] = await Promise.all([
      this.run(['for-each-ref', 'refs/heads', 'refs/remotes', '--format=%(refname) %(objectname)']),
      head ? this.run(['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], { allowFail: true }) : null,
    ]);
    return here ? `${stdout}HEAD ${here.stdout}` : stdout;
  }

  /**
   * How many tracked files in the project's own folder have edits nobody has committed yet: the same files as
   * unsavedFiles(), which are what blocks moving the folder and what keeping or throwing away touches. New files git
   * doesn't track don't count (see untrackedCount()). 0 when git can't tell.
   */
  async unsavedCount() {
    const { code, stdout } = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=no'], { allowFail: true });
    return code === 0 ? parseUnsaved(stdout).length : 0;
  }

  /** How many new files git doesn't track are in the project's own folder (each file, not folders; ignored ones left out). */
  async untrackedCount() {
    const { code, stdout } = await this.run(['ls-files', '--others', '--exclude-standard', '-z', '--', ':/'], { allowFail: true });
    return code === 0 ? stdout.split('\0').filter(Boolean).length : 0;
  }

  /**
   * What the project's own folder (not the app's job folders) has open, for the "Your project folder" pin, or null when there
   * is no folder with files (a bare repository) or nothing to show yet (no commits). Returns:
   * - `sha`: the commit the folder is at; `branch`: the branch it is on, or null when it is on a bare commit;
   * - `unsaved`: how many tracked files have edits not yet committed (see unsavedCount());
   * - `untracked`: how many new files git doesn't track are there (see untrackedCount()), counted apart because
   *   moving the folder and keeping or throwing away edits leave them alone;
   * - `behind`: { count, of, shared } when there are newer commits the folder doesn't have:
   *   on a branch, the newer commits on its shared copy (`of` is e.g. 'origin/main', `shared` true); on a bare
   *   commit, how far the nearest branch containing it has moved on since (`of` is that branch). Null otherwise.
   *   Also `at`: when on a bare commit that some branch points at exactly, that branch's name.
   * `counts: false` skips counting unsaved and untracked files (both then 0), for callers that don't show them.
   */
  async checkout(defaultBranch, { counts = true } = {}) {
    const { stdout: inside } = await this.run(['rev-parse', '--is-inside-work-tree'], { allowFail: true });
    if (inside.trim() !== 'true') return null;
    const { code, stdout: head } = await this.run(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { allowFail: true });
    if (code !== 0) return null;
    const sha = head.trim();
    const { stdout: sym } = await this.run(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true });
    const branch = sym.trim() || null;
    const [unsaved, untracked] = counts ? await Promise.all([this.unsavedCount(), this.untrackedCount()]) : [0, 0];
    let behind = null;
    let at = null;
    if (branch) {
      const { code: c, stdout: up } = await this.run(
        ['rev-parse', '--symbolic-full-name', `${branch}@{upstream}`],
        { allowFail: true },
      );
      const upRef = up.trim();
      if (c === 0 && upRef.startsWith('refs/remotes/')) {
        const { stdout: n } = await this.run(['rev-list', '--count', `${sha}..${upRef}`], { allowFail: true });
        const count = Number(n.trim()) || 0;
        if (count > 0) behind = { count, of: upRef.replace(/^refs\/remotes\//, ''), shared: true };
      }
    } else {
      const { stdout: contains } = await this.run(['for-each-ref', '--contains', sha, '--format=%(refname:lstrip=2) %(objectname)', 'refs/heads']);
      const holders = contains.split('\n').filter(Boolean).map((l) => {
        const [name, tip] = l.split(' ');
        return { name, tip };
      });
      at = holders.find((h) => h.tip === sha && h.name === defaultBranch)?.name ?? holders.find((h) => h.tip === sha)?.name ?? null;
      if (!at && holders.length) {
        const counted = await Promise.all(
          holders.map(async (h) => {
            const { stdout: n } = await this.run(['rev-list', '--count', `${sha}..${h.tip}`]);
            return { ...h, count: Number(n.trim()) || 0 };
          }),
        );
        // The main line if it has this commit, otherwise the branch that has moved on the least.
        counted.sort((p, q) => (q.name === defaultBranch) - (p.name === defaultBranch) || p.count - q.count || p.name.localeCompare(q.name));
        behind = { count: counted[0].count, of: counted[0].name, shared: false };
      }
    }
    return { sha, branch, unsaved, untracked, behind, at };
  }

  /**
   * The tracked files in the project's own folder with edits nobody has committed yet (see parseUnsaved), sorted by
   * path. New files git doesn't track don't count: they are left alone.
   */
  async unsavedFiles() {
    const { stdout } = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=no']);
    return parseUnsaved(stdout);
  }

  /** New files git doesn't track in the project's own folder (ignored ones left out), sorted by path. */
  async untrackedFiles() {
    const { stdout } = await this.run(['ls-files', '--others', '--exclude-standard', '-z', '--', ':/']);
    return stdout.split('\0').filter(Boolean).sort((a, b) => a.localeCompare(b));
  }

  /**
   * What the "unsaved changes" window shows when opened from the pin's note, with nothing to move: the edited tracked
   * files as unsavedDetails ({ sha, branch, files, total, stamp }) plus the new files git doesn't track, which keeping
   * or throwing away never touch: `untracked` ([{ path, size }], every one up to UNTRACKED_SHOWN of them), and beyond
   * that `untrackedFolders` ([{ path, count, size }], see untrackedTree) in its place; `untrackedTotal` is always the
   * true count. Null when the project has no folder of its own.
   */
  async unsavedInfo(defaultBranch) {
    const here = await this.checkout(defaultBranch);
    if (!here) return null;
    const [files, untracked] = await Promise.all([this.unsavedFiles(), this.untrackedFiles()]);
    const tree = await untrackedTree(this.path, untracked);
    return { ...unsavedDetails(files, here), untracked: tree.files, untrackedFolders: tree.folders, untrackedTotal: untracked.length };
  }

  /**
   * Keep or throw away the edits to tracked files in the project's own folder without moving it (the window opened
   * from the pin's note). `how`: 'keep' commits them on a new branch saved/<date> made where the folder is (see
   * saveUnsaved), then puts the files back as they are in the last commit; 'discard' only puts them back. The folder
   * stays on its branch (or commit). `stamp` (required) must match the files as they are now, else it is refused with
   * the new list (an error carrying `unsaved`, see unsavedError). Nothing is thrown away when keeping fails.
   * Returns { here: { sha, branch }, saved } (`saved`: the new branch, or null).
   */
  async resolveUnsaved({ how, stamp, defaultBranch, now = null } = {}) {
    if (how !== 'discard' && how !== 'keep') throw new Error('Say whether to discard the changes or commit them on a new branch');
    const here = await this.checkout(defaultBranch);
    if (!here) throw new Error('This project has no folder of its own, so there are no uncommitted changes to sort out');
    const files = await this.unsavedFiles();
    if (!files.length) throw new Error('There are no uncommitted changes in your project folder any more, so nothing was changed.');
    if (!stamp || stamp !== unsavedStamp(files)) {
      throw unsavedError(files, here, 'The files in your project folder have changed since you looked. Here they are as they are now: choose again.');
    }
    let saved = null;
    if (how === 'keep') {
      try {
        saved = await this.saveUnsaved(here, { now, moving: false });
      } catch (err) {
        throw new Error(`Nothing was discarded. ${err.message}`);
      }
    }
    try {
      await this.discardUnsaved(files);
    } catch (err) {
      throw new Error(`Couldn't clear the changes from your project folder${saved ? ` (they are committed on the new branch ${saved})` : ''}: ${err.message}`);
    }
    return { here: { sha: here.sha, branch: here.branch }, saved };
  }

  /** A branch name for keeping saved edits that isn't taken yet: saved/2026-12-13, else saved/2026-12-13-2, -3, … */
  async freeSavedName(now = null) {
    const base = savedBranchBase(now ?? new Date());
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      if (!(await this.branchExists(name))) return name;
    }
  }

  /**
   * Keep the edits to the tracked files in the project's folder as one commit on a new branch made at the commit the
   * folder is at (`here`: { sha, branch }, from checkout), without touching the folder, its branch or git's own list of
   * files there (a separate copy of that list is used). Works on no branch too. Returns the new branch's name.
   * Throws (and has changed nothing) when the commit or the branch can't be made. `moving` false: kept from the
   * window opened on the pin's note, with no move (only the commit message differs).
   */
  async saveUnsaved(here, { now = null, moving = true } = {}) {
    const { stdout: indexPath } = await this.run(['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const real = indexPath.trim();
    const tmp = path.join(path.dirname(real), `branch-space-save-${process.pid}-${Date.now()}.index`);
    try {
      if (fs.existsSync(real)) fs.copyFileSync(real, tmp);
      const env = { GIT_INDEX_FILE: tmp };
      if (!fs.existsSync(real)) await this.run(['read-tree', here.sha], { env });
      // Every tracked file as it is in the folder now (edited, deleted, renamed); untracked files stay out.
      await this.run(['add', '-u', '--', ':/'], { env });
      const { stdout: tree } = await this.run(['write-tree'], { env });
      const from = here.branch ? `the branch ${here.branch}` : `the point ${here.sha.slice(0, 7)}`;
      const message = moving
        ? `Changes saved before moving\n\nEdits to files in the project folder, kept by Branch Space before it moved the folder away from ${from}.`
        : `Changes saved from the project folder\n\nEdits to files in the project folder, kept by Branch Space on a new branch; the folder stayed on ${from}.`;
      const made = await this.run(['commit-tree', tree.trim(), '-p', here.sha, '-m', message], { allowFail: true });
      if (made.code !== 0) {
        if (NO_IDENTITY.test(made.stderr)) {
          throw new Error('Git doesn\'t know your name and email yet, so your changes couldn\'t be committed. Set them once in a terminal with: git config --global user.name "Your Name" and git config --global user.email "you@example.com"');
        }
        throw new Error(`Your changes couldn't be committed: ${made.stderr.trim() || 'unknown error'}`);
      }
      const name = await this.freeSavedName(now);
      // ('' as the old value: only if no branch of that name exists, so nothing is ever overwritten.)
      const ref = await this.run(['update-ref', `refs/heads/${name}`, made.stdout.trim(), ''], { allowFail: true });
      if (ref.code !== 0) throw new Error(`Your changes couldn't be committed on a new branch ${name}: ${ref.stderr.trim() || 'unknown error'}`);
      return name;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  /**
   * Throw away the edits to the tracked files `files` (from unsavedFiles) in the project's folder, putting them back as
   * they are in the last commit. Files only put in git's list (never committed, `added`, or the new name of a renamed
   * one) are taken off the list but stay in the folder, like any other new file: nothing here ever deletes a file.
   */
  async discardUnsaved(files) {
    await this.run(['reset', '-q']);
    const back = [...new Set(files.flatMap((f) => (f.kind === 'added' ? [] : f.kind === 'renamed' ? [f.oldPath] : [f.path])).filter(Boolean))];
    for (let i = 0; i < back.length; i += 200) {
      await this.run(['checkout', '-q', 'HEAD', '--', ...back.slice(i, i + 200).map((p) => `:(literal)${p}`)]);
    }
  }

  /**
   * New files git doesn't track (and the given `alsoNew`, which become untracked once edits are thrown away) that a
   * move to `ref` would overwrite, because a file of the same name is there. Ignored files don't count (git replaces
   * those by itself).
   */
  async untrackedInTheWay(ref, alsoNew = []) {
    const { stdout: loose } = await this.run(['ls-files', '--others', '--exclude-standard', '-z', '--', ':/']);
    const mine = new Set([...loose.split('\0').filter(Boolean), ...alsoNew]);
    if (!mine.size) return [];
    const [{ stdout: there }, { stdout: here }] = await Promise.all([
      this.run(['ls-tree', '-r', '-z', '--name-only', ref]),
      this.run(['ls-tree', '-r', '-z', '--name-only', 'HEAD']),
    ]);
    const atHead = new Set(here.split('\0').filter(Boolean));
    return there.split('\0').filter((p) => p && mine.has(p) && !atHead.has(p));
  }

  /**
   * Open another commit in the project's own folder (dragging the "Your project folder" pin). When a branch here points at
   * exactly that commit, the folder goes onto that branch (the default branch first), so new work carries on there;
   * otherwise it opens the commit by itself, on no branch. With `branch`, that branch is opened; with `detach`, the
   * commit is opened on no branch even when a branch points at it (both used by Undo, to go back exactly).
   * Branches open in another folder (e.g. one where Claude is working) can't be opened twice, so those are skipped.
   * Refuses when tracked files have changes nobody has committed yet (moving would carry them along to the other point),
   * with an error carrying `unsaved` (see unsavedError), unless `unsaved` says what to do with them:
   * { how: 'discard' } throws the edits away, { how: 'keep' } first keeps them on a new branch saved/<date> made where
   * the folder is (see saveUnsaved). `unsaved.stamp`, when given, must match the files as they are now (else it is
   * refused again, with the new list). Nothing is thrown away when keeping them fails, nor before the move is known
   * to be possible. Returns { before: { sha, branch }, after: { sha, branch }, saved } (`saved`: the new branch, or null).
   */
  async moveHere({ sha, branch = null, detach = false, defaultBranch, unsaved = null } = {}) {
    const here = await this.checkout(defaultBranch);
    if (!here) throw new Error("This project has no folder of its own to move, so there is nothing to move here");
    const before = { sha: here.sha, branch: here.branch };
    if (unsaved && unsaved.how !== 'discard' && unsaved.how !== 'keep') throw new Error('Say whether to discard the changes or commit them on a new branch');
    const files = await this.unsavedFiles();
    if (files.length && !unsaved) throw unsavedError(files, here);
    if (files.length && unsaved?.stamp && unsaved.stamp !== unsavedStamp(files)) {
      throw unsavedError(files, here, 'The files in your project folder have changed since you looked. Here they are as they are now: choose again.');
    }

    // Branches open in another folder can't be opened here too.
    const { stdout: top } = await this.run(['rev-parse', '--show-toplevel']);
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    const own = real(top.trim());
    const elsewhere = new Set((await this.worktrees()).filter((w) => w.branch && real(w.path) !== own).map((w) => w.branch));

    let target = null;
    if (branch) {
      if (!(await this.branchExists(branch))) throw new Error(`There is no branch called '${branch}' any more`);
      if (elsewhere.has(branch)) throw new Error(`'${branch}' is open in another folder, so it can't be opened here too`);
      target = branch;
    } else {
      if (typeof sha !== 'string' || !sha) throw new Error('Pick a point to move to');
      const { code, stdout } = await this.run(['rev-parse', '--verify', '-q', `${sha}^{commit}`], { allowFail: true });
      if (code !== 0) throw new Error("That point isn't in this project");
      sha = stdout.trim();
      const tips = detach ? [] : (await this.branches()).filter((b) => b.sha === sha && !elsewhere.has(b.name)).map((b) => b.name);
      // Already there: on a branch at that point (or on that point with no branch to go onto) is nothing to do.
      if (here.sha === sha && (here.branch || !tips.length)) return { before, after: before, saved: null };
      tips.sort((p, q) => (q === defaultBranch) - (p === defaultBranch) || p.localeCompare(q));
      target = tips[0] ?? null;
    }

    const inTheWayWords = (names) =>
      'Some new files in your project folder (not saved in any commit) have the same names as files at that point, ' +
      `so moving would overwrite them: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}. Move or remove them first.`;
    let saved = null;
    if (files.length) {
      // Is the move possible at all, before anything is kept or thrown away? (Files only put in git's list become new
      // files once the edits are gone, so they count too.)
      const becomeNew = files.filter((f) => f.kind === 'added' || f.kind === 'renamed').map((f) => f.path);
      const blocking = await this.untrackedInTheWay(target ?? sha, becomeNew);
      if (blocking.length) throw new Error(`Nothing was changed. ${inTheWayWords(blocking)}`);
      if (unsaved.how === 'keep') {
        try {
          saved = await this.saveUnsaved(here);
        } catch (err) {
          throw new Error(`Nothing was moved or discarded. ${err.message}`);
        }
      }
      try {
        await this.discardUnsaved(files);
      } catch (err) {
        throw new Error(`Couldn't clear the changes from your project folder, so it wasn't moved${saved ? ` (your changes are committed on the new branch ${saved})` : ''}: ${err.message}`);
      }
    }

    const args = target ? ['checkout', '-q', target, '--'] : ['checkout', '-q', '--detach', sha, '--'];
    const { code, stderr } = await this.run(args, { allowFail: true });
    if (code !== 0) {
      const keptWords = saved ? ` Your changes are committed on the new branch ${saved}.` : '';
      if (/untracked working tree files would be overwritten/i.test(stderr)) {
        const names = stderr.split('\n').filter((l) => /^\s+\S/.test(l)).map((l) => l.trim());
        throw new Error(inTheWayWords(names) + keptWords);
      }
      throw new Error(`Couldn't move your project folder there: ${stderr.trim() || 'unknown error'}${keptWords}`);
    }
    const now = await this.checkout(defaultBranch);
    return { before, after: { sha: now.sha, branch: now.branch }, saved };
  }

  /**
   * The main line: the branch chosen in Settings (see setMainLine) while it exists; else DEFAULT_BRANCH; else the
   * branch the shared copy (GitHub) treats as its default, when there is a local branch of that name; else main,
   * master, trunk or develop; else whatever the project's folder has open.
   */
  async defaultBranch(branches) {
    const names = new Set((branches ?? (await this.branches())).map((b) => b.name));
    const chosen = await this.chosenMainLine();
    if (chosen && names.has(chosen)) return chosen;
    return this.automaticMainLine(names);
  }

  /** The main line defaultBranch works out when none is chosen (or the chosen one is gone); `names`: a Set. */
  async automaticMainLine(names) {
    if (process.env.DEFAULT_BRANCH) return process.env.DEFAULT_BRANCH;
    const shared = await this.sharedDefault();
    if (shared && names.has(shared)) return shared;
    for (const candidate of ['main', 'master', 'trunk', 'develop']) {
      if (names.has(candidate)) return candidate;
    }
    const { stdout } = await this.run(['symbolic-ref', '--short', 'HEAD'], { allowFail: true });
    return stdout.trim() || [...names][0];
  }

  /**
   * The branch chosen as the main line in Settings, or null to let defaultBranch work it out. Kept in the
   * repository's own git settings (`branchspace.mainline`), so it stays with the project.
   */
  async chosenMainLine() {
    if (this.mainLineCache === undefined) {
      const { stdout } = await this.run(['config', '--get', MAIN_LINE_KEY], { allowFail: true });
      this.mainLineCache = stdout.trim() || null;
    }
    return this.mainLineCache;
  }

  /** Choose `name` as the main line, or with null go back to working it out. */
  async setMainLine(name) {
    if (name) {
      if (!(await this.branchExists(name))) throw new Error(`There is no branch called '${name}'`);
      await this.run(['config', MAIN_LINE_KEY, name]);
    } else {
      await this.run(['config', '--unset', MAIN_LINE_KEY], { allowFail: true });
    }
    this.mainLineCache = name || null;
  }

  /**
   * How finished branches join the main line in this project: 'merge' ("Keep all steps", the default) or 'squash'
   * ("Combine into one step"); see squash.js. Kept in the repository's own git settings, like the main line.
   */
  async mergeMethod() {
    if (this.mergeMethodCache === undefined) {
      const { stdout } = await this.run(['config', '--get', MERGE_METHOD_KEY], { allowFail: true });
      this.mergeMethodCache = stdout.trim() === 'squash' ? 'squash' : 'merge';
    }
    return this.mergeMethodCache;
  }

  /** Choose how finished branches join the main line: 'merge' or 'squash'. */
  async setMergeMethod(method) {
    if (method !== 'merge' && method !== 'squash') throw new Error('Choose "Keep all commits" or "Squash into one commit"');
    if (method === 'squash') await this.run(['config', MERGE_METHOD_KEY, 'squash']);
    else await this.run(['config', '--unset', MERGE_METHOD_KEY], { allowFail: true });
    this.mergeMethodCache = method;
  }

  /**
   * Is all of branch `branch`'s work in `into` (a branch name or commit)? Yes when its latest commit is part of
   * `into`, and also when it went in as one combined step that is part of `into` (see squash.js), as long as the
   * branch hasn't moved on since. False when the branch isn't there.
   */
  async landedIn(branch, into) {
    const { code, stdout } = await this.run(['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`], { allowFail: true });
    if (code !== 0) return false;
    const sha = stdout.trim();
    if (await this.isAncestor(sha, into)) return true;
    return !!(await this.combinedInto(branch, sha, into));
  }

  /** The record of the combined step that brought `name` (while at `sha`) into `into`, or null (see squash.js). */
  async combinedInto(name, sha, into) {
    for (const r of this.squashes?.matching(name, sha) ?? []) {
      if (await this.isAncestor(r.commit, into)) return r;
    }
    return null;
  }

  /** The branch the shared copy's default points at (origin's HEAD, set when the project was downloaded), or null. */
  async sharedDefault() {
    const { stdout } = await this.run(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { allowFail: true });
    const ref = stdout.trim();
    return ref.startsWith('origin/') ? ref.slice('origin/'.length) || null : null;
  }

  /** The newest `limit` commits on all branches; with `extra` (e.g. the folder's current commit), those too. */
  async commits(limit = 400, extra = []) {
    const { stdout } = await this.run([
      'log',
      '--branches',
      '--remotes',
      ...extra,
      '--topo-order',
      `-n${limit}`,
      `--format=%H${SEP}%P${SEP}%ct${SEP}%an${SEP}%s`,
    ]);
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha, parents, time, author, subject] = line.split(SEP);
        return { sha, parents: parents ? parents.split(' ') : [], time: Number(time), author, subject };
      })
      .reverse(); // oldest first
  }

  /**
   * How many commits each branch has: all of them for the default branch, and for every other
   * branch the ones not (yet) on the default branch. Returns { [branchName]: count }.
   */
  async commitCounts(branches, defaultBranch) {
    this.countCache ??= new Map(); // `${baseSha}:${sha}` -> count
    const base = branches.find((b) => b.name === defaultBranch)?.sha;
    const counts = {};
    await Promise.all(
      branches.map(async (b) => {
        const own = b.name === defaultBranch || !base;
        const key = `${own ? '' : base}:${b.sha}`;
        if (!this.countCache.has(key)) {
          const { stdout } = await this.run(['rev-list', '--count', own ? b.sha : `${base}..${b.sha}`]);
          this.countCache.set(key, Number(stdout.trim()) || 0);
          if (this.countCache.size > 5000) this.countCache.delete(this.countCache.keys().next().value);
        }
        counts[b.name] = this.countCache.get(key);
      }),
    );
    return counts;
  }

  /**
   * Which other branches each branch has been merged into: { [branchName]: [otherBranch, ...] }. A branch counts as
   * merged into another when its latest commit is now part of that other branch and either
   * - it was taken in by a merge (it is the second parent of a merge commit), or
   * - it was fast-forwarded there (no merge commit, e.g. `git merge --ff-only` in a terminal): see fastForwardedInto().
   * A branch that was only started from another one and has nothing of its own yet is not "merged" (its latest
   * commit sits on the other branch's own line, not on a merge, and it never got commits of its own), so it is left
   * out. `names` (optional) limits which branches are checked.
   */
  async mergedInto(branches, names) {
    this.mergedIntoCache ??= new Map(); // `${sha}|${other shas}` -> [names]
    const check = names ? branches.filter((b) => names.includes(b.name)) : branches;
    const out = {};
    await Promise.all(
      check.map(async (b) => {
        // Right after a fast-forward the other branch sits on the very same commit, so those count as others too
        // (but only for the fast-forward check: a merge commit always moves the other branch past it).
        const others = branches.filter((o) => o.name !== b.name);
        if (others.length === 0) return;
        const key = `${b.sha}|${others.map((o) => `${o.name}:${o.sha}`).sort().join(',')}`;
        if (!this.mergedIntoCache.has(key)) {
          let result = [];
          const { stdout: containing } = await this.run(
            ['for-each-ref', '--contains', b.sha, '--format=%(refname:lstrip=2)', 'refs/heads'],
            { allowFail: true },
          );
          const holders = containing.split('\n').filter(Boolean).filter((n) => others.some((o) => o.name === n));
          const ahead = holders.filter((n) => others.find((o) => o.name === n).sha !== b.sha);
          // Was it brought in by a merge (rather than just being an older point on that branch's own line)?
          const { stdout: merges } = ahead.length
            ? await this.run(
                ['rev-list', '--merges', '--parents', ...ahead.map((n) => `refs/heads/${n}`), '--not', b.sha],
                { allowFail: true },
              )
            : { stdout: '' };
          if (merges.split('\n').some((line) => line.split(' ').slice(2).includes(b.sha))) result = ahead;
          else if (holders.length && b.name !== (await this.defaultBranch(branches))) {
            // No merge commit: was its own work fast-forwarded into any of them? (Not asked of the main line: a
            // branch that caught up with it took in main's work, main wasn't merged into that branch.)
            const ff = await Promise.all(holders.map((n) => this.fastForwardedInto(b, n)));
            result = holders.filter((_, i) => ff[i]);
          }
          this.mergedIntoCache.set(key, result);
          if (this.mergedIntoCache.size > 2000) this.mergedIntoCache.delete(this.mergedIntoCache.keys().next().value);
        }
        const result = this.mergedIntoCache.get(key);
        if (result.length) out[b.name] = result;
      }),
    );
    return out;
  }

  /**
   * Where a branch has pointed over time, oldest first: [{ sha, time }] (time in seconds), from git's record of
   * branch moves (the reflog). Empty when git kept no record (e.g. it was turned off, or the branch came from a clone).
   */
  async branchHistory(name) {
    const { code, stdout } = await this.run(['log', '-g', '--date=unix', `--format=%H %gd`, `refs/heads/${name}`, '--'], {
      allowFail: true,
    });
    if (code !== 0) return [];
    return stdout
      .split('\n')
      .map((line) => line.match(/^([0-9a-f]+) .*@\{(\d+)\}$/))
      .filter(Boolean)
      .map((m) => ({ sha: m[1], time: Number(m[2]) }))
      .reverse();
  }

  /**
   * Where each branch was first made, from git's record of branch moves (the reflog): { [name]: { sha, time, from } },
   * `sha` the commit it was made on, `time` when (in seconds), `from` the branch it was made from when the record names
   * one (else null: made from a bare commit or from whatever was open). Branches whose record doesn't go back to their
   * making (none kept, or the oldest entries expired) are left out. Lets the picture draw a just-made branch starting
   * from the branch it came from, even when both sit on the same commit.
   */
  async branchStarts(branches) {
    this.startsCache ??= new Map(); // `${name}:${sha}` -> start or null
    const out = {};
    await Promise.all(
      branches.map(async (b) => {
        const key = `${b.name}:${b.sha}`;
        if (!this.startsCache.has(key)) {
          const { code, stdout } = await this.run(
            ['log', '-g', '--date=unix', `--format=%H${SEP}%gd${SEP}%gs`, `refs/heads/${b.name}`, '--'],
            { allowFail: true },
          );
          const oldest = code === 0 ? stdout.split('\n').filter(Boolean).pop() : null;
          this.startsCache.set(key, oldest ? parseBranchStart(oldest) : null);
          if (this.startsCache.size > 2000) this.startsCache.delete(this.startsCache.keys().next().value);
        }
        const start = this.startsCache.get(key);
        if (start) out[b.name] = start;
      }),
    );
    return out;
  }

  /**
   * Was branch `b` ({ name, sha }) fast-forwarded into branch `holder` (which already contains b's latest commit)?
   * Only when all of these hold, judged from where each branch has pointed over time (branchHistory):
   * - b has commits of its own: its latest commit is not where it was started, but comes after it;
   * - `holder` was not started from b's work (then b was just its starting point, not merged into it);
   * - b had its latest commit before `holder` did (a branch started from, or updated to, a point that was already
   *   on `holder` has nothing of its own there).
   * When git kept no record of the moves, the answer is no.
   */
  async fastForwardedInto(b, holder) {
    const own = await this.branchHistory(b.name);
    if (!own.length || own[0].sha === b.sha) return false;
    const { stdout: count } = await this.run(['rev-list', '--count', `${own[0].sha}..${b.sha}`], { allowFail: true });
    if (!(Number(count.trim()) > 0)) return false;
    const reached = own.find((e) => e.sha === b.sha)?.time;
    if (reached === undefined) return false;

    const theirs = await this.branchHistory(holder);
    if (!theirs.length || (await this.isAncestor(b.sha, theirs[0].sha))) return false;
    // Did `holder` already have it no later than b got there? Points from before the commit was made can't (give a
    // day's leeway for clocks that disagree).
    const { stdout: made } = await this.run(['log', '-1', '--format=%ct', b.sha], { allowFail: true });
    const from = (Number(made.trim()) || 0) - 86400;
    const seen = new Set();
    for (const e of theirs) {
      if (e.time > reached) break;
      if (e.time < from || seen.has(e.sha)) continue;
      seen.add(e.sha);
      if (await this.isAncestor(b.sha, e.sha)) return false;
    }
    return true;
  }

  async isAncestor(a, b) {
    const { code } = await this.run(['merge-base', '--is-ancestor', a, b], { allowFail: true });
    return code === 0;
  }

  /**
   * What would happen if `source` were merged into `target`?
   * status: 'merged' (nothing to do) | 'clean' | 'conflict'; a conflict has `unrelated: true` when the two share no history.
   */
  async mergeCheck(target, source) {
    const [targetSha, sourceSha] = await Promise.all([this.resolve(target), this.resolve(source)]);
    const key = `${targetSha}:${sourceSha}`;
    if (this.mergeCache.has(key)) return this.mergeCache.get(key);

    let result;
    if (targetSha === sourceSha || (await this.isAncestor(sourceSha, targetSha))) {
      result = { status: 'merged', files: [] };
    } else if (await this.isAncestor(targetSha, sourceSha)) {
      result = { status: 'clean', fastForward: true, files: [] };
    } else {
      const { code, stdout, stderr } = await this.run(
        ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', targetSha, sourceSha],
        { allowFail: true },
      );
      // (-z: file names as they are, not quoted with octal escapes as git writes non-ASCII names otherwise.)
      const lines = stdout.split('\0').filter(Boolean);
      if (code === 0) result = { status: 'clean', tree: lines[0], files: [] };
      else if (code === 1) result = { status: 'conflict', files: [...new Set(lines.slice(1))] };
      // The two share no history at all (e.g. a branch started from scratch): git won't merge them.
      else if (/unrelated histories/.test(stderr)) result = { status: 'conflict', unrelated: true, files: [] };
      else throw new Error(`merge-tree failed for ${target} <- ${source}: ${stderr.trim()}`);
    }
    // A branch where an earlier clash was never fully sorted out (for example Claude stopped half way and its
    // half-done work was saved) still has the clash marks in its files. It merges "cleanly", but would bring
    // those marks into the target: treat it as a conflict too.
    if (result.status === 'clean') {
      const leftover = await this.leftoverConflicts(targetSha, sourceSha);
      if (leftover.length) result = { status: 'conflict', unresolved: true, files: leftover };
    }
    this.mergeCache.set(key, result);
    if (this.mergeCache.size > 5000) this.mergeCache.delete(this.mergeCache.keys().next().value);
    return result;
  }

  /**
   * Files that `sourceSha` changes (since it split from `targetSha`) which still hold unresolved conflict markers
   * (lines starting with <<<<<<<, ======= and >>>>>>>), and which `targetSha` doesn't already have marked that way.
   */
  async leftoverConflicts(targetSha, sourceSha) {
    const marked = async (sha) => {
      const { stdout } = await this.run(
        ['grep', '-l', '-z', '-I', '--all-match', '-e', '^<<<<<<< ', '-e', '^=======$', '-e', '^>>>>>>> ', sha],
        { allowFail: true },
      );
      return stdout.split('\0').filter(Boolean).map((p) => p.slice(sha.length + 1));
    };
    const inSource = await marked(sourceSha);
    if (inSource.length === 0) return [];
    const { stdout: diff } = await this.run(['diff', '--name-only', '-z', `${targetSha}...${sourceSha}`], { allowFail: true });
    const changed = new Set(diff.split('\0').filter(Boolean));
    const inTarget = new Set(await marked(targetSha));
    return inSource.filter((f) => changed.has(f) && !inTarget.has(f));
  }

  async resolve(ref) {
    // A branch's name means that branch, even when a tag has the same name (git itself would pick the tag).
    if (!/^(refs\/|[0-9a-f]{40}$|[0-9a-f]{64}$)/.test(ref)) {
      const own = await this.run(['rev-parse', '--verify', '-q', `refs/heads/${ref}^{commit}`], { allowFail: true });
      if (own.code === 0) return own.stdout.trim();
    }
    // (--end-of-options: a branch whose name starts with a dash is still a branch, not an option.)
    const { stdout } = await this.run(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
    return stdout.trim();
  }

  async worktrees() {
    const { stdout } = await this.run(['worktree', 'list', '--porcelain']);
    const out = [];
    let cur = null;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('worktree ')) {
        cur = { path: line.slice(9) };
        out.push(cur);
      } else if (line.startsWith('branch ') && cur) {
        cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
      }
    }
    return out;
  }

  /**
   * Merge `source` into `target`. Returns the merge-check result that was acted on; after a merge, also `before` and
   * `after` (where `target` was and is now), so it can be undone with undoMerge(), and `method`.
   * With `method: 'squash'` the branch's steps are combined into one new step on `target` (whose only parent is
   * where `target` was), with the message `message` (a string, or an async function given { before } that resolves
   * to one, asked only once it is clear the merge goes ahead); see squash.js.
   * `issues`: the GitHub issue numbers the branch's work was made for; either way the new step's message ends with
   * "Fixes #N" for each (see withFixesLines).
   */
  async merge(source, target, { method = 'merge', message = null, issues = [] } = {}) {
    const check = await this.mergeCheck(target, source);
    if (check.status !== 'clean') return check;
    const before = await this.resolve(`refs/heads/${target}`);
    if (method === 'squash') {
      const fixed = async (args) => withFixesLines((typeof message === 'function' ? await message(args) : message) || `Combined from branch '${source}'`, issues);
      return this.squashMerge(source, target, check, before, fixed);
    }

    // The release notes Claude wrote in the branch's own commits travel in the merge's message (see releaseNotes.js),
    // and so does "Fixes #N" for each GitHub issue the branch's task was made for (see withFixesLines).
    const mergeMessage = withNotes(withFixesLines(`Merge branch '${source}' into ${target}`, issues), await notesBetween(this, before, source));
    const checkedOut = (await this.worktrees()).find((w) => w.branch === target);

    if (checkedOut) {
      // The target is someone's working copy: merge there so files stay in sync. (New untracked files don't count:
      // git leaves them be, and refuses by itself when one is in the way.)
      const { stdout: dirty } = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: checkedOut.path });
      if (dirty.trim()) {
        throw new Error(`'${target}' is checked out at ${checkedOut.path} with uncommitted changes`);
      }
      // (By commit, so the branch is merged even when a tag has the same name.)
      const run = await git(['merge', '--no-ff', '--no-edit', '-m', mergeMessage, await this.resolve(source)], { cwd: checkedOut.path, allowFail: true });
      if (run.code !== 0) {
        // Stopped half way (a hook turned the commit down, or a clash git's check didn't foresee): the folder was clean
        // before, so putting it back loses nothing and doesn't leave it in the middle of a merge.
        const midway = await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: checkedOut.path, allowFail: true });
        if (midway.code === 0) await git(['merge', '--abort'], { cwd: checkedOut.path, allowFail: true });
        throw new Error(`Couldn't merge '${source}' into '${target}' in ${checkedOut.path}, so nothing was changed: ${(run.stderr || run.stdout).trim() || 'git stopped'}`);
      }
    } else {
      // Nobody has it checked out: build the merge commit without touching any files.
      const [targetSha, sourceSha] = await Promise.all([this.resolve(target), this.resolve(source)]);
      let tree = check.tree;
      if (check.fastForward) {
        const { stdout } = await this.run(['rev-parse', `${sourceSha}^{tree}`]);
        tree = stdout.trim();
      }
      const { stdout: commit } = await this.run([
        'commit-tree', tree, '-p', targetSha, '-p', sourceSha, '-m', mergeMessage,
      ]);
      await this.run(['update-ref', `refs/heads/${target}`, commit.trim(), targetSha]);
    }
    return { ...check, before, after: await this.resolve(`refs/heads/${target}`), method: 'merge' };
  }

  /** merge() with method 'squash': one new step on `target` holding all of `source`'s changes. */
  async squashMerge(source, target, check, before, message) {
    const checkedOut = (await this.worktrees()).find((w) => w.branch === target);
    if (checkedOut) {
      const { stdout: dirty } = await git(['status', '--porcelain', '--untracked-files=no'], { cwd: checkedOut.path });
      if (dirty.trim()) throw new Error(`'${target}' is checked out at ${checkedOut.path} with uncommitted changes`);
    }
    const text = (typeof message === 'function' ? await message({ before }) : message) || `Combined from branch '${source}'`;
    const sourceSha = await this.resolve(source);
    let tree = check.tree;
    if (check.fastForward || !tree) {
      const { stdout } = await this.run(['rev-parse', `${sourceSha}^{tree}`]);
      tree = stdout.trim();
    }
    const made = await this.run(['commit-tree', tree, '-p', before, '-m', text], { allowFail: true });
    if (made.code !== 0) {
      if (/identity unknown|tell me who you are|unable to auto-detect/i.test(made.stderr)) {
        throw new Error('Git doesn\'t know your name and email yet, so no commit can be made. Set them once in a terminal with: git config --global user.name "Your Name" and git config --global user.email "you@example.com"');
      }
      throw new Error(`Couldn't make the squash commit: ${made.stderr.trim()}`);
    }
    const commit = made.stdout.trim();
    if (checkedOut) {
      // The target is someone's working copy: move it forward there, so its files follow.
      await git(['merge', '--ff-only', '--quiet', commit], { cwd: checkedOut.path });
    } else {
      await this.run(['update-ref', `refs/heads/${target}`, commit, before]);
    }
    return { ...check, before, after: await this.resolve(`refs/heads/${target}`), method: 'squash', head: sourceSha };
  }

  async validBranchName(name) {
    const { code } = await this.run(['check-ref-format', '--branch', name], { allowFail: true });
    return code === 0;
  }

  /**
   * Make branch `name` on commit `sha`. With `from` (the branch it is made from), git's record of branch moves says
   * so by name ("branch: Created from autopilot/…", where plain `git branch name sha` would only give the commit), and
   * a record is kept even where git keeps none by default, so the picture can tell which branch it came from (see
   * branchStarts). Fails when the branch already exists.
   */
  async createBranch(name, sha, from = null) {
    if (!from) return this.run(['branch', name, sha]);
    if (!(await this.validBranchName(name))) throw new Error(`'${name}' is not a valid branch name`);
    return this.run(['update-ref', '--create-reflog', '-m', `branch: Created from ${from}`, `refs/heads/${name}`, sha, '']);
  }

  async branchExists(name) {
    const { code } = await this.run(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], { allowFail: true });
    return code === 0;
  }

  /**
   * Delete `name`, even if it has work that is in no other branch. If it is checked out in one of the app's own
   * working folders (under `ownWorktrees`), that folder is removed first; anywhere else, removing is refused.
   * `beforeRemove(folder)` is awaited before such a folder goes (to keep what is in it that git doesn't keep).
   * Returns the commit the branch pointed at, so it can be put back with restoreBranch().
   */
  async removeBranch(name, { ownWorktrees, beforeRemove } = {}) {
    if (!(await this.branchExists(name))) throw new Error(`There is no branch called '${name}'`);
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    const own = ownWorktrees && real(ownWorktrees) + path.sep;
    for (const w of (await this.worktrees()).filter((w) => w.branch === name)) {
      if (own && real(w.path).startsWith(own)) {
        if (beforeRemove) await Promise.resolve(beforeRemove(w.path)).catch(() => {});
        // Shared items brought along from the project folder lose only their links (see bringAlong.js).
        try {
          releaseBroughtAlong(w.path);
        } catch {
          /* git doesn't follow links when removing either */
        }
        await this.run(['worktree', 'remove', '--force', w.path], { allowFail: true });
        await this.run(['worktree', 'prune'], { allowFail: true });
      } else {
        throw new Error(`'${name}' is open in the folder ${w.path}, so it can't be removed from here. Switch that folder to another branch first.`);
      }
    }
    const sha = await this.resolve(`refs/heads/${name}`);
    await this.run(['update-ref', '-d', `refs/heads/${name}`, sha]);
    return sha;
  }

  /** Put back a branch removed with removeBranch(). */
  async restoreBranch(name, sha) {
    if (await this.branchExists(name)) throw new Error(`A branch called '${name}' exists again, so it can't be brought back`);
    await this.run(['update-ref', `refs/heads/${name}`, sha, '']);
  }

  /**
   * One commit, for viewing it in the side panel: who made it and when, its full message, what it changed, and which
   * branches here contain it (with how many newer commits each has on top of it).
   */
  async commitInfo(ref) {
    const sha = await this.resolve(ref);
    const { stdout } = await this.run(['show', '-s', `--format=%H${SEP}%P${SEP}%an${SEP}%ct${SEP}%ar${SEP}%s${SEP}%b`, sha]);
    const [full, parents, author, time, when, subject, ...body] = stdout.replace(/\n$/, '').split(SEP);
    const { stdout: stat } = await this.run(['show', '--format=', '--stat=100', '--first-parent', sha], { allowFail: true });
    const { stdout: contains } = await this.run(['for-each-ref', '--contains', sha, '--format=%(refname:lstrip=2)', 'refs/heads']);
    const branches = await Promise.all(
      contains.split('\n').filter(Boolean).map(async (name) => {
        const { stdout: n } = await this.run(['rev-list', '--count', `${sha}..refs/heads/${name}`]);
        return { name, newer: Number(n.trim()) || 0 };
      }),
    );
    branches.sort((a, b) => a.newer - b.newer || a.name.localeCompare(b.name));
    return {
      sha: full,
      parents: parents ? parents.split(' ') : [],
      author,
      time: Number(time),
      when,
      subject,
      body: body.join(SEP).trim(),
      diffstat: stat.trim(),
      branches,
    };
  }

  /**
   * What merging `source` into `target` would do, to show before asking "Merge?": the merge check plus how many
   * commits it brings in and which files it touches.
   */
  async mergePreview(target, source) {
    const check = await this.mergeCheck(target, source);
    if (check.status === 'merged') return { ...check, commits: 0, changed: [] };
    const [targetSha, sourceSha] = await Promise.all([this.resolve(target), this.resolve(source)]);
    const [{ stdout: count }, { stdout: names }] = await Promise.all([
      this.run(['rev-list', '--count', `${targetSha}..${sourceSha}`]),
      this.run(['diff', '--name-only', '-z', `${targetSha}...${sourceSha}`], { allowFail: true }),
    ]);
    return { ...check, commits: Number(count.trim()) || 0, changed: names.split('\0').filter(Boolean) };
  }

  /**
   * Take back a merge made with merge(): put `target` back where it was (`before`), as long as nothing else has
   * happened to it since (it is still at `after`) and the merge hasn't been sent to `remote` yet.
   */
  async undoMerge(target, before, after, { remote = 'origin' } = {}) {
    return this.putBack(target, before, after, { remote, what: 'merge', into: 'into' });
  }

  /**
   * Put `branch` back at `before` after the app moved it to `after` (a merge or a roll back), as long as nothing else
   * has happened to it since and the change hasn't been sent to `remote` yet.
   */
  async putBack(branch, before, after, { remote = 'origin', what = 'change', into = 'on' } = {}) {
    if (!(await this.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    const now = await this.resolve(`refs/heads/${branch}`);
    if (now !== after) throw new Error(`'${branch}' has changed since the ${what}, so it can't be undone automatically`);
    // Going forward again (undoing a roll back that took commits off) can't clash with anything sent.
    const forward = await this.isAncestor(after, before);
    const theirs = !forward && (await this.remoteTip(branch, remote));
    if (theirs && (await this.isAncestor(after, theirs))) {
      throw new Error(`The ${what} ${into} '${branch}' has already been sent to ${remote}, so it can't be undone here`);
    }
    await this.moveBranch(branch, before, after);
  }

  /** Where `branch` is on `remote` as last downloaded, or null. */
  async remoteTip(branch, remote = 'origin') {
    const { code, stdout } = await this.run(['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}^{commit}`], { allowFail: true });
    return code === 0 ? stdout.trim() : null;
  }

  /**
   * Point `branch` at `to` (it must still be at `from`). If it is checked out somewhere, the files there follow; changes
   * nobody has saved yet are kept, and if they are in files that would change, nothing happens and an error says so.
   */
  async moveBranch(branch, to, from) {
    const checkedOut = (await this.worktrees()).find((w) => w.branch === branch);
    if (!checkedOut) {
      await this.run(['update-ref', `refs/heads/${branch}`, to, from]);
      return;
    }
    // --keep never throws away changes in that folder; it refuses instead.
    const r = await git(['reset', '--keep', '--quiet', to], { cwd: checkedOut.path, allowFail: true });
    if (r.code !== 0) {
      throw new Error(`'${branch}' is open in the folder ${checkedOut.path} with uncommitted changes in files this would change. Commit or discard them there first.`);
    }
  }

  /**
   * What rolling `branch` back to the earlier commit `sha` would do, to show before asking "Roll back?":
   * - `commits`: the newer commits that would come off (newest first, at most 50) and `count`: how many in total;
   * - `changed`: the files that would go back to how they were;
   * - `shared`: how many of those commits are already on `remote` (then they can't simply be taken off, see rollback());
   * - `folder`: where the branch is checked out, if anywhere (its files there would change too).
   */
  async rollbackPreview(branch, sha, { remote = 'origin' } = {}) {
    const { head, target } = await this.rollbackPoints(branch, sha);
    const [{ stdout: log }, { stdout: count }, { stdout: names }, { stdout: subject }] = await Promise.all([
      this.run(['log', '-n50', `--format=%H${SEP}%an${SEP}%ar${SEP}%s`, `${target}..${head}`]),
      this.run(['rev-list', '--count', `${target}..${head}`]),
      this.run(['diff', '--name-only', '-z', target, head]),
      this.run(['show', '-s', '--format=%s', target]),
    ]);
    const total = Number(count.trim()) || 0;
    let shared = 0;
    const theirs = await this.remoteTip(branch, remote);
    if (theirs && theirs !== target && !(await this.isAncestor(theirs, target))) {
      const { stdout: notThere } = await this.run(['rev-list', '--count', head, `^${target}`, `^${theirs}`]);
      shared = total - (Number(notThere.trim()) || 0);
    }
    const folder = (await this.worktrees()).find((w) => w.branch === branch)?.path ?? null;
    return {
      branch,
      sha: target,
      subject: subject.trim(),
      head,
      count: total,
      commits: log.split('\n').filter(Boolean).map((l) => {
        const [sha, author, when, subject] = l.split(SEP);
        return { sha, author, when, subject };
      }),
      changed: names.split('\0').filter(Boolean),
      shared,
      remote,
      folder,
    };
  }

  /**
   * Roll `branch` back to the earlier commit `sha` (one of its own older commits). Two ways:
   * - 'move': take the newer commits off the branch (they stay in other branches that have them). Refused when some of
   *   them have been sent to `remote` already: the next download would bring them right back.
   * - 'restore': keep the history and add one new commit on top that puts every file back as it was at `sha`. Safe even
   *   when the commits were sent already; the new commit can be sent as usual.
   * `expectHead` (optional): refuse if the branch has moved since the question was asked.
   * Returns { mode, before, after }, so it can be undone with putBack().
   */
  async rollback(branch, sha, { mode = 'move', expectHead, remote = 'origin' } = {}) {
    if (mode !== 'move' && mode !== 'restore') throw new Error(`Unknown way to roll back: ${mode}`);
    const preview = await this.rollbackPreview(branch, sha, { remote });
    const { head, sha: target } = preview;
    if (expectHead && expectHead !== head) throw new Error(`'${branch}' has changed in the meantime. Look at it again before rolling back.`);
    let after = target;
    if (mode === 'move') {
      if (preview.shared > 0) {
        throw new Error(`${preview.shared === 1 ? 'One of the newer commits has' : `${preview.shared} of the newer commits have`} already been sent to ${remote}, so they can't simply be taken off '${branch}'. Add a commit that puts the files back instead.`);
      }
    } else {
      const { stdout: tree } = await this.run(['rev-parse', `${target}^{tree}`]);
      const message = `Roll back to ${target.slice(0, 7)} (${preview.subject})\n\n` +
        `Puts the files back as they were at ${target}, undoing ${preview.count === 1 ? 'the 1 commit' : `the ${preview.count} commits`} after it.`;
      const made = await this.run(['commit-tree', tree.trim(), '-p', head, '-m', message], { allowFail: true });
      if (made.code !== 0) {
        if (/identity unknown|tell me who you are|unable to auto-detect/i.test(made.stderr)) {
          throw new Error('Git doesn\'t know your name and email yet, so no commit can be made. Set them once in a terminal with: git config --global user.name "Your Name" and git config --global user.email "you@example.com"');
        }
        throw new Error(`Couldn't make the roll back commit: ${made.stderr.trim()}`);
      }
      after = made.stdout.trim();
    }
    await this.moveBranch(branch, after, head);
    return { mode, before: head, after };
  }

  /** The current tip of `branch` and the full id of `sha`, checking that `sha` is an earlier commit on it. */
  async rollbackPoints(branch, sha) {
    if (!(await this.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    const head = await this.resolve(`refs/heads/${branch}`);
    let target;
    try {
      target = await this.resolve(sha);
    } catch {
      throw new Error(`There is no commit ${String(sha).slice(0, 12)} here`);
    }
    if (target === head) throw new Error(`'${branch}' is at that commit already`);
    if (!(await this.isAncestor(target, head))) throw new Error(`That commit isn't an earlier point of '${branch}', so it can't be rolled back to it`);
    return { head, target };
  }

  /** Commits on `branch` that are not on `base` (its newest ones when there is no `base`), for the side panel. */
  async details(branch, base) {
    const { stdout: log } = await this.run([
      'log', base ? '-n50' : '-n15', `--format=%h${SEP}%an${SEP}%ar${SEP}%s`, '--end-of-options', base ? `${base}..${branch}` : branch,
      '--', // (a file or folder with the branch's name is no reason to stop)
    ]);
    return {
      commits: log.split('\n').filter(Boolean).map((l) => {
        const [sha, author, when, subject] = l.split(SEP);
        return { sha, author, when, subject };
      }),
    };
  }
}
