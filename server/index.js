import express from 'express';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Repo } from './repo.js';
import { Jobs } from './jobs.js';

const repoPath = path.resolve(process.env.REPO || process.argv[2] || '');
if (!process.env.REPO && !process.argv[2]) {
  console.error('Usage: REPO=/path/to/local/clone npm run dev   (or: node server/index.js /path/to/repo)');
  process.exit(1);
}
const PORT = Number(process.env.PORT || 3001);

const repo = new Repo(repoPath);
await repo.validate();
const repoId = `${path.basename(repoPath)}-${createHash('sha1').update(repoPath).digest('hex').slice(0, 8)}`;
const dataDir = process.env.DATA_DIR || path.join(os.homedir(), '.branch-space', repoId);
const jobs = new Jobs(repo, dataDir);

const app = express();
app.use(express.json());

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(400).json({ error: err.message });
  });

app.get('/api/state', wrap(async (_req, res) => {
  const branches = await repo.branches();
  const defaultBranch = await repo.defaultBranch(branches);
  const commits = await repo.commits();
  // Idle colouring: can each branch merge into the default branch?
  const vsDefault = {};
  await Promise.all(
    branches
      .filter((b) => b.name !== defaultBranch)
      .map(async (b) => {
        vsDefault[b.name] = await repo.mergeCheck(defaultBranch, b.name);
      }),
  );
  res.json({
    repo: { path: repoPath, name: path.basename(repoPath) },
    defaultBranch,
    branches,
    commits,
    vsDefault,
    jobs: jobs.list(),
  });
}));

// How would merging `source` into every other branch go? Used while dragging.
app.get('/api/mergeability', wrap(async (req, res) => {
  const source = String(req.query.source);
  const branches = await repo.branches();
  const results = {};
  await Promise.all(
    branches
      .filter((b) => b.name !== source)
      .map(async (b) => {
        results[b.name] = await repo.mergeCheck(b.name, source);
      }),
  );
  res.json({ source, results });
}));

app.get('/api/details', wrap(async (req, res) => {
  const branch = String(req.query.branch);
  const branches = await repo.branches();
  const defaultBranch = await repo.defaultBranch(branches);
  const job = jobs.jobs.get(branch);
  // Default branch: just its recent history. Claude's branches: what changed since Claude started.
  const base = branch === defaultBranch ? null : job?.baseSha ?? defaultBranch;
  const details = await repo.details(branch, base);
  res.json({ branch, comparedTo: base ? (job?.baseSha ? job.base : defaultBranch) : null, ...details, job: job ?? null });
}));

app.post('/api/branches', wrap(async (req, res) => {
  const { from, name, prompt } = req.body;
  if (!prompt?.trim()) throw new Error('Describe what the new branch should do');
  const job = await jobs.start({ branch: name.trim(), base: from, prompt: prompt.trim() });
  broadcast({ type: 'graph' });
  res.json({ job });
}));

app.post('/api/merge', wrap(async (req, res) => {
  const { source, target } = req.body;
  if (jobs.isRunning(source)) throw new Error(`Claude is still working on '${source}'`);
  if (jobs.isRunning(target)) throw new Error(`Claude is still working on '${target}'`);
  const result = await repo.merge(source, target);
  if (result.status === 'clean') broadcast({ type: 'graph' });
  res.json(result);
}));

// Conflicting merge: let Claude resolve it on a fresh branch made from the target.
app.post('/api/resolve', wrap(async (req, res) => {
  const { source, target } = req.body;
  let name = `resolve/${source}-into-${target}`.replace(/[^\w./-]+/g, '-');
  for (let i = 2; await repo.branchExists(name); i++) name = `resolve/${source}-into-${target}-${i}`.replace(/[^\w./-]+/g, '-');
  const job = await jobs.start({
    branch: name,
    base: target,
    kind: 'resolve',
    mergeSource: source,
    prompt: `Merge branch \`${source}\` into \`${target}\` (the merge has already been started in this worktree) and resolve all conflicts.`,
  });
  broadcast({ type: 'graph' });
  res.json({ job });
}));

// Serve the built frontend when not running under the Vite dev server.
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) if (client.readyState === 1) client.send(data);
}

let lastPush = 0;
jobs.on('job', (job) => {
  // Activity updates can be chatty; status changes always go out immediately.
  const now = Date.now();
  if (job.status !== 'running' || now - lastPush > 250) {
    lastPush = now;
    broadcast({ type: 'job', job });
  }
});

// Pick up branch changes made outside the app (commits by Claude, terminal, git pull…).
let fingerprint = await repo.refsFingerprint();
setInterval(async () => {
  try {
    const next = await repo.refsFingerprint();
    if (next !== fingerprint) {
      fingerprint = next;
      broadcast({ type: 'graph' });
    }
  } catch {
    /* repo briefly locked; try again next tick */
  }
}, 1500);

server.listen(PORT, '127.0.0.1', () => {
  console.log(`branch-space: ${repoPath}`);
  console.log(`  api   http://127.0.0.1:${PORT}`);
  console.log(`  data  ${dataDir}`);
});
