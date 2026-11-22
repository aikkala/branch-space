import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  browse,
  checkPrerequisites,
  cloneRepo,
  defaultCloneParent,
  expandHome,
  inspectFolder,
  normaliseRemote,
  recentProjects,
  repoNameFromUrl,
} from './projects.js';
import { currentCustomisation, startCustomisation } from './customise.js';

/**
 * The start screen's routes (mounted at /api/launcher): choose a project (a folder on this computer, or a
 * repository to download) to open next to the ones already open.
 *
 * `openFolder(path)` opens a project folder in the app and resolves with { id, name } (see server/index.js).
 * `openProjects()` lists the projects open right now.
 * `customise` (optional): { appDir, version, fallbackBranch, stateDir } for "Customise Branch Space" (see customise.js):
 * the folder the app runs from, the version it runs and the branch to use when that folder isn't on one.
 */
export function launcherRouter({ openFolder, openProjects = () => [], customise = null }) {
  const router = express.Router();
  let clone = null; // { url, dest, status: 'cloning'|'done'|'failed', progress, error, opened }

  const wrap = (fn) => (req, res) =>
    fn(req, res).catch((err) => res.status(400).json({ error: err.message }));

  router.get('/', wrap(async (_req, res) => {
    const [recent, checks] = await Promise.all([recentProjects(), checkPrerequisites()]);
    const open = openProjects();
    const openPaths = new Map(open.map((p) => [p.path, p.id]));
    res.json({
      recent: recent.map((r) => ({ ...r, openId: openPaths.get(r.path) ?? null })),
      open,
      checks,
      cloneParent: defaultCloneParent(),
      clone,
      customisation: customiseInfo(),
    });
  }));

  // ---- Customise Branch Space ----
  const customiseInfo = () => {
    if (!customise) return null;
    const current = currentCustomisation({ stateDir: customise.stateDir });
    if (!current) return { inProgress: false };
    const openId = openProjects().find((p) => p.path === current.path)?.id ?? null;
    return { inProgress: true, path: current.path, name: current.name, startedAt: current.startedAt, openId };
  };

  router.get('/customise', (_req, res) => res.json({ customisation: customiseInfo() }));

  // Make the copy for customising (or find the one in progress) and open it as a project.
  router.post('/customise', wrap(async (_req, res) => {
    if (!customise) throw new Error("This copy of Branch Space can't make a copy of itself for customising.");
    const { customisation, created } = await startCustomisation(customise.appDir, {
      stateDir: customise.stateDir,
      version: customise.version,
      fallbackBranch: customise.fallbackBranch,
    });
    res.json({ opened: await openFolder(customisation.path), created, path: customisation.path });
  }));

  router.get('/browse', wrap(async (req, res) => {
    res.json(browse(req.query.path ? String(req.query.path) : undefined));
  }));

  router.post('/open', wrap(async (req, res) => {
    const info = await inspectFolder(String(req.body.path ?? ''));
    if (!info.exists) throw new Error(`There is no folder at ${info.path}`);
    if (!info.isRepo) {
      throw new Error(`${info.path} isn't a git project. Choose the project's own folder, or download the project instead.`);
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
    const name = String(req.body.name || repoNameFromUrl(url)).trim();
    if (!name || /[/\\]/.test(name) || name.startsWith('.')) throw new Error('Choose a simple folder name, without slashes');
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

  return router;
}
