// A branch's name as a folder or file name: the one rule every folder named after a branch uses (its job folder,
// the chat's run and side folders, the copies of other projects, its results and evidence storage, its logs and its
// evidence file in the project).
//
// `/` becomes `_` and every other run of characters outside A–Z, a–z, 0–9, `_`, `.` and `-` becomes `_` too, so an
// ordinary name stays readable (feature/x → feature_x). When anything other than a single `/` was replaced, or the
// name has a `_` of its own, a short hash of the whole name is added, so names that would otherwise come out the same
// each get a folder of their own: fix/ä and fix/ö (both fix_ before) become fix_-1d2b4c3e and fix_-…, and fix_a
// becomes fix_a-… so it no longer shares fix/a's fix_a.
//
// Folders made before the hash was added keep their old names (oldBranchSlug). Paths a job, chat or copy recorded
// keep being used as they are, a job folder git has open on the branch is still recognised (see Jobs.ownOpenFolder),
// and moveOldBranchFolders() gives old results and evidence folders their new names once, when one branch alone can
// own them.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const UNSAFE = /[^\w.-]+/g;

/** The rule before the hash: odd characters as `_` (fix/ä and fix/ö both fix_, fix/a and fix_a both fix_a). */
export function oldBranchSlug(branch) {
  const slug = String(branch ?? '').replace(UNSAFE, '_');
  return slug && !/^\.+$/.test(slug) ? slug : 'branch';
}

/**
 * `branch` as a folder or file name: readable, never "." or ".." (no branch is called that, but a request may say so),
 * and with a short hash of the name whenever characters other than a lone `/` were replaced or the name has a `_`
 * (fix_a would otherwise be fix/a's fix_a).
 */
export function branchSlug(branch) {
  const name = String(branch ?? '');
  const slug = oldBranchSlug(name);
  if (!name || /^\.+$/.test(name) || !/[^\w./-]|\/\/|_/.test(name)) return slug;
  const hash = crypto.createHash('sha1').update(name).digest('hex').slice(0, 8);
  return `${slug}-${hash}`;
}

/** The names a branch's folders may have: its own, and the one from before the hash (when that is different). */
export function branchSlugs(branch) {
  const now = branchSlug(branch);
  const old = oldBranchSlug(branch);
  return old === now ? [now] : [now, old];
}

/** The folders under the data folder named after a branch alone that moveOldBranchFolders() looks at. */
export const BRANCH_FOLDERS = ['outputs', 'evidence'];

/**
 * Give each old-named results and evidence folder (outputs/<old>, evidence/<old>) its new name, when exactly one of
 * `branches` (names: the project's branches and the branches its jobs were on) can own it and no branch's new name
 * is that folder's already. A folder two branches could own (fix/ä and fix/ö both wrote to fix_) stays as it is: it
 * can't be told whose files are whose, and Disk use's Clean up keeps it while either branch is there. A folder whose
 * new name is taken already stays too. Returns [{ from, to }] for each folder moved.
 */
export function moveOldBranchFolders(dataDir, branches = []) {
  const names = [...new Set(branches.filter((b) => typeof b === 'string' && b))];
  const current = new Set(names.map(branchSlug));
  const owners = new Map(); // old name -> branches it may belong to
  for (const b of names) {
    const old = oldBranchSlug(b);
    if (old === branchSlug(b)) continue;
    owners.set(old, [...(owners.get(old) ?? []), b]);
  }
  const moved = [];
  for (const [old, those] of owners) {
    if (those.length !== 1 || current.has(old)) continue;
    for (const kind of BRANCH_FOLDERS) {
      const from = path.join(dataDir, kind, old);
      const to = path.join(dataDir, kind, branchSlug(those[0]));
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      try {
        fs.renameSync(from, to);
        moved.push({ from, to });
      } catch {
        /* stays where it is */
      }
    }
  }
  return moved;
}
