import { sharedCopyName } from './publish.js';
import { scrubCredentials } from './remote.js';
import { runWithGithubSignIn, githubSignInHelp } from './git.js';
import { gatherNotes, notesBetween } from './releaseNotes.js';

/**
 * Releases: a named point in the project's history, such as "v1.4", usually on the main line. Each one is a git tag
 * with release notes as its message, so it works with everything else that knows about tags (GitHub shows them
 * under Tags, and other tools can build or download that version).
 */

const SEP = '\x1f';
const REC = '\x1e';
const MAX = 100;

/**
 * The releases, newest first (at most 100): [{ name, sha, time, notes }]. `sha` is the commit the release marks;
 * `notes` is the text written for it ('' for a tag made without any).
 */
export async function listReleases(repo) {
  const { stdout } = await repo.run([
    'for-each-ref',
    'refs/tags',
    '--sort=-creatordate',
    `--count=${MAX}`,
    `--format=%(refname:lstrip=2)${SEP}%(objecttype)${SEP}%(objectname)${SEP}%(*objectname)${SEP}%(*objecttype)${SEP}%(creatordate:unix)${SEP}%(contents)${REC}`,
  ]);
  return stdout
    .split(REC)
    .map((rec) => rec.replace(/^\n/, ''))
    .filter(Boolean)
    .map((rec) => {
      const [name, type, sha, peeled, peeledType, time, contents = ''] = rec.split(SEP);
      // A release names a commit: a plain tag points at it, a tag with notes points at the notes, which point at it.
      const commit = type === 'commit' ? sha : peeledType === 'commit' ? peeled : null;
      if (!commit) return null;
      return { name, sha: commit, time: Number(time) || 0, notes: type === 'tag' ? cleanNotes(contents) : '' };
    })
    .filter(Boolean);
}

// A tag's message without a signature at its end.
function cleanNotes(text) {
  return String(text).replace(/-----BEGIN [A-Z ]*SIGNATURE-----[\s\S]*$/, '').trim();
}

/** Whether `name` would do as a release name: git accepts it as a tag name, and it reads as one word. */
export async function checkReleaseName(repo, name) {
  if (!name || /\s/.test(name)) return 'Give the release a name without spaces, like v1.4';
  // (git accepts a tag name starting with "-", but `git tag` and `gh release create` would read it as an option.)
  const { code } = name.startsWith('-') ? { code: 1 } : await repo.run(['check-ref-format', `refs/tags/${name}`], { allowFail: true });
  if (code !== 0) return `"${name}" can't be used as a release name. Use letters, numbers, dots and dashes, like v1.4`;
  const exists = await repo.run(['rev-parse', '--verify', '-q', `refs/tags/${name}`], { allowFail: true });
  if (exists.code === 0) return `There is already a release called ${name}`;
  return null;
}

/** The release just before `sha` (the newest one it contains, `sha` itself included), or null. */
export async function previousRelease(repo, sha) {
  const { code, stdout } = await repo.run(['describe', '--tags', '--abbrev=0', sha], { allowFail: true });
  return code === 0 ? stdout.trim() || null : null;
}

/**
 * A name to suggest for a release after `previous`: its last number goes up by one (v1.4 → v1.5, 2.0.3 → 2.0.4).
 * With no earlier release, or one that isn't a version number, v1.0 (or `previous`-2).
 */
export function nextName(previous) {
  if (!previous) return 'v1.0';
  const m = /^(.*?)(\d+)(\D*)$/.exec(previous);
  if (!m) return `${previous}-2`;
  return `${m[1]}${Number(m[2]) + 1}${m[3]}`;
}

/**
 * What a merge commit's message says was brought in, in plain words (or null for a merge that only brought a line
 * up to date). Handles git's own "Merge branch 'x'" and GitHub's "Merge pull request #12 from owner/x".
 */
export function describeMerge(subject, body = '') {
  const pr = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject);
  if (pr) {
    const title = body.split('\n').map((l) => l.trim()).find(Boolean);
    return `${title || pr[2]} (PR #${pr[1]})`;
  }
  const branch = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into (\S+))?/.exec(subject);
  if (branch) {
    const [, from, into] = branch;
    // Bringing the main line's own copy (or the line itself) back in is catching up, not new work.
    if (into && (from === into || from.endsWith(`/${into}`))) return null;
    return from.replace(/^[^/]+\/(?=.*\/)/, '').replace(/^(feature|feat|fix|bugfix|claude|task)\//, '').replace(/[-_]/g, ' ');
  }
  return subject;
}

/**
 * The lines one commit on the line adds to the draft. The release notes written for the work (see releaseNotes.js)
 * come first: those in its own message, and for a merge without any (a PR merged on GitHub, say) those of the
 * commits it brought in. Work whose every note said "none" adds nothing. Without notes: a merge's plain description
 * (see describeMerge), or a commit's own subject.
 */
async function draftLines(repo, { subject, body, parents }) {
  const own = gatherNotes([body]);
  if (own.notes.length) return own.notes;
  if (own.said) return [];
  if (parents.length < 2) return [subject.trim()];
  const line = describeMerge(subject, body);
  if (!line) return []; // only catching up with the line's own shared copy
  const brought = await notesBetween(repo, parents[0], parents.slice(1));
  if (brought.notes.length) return brought.notes;
  return brought.said ? [] : [line];
}

/**
 * A first go at release notes for a release at `sha`: one line for each piece of work that went into the line
 * since the release before it. The release notes written with the work are used where there are any; otherwise
 * merged branches and PRs go by name and other commits by their message. Resolves to { previous, notes, count }.
 */
export async function draftNotes(repo, sha, { previous = undefined, limit = 40 } = {}) {
  if (previous === undefined) previous = await previousRelease(repo, sha);
  const range = previous ? [`refs/tags/${previous}..${sha}`] : [sha];
  const { stdout } = await repo.run(['log', '--first-parent', '--no-color', `--format=%s${SEP}%b${SEP}%P${REC}`, ...range]);
  const lines = [];
  const seen = new Set();
  for (const rec of stdout.split(REC)) {
    const [subject, body = '', parents = ''] = rec.replace(/^\n/, '').split(SEP);
    if (!subject) continue;
    for (const line of await draftLines(repo, { subject, body, parents: parents.trim().split(/\s+/).filter(Boolean) })) {
      const key = line.trim().replace(/[.\s]+$/, '').toLowerCase();
      if (!line.trim() || seen.has(key)) continue;
      seen.add(key);
      lines.push(line.trim());
    }
  }
  const shown = lines.slice(0, limit);
  const more = lines.length - shown.length;
  const intro = previous ? `Changes since ${previous}:` : 'Changes:';
  const notes = shown.length
    ? [intro, ...shown.map((l) => `- ${l}`), ...(more > 0 ? [`- …and ${more} more`] : [])].join('\n')
    : '';
  return { previous, notes, count: lines.length };
}

/**
 * The name for a fixed version of the release `previous`: v1.4 → v1.4.1, v1.4.1 → v1.4.2 (a number added, or the
 * third one counted up); v1.0.1 when there is none.
 */
export function fixName(previous) {
  if (!previous) return 'v1.0.1';
  const numbers = previous.match(/\d+/g) ?? [];
  if (numbers.length >= 3) return nextName(previous);
  const m = /^(.*\d)(\D*)$/.exec(previous);
  return m ? `${m[1]}.1${m[2]}` : `${previous}-fix`;
}

/**
 * Suggestions for the "Mark as release" window: { name, notes, previous, count }. A point that isn't on the main
 * line (`defaultBranch`), such as a fix for an older release, gets a fix name (v1.4 → v1.4.1).
 */
export async function releaseDraft(repo, sha, { defaultBranch = null } = {}) {
  const previous = await previousRelease(repo, sha);
  const draft = await draftNotes(repo, sha, { previous });
  const offMain = !!defaultBranch && !(await repo.isAncestor(sha, defaultBranch));
  return { name: offMain && previous ? fixName(previous) : nextName(previous), ...draft };
}

// ---- fixing a release ----------------------------------------------------------------------------------------
// "Fix this release" starts a branch from an older release to mend it (and then mark the fixed version, v1.4.1).
// Which release a branch fixes is kept in git's settings for that branch, which git removes with the branch.

const FIXES_KEY = 'branchspacefixes';

/** Remember that `branch` was started to fix the release `release`. */
export async function markFixBranch(repo, branch, release) {
  await repo.run(['config', `branch.${branch}.${FIXES_KEY}`, release]);
}

/** { [branch]: release } for the branches started to fix a release. */
export async function fixBranches(repo) {
  const { stdout } = await repo.run(['config', '--get-regexp', `^branch\\..*\\.${FIXES_KEY}$`], { allowFail: true });
  const out = {};
  for (const line of stdout.split('\n')) {
    const m = new RegExp(`^branch\\.(.+)\\.${FIXES_KEY} (.+)$`).exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** What Claude is told, after the task, on a branch that fixes the release `release`. */
export const fixPromptNote = (release, defaultBranch) =>
  `This branch starts from release ${release}, an older version than the main line${defaultBranch ? ` (${defaultBranch})` : ''}, to fix it for the people who use that release. Keep the change small and limited to the fix.`;

/**
 * Mark `sha` as the release `name`, with `notes` as its release notes. With `share`, also send the mark to the
 * shared copy (`origin`, usually GitHub). Resolves to { release, shared, shareError }: the mark is kept here even
 * when sending it fails, and `shareError` says why in plain words.
 */
export async function markRelease(repo, { sha, name, notes = '', share = false, remote = 'origin' }) {
  name = String(name ?? '').trim();
  const problem = await checkReleaseName(repo, name);
  if (problem) throw new Error(problem);
  const commit = await repo.run(['rev-parse', '--verify', '-q', `${sha}^{commit}`], { allowFail: true });
  if (commit.code !== 0) throw new Error('That point in the history is not here any more');
  const text = String(notes ?? '').trim() || `Release ${name}`;
  const made = await repo.run(['tag', '-a', name, commit.stdout.trim(), '-F', '-'], { allowFail: true, input: `${text}\n` });
  if (made.code !== 0) {
    if (/user\.email|user\.name|tell me who you are|identity/i.test(made.stderr)) {
      throw new Error('Git doesn\'t know your name yet, so the release can\'t be signed with it. Set it with "git config --global user.name" and "git config --global user.email" in a terminal, then try again.');
    }
    throw new Error(`Couldn't mark the release: ${made.stderr.trim() || 'git refused'}`);
  }
  const release = (await listReleases(repo)).find((r) => r.name === name) ?? { name, sha: commit.stdout.trim(), time: Math.floor(Date.now() / 1000), notes: text };
  if (!share) return { release, shared: false, shareError: null };
  try {
    await shareRelease(repo, name, remote);
    return { release, shared: true, shareError: null };
  } catch (err) {
    return { release, shared: false, shareError: err.message };
  }
}

/** Send the release mark `name` to `remote` (never overwrites one of the same name there). */
export async function shareRelease(repo, name, remote = 'origin') {
  const label = await labelFor(repo, remote);
  if (!label) throw new Error(`This project has no shared copy to send ${name} to`);
  const r = await runWithGithubSignIn((a) => repo.run(a, { allowFail: true }), ['push', '--quiet', remote, `refs/tags/${name}:refs/tags/${name}`], remote);
  if (r.signIn) throw new Error(githubSignInHelp(`${name} wasn't sent`));
  if (r.code !== 0) {
    const text = r.stderr || r.stdout;
    if (/already exists|rejected/i.test(text)) {
      throw new Error(`${label} already has a release called ${name} that marks a different point, so it was left as it is. Use another name here.`);
    }
    throw new Error(explainTagRefusal(text, { name, label }));
  }
}

/** Turn git's reason for refusing to send a release mark into plain advice. */
export function explainTagRefusal(text, { name, label = 'GitHub' }) {
  const t = String(text);
  if (/could not read username|authentication failed|terminal prompts disabled|publickey|could not read from remote/i.test(t)) {
    return `${label} doesn't know who you are yet, so ${name} wasn't sent. Press "Sign in to GitHub" to sign in, then try again.`;
  }
  if (/permission|denied|403|forbidden|not allowed|protected/i.test(t)) {
    return `You aren't allowed to add releases on ${label}, so ${name} is only marked here.`;
  }
  return `Couldn't send ${name} to ${label}: ${scrubCredentials(t.trim() || 'the push failed')}`;
}

/** Whether the shared copy has the release `name` (asks it, so this needs the network). Null when it can't tell. */
export async function isShared(repo, name, remote = 'origin') {
  if (!(await labelFor(repo, remote))) return null;
  const r = await repo.run(['ls-remote', '--tags', remote, `refs/tags/${name}`], { allowFail: true });
  return r.code === 0 ? r.stdout.trim().length > 0 : null;
}

/**
 * Take the release mark `name` away (the commits stay as they are). With `fromShared`, also from the shared copy;
 * otherwise a copy there would come back the next time changes are downloaded, which the page says.
 * Resolves to { removed: true, sharedError }.
 */
export async function removeRelease(repo, name, { fromShared = false, remote = 'origin' } = {}) {
  const exists = await repo.run(['rev-parse', '--verify', '-q', `refs/tags/${name}`], { allowFail: true });
  if (exists.code !== 0) throw new Error(`There is no release called ${name}`);
  let sharedError = null;
  if (fromShared) {
    const r = await runWithGithubSignIn((a) => repo.run(a, { allowFail: true }), ['push', '--quiet', remote, `:refs/tags/${name}`], remote);
    if (r.signIn) sharedError = githubSignInHelp(`${name} wasn't taken off GitHub`);
    else if (r.code !== 0) sharedError = `Couldn't take ${name} off ${(await labelFor(repo, remote)) ?? 'the shared copy'}: ${scrubCredentials((r.stderr || r.stdout).trim())}`;
  }
  if (!sharedError) await repo.run(['tag', '-d', name]);
  return { removed: !sharedError, sharedError };
}

async function labelFor(repo, remote) {
  const { code, stdout } = await repo.run(['config', '--get', `remote.${remote}.url`], { allowFail: true });
  return code === 0 && stdout.trim() ? sharedCopyName(stdout.trim()) : null;
}
