// `branch-space --uninstall`: removes Branch Space from the computer.
//
// In this order:
//   1. Look at what is there and say exactly what goes and what stays, changing nothing (takeInventory, inventoryText).
//   2. Warn about what would be lost: worktrees with uncommitted changes, downloaded projects with unpushed commits.
//   3. Ask (y/N); with nobody to ask, refuse unless --force, as --stop does.
//   4. Turn start-at-login off through LoginStart (loginStart.js), before Branch Space's folder is gone.
//   5. Stop the running Branch Space the way --stop does (background.js → stopApp.js on the server).
//   6. In each known project, `git worktree remove` its worktrees under the folder, then `git worktree prune`.
//      Branches and a project's committed .branch-space/ folder are never touched.
//   7. Remove the `branch-space` command link, only when it points into the folder or another Branch Space copy.
//   8. Delete Branch Space's folder.
//   9. Say what was removed, what was kept, and the manual command for anything that couldn't be done.
//
// It never touches anything else: no project folder, no branch, no sign-in. With --home (a test copy) it removes only
// that copy: the login starter and the command link are left alone unless they belong to that folder.
//
// Everything it touches can be given, so tests use temporary folders, stand-ins for systemctl/launchctl and npm, and
// never the real ~/.branch-space.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultHome, isTestCopy, realFolder } from './home.js';
import { LoginStart, readStartScript, SERVICE, systemdStarter } from './loginStart.js';
import { stopRunning } from './background.js';

/** The branch names Branch Space makes in projects; they stay when it is uninstalled. */
export const OWN_BRANCHES = ['feature/*', 'autopilot/*', 'resolve/*'];

/** Files and folders one of which a Branch Space folder has (or it is empty): anything else isn't deleted. */
const HOME_MARKS = ['recent.json', 'token', 'logs', 'running', 'app', 'accounts.json', 'chat-settings.json', 'login', 'clones', 'models.json'];

const q = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** Whether `p` is `folder` or inside it (both as they really are on the disk). */
function inside(p, folder) {
  const rel = path.relative(realFolder(folder), realFolder(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Run git; resolves with { code, out, err } and never throws. */
export function runGit(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 60000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout ?? ''), err: String(stderr ?? '') });
    });
  });
}

/** npm's global folder (`npm prefix -g`), where scripts/install.sh links the command; null when npm doesn't say. */
export function npmGlobalPrefix() {
  return new Promise((resolve) => {
    execFile('npm', ['prefix', '-g'], { timeout: 20000, cwd: os.tmpdir() }, (error, stdout) => resolve(error ? null : String(stdout).trim() || null));
  });
}

/** Why `home` can't be deleted as Branch Space's folder, or null. */
export function homeProblem(home, homedir) {
  const dir = path.resolve(home);
  if (dir === path.parse(dir).root) return `${dir} is the top of the disk, not Branch Space's folder.`;
  if (inside(homedir, dir)) return `${dir} is your home folder or holds it, not Branch Space's folder.`;
  if (!fs.existsSync(dir)) return null;
  if (!fs.statSync(dir).isDirectory()) return `${dir} is a file, not Branch Space's folder.`;
  const names = fs.readdirSync(dir);
  if (names.length && !HOME_MARKS.some((n) => names.includes(n))) {
    return `${dir} doesn't look like Branch Space's folder (it has none of its files, such as recent.json or logs), so nothing was removed.`;
  }
  return null;
}

/** The repo a worktree folder belongs to, from its .git file (`gitdir: <repo>/.git/worktrees/<name>`), or null. */
function repoOfWorktree(folder) {
  try {
    const line = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(folder, '.git'), 'utf8'));
    if (!line) return null;
    const gitdir = path.resolve(folder, line[1].trim());
    if (path.basename(path.dirname(gitdir)) !== 'worktrees') return null;
    const common = path.dirname(path.dirname(gitdir));
    const repo = path.basename(common) === '.git' ? path.dirname(common) : common;
    return fs.existsSync(repo) ? repo : null;
  } catch {
    return null;
  }
}

/** Repos with worktrees in `home`, found from the worktrees' own .git files (a few folders deep, never in a worktree). */
function reposFromWorktrees(home, depth = 4) {
  const found = new Set();
  const walk = (dir, left) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const dotGit = entries.find((e) => e.name === '.git');
    if (dotGit) {
      if (dotGit.isFile()) {
        const repo = repoOfWorktree(dir);
        if (repo) found.add(repo);
      }
      return;
    }
    if (left <= 0) return;
    for (const e of entries) if (e.isDirectory() && e.name !== 'node_modules') walk(path.join(dir, e.name), left - 1);
  };
  walk(home, depth);
  return [...found];
}

/** The projects on the recent list of `home`. */
function recentList(home) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(home, 'recent.json'), 'utf8'));
    return Array.isArray(list) ? list.map((e) => e?.path).filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

/** `git worktree list --porcelain` read into [{ path, branch, prunable }]. */
async function worktreesOf(repo) {
  const r = await runGit(['worktree', 'list', '--porcelain'], repo);
  if (r.code !== 0) return null;
  const out = [];
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) out.push({ path: line.slice(9), branch: null, prunable: false });
    else if (line.startsWith('branch ') && out.length) out.at(-1).branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line.startsWith('prunable') && out.length) out.at(-1).prunable = true;
  }
  return out;
}

/** How many files `git status` lists as changed or new in `folder` (0 when it can't tell). */
async function changedFiles(folder) {
  if (!fs.existsSync(folder)) return 0;
  const r = await runGit(['status', '--porcelain'], folder);
  return r.code === 0 ? r.out.split('\n').filter(Boolean).length : 0;
}

/** The projects (outside `home`) that have worktrees in `home`: [{ repo, worktrees: [{ path, branch, exists, changes }] }]. */
async function projectsWithWorktrees(home) {
  const candidates = [...recentList(home), ...reposFromWorktrees(home)]
    .filter((p) => fs.existsSync(p) && !inside(p, home));
  const seen = new Set();
  const out = [];
  for (const repo of candidates) {
    const real = realFolder(repo);
    if (seen.has(real)) continue;
    seen.add(real);
    const list = await worktreesOf(repo);
    if (!list) continue;
    const worktrees = [];
    for (const w of list.slice(1)) {
      if (!inside(w.path, home)) continue;
      const exists = fs.existsSync(w.path);
      worktrees.push({ path: w.path, branch: w.branch, exists, changes: exists ? await changedFiles(w.path) : 0 });
    }
    if (worktrees.length) out.push({ repo, worktrees });
  }
  return out;
}

/** Projects Branch Space downloaded into `home`/clones: [{ path, unpushed, changes }]. */
async function clonesIn(home) {
  const dir = path.join(home, 'clones');
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const folder = path.join(dir, name);
    if (!fs.existsSync(path.join(folder, '.git'))) continue;
    const log = await runGit(['log', '--branches', '--not', '--remotes', '--oneline'], folder);
    const unpushed = log.code === 0 ? log.out.split('\n').filter(Boolean).length : 0;
    out.push({ path: folder, unpushed, changes: await changedFiles(folder) });
  }
  return out;
}

/** The Branch Space copy a command link leads to (the folder with bin/branch-space.js), or null. */
function copyOf(target) {
  if (!target || path.basename(target) !== 'branch-space.js' || path.basename(path.dirname(target)) !== 'bin') return null;
  const folder = path.dirname(path.dirname(target));
  try {
    return JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).name === 'branch-space' ? folder : null;
  } catch {
    return null;
  }
}

/**
 * The `branch-space` commands on the PATH, in npm's global folder and in ~/.local (where scripts/install.sh puts it):
 * [{ file, target, copy, mine, remove, extra }]. `mine`: it leads into `home`; `remove`: it goes (into `home`, or, for
 * the main Branch Space, into another Branch Space copy); `extra`: npm's lib/node_modules/branch-space link next to it.
 */
async function commandLinks({ home, homedir, env, testCopy, npmPrefix }) {
  const prefix = await npmPrefix();
  const dirs = [
    ...String(env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d)),
    ...(prefix ? [path.join(prefix, 'bin')] : []),
    path.join(homedir, '.local', 'bin'),
  ].filter((d) => !inside(d, home) && !inside(d, defaultHome(homedir))); // (helpers Branch Space puts on its jobs' PATH)
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    const file = path.join(dir, 'branch-space');
    let st;
    try {
      st = fs.lstatSync(file);
    } catch {
      continue;
    }
    const key = realFolder(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!st.isSymbolicLink()) {
      out.push({ file, target: null, copy: null, mine: false, remove: false, why: 'it is not a link Branch Space made' });
      continue;
    }
    let target = null;
    try {
      target = fs.realpathSync(file);
    } catch {
      target = path.resolve(dir, fs.readlinkSync(file)); // a link to something gone
    }
    const copy = copyOf(target);
    const mine = inside(target, home);
    const remove = mine || (!testCopy && !!copy);
    const extra = [];
    const lib = path.join(path.dirname(dir), 'lib', 'node_modules', 'branch-space');
    try {
      if (remove && fs.lstatSync(lib).isSymbolicLink()) {
        const libTarget = (() => {
          try {
            return fs.realpathSync(lib);
          } catch {
            return path.resolve(path.dirname(lib), fs.readlinkSync(lib));
          }
        })();
        if (inside(libTarget, home) || (copy && realFolder(libTarget) === realFolder(copy))) extra.push(lib);
      }
    } catch {
      /* no lib link */
    }
    out.push({
      file, target, copy, mine, remove, extra,
      why: remove ? null : testCopy ? `it belongs to your main Branch Space, not this test copy` : 'it does not lead to a Branch Space copy',
    });
  }
  return out;
}

/**
 * The login starters set up: [{ starter, file, label, mine }]. `mine`: it starts the copy in `home` (for the main
 * Branch Space, every one of Branch Space's starters counts).
 */
async function loginStarters(loginStart, { home, testCopy }) {
  const own = path.join(home, 'login', 'start.sh');
  const out = [];
  for (const s of loginStart.starters) {
    let file = null;
    let label;
    if (s === systemdStarter) {
      const folder = await s.folder(loginStart);
      if (!folder) continue;
      file = path.join(folder, SERVICE);
      if (!fs.existsSync(file) && !(await s.isOn(loginStart))) continue;
      label = `the systemd user service ${SERVICE}`;
    } else {
      file = s.file(loginStart);
      if (!fs.existsSync(file)) continue;
      label = s.id === 'launch-agent' ? 'the Mac launch agent' : 'the desktop\'s autostart entry';
    }
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      /* enabled without its file */
    }
    out.push({ starter: s, file, label, mine: !testCopy || text.includes(own) });
  }
  return out;
}

/** Everything step 1 looks at, changing nothing. */
export async function takeInventory({ home, homedir, env, loginStart, npmPrefix }) {
  const testCopy = isTestCopy(home, homedir);
  const homeExists = fs.existsSync(home);
  const starts = readStartScript(path.join(home, 'login', 'start.sh'));
  return {
    home,
    testCopy,
    homeExists,
    starters: await loginStarters(loginStart, { home, testCopy }),
    links: await commandLinks({ home, homedir, env, testCopy, npmPrefix }),
    projects: homeExists ? await projectsWithWorktrees(home) : [],
    clones: homeExists ? await clonesIn(home) : [],
    // A self-host checkout started at login: it stays (it is outside the folder).
    selfHost: starts?.way === 'self-host' && !inside(starts.folder, home) ? starts.folder : null,
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Steps 1 and 2: what goes, what stays and what would be lost, as lines to print. */
export function inventoryText(inv) {
  const lines = [];
  const who = inv.testCopy ? `the Branch Space test copy in ${inv.home}` : 'Branch Space';
  lines.push(`This removes ${who} from this computer.`, '', 'Will be removed:');
  lines.push(inv.homeExists ? `  Branch Space's folder: ${inv.home}` : `  (Branch Space's folder ${inv.home} isn't there.)`);
  for (const s of inv.starters.filter((x) => x.mine)) lines.push(`  Start at login: ${s.label} (${s.file})`);
  for (const l of inv.links.filter((x) => x.remove)) lines.push(`  The branch-space command: ${l.file} -> ${l.target}${l.extra.length ? ` (and ${l.extra.join(', ')})` : ''}`);
  if (inv.projects.length) {
    lines.push('  Claude\'s worktrees in these projects (git worktree remove, then git worktree prune; the branches stay):');
    for (const p of inv.projects) lines.push(`    ${p.repo}: ${plural(p.worktrees.length, 'worktree')}`);
  }
  if (inv.clones.length) lines.push(`  Projects Branch Space downloaded, in ${path.join(inv.home, 'clones')}: ${inv.clones.map((c) => path.basename(c.path)).join(', ')}`);

  lines.push('', 'Left alone:');
  lines.push(`  Your project folders and all their branches (Branch Space's are ${OWN_BRANCHES.join(', ')}), and their committed .branch-space/ folders`);
  lines.push('  Your claude and gh sign-ins');
  if (inv.selfHost) lines.push(`  Your Branch Space checkout in ${inv.selfHost} (npm run self-host)`);
  for (const s of inv.starters.filter((x) => !x.mine)) lines.push(`  Start at login (${s.file}): it starts your main Branch Space, not this test copy`);
  for (const l of inv.links.filter((x) => !x.remove)) lines.push(`  The command ${l.file}: ${l.why}`);

  const dirty = inv.projects.flatMap((p) => p.worktrees.filter((w) => w.changes));
  const unpushed = inv.clones.filter((c) => c.unpushed || c.changes);
  lines.push('', 'Will be lost:');
  if (dirty.length) {
    lines.push(`  Uncommitted changes in ${plural(dirty.length, 'worktree')}:`);
    for (const w of dirty) lines.push(`    ${w.path}${w.branch ? ` (${w.branch})` : ''}: ${plural(w.changes, 'changed file')}`);
  }
  if (unpushed.length) {
    lines.push('  Work never pushed in downloaded projects:');
    for (const c of unpushed) {
      const what = [c.unpushed ? plural(c.unpushed, 'commit') + ' not pushed' : null, c.changes ? plural(c.changes, 'uncommitted file') : null].filter(Boolean);
      lines.push(`    ${c.path}: ${what.join(', ')}`);
    }
  }
  lines.push('  Chats, task records, Console output, logs, Settings and the Claude accounts added in Branch Space go too.');
  lines.push('  Committed branches stay in each project\'s own repo.');
  return lines;
}

/** Windows: not yet; the steps to do by hand. */
export function windowsText(home) {
  return [
    'branch-space --uninstall isn\'t supported on Windows yet. To remove Branch Space by hand:',
    '  1. Stop it:                      branch-space --stop',
    '  2. Turn off "Start Branch Space when I log in" in Settings → App, if you turned it on.',
    '  3. Remove the command:           npm uninstall -g branch-space',
    `  4. Delete Branch Space's folder: rmdir /s /q "${home}"`,
    '  5. In each project you opened:   git worktree prune',
    `Your projects and their branches (${OWN_BRANCHES.join(', ')}) stay.`,
  ];
}

/**
 * The whole of `branch-space --uninstall`; resolves with the command's exit code. `ask(question)` answers yes or no
 * (null: nobody to ask). `run` is LoginStart's way to run systemctl/launchctl, `npmPrefix` finds npm's global folder,
 * `stop` stops the running copy (stopRunning's options), `onStep(name)` hears each step as it starts (for tests).
 */
export async function uninstall({
  home,
  homedir = os.homedir(),
  platform = process.platform,
  env = process.env,
  force = false,
  ask = null,
  port = 3001,
  onlyPort = false,
  say = console.log,
  complain = console.error,
  run,
  uid,
  npmPrefix = npmGlobalPrefix,
  stop = stopRunning,
  onStep = () => {},
}) {
  home = path.resolve(home);
  if (env.NODE_TEST_CONTEXT && realFolder(home) === realFolder(defaultHome(os.homedir()))) {
    throw new Error('A test would uninstall the real Branch Space folder. Give it a temporary home.');
  }
  if (platform === 'win32') {
    say(windowsText(home).join('\n'));
    return 1;
  }
  const problem = homeProblem(home, homedir);
  if (problem) {
    complain(problem);
    return 1;
  }

  // 1, 2. What goes, what stays, what is lost.
  onStep('inventory');
  const loginStart = new LoginStart({ method: null, env, homedir, stateDir: home, platform, run, uid, log: path.join(home, 'logs', 'app.log') });
  const inv = await takeInventory({ home, homedir, env, loginStart, npmPrefix });
  const starters = inv.starters.filter((s) => s.mine);
  const links = inv.links.filter((l) => l.remove);
  if (!inv.homeExists && !starters.length && !links.length) {
    say(`Branch Space isn't installed here: ${home} isn't there, and there is no login starter or command link of its own. Nothing was removed.`);
    return 0;
  }
  say(inventoryText(inv).join('\n'));
  say('');

  // 3. Sure?
  onStep('confirm');
  if (!force) {
    if (!ask) {
      complain(`Nobody can answer here, so nothing was removed. To remove it anyway, run: branch-space --uninstall --force${inv.testCopy ? ` --home ${q(home)}` : ''}`);
      return 1;
    }
    if (!(await ask(inv.testCopy ? 'Remove this test copy?' : 'Remove Branch Space from this computer?'))) {
      say('Nothing was removed.');
      return 1;
    }
  }

  const removed = [];
  const failed = []; // [what, manual command]

  // 4. Start-at-login off, while its files are still where it knows them.
  onStep('login-start');
  const turnOffStarters = async () => {
    if (!starters.length) return;
    if (!inv.testCopy && !(await loginStart.unsupported())) await loginStart.turnOff();
    else for (const s of starters) await s.starter.turnOff(loginStart);
  };
  if (starters.length) {
    try {
      await turnOffStarters();
      say('Start at login is off.');
    } catch (err) {
      failed.push([`Turning off start at login: ${err.message}`, manualStarterOff(starters)]);
    }
  }

  // 5. Stop the running Branch Space, as --stop does.
  onStep('stop');
  const stopped = await stop({ home, testCopy: inv.testCopy, port, onlyPort, force, ask, say, complain });
  if (stopped !== 0) {
    complain(`Branch Space still runs, so nothing more was removed${starters.length ? ' (start at login is already off: turn it on again in Settings → App if you keep it)' : ''}.`
      + ` Stop it, then run branch-space --uninstall again.`);
    return 1;
  }
  // (systemd keeps the service's file while the copy it started runs: now it can go.)
  for (const s of starters) {
    if (!fs.existsSync(s.file)) continue;
    try {
      await turnOffStarters();
    } catch {
      /* said below */
    }
    break;
  }
  for (const s of starters) {
    if (fs.existsSync(s.file)) failed.push([`Removing ${s.file}`, manualStarterOff([s])]);
    else removed.push(`Start at login (${s.label})`);
  }

  // 6. The projects forget Claude's worktrees; branches stay.
  onStep('worktrees');
  for (const p of inv.projects) {
    for (const w of p.worktrees) {
      if (w.exists) await runGit(['worktree', 'remove', '--force', '--force', w.path], p.repo);
    }
    await runGit(['worktree', 'prune'], p.repo);
  }

  // 7. The command link.
  onStep('link');
  for (const l of links) {
    for (const file of [l.file, ...l.extra]) {
      try {
        fs.unlinkSync(file);
        removed.push(`The command link ${file}`);
      } catch (err) {
        if (err.code !== 'ENOENT') failed.push([`Removing ${file}: ${err.message}`, `rm ${q(file)}`]);
      }
    }
  }

  // 8. The folder itself.
  onStep('home');
  if (inv.homeExists) {
    if (inside(process.cwd(), home)) process.chdir(homedir);
    try {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
      removed.push(`Branch Space's folder ${home}`);
    } catch (err) {
      failed.push([`Deleting ${home}: ${err.message}`, `rm -rf ${q(home)}`]);
    }
  }
  // Whatever `worktree remove` left: its folder is gone now, so prune forgets it.
  for (const p of inv.projects) {
    await runGit(['worktree', 'prune'], p.repo);
    const left = ((await worktreesOf(p.repo)) ?? []).slice(1).filter((w) => inside(w.path, home));
    if (left.length) failed.push([`${p.repo} still lists ${plural(left.length, 'worktree')} in ${home}`, `git -C ${q(p.repo)} worktree prune`]);
    else removed.push(`${plural(p.worktrees.length, 'worktree entry', 'worktree entries')} in ${p.repo}`);
  }

  // 9. What happened.
  onStep('summary');
  const lines = ['', 'Removed:', ...(removed.length ? removed.map((r) => `  ${r}`) : ['  (nothing)'])];
  lines.push('', 'Kept:');
  lines.push('  Your project folders and their branches. To delete Branch Space\'s branches in a project, run there:');
  lines.push('    git for-each-ref --format=\'%(refname:short)\' refs/heads/feature refs/heads/autopilot refs/heads/resolve | xargs -r git branch -D');
  lines.push('  Each project\'s committed .branch-space/ folder (Code Space descriptions). To remove it: git rm -r .branch-space && git commit');
  lines.push('  Your claude and gh sign-ins');
  if (inv.selfHost) lines.push(`  Your Branch Space checkout in ${inv.selfHost}`);
  for (const s of inv.starters.filter((x) => !x.mine)) lines.push(`  Start at login of your main Branch Space (${s.file})`);
  for (const l of inv.links.filter((x) => !x.remove)) lines.push(`  The command ${l.file} (${l.why})`);
  if (failed.length) {
    lines.push('', 'Could not be done (do it by hand):');
    for (const [what, how] of failed) lines.push(`  ${what}`, `    ${how}`);
  }
  say(lines.join('\n'));
  return failed.length ? 1 : 0;
}

/** The commands that turn a starter off by hand. */
function manualStarterOff(starters) {
  return starters.map((s) => (s.starter === systemdStarter
    ? `systemctl --user disable ${SERVICE} && rm ${q(s.file)} && systemctl --user daemon-reload`
    : `rm ${q(s.file)}`)).join(' && ');
}
