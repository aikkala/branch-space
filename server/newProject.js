import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, runWithGithubSignIn, githubSignInHelp } from './git.js';
import { runCommand } from './prs.js';
import { ghProblem, plainGithubError } from './contribute.js';

/**
 * Making a project from scratch on the start screen: a new folder (or one that isn't a project yet) gets git, the
 * main line `main` and a first saved version, and optionally a copy on GitHub made with the GitHub command-line tool.
 * Messages are written for people who don't use git.
 */

/** The folder name a project may have: no slashes, not hidden. Throws a plain message otherwise. */
export function checkFolderName(value) {
  const name = String(value ?? '').trim();
  if (!name || /[/\\]/.test(name) || name.startsWith('.')) throw new Error('Choose a simple folder name, without slashes');
  return name;
}

/** The GitHub help from contribute.js, worded for putting a project on GitHub rather than sending a suggestion. */
const forProjects = (help) => String(help).replace('To send a suggestion,', 'To put a project on GitHub,');

/**
 * Can a project be put on GitHub from here: { ready: true } or { ready: false, problem: 'missing' | 'signed-out',
 * help } (the usual plain hint about installing the GitHub command-line tool and running "gh auth login").
 */
export async function githubReady({ run = runCommand, gh = process.env.GH_BIN || 'gh' } = {}) {
  const found = ghProblem(await run(gh, ['auth', 'status', '--hostname', 'github.com'], {}));
  return found.ok ? { ready: true } : { ready: false, problem: found.problem, help: forProjects(found.help) };
}

/** The signed-in GitHub account's name (to show where a new repository goes), or null when gh doesn't say. */
export async function githubAccount({ run = runCommand, gh = process.env.GH_BIN || 'gh' } = {}) {
  const r = await run(gh, ['api', 'user', '--jq', '.login'], {});
  const login = r.code === 0 ? r.stdout.trim().split('\n')[0] : '';
  return /^[A-Za-z0-9-]+$/.test(login) ? login : null;
}

export const NO_IDENTITY_TEXT =
  'Before Branch Space can save the first version of a project, git needs to know your name and email address ' +
  '(they are written next to every saved version). Open a terminal and type  git config --global user.name "Your Name"  ' +
  'and then  git config --global user.email "you@example.com"  (with your own name and email), then try again.';

const looksLikeNoIdentity = (text) => /please tell me who you are|unable to auto-detect email|empty ident|no name was given/i.test(String(text));

/** Does git know who saves versions (a name and an email, from git's settings or the environment)? */
export async function gitKnowsWho(cwd) {
  const get = async (key) => (await git(['config', '--get', key], { cwd, allowFail: true })).stdout.trim();
  const name = process.env.GIT_AUTHOR_NAME || process.env.GIT_COMMITTER_NAME || (await get('user.name'));
  const email = process.env.GIT_AUTHOR_EMAIL || process.env.GIT_COMMITTER_EMAIL || process.env.EMAIL || (await get('user.email'));
  return !!(name && email);
}

/** The folders a whole project must never be made of: the home folder and the top of the disk. */
function tooBig(dir) {
  return dir === path.resolve(os.homedir()) || dir === path.parse(dir).root;
}

/** Files at the top of `dir` that often hold passwords, so the person is told they will be saved too. */
export function secretLookingFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => /^\.env($|\.)|^id_(rsa|ed25519|ecdsa)$|\.pem$|\.key$|^credentials(\.json)?$/i.test(n));
  } catch {
    return [];
  }
}

/** The things left out of a first version when the folder has no ignore list of its own. */
export const DEFAULT_IGNORE = `# Added by Branch Space: installed packages, secrets and other things that don't belong in a project's history.
node_modules/
.env
.env.*
!.env.example
*.pem
id_rsa
id_ed25519
__pycache__/
*.pyc
.venv/
venv/
.pixi/
target/
.DS_Store
Thumbs.db
*.log
dist/
build/
`;

/** How many files `dir` holds (not counting a `.git` folder), stopping at `limit`. */
export function countFiles(dir, limit = 100_000) {
  let count = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= limit) return;
      if (e.name === '.git') continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else count += 1;
    }
  };
  walk(dir);
  return count;
}

/**
 * What the person is asked before an existing folder that isn't a project is made into one: { path, name, files,
 * message }. Throws (plainly) for folders that must not become a project.
 */
export function makeProjectQuestion(dir) {
  if (tooBig(dir)) throw new Error(`${dir} is a whole ${dir === path.resolve(os.homedir()) ? 'home folder' : 'disk'}, not a project. Choose the project's own folder inside it, or start a new project.`);
  const files = countFiles(dir);
  const secrets = secretLookingFiles(dir);
  const hasIgnore = fs.existsSync(path.join(dir, '.gitignore'));
  const what = files === 0
    ? 'It is empty, so Branch Space adds a short README file to start it.'
    : `All ${files >= 100_000 ? 'of the' : files} file${files === 1 ? '' : 's'} in it ${files === 1 ? 'is' : 'are'} saved as the project's first version.`;
  const warn = secrets.length
    ? ` Note: it has ${secrets.join(', ')}, which often hold${secrets.length === 1 ? 's' : ''} passwords or keys; ${secrets.length === 1 ? 'it is' : 'they are'} ${hasIgnore ? 'saved too unless the folder\'s own ignore list (.gitignore) leaves them out' : 'left out of the first version'}.`
    : '';
  const ignore = files > 0 && !hasIgnore ? ' Installed packages and build output (node_modules, .venv, target, dist, …), passwords and other clutter are left out: Branch Space adds a .gitignore for them.' : '';
  return {
    path: dir,
    name: path.basename(dir),
    files,
    message: `${dir} isn't a project yet. Branch Space can make it one, so Claude can work on it. ${what}${ignore}${warn}`,
  };
}

/**
 * Make `dir` a project: git with `main` as the main line, a README.md (the project's name as a heading) when the
 * folder is empty, a .gitignore for common clutter when it has files but no ignore list, and a first saved version of everything in it. `create`: the folder is new (made here, and
 * removed again if this fails). Resolves with the folder.
 */
export async function makeProject(dir, { name = path.basename(dir), create = false } = {}) {
  const parent = path.dirname(dir);
  if (create) {
    if (fs.existsSync(dir) && (!isDir(dir) || fs.readdirSync(dir).length > 0)) {
      throw new Error(`There is already a folder called ${name} in ${parent}, with things in it. Choose another name, or open that folder instead.`);
    }
  } else {
    if (!isDir(dir)) throw new Error(`There is no folder at ${dir}`);
    if (fs.existsSync(path.join(dir, '.git'))) throw new Error(`${dir} is a project already. Open it instead.`);
    makeProjectQuestion(dir); // refuses the home folder and the top of the disk
  }
  // Ask git before touching anything, so nothing is left half made.
  const askIn = isDir(dir) ? dir : isDir(parent) ? parent : undefined;
  if (!(await gitKnowsWho(askIn))) throw new Error(NO_IDENTITY_TEXT);

  const madeFolder = create && !fs.existsSync(dir);
  const addedReadme = path.join(dir, 'README.md');
  let wroteReadme = false;
  const addedIgnore = path.join(dir, '.gitignore');
  let wroteIgnore = false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    await git(['init', '-q', '-b', 'main'], { cwd: dir });
    if (fs.readdirSync(dir).filter((n) => n !== '.git').length === 0) {
      fs.writeFileSync(addedReadme, `# ${name}\n`);
      wroteReadme = true;
    } else if (!fs.existsSync(addedIgnore)) {
      fs.writeFileSync(addedIgnore, DEFAULT_IGNORE);
      wroteIgnore = true;
    }
    await git(['add', '-A'], { cwd: dir });
    const done = await git(['commit', '-q', '-m', 'First version'], { cwd: dir, allowFail: true });
    if (done.code !== 0) {
      const text = `${done.stderr}\n${done.stdout}`;
      if (looksLikeNoIdentity(text)) throw new Error(NO_IDENTITY_TEXT);
      throw new Error(`Couldn't save the project's first version: ${text.trim().split('\n').pop() || 'unknown error'}`);
    }
  } catch (err) {
    // Leave things as they were: the folder made here goes; in an existing folder, only what was added here goes.
    if (madeFolder) fs.rmSync(dir, { recursive: true, force: true });
    else {
      fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
      if (wroteReadme) fs.rmSync(addedReadme, { force: true });
      if (wroteIgnore) fs.rmSync(addedIgnore, { force: true });
    }
    throw err;
  }
  return dir;
}

/**
 * Put the project in `dir` on GitHub as `name` (private unless `visibility` is 'public'): makes the repository on
 * the signed-in account, sets `origin` to it and sends `main` there. Resolves with { ok: true, url } or
 * { ok: false, message } (in plain words; the local project is kept either way).
 */
export async function putOnGithub(dir, { name = path.basename(dir), visibility = 'private', branch = null, run = runCommand, gh = process.env.GH_BIN || 'gh' } = {}) {
  const flag = visibility === 'public' ? '--public' : '--private';
  // With `branch`, that branch is sent (an existing project's folder may have another one open); otherwise gh sends
  // what the folder has open, which for a project just made is main.
  const args = ['repo', 'create', name, flag, '--source', dir, '--remote', 'origin', ...(branch ? [] : ['--push'])];
  const r = await run(gh, args, { cwd: dir });
  if (r.code !== 0) return { ok: false, message: githubFailure(r, name) };
  const url = `${r.stdout}\n${r.stderr}`.match(/https:\/\/github\.com\/[^\s/]+\/[^\s/]+/)?.[0] ?? null;
  if (branch) {
    const push = ['push', '-q', '-u', 'origin', `refs/heads/${branch}:refs/heads/${branch}`];
    const sent = await runWithGithubSignIn((a) => git(a, { cwd: dir, allowFail: true }), push, 'origin');
    if (sent.code !== 0) {
      const why = sent.signIn ? githubSignInHelp(`${branch} wasn't sent`) : plainGithubError(`${sent.stderr}\n${sent.stdout}`.trim());
      return { ok: true, url, sendFailed: `The project is on GitHub now, but sending ${branch} there didn't work: ${why} Try "Send ${branch} to GitHub" in a moment.` };
    }
  }
  return { ok: true, url };
}

/** The name a project's GitHub copy gets by default: its folder name, with spaces and other odd characters as dashes. */
export function githubNameFor(folderName) {
  return String(folderName ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-project';
}

/** The name chosen for the GitHub copy, checked: letters, digits, dots, dashes and underscores. Throws plainly otherwise. */
export function checkGithubName(value) {
  const name = String(value ?? '').trim();
  if (!name) throw new Error('Choose a name for the project on GitHub');
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') {
    throw new Error('A name on GitHub can only have letters, numbers, dots, dashes (-) and underscores (_), without spaces');
  }
  if (name.length > 100) throw new Error('That name is too long for GitHub (at most 100 characters)');
  return name;
}

/** Why making the GitHub copy didn't work, in plain words. */
export function githubFailure(r, name) {
  if (r.code === 'ENOENT') return forProjects(ghProblem(r).help);
  const text = `${r.stderr ?? ''}\n${r.stdout ?? ''}`.trim();
  if (/name already exists|already exists on this account/i.test(text)) {
    return `You already have a project called ${name} on GitHub, so this one stays on this computer only for now.`;
  }
  return plainGithubError(text);
}

/** The note shown when the project was made but GitHub didn't work out. */
export const githubDidntWork = (message) => `The project was made and its first version saved, but putting it on GitHub didn't work: ${message}`;

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
