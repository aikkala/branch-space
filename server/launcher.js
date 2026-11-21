import express from 'express';
import { createServer } from 'node:http';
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

/**
 * The start screen: a small server that lets the person choose a project (a folder on this computer, or a
 * repository to download) and then gets out of the way. Resolves with the chosen project's folder once the
 * page has been told, and the port is free again for the main server.
 */
export function runLauncher({ port, host = '127.0.0.1', distDir, onListening }) {
  return new Promise((resolveChoice, rejectStart) => {
    const app = express();
    app.use(express.json());
    let clone = null; // { url, dest, status: 'cloning'|'done'|'failed', progress, error }
    let chosen = null;

    const wrap = (fn) => (req, res) =>
      fn(req, res).catch((err) => res.status(400).json({ error: err.message }));

    const choose = (projectPath) => {
      if (chosen) return;
      chosen = projectPath;
      // Give the page a moment to hear about it, then free the port for the project's server.
      setTimeout(() => {
        server.close(() => resolveChoice(projectPath));
        server.closeAllConnections?.();
      }, 400);
    };

    app.get('/api/hello', (_req, res) => res.json({ app: 'branch-space', mode: 'launcher', opening: chosen }));

    app.get('/api/launcher', wrap(async (_req, res) => {
      const [recent, checks] = await Promise.all([recentProjects(), checkPrerequisites()]);
      res.json({ recent, checks, cloneParent: defaultCloneParent(), clone, opening: chosen });
    }));

    app.get('/api/launcher/browse', wrap(async (req, res) => {
      res.json(browse(req.query.path ? String(req.query.path) : undefined));
    }));

    app.post('/api/launcher/open', wrap(async (req, res) => {
      const info = await inspectFolder(String(req.body.path ?? ''));
      if (!info.exists) throw new Error(`There is no folder at ${info.path}`);
      if (!info.isRepo) {
        throw new Error(`${info.path} isn't a git project. Choose the project's own folder, or download the project instead.`);
      }
      if (!info.remotes.length && !req.body.confirmNoRemote) {
        res.json({
          confirm: 'no-remote',
          path: info.path,
          message:
            "This project isn't connected to a remote repository (like GitHub). You can still work on it here, " +
            "but you won't be able to send branches to GitHub or get other people's changes.",
        });
        return;
      }
      res.json({ opening: info.path, name: path.basename(info.path) });
      choose(info.path);
    }));

    app.post('/api/launcher/clone', wrap(async (req, res) => {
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
          res.json({ opening: info.path, name, alreadyThere: true });
          choose(info.path);
          return;
        }
        throw new Error(`There is already a folder called ${name} in ${parent}. Choose another folder name.`);
      }

      clone = { url, dest, status: 'cloning', progress: 'Starting the download…', error: null };
      res.json({ clone });
      cloneRepo(url, dest, (line) => {
        clone.progress = line;
      })
        .then(() => {
          clone.status = 'done';
          clone.progress = 'Downloaded';
          choose(dest);
        })
        .catch((err) => {
          clone.status = 'failed';
          clone.error = err.message;
        });
    }));

    app.get('/api/launcher/clone', (_req, res) => res.json({ clone, opening: chosen }));

    // Anything else under /api belongs to a project; the page should reload once one is open.
    app.all('/api/*', (_req, res) => res.status(409).json({ error: 'No project is open yet', mode: 'launcher' }));

    if (distDir && fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
    }

    const server = createServer(app);
    server.on('error', rejectStart);
    server.listen(port, host, () => onListening?.());
  });
}
