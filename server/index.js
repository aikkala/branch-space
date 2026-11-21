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
import { Suggestions } from './suggest.js';
import { Chat } from './chat.js';
import { PullRequests, fastForwardFromRemote } from './prs.js';
import { checkForUpdate, canSwitchFrom, writeBranchFile, Updater, RESTART_EXIT_CODE } from './update.js';
import { isRemoteUrl, displayUrl, scrubCredentials, repoNameFromUrl, cloneDirFor, ensureClone, syncFromRemote } from './remote.js';

const repoArg = process.env.REPO || process.argv[2] || '';
if (!repoArg) {
  console.error('Usage: REPO=/path/to/local/clone npm run dev   (or: node server/index.js /path/to/repo)');
  console.error('       REPO=https://github.com/owner/project.git npm run dev   (clones it and keeps it fetched)');
  process.exit(1);
}
const PORT = Number(process.env.PORT || 3001);

// A remote URL: work on our own clone of it, kept up to date from the remote.
const remoteUrl = isRemoteUrl(repoArg) ? repoArg : null;
const repoPath = remoteUrl
  ? path.resolve(process.env.CLONE_DIR || cloneDirFor(remoteUrl, path.join(os.homedir(), '.branch-space', 'clones')))
  : path.resolve(repoArg);
const repoName = remoteUrl ? repoNameFromUrl(remoteUrl) : path.basename(repoPath);
if (remoteUrl) {
  try {
    await ensureClone(remoteUrl, repoPath);
  } catch (err) {
    console.error(`branch-space: ${err.message}`);
    process.exit(1);
  }
}

const repo = new Repo(repoPath);
await repo.validate();
const repoId = `${path.basename(repoPath)}-${createHash('sha1').update(repoPath).digest('hex').slice(0, 8)}`;
const dataDir = process.env.DATA_DIR || path.join(os.homedir(), '.branch-space', repoId);
const jobs = new Jobs(repo, dataDir);
const suggestions = new Suggestions(repo, dataDir);
const chat = new Chat(repo, dataDir);
const prs = new PullRequests(repo, dataDir);

// ---- keeping a remote-backed clone up to date --------------------------------------------------------------
const SYNC_SECONDS = Number(process.env.REMOTE_SYNC_SECONDS ?? 120);
const remote = remoteUrl ? { url: displayUrl(remoteUrl), lastSync: null } : null;
let syncing = null;
function syncRemote() {
  if (!remote) return Promise.resolve(null);
  // One fetch at a time; callers that arrive mid-fetch share its result.
  syncing ??= syncFromRemote(repoPath, { skip: (b) => jobs.isRunning(b) })
    .then((summary) => {
      remote.lastSync = { at: Date.now(), summary };
      return summary;
    })
    .catch((err) => {
      remote.lastSync = { at: Date.now(), error: scrubCredentials(err.message) };
      throw new Error(remote.lastSync.error);
    })
    .finally(() => {
      syncing = null;
    });
  return syncing;
}
if (remote) {
  try {
    const s = await syncRemote();
    console.log(`branch-space: fetched from ${remote.url} (${s.created.length} new, ${s.updated.length} updated)`);
  } catch (err) {
    console.error(`branch-space: could not fetch from ${remote.url}; showing what was downloaded before.\n  ${err.message}`);
  }
  if (SYNC_SECONDS > 0) {
    setInterval(() => syncRemote().catch((err) => console.error(`branch-space: fetch failed: ${err.message}`)), SYNC_SECONDS * 1000);
  }
}

// ---- updating the app itself (only when started by scripts/self-host.sh) -------------------------------------
// The script sets BRANCH_SPACE_UPDATE_BRANCH (the branch the app runs from) and BRANCH_SPACE_BRANCH_FILE. When the
// server exits with RESTART_EXIT_CODE, it reads the branch to run from in that file, moves its pinned copy to the
// latest version of it, rebuilds it and starts the server again. BRANCH_SPACE_UPDATE_NOTE says why the last switch
// or update didn't happen, if it didn't.
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const updateBranch = process.env.BRANCH_SPACE_UPDATE_BRANCH || null;
const branchFile = process.env.BRANCH_SPACE_BRANCH_FILE || null;
const updateNote = process.env.BRANCH_SPACE_UPDATE_NOTE || null;
const runningClaude = () =>
  Object.values(jobs.list()).some((j) => j.status === 'running') ||
  Object.values(suggestions.list()).some((e) => e.status === 'thinking') ||
  chat.thinking;
const updater = updateBranch
  ? new Updater({
      isBusy: runningClaude,
      restart: (target) => {
        if (target && branchFile) writeBranchFile(branchFile, target);
        console.log(target ? `branch-space: restarting to run the app from ${target}` : 'branch-space: restarting to update the app');
        // Let the last job records be saved and the 'restarting' message reach the browsers first.
        setTimeout(() => process.exit(RESTART_EXIT_CODE), 500);
      },
    })
  : null;
async function updateState() {
  if (!updater) return null;
  const check = await checkForUpdate(appDir, updateBranch).catch(() => null);
  return check && { branch: updateBranch, canSwitch: !!branchFile, note: updateNote, ...check, ...updater.status() };
}
function refuseWhileUpdating() {
  if (updater?.pending) throw new Error('The app is waiting to restart for an update. Cancel the update to start something new.');
}

const app = express();
app.use(express.json());

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(400).json({ error: err.message });
  });

// Lets the `branch-space` command (and the start screen) tell whether a project is open on this port.
app.get('/api/hello', (_req, res) => res.json({ app: 'branch-space', mode: 'project', name: repoName }));

app.get('/api/state', wrap(async (_req, res) => {
  const [branches, remoteBranches] = await Promise.all([repo.branches(), repo.remoteBranches()]);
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
  // Remote branches: can each be brought into the default branch, and how do they compare with the local copy?
  const remoteVsDefault = {};
  if (branches.some((b) => b.name === defaultBranch)) {
    await Promise.all(
      remoteBranches.map(async (r) => {
        remoteVsDefault[r.name] = await repo.mergeCheck(defaultBranch, r.sha);
      }),
    );
  }
  const remoteVsLocal = await repo.remoteComparison(remoteBranches, branches);
  const commitCounts = await repo.commitCounts(branches, defaultBranch);
  res.json({
    repo: { path: repoPath, name: repoName, remote },
    defaultBranch,
    branches,
    remoteBranches,
    remoteVsDefault,
    remoteVsLocal,
    commitCounts,
    commits,
    vsDefault,
    jobs: jobs.list(),
    suggestions: suggestions.list(),
    chat: chat.view(),
    prs: prs.list(),
    update: await updateState(),
    canSwitchProject: !!switchExitCode,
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
  const { from, name, prompt, idea } = req.body;
  if (!prompt?.trim()) throw new Error('Describe what the new branch should do');
  if (!name?.trim()) throw new Error('Give the new branch a name');
  refuseWhileUpdating();
  const job = await jobs.start({ branch: name.trim(), base: from, prompt: prompt.trim() });
  // Built from one of Claude's ideas: take it off that branch's list.
  if (idea?.branch && idea?.id) suggestions.remove(String(idea.branch), String(idea.id));
  broadcast({ type: 'graph' });
  res.json({ job });
}));

// Remove a branch. What was removed is remembered (until the app restarts) so it can be undone.
const removed = new Map(); // branch -> { sha, job, ideas }
app.post('/api/branches/remove', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  const defaultBranch = await repo.defaultBranch(await repo.branches());
  if (branch === defaultBranch) throw new Error(`'${branch}' is the main line and can't be removed`);
  if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
  if (suggestions.list()[branch]?.status === 'thinking') {
    throw new Error(`Claude is still thinking of ideas for '${branch}'. Wait for it to finish first.`);
  }
  const sha = await repo.removeBranch(branch, { ownWorktrees: path.join(dataDir, 'worktrees') });
  removed.set(branch, { sha, job: jobs.forget(branch), ideas: suggestions.forget(branch), pr: prs.forget(branch) });
  broadcast({ type: 'graph' });
  res.json({ branch, sha });
}));

// Undo a removal.
app.post('/api/branches/restore', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  const saved = removed.get(branch);
  if (!saved) throw new Error(`'${branch}' can't be brought back (was the app restarted since it was removed?)`);
  await repo.restoreBranch(branch, saved.sha);
  removed.delete(branch);
  jobs.restore(saved.job);
  suggestions.restore(saved.ideas);
  prs.restore(saved.pr);
  broadcast({ type: 'graph' });
  res.json({ branch });
}));

// Ask Claude (read-only) for ideas for the next branches to make from `branch`.
app.post('/api/suggestions', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
  refuseWhileUpdating();
  const branches = await repo.branches();
  const defaultBranch = await repo.defaultBranch(branches);
  const { commits } = await repo.details(branch, null);
  const entry = await suggestions.start(branch, {
    defaultBranch,
    branches: branches.map((b) => b.name),
    tasks: Object.values(jobs.list()).map((j) => j.prompt.replace(/\s+/g, ' ').slice(0, 300)),
    commits: commits.map((c) => c.subject),
  });
  res.json({ entry });
}));

// Drop one idea from a branch's list.
app.post('/api/suggestions/dismiss', wrap(async (req, res) => {
  suggestions.remove(String(req.body.branch), String(req.body.id));
  res.json({ ok: true });
}));

// Chat with Claude about the project (read-only: nothing is built or changed).
app.post('/api/chat', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
  refuseWhileUpdating();
  const defaultBranch = await repo.defaultBranch(await repo.branches());
  res.json({ chat: await chat.send(req.body.text, branch, { defaultBranch }) });
}));

app.post('/api/chat/stop', wrap(async (_req, res) => {
  chat.stop();
  res.json({ chat: chat.view() });
}));

app.post('/api/chat/clear', wrap(async (_req, res) => {
  chat.reset();
  res.json({ chat: chat.view() });
}));

app.post('/api/merge', wrap(async (req, res) => {
  const { source, target } = req.body;
  if (!(await repo.branchExists(target))) {
    throw new Error(`'${target}' is a branch on the remote; changes can only be brought into branches here`);
  }
  if (jobs.isRunning(source)) throw new Error(`Claude is still working on '${source}'`);
  if (jobs.isRunning(target)) throw new Error(`Claude is still working on '${target}'`);
  const result = await repo.merge(source, target);
  if (result.status === 'clean') broadcast({ type: 'graph' });
  res.json(result);
}));

// Conflicting merge: let Claude resolve it on a fresh branch made from the target.
app.post('/api/resolve', wrap(async (req, res) => {
  const { source, target } = req.body;
  refuseWhileUpdating();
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

// ---- proposing a branch's changes on GitHub (a PR) ----------------------------------------------------------
// Send a branch to GitHub as a PR into the default branch. With `runApp`, the app also switches to run from that
// branch, and switches back to the default branch by itself once the PR has been accepted (merged).
app.post('/api/prs', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
  const defaultBranch = await repo.defaultBranch(await repo.branches());
  const pr = await prs.create({ branch, base: defaultBranch, title: req.body.title, body: req.body.body, runApp: !!req.body.runApp });
  let note = null;
  if (req.body.runApp) {
    if (!updater || !branchFile) {
      note = 'This copy of the app was not started with "npm run self-host", so it can\'t switch to run from the PR.';
      prs.setRunApp(branch, false);
    } else if (!(await canSwitchFrom(repoPath, branch))) {
      note = `${branch} was made before the app could switch branches, so the app keeps running from ${updateBranch}.`;
      prs.setRunApp(branch, false);
    } else {
      if (!(await canSwitchFrom(repoPath, branch, PR_FOLLOW_MARKER))) {
        note = `${branch} was made before the app could follow PRs, so it won't switch back to ${defaultBranch} by itself once the PR is accepted. Use "Back to ${defaultBranch}" in the top bar then.`;
      }
      if (updateBranch !== branch && !updater.pending) updater.request(branch);
    }
  }
  broadcast({ type: 'graph' });
  res.json({ pr: prs.get(branch) && { branch, ...prs.get(branch) }, note, update: await updateState() });
}));

// Send the newest commits on a branch to its open PR.
app.post('/api/prs/update', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
  const pr = await prs.sendUpdate(branch);
  broadcast({ type: 'graph' });
  res.json({ pr });
}));

// Stop (or start) following a PR with the app: whether to go back to the default branch once it is accepted.
app.post('/api/prs/run-app', wrap(async (req, res) => {
  const branch = String(req.body.branch ?? '');
  if (!prs.get(branch)) throw new Error(`'${branch}' has no PR`);
  prs.setRunApp(branch, !!req.body.runApp);
  broadcast({ type: 'graph' });
  res.json({ pr: { branch, ...prs.get(branch) } });
}));

// Ask GitHub now whether any PR has been accepted.
app.post('/api/prs/check', wrap(async (_req, res) => {
  const changed = await checkPrs();
  res.json({ changed, prs: prs.list() });
}));

let checkingPrs = null;
function checkPrs() {
  checkingPrs ??= prs.refresh().finally(() => {
    checkingPrs = null;
  });
  return checkingPrs;
}

// Text only a server that switches back by itself after a PR is accepted contains (see canSwitchFrom).
const PR_FOLLOW_MARKER = 'BRANCH_SPACE_FOLLOWS_PRS';
// A PR was accepted. If the app was running from its branch until then, go back to the default branch (brought up
// to date with GitHub first, so it has the accepted change).
prs.on('merged', async (pr) => { // BRANCH_SPACE_FOLLOWS_PRS
  if (!pr.runApp) return;
  prs.setRunApp(pr.branch, false);
  if (!updater || !branchFile) return;
  try {
    if (remote) await syncRemote().catch(() => null);
    else await fastForwardFromRemote(repoPath, pr.base);
  } catch {
    /* keep going: the app can still switch back, and "Update app" picks up the change later */
  }
  if (updateBranch === pr.branch && (!updater.pending || updater.target === pr.branch)) {
    console.log(`branch-space: the PR for ${pr.branch} was accepted; switching the app back to ${pr.base}`);
    updater.request(pr.base);
  } else if (updater.pending && updater.target === pr.branch) {
    updater.cancel(); // was still waiting to switch to the branch: no need any more
  }
  broadcast({ type: 'graph' });
});
prs.on('pr', () => broadcast({ type: 'graph' }));

const PR_CHECK_SECONDS = Number(process.env.PR_CHECK_SECONDS ?? 120);
if (PR_CHECK_SECONDS > 0) {
  const tick = () => {
    if (Object.values(prs.list()).some((p) => p.state === 'open')) {
      checkPrs().catch((err) => console.error(`branch-space: could not check PRs: ${err.message}`));
    }
  };
  setTimeout(tick, 5000);
  setInterval(tick, PR_CHECK_SECONDS * 1000);
}

// Get the latest branches from the remote the app was started with.
app.post('/api/sync', wrap(async (_req, res) => {
  if (!remote) throw new Error('This repository was opened from a folder, not from a remote address');
  const summary = await syncRemote();
  res.json({ summary });
}));

// Update the app to the latest version: restart now, or as soon as Claude has finished what it is doing.
app.post('/api/update', wrap(async (_req, res) => {
  if (!updater) throw new Error('This copy of the app was not started in a way that lets it update itself (see npm run self-host)');
  const check = await checkForUpdate(appDir, updateBranch);
  if (!check?.available) throw new Error('The app is already up to date');
  res.json({ update: { ...check, ...updater.request() } });
}));

// Run the app from another branch (or back on main): restart now, or as soon as Claude has finished.
app.post('/api/run-from', wrap(async (req, res) => {
  if (!updater || !branchFile) throw new Error('This copy of the app was not started in a way that lets it switch branches (see npm run self-host)');
  const branch = String(req.body.branch ?? '');
  if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
  if (branch === updateBranch) throw new Error(`The app is already running from ${branch}`);
  // Older branches can't switch back by themselves: say so before going there.
  if (!req.body.confirmed && !(await canSwitchFrom(repoPath, branch))) {
    return res.json({
      confirm:
        `${branch} was made before the app could switch branches, so once it runs from ${branch} there will be no button to come back. ` +
        'To come back, stop the app and run "npm run self-host" again. Switch anyway?',
    });
  }
  res.json({ update: { ...(await updateState()), ...updater.request(branch) } });
}));

// Close this project and go back to the start screen (only when started by the `branch-space` command).
const switchExitCode = Number(process.env.BRANCH_SPACE_SWITCH_EXIT_CODE) || null;
app.post('/api/switch-project', wrap(async (_req, res) => {
  if (!switchExitCode) throw new Error('This copy of the app was started for one project only. Start it with the branch-space command to switch projects.');
  refuseWhileUpdating();
  if (runningClaude()) throw new Error('Claude is still working in this project. Wait for it to finish (or stop it) before switching.');
  res.json({ closing: true });
  console.log('branch-space: closing the project, back to the start screen');
  setTimeout(() => process.exit(switchExitCode), 300);
}));

app.post('/api/update/cancel', wrap(async (_req, res) => {
  if (!updater) throw new Error('This copy of the app cannot update itself');
  res.json({ update: { ...(await updateState()), ...updater.cancel() } });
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

updater?.on('status', () => broadcast({ type: 'graph' }));

let lastPush = 0;
jobs.on('job', (job) => {
  if (job.status !== 'running') updater?.check();
  // Activity updates can be chatty; status changes always go out immediately.
  const now = Date.now();
  if (job.status !== 'running' || now - lastPush > 250) {
    lastPush = now;
    broadcast({ type: 'job', job });
  }
});

let lastIdeasPush = 0;
suggestions.on('suggestions', (entry) => {
  if (entry.status !== 'thinking') updater?.check();
  const now = Date.now();
  if (entry.status !== 'thinking' || now - lastIdeasPush > 250) {
    lastIdeasPush = now;
    broadcast({ type: 'suggestions', entry });
  }
});

let lastChatPush = 0;
chat.on('chat', (view) => {
  if (view.status !== 'thinking') updater?.check();
  const now = Date.now();
  if (view.status !== 'thinking' || now - lastChatPush > 250) {
    lastChatPush = now;
    broadcast({ type: 'chat', chat: view });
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
  console.log(`branch-space: ${remote ? `${remote.url} (clone at ${repoPath})` : repoPath}`);
  console.log(`  api   http://127.0.0.1:${PORT}`);
  console.log(`  data  ${dataDir}`);
});
