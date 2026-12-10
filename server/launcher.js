import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  browse,
  checkPrerequisites,
  cloneRepo,
  defaultCloneParent,
  expandHome,
  forgetRecentProject,
  inspectFolder,
  normaliseRemote,
  readRecent,
  recentProjects,
  repoNameFromUrl,
} from './projects.js';
import { git } from './git.js';
import { runCommand } from './prs.js';
import { checkFolderName, githubDidntWork, githubReady, makeProject, makeProjectQuestion, putOnGithub } from './newProject.js';
import { listAccounts, projectAccount, signInCommand } from './accounts.js';
import { currentCustomisation, forgetCustomisation, startCustomisation } from './customise.js';
import { TEST_COPY_NO_CUSTOMISE } from './home.js';

/**
 * The start screen's routes (mounted at /api/launcher): choose a project (a folder on this computer, or a
 * repository to download) to open next to the ones already open.
 *
 * `openFolder(path)` opens a project folder in the app and resolves with { id, name } (see server/index.js).
 * `openProjects()` lists the projects open right now.
 * `customise` (optional): { appDir, version, fallbackBranch, stateDir } for "Customise Branch Space" (see customise.js):
 * the folder the app runs from, the version it runs and the branch to use when that folder isn't on one.
 * `suggestions` (optional): a Suggestions (see contribute.js) for "Suggest this to Branch Space" (a branch of the
 * customised copy, or its whole main line).
 * `closeFolder(path, { stopWork })` closes a project if it is open (refusing while Claude works in it; with
 * `stopWork`, Claude's work there is stopped first).
 * `forgetRecent(path)` takes a project off the start screen's list of recent projects (replaceable in tests).
 * `runsCustomised()` says whether the app runs the person's customised version right now.
 * `testCopy` (optional): { home } when this is a test copy (--home). It doesn't offer "Customise Branch Space".
 * `github` (optional): { run, gh } for putting a new project on GitHub (the GitHub command-line tool and how to run
 * it; replaceable in tests).
 */
export function launcherRouter({
  openFolder,
  openProjects = () => [],
  customise = null,
  suggestions = null,
  closeFolder = async () => {},
  runsCustomised = () => false,
  forgetRecent = forgetRecentProject,
  github = {},
  testCopy = null,
}) {
  const gh = { run: github.run ?? runCommand, gh: github.gh || process.env.GH_BIN || 'gh' };
  const router = express.Router();
  let clone = null; // { url, dest, status: 'cloning'|'done'|'failed', progress, error, opened }

  const wrap = (fn) => (req, res) =>
    fn(req, res).catch((err) => res.status(400).json({ error: err.message }));

  router.get('/', wrap(async (_req, res) => {
    // The checks name the projects (open or recent) that still use a signed-out "Default" Claude account.
    const folders = [...new Set([...readRecent().map((e) => e.path).filter((p) => fs.existsSync(p)), ...openProjects().map((p) => p.path)])];
    const [recent, checks] = await Promise.all([recentProjects(), checkPrerequisites({ folders })]);
    // Each project says which Claude account it uses (see accounts.js); the page offers the others to choose from.
    const withAccount = (p) => ({ ...p, account: projectAccount(p.path).id });
    const open = openProjects().map(withAccount);
    const openPaths = new Map(open.map((p) => [p.path, p.id]));
    res.json({
      recent: recent.map((r) => withAccount({ ...r, openId: openPaths.get(r.path) ?? null })),
      open,
      accounts: listAccounts().map((a) => ({ ...a, command: signInCommand(a) })),
      checks,
      cloneParent: defaultCloneParent(),
      clone,
      customisation: customiseInfo(),
      // A test copy (started with --home): { home }, the folder it keeps its things in; the start screen says so.
      testCopy,
    });
  }));

  // ---- Customise Branch Space ----
  const customiseInfo = () => {
    // null hides the start screen's card and the project menu's item. A test copy has neither: it would make a second
    // customised copy inside its own folder.
    if (!customise || testCopy) return null;
    const current = currentCustomisation({ stateDir: customise.stateDir });
    const mine = (r) => ({ ...r, mine: !!current && r.customisationPath === current.path });
    const all = (suggestions?.viewAll() ?? []).map(mine);
    const main = all.findLast((r) => !r.branch);
    const followed = {
      ...(main ? { suggestion: main } : {}),
      ...(all.length ? { suggestions: all } : {}),
    };
    if (!current) return { inProgress: false, ...followed };
    const openId = openProjects().find((p) => p.path === current.path)?.id ?? null;
    // `running`: the app runs the customised version (or tries a branch of it), so it can't be discarded now.
    return { inProgress: true, path: current.path, name: current.name, startedAt: current.startedAt, openId, running: runsCustomised(), ...followed };
  };

  router.get('/customise', (_req, res) => res.json({ customisation: customiseInfo() }));

  // Make the copy for customising (or find the one in progress) and open it as a project. With `fresh`, the one in
  // progress is set aside first (its folder stays where it is) and a new one is started.
  router.post('/customise', wrap(async (req, res) => {
    if (testCopy) throw new Error(TEST_COPY_NO_CUSTOMISE);
    if (!customise) throw new Error("This copy of Branch Space can't make a copy of itself for customising.");
    if (req.body?.fresh && currentCustomisation({ stateDir: customise.stateDir })) {
      await closeFolder(currentCustomisation({ stateDir: customise.stateDir }).path);
      forgetCustomisation({ stateDir: customise.stateDir });
    }
    const { customisation, created } = await startCustomisation(customise.appDir, {
      stateDir: customise.stateDir,
      version: customise.version,
      fallbackBranch: customise.fallbackBranch,
    });
    // A new customisation starts: an answered suggestion from an earlier one has nothing more to say.
    if (created && suggestions?.current() && suggestions.current().state !== 'waiting') suggestions.forget();
    res.json({ opened: await openFolder(customisation.path), created, path: customisation.path });
  }));

  // ---- Suggest this to Branch Space (see contribute.js) ----
  const needSuggestions = () => {
    if (!customise || !suggestions) throw new Error("This copy of Branch Space can't send suggestions.");
    return currentCustomisation({ stateDir: customise.stateDir });
  };

  // A branch of the customised copy (`branch` in the body), or without one, its whole main line.
  const branchOf = (req) => (req.body?.branch ? String(req.body.branch) : null);

  router.get('/suggestion', wrap(async (_req, res) => {
    needSuggestions();
    res.json({ suggestion: suggestions.view(), suggestions: suggestions.list() });
  }));

  // Before sending: is GitHub ready, and what would be sent? Sends nothing.
  router.post('/suggestion/prepare', wrap(async (req, res) => {
    res.json(await suggestions.prepare(needSuggestions(), { branch: branchOf(req) }));
  }));

  // Claude's title and description, for the person to read and edit. Sends nothing.
  router.post('/suggestion/draft', wrap(async (req, res) => {
    const custom = needSuggestions();
    if (!custom) throw new Error('There is no customisation to suggest.');
    res.json(await suggestions.draft(custom, { branch: branchOf(req) }));
  }));

  // Send it: only after the person pressed the button and confirmed in the dialog.
  router.post('/suggestion/send', wrap(async (req, res) => {
    const custom = needSuggestions();
    const { title, body, confirmed } = req.body ?? {};
    res.json({ suggestion: await suggestions.send(custom, { branch: branchOf(req), title, body, confirmed }) });
  }));

  // Ask GitHub now: the suggestion with pull request `number`, or without one, the whole main line's.
  router.post('/suggestion/check', wrap(async (req, res) => {
    needSuggestions();
    const number = req.body?.number == null ? null : Number(req.body.number);
    res.json({ suggestion: await suggestions.check(number) });
  }));

  // Stop following a branch's suggestion once it has been answered (the main line's is finished below).
  router.post('/suggestion/forget', wrap(async (req, res) => {
    needSuggestions();
    const record = suggestions.byNumber(req.body?.number);
    if (!record) return res.json({ customisation: customiseInfo() });
    if (!record.branch) throw new Error('Finish the suggestion of your whole version from its own window.');
    if (record.state === 'waiting') throw new Error('This suggestion is still waiting for review.');
    suggestions.forget(record.number);
    res.json({ customisation: customiseInfo() });
  }));

  // ---- Discard this customisation ----
  // The one way the customised copy is thrown away: from the start screen's card, the copy's own page, or after a
  // suggestion was turned down (/suggestion/finish with `discard`). Refused while the app runs the customised version
  // (or tries a branch of it); Claude's work in the copy is stopped and the project closed first. Only a folder inside
  // Branch Space's data folder is ever deleted (see forgetCustomisation); the suggestion of the whole version is no
  // longer followed (it stays on GitHub) and the copy leaves the list of recent projects.
  const discardCustomisation = async () => {
    if (runsCustomised()) {
      throw new Error('Branch Space is running your customised version right now. Go back to the official version first, then discard it.');
    }
    const custom = currentCustomisation({ stateDir: customise.stateDir });
    if (custom) await closeFolder(custom.path, { stopWork: true });
    const forgotten = forgetCustomisation({ stateDir: customise.stateDir, remove: true });
    suggestions?.forget();
    if (forgotten.removed) forgetRecent(forgotten.path);
    return { customisation: customiseInfo(), keptAt: forgotten.removed ? null : forgotten.path };
  };

  // What would be lost, for the question asked first: { exists, unsent (changes never suggested), waiting (a
  // suggestion still waiting for review), suggested (a suggestion was sent: it stays on GitHub), running }.
  router.get('/customise/discard', wrap(async (_req, res) => {
    const custom = customise && currentCustomisation({ stateDir: customise.stateDir });
    if (!custom) return res.json({ exists: false });
    const mine = (suggestions?.list() ?? []).filter((r) => r.customisationPath === custom.path);
    res.json({
      exists: true,
      unsent: await unsentChanges(custom.path, [custom.fromVersion, ...mine.map((r) => r.sentSha)]),
      waiting: mine.some((r) => r.state === 'waiting'),
      suggested: mine.length > 0,
      running: runsCustomised(),
    });
  }));

  router.post('/customise/discard', wrap(async (_req, res) => {
    if (!customise) throw new Error("This copy of Branch Space can't make a copy of itself for customising.");
    if (!currentCustomisation({ stateDir: customise.stateDir })) throw new Error('There is no customised copy to discard.');
    res.json(await discardCustomisation());
  }));

  // What happens after GitHub's answer:
  //   keep     – turned down, but keep the customisation (it can be changed and suggested again)
  //   discard  – throw the customisation away (its folder is deleted)
  //   new      – accepted: finish this customisation so a new one can be started (its folder is deleted if
  //              everything in it was sent, otherwise it stays on disk)
  router.post('/suggestion/finish', wrap(async (req, res) => {
    const custom = needSuggestions();
    const action = String(req.body?.action ?? '');
    const suggestion = suggestions.current();
    if (action === 'keep') {
      suggestions.forget();
      return res.json({ customisation: customiseInfo() });
    }
    if (action !== 'discard' && action !== 'new') throw new Error('Unknown choice');
    if (action === 'new' && suggestion?.state !== 'accepted') throw new Error('Your suggestion has not been accepted yet.');
    if (action === 'discard') {
      return res.json(await discardCustomisation());
    }
    let remove = false;
    if (custom) {
      const { stdout } = await git(['rev-parse', '--verify', '-q', `refs/heads/${custom.branch || 'main'}`], { cwd: custom.path, allowFail: true });
      remove = !!suggestion?.sentSha && stdout.trim() === suggestion.sentSha;
    }
    if (custom) await closeFolder(custom.path);
    const forgotten = forgetCustomisation({ stateDir: customise.stateDir, remove });
    suggestions.forget();
    if (forgotten.removed) forgetRecent(forgotten.path);
    res.json({ customisation: customiseInfo(), keptAt: forgotten.removed ? null : forgotten.path });
  }));

  router.get('/browse', wrap(async (req, res) => {
    res.json(browse(req.query.path ? String(req.query.path) : undefined));
  }));

  // The little x on a recent project: it only leaves the list, the folder stays as it is.
  router.post('/forget-recent', wrap(async (req, res) => {
    const target = String(req.body?.path ?? '');
    if (!target) throw new Error('Which project?');
    forgetRecentProject(target);
    res.json({ ok: true });
  }));

  router.post('/open', wrap(async (req, res) => {
    const info = await inspectFolder(String(req.body.path ?? ''));
    if (!info.exists) throw new Error(`There is no folder at ${info.path}`);
    if (!info.isRepo) {
      // Not a project yet: offer to make it one (the page asks the person, then calls /make-project).
      res.json({ confirm: 'make-project', ...makeProjectQuestion(info.path) });
      return;
    }
    const alreadyOpen = openProjects().find((p) => p.path === info.path);
    if (!alreadyOpen && !info.remotes.length && !req.body.confirmNoRemote) {
      res.json({
        confirm: 'no-remote',
        path: info.path,
        message:
          "This project isn't connected to a remote repository (like GitHub). You can still work on it here, " +
          "but you won't be able to send branches to GitHub or get other people's changes.",
      });
      return;
    }
    res.json({ opened: await openFolder(info.path) });
  }));

  router.post('/clone', wrap(async (req, res) => {
    if (clone?.status === 'cloning') throw new Error('A download is already running');
    const url = await normaliseRemote(req.body.url);
    if (!url) throw new Error('Enter the address of a repository, like https://github.com/owner/project or owner/project');
    const parent = path.resolve(expandHome(String(req.body.parent || defaultCloneParent())));
    const name = checkFolderName(req.body.name || repoNameFromUrl(url));
    const dest = path.join(parent, name);
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
      // Already downloaded earlier? Then just open it.
      const info = await inspectFolder(dest);
      const same = info.isRepo && info.remotes.some((r) => r.url.replace(/\.git$/, '') === url.replace(/\.git$/, ''));
      if (same) {
        res.json({ opened: await openFolder(info.path), alreadyThere: true });
        return;
      }
      throw new Error(`There is already a folder called ${name} in ${parent}. Choose another folder name.`);
    }

    clone = { url, dest, status: 'cloning', progress: 'Starting the download…', error: null, opened: null };
    res.json({ clone });
    const current = clone;
    cloneRepo(url, dest, (line) => {
      current.progress = line;
    })
      .then(async () => {
        current.progress = 'Downloaded; opening it…';
        current.opened = await openFolder(dest);
        current.status = 'done';
        current.progress = 'Downloaded';
      })
      .catch((err) => {
        current.status = 'failed';
        current.error = err.message;
      });
  }));

  router.get('/clone', (_req, res) => res.json({ clone }));

  // ---- Start a new project / make a folder a project ----

  // Can a new project be put on GitHub from here? ({ ready } or { ready: false, problem, help }.)
  router.get('/github', wrap(async (_req, res) => {
    res.json(await githubReady(gh));
  }));

  // After the project is made and its first version saved: put it on GitHub if asked (a failure there keeps the
  // project), then open it. The no-remote question is skipped: the person just made it.
  const finish = async (dir, name, body) => {
    let githubResult = null;
    if (body.github) {
      const visibility = body.visibility === 'public' ? 'public' : 'private';
      const r = await putOnGithub(dir, { name, visibility, ...gh });
      githubResult = r.ok ? { ok: true, url: r.url, visibility } : { ok: false, message: githubDidntWork(r.message) };
    }
    return { opened: await openFolder(dir), path: dir, github: githubResult };
  };

  // A new, empty project: `name` (a simple folder name) inside `parent` (by default where downloads go).
  router.post('/new', wrap(async (req, res) => {
    const name = checkFolderName(req.body.name);
    const parent = path.resolve(expandHome(String(req.body.parent || defaultCloneParent())));
    if (!fs.statSync(parent, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder at ${parent}`);
    const dir = path.join(parent, name);
    await makeProject(dir, { name, create: true });
    res.json(await finish(dir, name, req.body));
  }));

  // An existing folder that isn't a project yet, after the person confirmed (see /open).
  router.post('/make-project', wrap(async (req, res) => {
    const dir = path.resolve(expandHome(String(req.body.path ?? '')));
    if (!req.body.path) throw new Error('Choose a folder first');
    const info = await inspectFolder(dir);
    if (!info.exists) throw new Error(`There is no folder at ${dir}`);
    if (fs.existsSync(path.join(dir, '.git'))) throw new Error(`${dir} is a project already. Open it instead.`);
    const name = path.basename(dir);
    await makeProject(dir, { name });
    res.json(await finish(dir, name, req.body));
  }));

  return router;
}

/**
 * How many changes (commits on any branch) of the customised copy in `dir` were never suggested: not in the official
 * version (what the copy knows of GitHub), not in the version it started from and not in anything sent (`known`).
 */
export async function unsentChanges(dir, known = []) {
  const there = [];
  for (const sha of known.filter(Boolean)) {
    if ((await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: dir, allowFail: true })).code === 0) there.push(sha);
  }
  const { code, stdout } = await git(['rev-list', '--count', '--branches', '--not', '--remotes', ...there], { cwd: dir, allowFail: true });
  return code === 0 ? Number(stdout.trim()) || 0 : 0;
}
