import './nodeVersion.js'; // first: a Node.js too old for Branch Space stops at once with a plain message
import { noteDefaultUpdateChoice, readUpdateChoice, saveUpdateChoice } from './selfupdate.js';
import express from 'express';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { fastForwardFromRemote } from './prs.js';
import {
  checkForUpdate,
  canSwitchFrom,
  describeTried,
  fetchRemoteBranch,
  isOwnRemoteBranch,
  othersCodeWarning,
  writeBranchFile,
  writeReopenFile,
  installedSource,
  fetchUpdates,
  startedVersion,
  Updater,
  restartWaitsFor,
  RESTART_EXIT_CODE,
} from './update.js';
import { isRemoteUrl } from './remote.js';
import { openProject, projectId, projectPath } from './project.js';
import { routeUpgrade } from './pty.js';
import { allowedHost, allowedHostsFrom, guardRequests } from './requestGuard.js';
import { proofFor, requireToken, tokenFrom, upgradeLoggedIn } from './loginToken.js';
import { loginLines, loginLinks, publicUrlFrom } from './publicUrl.js';
import { publicUrlRouter } from './publicUrlRoutes.js';
import { launcherRouter } from './launcher.js';
import { readRecent, rememberProject, STATE_DIR } from './projects.js';
import { isTestCopy, keepPrivate, TEST_COPY_NOTE } from './home.js';
import { currentCustomisation } from './customise.js';
import { BACK_SCRIPT, TRYING_UPDATE_NOTE, liveInstalled, myVersionState, switchBlocker } from './myversion.js';
import { fetchPr, prRef } from './review.js';
import { git } from './git.js';
import { Suggestions } from './contribute.js';
import { rateLimits, signInOf } from './limits.js';
import { accountEnv, accountsRouter, projectAccount, signInStatus, confirmAccount } from './accounts.js';
import { AccountWatch } from './accountWatch.js';
import { ClaudeLogin, claudeLoginRouter } from './claudeLogin.js';
import { setSignInListener } from './claude.js';
import { IssueReports, reportRouter } from './report.js';
import { GithubLogin, githubLoginRouter } from './githubLogin.js';
import { modelsRouter } from './models.js';
import { chatSettingsRouter } from './chatSettings.js';
import { gatherDetails, listPlaces } from './diagnostics.js';
import { LimitWatch, Notifier, notifyRouter } from './notify.js';
import { LeftoverPilot, leftoverRouter } from './leftover.js';
import { manifestHandler } from './homeScreen.js';
import { captureConsole, logFile, readLog } from './appLog.js';
import { stopBySignal } from './howItEnded.js';
import { LoginStart, loginStartRouter, startMethod } from './loginStart.js';
import { followDesktop } from './desktopEnv.js';
import { answerStop, endWork } from './stopApp.js';
import { noteRunning, runningNotes } from './running.js';
import { Resources } from './resources.js';
import { ensurePage, PAGE_HEADER, pageBuildReader, pageHtml } from './pageBuild.js';

// The Branch Space server. It can keep several projects open at once: each one is reached under /api/p/<id>/…
// (and live updates under /ws/<id>), and shown in the browser at /p/<id>/. The start screen (/) opens more.
//
//   node server/index.js [folder | git-url]      (or REPO=… ; PORT=… picks the port, 3001 by default)

// Everything the app saves (chats, commands and their variables, logs, Claude's copies of projects) is for the person
// alone: others using this computer can't look into Branch Space's folder (see keepPrivate and docs/security.md).
// (Before anything is written there, so a new folder is private from the start.)
let privateHome = null;
try {
  privateHome = keepPrivate(STATE_DIR);
} catch (err) {
  privateHome = err;
}

// Keep what the server prints in the app log (Settings → App → App log), unless the `branch-space` command or
// scripts/self-host.sh, which started it, write it there already (so a crash while starting is kept too).
if (process.env.BRANCH_SPACE_LOG_BY_PARENT !== '1') captureConsole({ source: 'server' });
if (privateHome === 'tightened') console.log(`branch-space: made ${STATE_DIR} private (only you can open it now)`);
else if (privateHome instanceof Error) console.error(`branch-space: couldn't make ${STATE_DIR} private: ${privateHome.message}`);

// Started at login, before the desktop was there: take over its settings once it is, so windows can open on it (see
// desktopEnv.js; a Mac starts it once the desktop is there). Nothing started from here inherits that this one was
// started at login.
if (process.env.BRANCH_SPACE_STARTED === 'login' && process.platform === 'linux') followDesktop();
delete process.env.BRANCH_SPACE_STARTED;

const repoArg = process.env.REPO || process.argv[2] || '';
const PORT = Number(process.env.PORT || 3001);
const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** id -> open project (see server/project.js) */
const projects = new Map();
/** id -> what the project was opened from (folder or git URL), to open it again after a restart */
const targets = new Map();
/** id -> promise of the project while it is being opened */
const opening = new Map();
let home = null; // the project the server was started with

// ---- updating the app itself ------------------------------------------------------------------------------
// Two ways the app can update itself:
//
// - Started by scripts/self-host.sh: the script sets BRANCH_SPACE_UPDATE_BRANCH (the branch the app runs from) and
//   BRANCH_SPACE_BRANCH_FILE. When the server exits with RESTART_EXIT_CODE, it reads the branch to run from in that
//   file, moves its pinned copy to the latest version of it, rebuilds it and starts the server again. Only the
//   project the server was started with (Branch Space's own repository) can switch which branch the app runs from.
// - Started by the `branch-space` command (bin/branch-space.js sets BRANCH_SPACE_SUPERVISED and
//   BRANCH_SPACE_REOPEN_FILE): the app follows the branch its installed copy is on, as it is on GitHub. Before
//   exiting with RESTART_EXIT_CODE the server writes the open projects to the reopen file; the command then pulls,
//   runs scripts/install.sh (going back to the previous version if that fails) and starts the server again on them.
//
// BRANCH_SPACE_UPDATE_NOTE says why the last switch or update didn't happen, if it didn't. Updating restarts every
// open project.
//
// The installed copy can also run from the person's customised version ("Use my version" in the customised project,
// see customise.js and myversion.js), and go back to the official version. The `branch-space` command does the
// switching while the server is stopped; it sets BRANCH_SPACE_SWITCHES_VERSIONS when it knows how. While a customised
// version runs, "Update app" brings in the official version's changes on top of it.
//
// "Try this branch" is one feature in both setups (BRANCH_SPACE_TRIES_BRANCHES):
// - In the customised copy's project (installed copy): the `branch-space` command switches to that branch of the
//   customisation (action 'try', see myversion.js), and back to the person's version or the official one.
// - In the app's own project (self-host): the app runs from that branch; also from a branch only on GitHub or an open
//   PR (downloaded first), when the script says it can (BRANCH_SPACE_TRIES_REFS). Someone else's code gets a warning
//   first. When a tried PR is accepted or closed, the page offers to go back to the main line.
//
// A test copy (started with `branch-space --home <folder>`, see home.js) does none of this: it shares the installed
// app with the person's main Branch Space, so it never updates the app, switches its version or tries a branch.
const testCopy = isTestCopy(STATE_DIR);
function refuseInTestCopy() {
  if (testCopy) throw new Error(TEST_COPY_NOTE);
}
const updateBranch = process.env.BRANCH_SPACE_UPDATE_BRANCH || null;
const branchFile = process.env.BRANCH_SPACE_BRANCH_FILE || null;
const updateNote = process.env.BRANCH_SPACE_UPDATE_NOTE || null;
const reopenFile = process.env.BRANCH_SPACE_REOPEN_FILE || null;
// scripts/self-host.sh can run from a downloaded branch or PR (a full ref in the branch file).
const triesRefs = process.env.BRANCH_SPACE_TRIES_REFS === '1';
// What the self-hosted app runs from, in words: { kind: 'branch' | 'remote' | 'pr', ref, label, branch, number }.
const tried = describeTried(updateBranch);
// Text only a server that knows it is trying a branch of the customisation (and can go back) contains.
const TRY_MARKER = 'BRANCH_SPACE_TRIES_BRANCHES';
// The installed copy: { branch, remote } it follows (e.g. main on origin, i.e. GitHub), when it can update itself.
const installed = !testCopy && !updateBranch && process.env.BRANCH_SPACE_SUPERVISED === '1' && reopenFile
  ? await installedSource(appDir).catch(() => null)
  : null;
const followBranch = testCopy ? null : updateBranch ?? installed?.branch ?? null;
// The `branch-space` command can switch the installed copy to the customised version and back.
const switchesVersions = !!installed && process.env.BRANCH_SPACE_SWITCHES_VERSIONS === '1';
// The version this server started with. Updates are compared with it, not with the copy on disk: after
// `branch-space --update` in a terminal, the disk has the new version while the app still runs the old one.
const runningVersion = followBranch ? await startedVersion(appDir).catch(() => null) : null;
// The version this server runs, whether or not it can update itself ("Customise Branch Space" starts from it).
const appVersion = runningVersion ?? (await startedVersion(appDir).catch(() => null));
// "Releases only" (Settings → App updates, the default) applies to the installed copy: it then moves from release to
// release. The default is written down too, for a `branch-space` command still running older code.
if (installed) {
  try {
    noteDefaultUpdateChoice();
  } catch (err) {
    console.error(`branch-space: couldn't save how the app updates: ${err.message}`);
  }
}
const releasesOnly = () => !!installed && readUpdateChoice().releasesOnly;
const checkUpdate = () =>
  checkForUpdate(appDir, followBranch, { remote: installed?.remote ?? null, running: installed ? runningVersion : null, releasesOnly: releasesOnly() });
// Whether the restart should download the latest version first (false: it is installed on disk already).
let downloadOnRestart = true;
// What a restart for an update waits for in every open project: Claude's work, and the jobs running in the Console.
const waitingFor = () => restartWaitsFor(projects.values());
const updater = followBranch
  ? new Updater({
      isBusy: () => {
        const w = waitingFor();
        return w.claude + w.commands > 0;
      },
      waitingFor,
      restart: (target, action) => {
        if (target && branchFile) writeBranchFile(branchFile, target);
        if (installed) {
          // Open the same projects after the restart, the one the app was started with first.
          const order = [...projects.values()].sort((a, b) => (a === home ? -1 : b === home ? 1 : 0));
          const custom = action === 'mine' || action === 'try' ? currentCustomisation() : null;
          writeReopenFile(reopenFile, order.map((p) => targets.get(p.id) ?? p.path), {
            download: downloadOnRestart,
            action,
            customisation: custom && { path: custom.path, branch: custom.branch || 'main' },
            tryBranch: action === 'try' ? target : null,
          });
        }
        console.log(
          action === 'mine' ? 'branch-space: restarting to run your customised version'
          : action === 'official' ? 'branch-space: restarting to go back to the official version'
          : action === 'try' ? `branch-space: restarting to try ${target}`
          : target ? `branch-space: restarting to try ${describeTried(target).label}`
          : installed && !downloadOnRestart ? 'branch-space: restarting to use the new version'
          : 'branch-space: restarting to update the app',
        );
        // Let the last job records be saved and the 'restarting' message reach the browsers first.
        setTimeout(() => stopping || process.exit(RESTART_EXIT_CODE), 500);
      },
    })
  : null;
// The installed copy asks GitHub for a newer version now and then (and whenever someone presses "Update app").
const FETCH_MINUTES = Number(process.env.BRANCH_SPACE_UPDATE_CHECK_MINUTES ?? 15);
let lastFetch = Promise.resolve(false);
// What myVersion() last worked out (see below); forgotten when something it depends on may have changed.
let myVersionCache = { at: 0, value: null };
const forgetMyVersion = () => (myVersionCache = { at: 0, value: null });
function fetchLatest() {
  if (installed) lastFetch = fetchUpdates(appDir, installed, { tags: releasesOnly() }).catch(() => false).finally(forgetMyVersion);
  return lastFetch;
}
if (installed && FETCH_MINUTES > 0) {
  fetchLatest().then((ok) => ok && updater.emit('status', updater.status()));
  setInterval(() => fetchLatest().then((ok) => ok && updater.emit('status', updater.status())), FETCH_MINUTES * 60000).unref();
}
// Notice soon when `branch-space --update` installed a new version while the app runs (only looks at the disk), or
// changed how the app updates (`--every-change`, `--releases-only`): the choice is read afresh each time, but open
// pages only ask again when told, and releases only needs the tags fetched.
let lastChoice = releasesOnly();
if (installed) {
  let lastOnDisk = runningVersion;
  setInterval(async () => {
    const now = await startedVersion(appDir).catch(() => null);
    const choice = releasesOnly();
    if (choice !== lastChoice) {
      lastChoice = choice;
      await fetchLatest();
      updater.emit('status', updater.status());
    } else if (now && now !== lastOnDisk) {
      updater.emit('status', updater.status());
    }
    if (now) lastOnDisk = now;
  }, 20000).unref();
}
/**
 * How the app stands with the person's customised version (see myversion.js), for the page showing `project`:
 * { running, canSwitch, isCustomisation, newer, accepted, clash, backScript, trying }, or null when it doesn't apply.
 * `trying` is myversion.js's triedState while a branch of the customisation is being tried.
 * Worked out with git commands that wait for each other, so it is kept for a few seconds.
 */
function myVersion(project) {
  if (!installed) return null;
  if (Date.now() - myVersionCache.at > 5000) {
    let value = null;
    try {
      const custom = currentCustomisation();
      const state = myVersionState(appDir, { customPath: custom?.path ?? null, customBranch: custom?.branch || 'main', releasesOnly: releasesOnly() });
      value = state && {
        ...state,
        customisationPath: custom?.path ?? null,
        blocked: { switch: switchRefusal('switching versions'), back: switchRefusal('going back', { back: true }) },
      };
    } catch {
      value = null;
    }
    myVersionCache = { at: Date.now(), value };
  }
  const v = myVersionCache.value;
  if (!v || (!v.running && !v.customisationPath)) return null;
  return {
    running: v.running,
    canSwitch: switchesVersions,
    isCustomisation: !!project && !!v.customisationPath && project.path === v.customisationPath,
    customisationPath: v.customisationPath,
    newer: v.newer,
    accepted: v.accepted,
    clash: v.clash,
    trying: v.trying ?? null,
    // Why the buttons that switch the app (`switch`: use my version, try a branch, back to my version) or go back to the
    // official version (`back`) don't work now, or null: the app runs from a project folder, or it has uncommitted changes.
    blocked: v.blocked,
    backScript: path.join(STATE_DIR, BACK_SCRIPT),
  };
}

/**
 * Why the installed copy can't be switched now (see switchBlocker in myversion.js), or null. Looks at the projects open
 * now; `back` is going back to the official version, which a project folder doesn't stop.
 */
const switchRefusal = (doing, { back = false } = {}) =>
  installed ? switchBlocker(appDir, { stateDir: STATE_DIR, openProjects: [...projects.values()].map((p) => p.path), doing, back }) : null;

const CLASH_TEXT =
  'The latest official Branch Space changes some of the same things as your customisation, so the two can\'t be combined ' +
  'by themselves. Open your customised copy and ask Claude to bring in the latest official Branch Space and sort out where ' +
  'it clashes with your changes; then press "Use my latest version" there.';

async function updateState(project) {
  if (!updater) return null;
  const check = await checkUpdate().catch(() => null);
  const status = updater.status();
  const waiting = waitingFor();
  return check && {
    branch: followBranch,
    from: installed ? 'github' : 'local',
    customised: !!liveInstalled(appDir, installed, STATE_DIR)?.customised,
    // Trying a branch of the customisation (installed copy): "Update app" waits until the person goes back.
    trying: !!liveInstalled(appDir, installed, STATE_DIR)?.trying,
    canSwitch: !!branchFile && project === home,
    // The installed copy can update to every change or to releases only (Settings → App updates).
    canChooseReleases: !!installed,
    // Self-host: can try branches only on GitHub, and PRs.
    canTryRefs: !!branchFile && project === home && triesRefs,
    // Self-host: what the app runs from ({ kind, label, branch, number, prState, merged }).
    tried: tried && { ...tried, ...triedNews },
    note: updateNote,
    // What a restart waits for: Claude's work (`busy`) and the jobs running in the Console.
    busy: waiting.claude,
    consoles: { commands: waiting.commands },
    ...check,
    ...status,
    targetLabel: status.target && status.action !== 'try' ? describeTried(status.target).label : status.target,
  };
}
// `branch-space --stop` was asked for (see "stopping" below), or a signal ends the server.
let stopping = false;
// Ended from outside (Ctrl-C, the terminal closed, logging out): say so in the app log, unless the `branch-space`
// command started this server (it says so itself), then end as the signal would have (see howItEnded.js). No update
// restart starts after this. The Console's commands and handed-over RUN-AFTER commands run in their own process group,
// which the signal doesn't reach, so they are ended too (SIGTERM now, SIGKILL 2 seconds later; see endTrackedGroups).
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    stopping = true;
    // The picture's git answers learnt in the last few seconds are written first (see gitAnswers.js).
    for (const project of projects.values()) {
      try {
        project.keepGitAnswers?.();
      } catch {
        /* stop all the same */
      }
    }
    stopBySignal(sig, { supervised: process.env.BRANCH_SPACE_SUPERVISED === '1' });
  });
}
function refuseWhileUpdating() {
  if (stopping) throw new Error('Branch Space is stopping, so nothing new is started.');
  if (updater?.pending) throw new Error('The app is waiting to restart for an update. Cancel the update to start something new.');
}

// Text only a server that switches back by itself after a PR is accepted contains (see canSwitchFrom).
const PR_FOLLOW_MARKER = 'BRANCH_SPACE_FOLLOWS_PRS';

/** A PR was created with "run the app from this branch until it is accepted". Returns a note, if any. */
async function runAppFromPr(project, { branch, defaultBranch }) {
  if (!updater || !branchFile || project !== home) {
    project.prs.setRunApp(branch, false);
    return project === home || !updater
      ? 'This copy of the app was not started with "npm run self-host", so it can\'t try the PR\'s branch.'
      : 'The app can only try branches of its own project.';
  }
  if (!(await canSwitchFrom(project.path, branch))) {
    project.prs.setRunApp(branch, false);
    return `${branch} was made before the app could switch branches, so the app keeps running from ${tried?.label ?? updateBranch}.`;
  }
  let note = null;
  if (!(await canSwitchFrom(project.path, branch, PR_FOLLOW_MARKER))) {
    note = `${branch} was made before the app could follow PRs, so it won't switch back to ${defaultBranch} by itself once the PR is accepted. Use "Back to ${defaultBranch}" in the top bar then.`;
  }
  if (updateBranch !== branch && !updater.pending) updater.request(branch);
  return note;
}

// ---- trying a branch or a PR -----------------------------------------------------------------------------------
// What has been found out about what the self-hosted app tries: { prState } for a PR ('open' | 'merged' | 'closed'),
// { merged } for a branch here that is in the main line now.
let triedNews = {};

/**
 * Self-host: find out how what the app tries stands, and download it again if it changed on GitHub (so "Update app"
 * offers the newer version). Run now and then, and when someone checks for updates.
 */
async function refreshTried() {
  if (!tried || !home || !updater || !branchFile) return;
  const before = JSON.stringify(triedNews);
  try {
    if (tried.kind === 'pr') {
      const status = await home.githubOverview.prStatus(tried.number);
      const have = (await git(['rev-parse', '--verify', '-q', `${prRef(tried.number)}^{commit}`], { cwd: home.path, allowFail: true })).stdout.trim();
      if (status.state === 'open' && status.headSha && status.headSha !== have) await fetchPr(home.repo, tried.number, {});
      if (status.state === 'merged' && triedNews.prState !== 'merged' && status.base) {
        // Bring the main line up to date, so going back to it has the accepted change.
        await fastForwardFromRemote(home.path, status.base).catch(() => false);
      }
      triedNews = { prState: status.state, base: status.base };
    } else if (tried.kind === 'remote') {
      await fetchRemoteBranch(home.path, tried.branch).catch(() => null);
    } else {
      const main = await home.repo.defaultBranch(await home.repo.branches());
      const r = await git(['merge-base', '--is-ancestor', tried.ref, `refs/heads/${main}`], { cwd: home.path, allowFail: true });
      triedNews = { merged: tried.branch !== main && r.code === 0 };
    }
  } catch {
    /* GitHub not reachable now: try again later */
  }
  if (JSON.stringify(triedNews) !== before) updater.emit('status', updater.status());
}

/** Ask the page to confirm first (`confirm`), or to warn about someone else's code (`warning`). */
const ask = (res, body) => res.json(body);

/**
 * Self-host "Try this branch": `body` is { branch } (a branch here, or one only on GitHub such as "origin/feature-x")
 * or { pr } (an open PR's number). Someone else's code needs `trusted`; an older branch needs `confirmed`.
 */
async function trySelfHosted(project, body, res) {
  const pr = body.pr != null ? Number(body.pr) : null;
  const name = String(body.branch ?? '');
  let ref;
  let label;
  let warning = null;
  const needsScript = () => {
    if (!triesRefs) {
      throw new Error('Close Branch Space (Ctrl-C where it runs, or branch-space --stop) and start it again with "npm run self-host" first: the one running now was started before it could try PRs and branches from GitHub.');
    }
  };
  if (pr != null) {
    if (!Number.isInteger(pr) || pr <= 0) throw new Error('That is not a PR number');
    needsScript();
    const { pr: info, viewer } = await project.githubOverview.prForReview(pr);
    if (info.state !== 'open') throw new Error(`PR #${pr} is ${info.state === 'merged' ? 'accepted already' : 'closed'}, so there is nothing to try.`);
    // The PR's newest code, downloaded again (the same as reviews use).
    const got = await fetchPr(project.repo, pr, { branch: info.fromFork ? null : info.branch });
    ref = got.head;
    label = `PR #${pr}`;
    const own = !info.fromFork && !!viewer && info.author === viewer;
    if (!own) warning = othersCodeWarning({ label, author: info.author, pr });
  } else if (name && (await project.repo.branchExists(name))) {
    ref = name;
    label = name;
  } else if (name.includes('/')) {
    needsScript();
    ref = await fetchRemoteBranch(project.path, name);
    label = name;
    if (!(await isOwnRemoteBranch(project.path, name))) warning = othersCodeWarning({ label });
  } else {
    throw new Error(`There is no branch called '${name}'`);
  }
  if (ref === updateBranch) {
    // Trying it already: a newer version was downloaded, so restart with it if there is one.
    const check = await checkUpdate().catch(() => null);
    if (!check?.available) throw new Error(`The app is already trying ${label}`);
    return res.json({ update: { ...(await updateState(project)), ...updater.request(ref) } });
  }
  if (warning && !body.trusted) return ask(res, { warning, review: pr });
  // Older branches can't switch back by themselves: say so before going there.
  if (!body.confirmed && !(await canSwitchFrom(project.path, ref))) {
    return ask(res, {
      confirm:
        `${label} was made before the app could switch branches, so once it runs from ${label} there will be no button to come back. ` +
        'To come back, stop the app and run "npm run self-host" again. Try it anyway?',
    });
  }
  res.json({ update: { ...(await updateState(project)), ...updater.request(ref) } });
}

/** Installed copy, in the customised copy's project: "Try this branch" switches to that branch of the customisation. */
async function tryCustomBranch(project, body, res) {
  if (!switchesVersions) {
    throw new Error('Close Branch Space (Ctrl-C where it runs, or branch-space --stop) and start it again with the branch-space command first: the one running now was started before it could do this.');
  }
  const refusal = switchRefusal('trying a branch');
  if (refusal) throw new Error(refusal);
  const custom = currentCustomisation();
  const branch = String(body.branch ?? '');
  if (!(await project.repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' here`);
  if (branch === (custom.branch || 'main')) throw new Error(`${branch} is your version's main line: use "Use my version" for it.`);
  forgetMyVersion();
  const state = myVersion(project);
  if (state?.trying?.branch === branch && !state.trying.newer) throw new Error(`The app is already trying ${branch}.`);
  if (!body.confirmed && !(await canSwitchFrom(custom.path, branch, TRY_MARKER))) {
    return ask(res, {
      confirm:
        `${branch} was made from an older Branch Space, which doesn't know it is being tried, so there will be no button to come back. ` +
        `To come back later, close Branch Space and run "branch-space --official" in a terminal. Try it anyway?`,
    });
  }
  downloadOnRestart = true;
  res.json({ update: { ...(await updateState(project)), ...updater.request(branch, 'try') }, myVersion: myVersion(project) });
}

/** "Try this branch" for `project`, in whichever way this copy of the app can. */
async function tryHere(project, body, res) { // BRANCH_SPACE_TRIES_BRANCHES
  refuseInTestCopy();
  if (updater && branchFile && project === home) return trySelfHosted(project, body, res);
  const custom = currentCustomisation();
  if (updater && installed && custom && project.path === custom.path) return tryCustomBranch(project, body, res);
  throw new Error(
    'Branches can be tried in your customised copy of Branch Space (or in Branch Space\'s own project when it was started with "npm run self-host").',
  );
}

/** Give the app's own project the routes and behaviour for switching which branch the app runs from. */
function addSelfHostRoutes(project) {
  // A PR was accepted. If the app was running from its branch until then, go back to the default branch (brought up
  // to date with GitHub first, so it has the accepted change).
  project.prs.on('merged', async (pr) => { // BRANCH_SPACE_FOLLOWS_PRS
    if (!pr.runApp) return;
    project.prs.setRunApp(pr.branch, false);
    if (!updater || !branchFile) return;
    try {
      if (project.remoteUrl) await project.syncRemote().catch(() => null);
      else await fastForwardFromRemote(project.path, pr.base);
    } catch {
      /* keep going: the app can still switch back, and "Update app" picks up the change later */
    }
    if (updateBranch === pr.branch && (!updater.pending || updater.target === pr.branch)) {
      console.log(`branch-space: the PR for ${pr.branch} was accepted; switching the app back to ${pr.base}`);
      updater.request(pr.base);
    } else if (updater.pending && updater.target === pr.branch) {
      updater.cancel(); // was still waiting to switch to the branch: no need any more
    }
    project.broadcast({ type: 'graph' });
  });

  // Try another branch (or go back to main): restart now, or as soon as Claude has finished. ("/try" does the same.)
  project.router.post('/run-from', wrap(async (req, res) => {
    refuseInTestCopy();
    if (!updater || !branchFile) throw new Error('This copy of the app was not started in a way that lets it switch branches (see npm run self-host)');
    await trySelfHosted(project, req.body, res);
  }));

  // Follow what the app tries: a PR accepted or closed, a branch merged, newer code on GitHub.
  if (tried) {
    refreshTried();
    setInterval(refreshTried, Number(process.env.PR_CHECK_SECONDS ?? 120) * 1000).unref();
  }
}

// ---- suggesting branches of the customisation (or all of it) to the official Branch Space (see contribute.js) -----
const suggestions = new Suggestions();
// Pages show the suggestion's state: tell them when it changes. Look at it now and then even when no page asks.
suggestions.on('change', () => {
  for (const p of projects.values()) p.broadcast({ type: 'graph' });
});
setInterval(() => suggestions.view(), 60_000).unref();

/**
 * For the page showing `project`: { isCustomisation, suggestion, suggestions } when it is the customised copy of
 * Branch Space, a branch of it is being tried or a suggestion is being followed, else null. `suggestions` are the
 * records in contribute.js (asked about again now and then), each with `mine` (sent from the customisation in
 * progress) and `included` (an accepted one has reached the Branch Space running here: 'running', or 'update' when
 * the next update brings it); `suggestion` is the whole main line's.
 */
async function customisationState(project) {
  const custom = currentCustomisation();
  const isCustomisation = !!custom && !!project && project.path === custom.path;
  const all = suggestions.viewAll();
  if (!isCustomisation && !all.length && !(custom && liveInstalled(appDir, installed, STATE_DIR)?.trying)) return null;
  const officialRef = installed?.remote && followBranch ? `refs/remotes/${installed.remote}/${followBranch}` : null;
  const list = await Promise.all(all.map(async (r) => ({
    ...r,
    mine: !!custom && r.customisationPath === custom.path,
    included: installed ? await suggestions.includedIn(r, { appDir, running: runningVersion, officialRef, releasesOnly: releasesOnly() }).catch(() => null) : null,
  })));
  return { isCustomisation, suggestion: list.findLast((r) => !r.branch) ?? null, suggestions: list };
}

// ---- notifications (Settings → Notifications, see notify.js) ------------------------------------------------------
// Events in every open project go to every open page (browser notifications) and, when set up, as phone alerts.
const notifier = new Notifier();
// Claude's usage limit belongs to a Claude account: "used up" and "can work again" are said once per account.
const limitWatch = new LimitWatch(notifier, {
  describe: (accountId) => {
    const using = [...projects.values()].filter((p) => projectAccount(p.path).id === accountId);
    const account = using.length ? projectAccount(using[0].path) : null;
    return {
      name: accountId !== 'default' ? account?.name ?? null : null,
      projects: using.map((p) => ({ id: p.id, name: p.name })),
    };
  },
});

// Whether the Claude accounts the open projects use are signed in, and until when (see accountWatch.js): the person is
// told before a sign-in ends; once it has, autopilot waits in the projects using it and carries on after signing in.
const usingAccount = (id) => [...projects.values()].filter((p) => projectAccount(p.path).id === id);
const accountWatch = new AccountWatch({
  accounts: () => [...new Map([...projects.values()].map((p) => projectAccount(p.path)).map((a) => [a.id, a])).values()],
  status: signInStatus,
  notify: (event) => notifier.notify(event),
  describe: (id) => ({ projects: usingAccount(id).map((p) => ({ id: p.id, name: p.name })) }),
});
accountWatch.on('out', (account) => { for (const p of usingAccount(account.id)) p.accountSignedOut(account); });
accountWatch.on('in', (account) => { for (const p of usingAccount(account.id)) p.accountSignedIn(); });
accountWatch.on('change', (account) => { for (const p of usingAccount(account.id)) p.broadcast({ type: 'account', account: accountState(p).account }); });
setSignInListener({
  refused: (account, startedAt) => accountWatch.refused(account, startedAt),
  worked: (account, startedAt) => accountWatch.worked(account, startedAt),
});
/** Tell `project` how its account's sign-in stands, if that is known: autopilot waits while it is signed out. */
function tellSignIn(project) {
  const account = projectAccount(project.path);
  const { signedIn } = accountWatch.view(account.id);
  if (signedIn) project.accountSignedIn();
  else if (signedIn === false) project.accountSignedOut(account);
  else accountWatch.tick().catch(() => {});
}
accountWatch.start();

// ---- the computer's resources (memory, CPU, graphics card; see resources.js) ------------------------------------
// The same computer for every project: one reader, reading only while some page is open, its numbers sent to every
// open page (the Console's strip) and given to Claude in the chats with each message.
const resources = new Resources({ active: () => [...projects.values()].some((p) => p.clientCount() > 0) });
resources.on('update', (r) => {
  for (const p of projects.values()) if (p.clientCount() > 0) p.broadcast({ type: 'resources', resources: r });
});
resources.start();

// ---- opening and closing projects ---------------------------------------------------------------------------
const summaries = () => [...projects.values()].map((p) => p.summary());

/** Open the project in `target` (a folder or a git URL), or return it if it is open already. */
async function open(target, { dataDir, cloneDir, remember = false } = {}) {
  const id = projectId(projectPath(target, { cloneDir }));
  if (projects.has(id)) return projects.get(id);
  if (!opening.has(id)) {
    const promise = (async () => {
      const project = await openProject(target, {
        dataDir,
        cloneDir,
        refuseWhileUpdating,
        onBusyChange: () => updater?.check(),
        appState: async () => ({
          update: await updateState(project),
          myVersion: myVersion(project),
          // A test copy (--home): the page says why updating and switching versions aren't there.
          testCopy: testCopy ? { home: STATE_DIR } : null,
          customisation: await customisationState(project),
          projects: summaries(),
          ...accountState(project),
        }),
        onPrCreated: (info) => runAppFromPr(project, info),
        openProjectAt: (folder) => [...projects.values()].find((p) => p.path === path.resolve(folder)) ?? null,
        // A task added to the wrong project by mistake can be sent to another open one.
        otherProjects: () => summaries().filter((p) => p.id !== id).map((p) => ({ id: p.id, name: p.name })),
        projectById: (other) => projects.get(other) ?? null,
        notify: (event) => notifier.notify(event),
        // (Work begun before the person signed in again may end only now: autopilot needn't wait for a sign-in then.)
        signedOutWork: () => setTimeout(() => { const p = projects.get(id); if (p) tellSignIn(p); }, 0),
        limitHit: (resetsAt, model) => limitWatch.hit(projectAccount(projectPath(target, { cloneDir })).id, resetsAt, model),
        // The limits of the account this project uses: planning skips a model whose own limit is used up.
        limits: () => accountState({ path: projectPath(target, { cloneDir }) }).limits,
        // The computer's memory, CPU and graphics card right now (Claude in the chat is told them with each message).
        resources: () => resources.fresh(),
      });
      projects.set(project.id, project);
      // "Try this branch" (and "Try this PR"): see tryHere.
      project.router.post('/try', wrap((req, res) => tryHere(project, req.body ?? {}, res)));
      // Projects that use this one (linked projects) redraw when it changes.
      project.onChange(() => {
        for (const other of projects.values()) if (other !== project && other.links.has(project.path)) other.broadcast({ type: 'graph', linked: true });
      });
      targets.set(project.id, target);
      tellSignIn(project); // (autopilot may still be waiting for a sign-in from before the app restarted)
      if (remember && !isRemoteUrl(target)) rememberProject(project.path);
      console.log(`branch-space: opened ${project.remoteUrl ? `${project.remoteUrl} (clone at ${project.path})` : project.path}`);
      console.log(`  page  http://127.0.0.1:${PORT}/p/${project.id}/`);
      console.log(`  data  ${project.dataDir}`);
      announceProjects();
      return project;
    })().finally(() => opening.delete(id));
    opening.set(id, promise);
  }
  return opening.get(id);
}

function close(project) {
  if (project.busyCount() > 0) {
    throw new Error(`Claude is still working in ${project.name}. Wait for it to finish (or stop it) before closing it.`);
  }
  if (project === home && updater && updateBranch) {
    throw new Error(`${project.name} is the app's own project and stays open while the app runs from it.`);
  }
  project.close();
  projects.delete(project.id);
  targets.delete(project.id);
  console.log(`branch-space: closed ${project.path}`);
  announceProjects();
}

// Claude's usage limits belong to a Claude account (see accounts.js): show each account's newest on the pages of the
// projects that use it.
rateLimits.useDir(STATE_DIR);
rateLimits.on('change', (accountId, limits) => {
  for (const p of projects.values()) if (projectAccount(p.path).id === accountId) p.broadcast({ type: 'limits', limits: accountState(p).limits });
  limitWatch.report(accountId, limits);
});

/**
 * For a project's page: the Claude account it uses ({ id, name }) and that account's usage limits, as long as they
 * were reported by the subscription the account is signed in to now (not one it, or the app, used before).
 */
function accountState(project) {
  const account = projectAccount(project.path);
  const who = signInOf({ ...process.env, ...accountEnv(account) });
  return { account: { id: account.id, name: account.name, ...accountWatch.view(account.id) }, limits: rateLimits.get(account.id, who) };
}

/** Tell every open page which projects are open and which are busy (for the project switcher). */
let lastAnnounced = '';
function announceProjects() {
  const list = summaries();
  lastAnnounced = JSON.stringify(list);
  for (const p of projects.values()) p.broadcast({ type: 'projects', projects: list });
}
// Busy indicators change as Claude starts and finishes work in any project.
setInterval(() => {
  if (JSON.stringify(summaries()) !== lastAnnounced) announceProjects();
}, 2000).unref();

/** A project that was open before (e.g. before the app restarted), found by its id among the recent ones. */
function findRecent(id) {
  return readRecent().find((e) => projectId(e.path) === id)?.path ?? null;
}

// ---- routes -------------------------------------------------------------------------------------------------
const app = express();
// Only Branch Space's own page, at an address of this computer, is answered (see requestGuard.js and docs/security.md):
// another web site open in the browser can't make it run anything, also not by pointing a name of its own at 127.0.0.1.
const hosts = allowedHostsFrom(STATE_DIR);
app.use(guardRequests(STATE_DIR, { hosts }));
// And only for whoever has the login token in <home>/token (see loginToken.js): other user accounts on this computer can
// reach 127.0.0.1 too. (Made now, so the address printed below has it.)
const tokens = tokenFrom(STATE_DIR);
tokens.current();
// The address other devices reach this at, if the person set one (see publicUrl.js): its host is answered to too, see allowedHostsFrom.
const publicUrl = publicUrlFrom(STATE_DIR);
app.use(requireToken(tokens, { port: PORT }));
// (Room for a long list of ticked files, see the Console's "Also delete files".)
app.use(express.json({ limit: '1mb' }));
// Each answer names the page build served now, so pages left open since before an update reload (see pageBuild.js).
const servedPageBuild = pageBuildReader(path.join(appDir, 'dist'));
app.use('/api', (_req, res, next) => {
  const id = servedPageBuild();
  if (id) res.set(PAGE_HEADER, id);
  next();
});

function wrap(fn) {
  return (req, res) =>
    fn(req, res).catch((err) => {
      console.error(`${req.method} ${req.originalUrl} failed:`, err);
      res.status(400).json({ error: err.message });
    });
}

// Lets the `branch-space` command (and the pages) tell that Branch Space runs on this port, and what is open.
// home: the folder this Branch Space keeps everything in; the command only opens projects in one with the same folder.
// Answered without the login token too (the command asks before it knows whose copy this is), but then without the
// projects. `login`: it needs the token; `proof`: the answer to ?challenge=…, showing it knows the token (see proofFor).
app.get('/api/hello', (req, res) => {
  const challenge = typeof req.query.challenge === 'string' ? req.query.challenge.slice(0, 200) : '';
  res.json({
    app: 'branch-space', mode: 'host', home: STATE_DIR, testCopy, login: true,
    ...(challenge ? { proof: proofFor(tokens.current(), challenge, PORT) } : {}),
    ...(req.loggedIn ? { projects: summaries() } : {}),
  });
});

app.get('/api/projects', (_req, res) => res.json({ projects: summaries() }));

// Open a project (used by the `branch-space` command when Branch Space is already running).
app.post('/api/projects/open', wrap(async (req, res) => {
  const target = String(req.body.target ?? '');
  if (!target) throw new Error('Which project? Give a folder or a repository address.');
  const project = await open(target, { remember: true });
  res.json({ opened: { id: project.id, name: project.name } });
}));

// A page shows a project that isn't open (any more), e.g. after the app restarted: open it again.
app.post('/api/projects/reopen', wrap(async (req, res) => {
  const id = String(req.body.id ?? '');
  if (projects.has(id)) return res.json({ opened: { id, name: projects.get(id).name } });
  if (opening.has(id)) {
    // Still being opened again after a restart.
    const project = await opening.get(id);
    return res.json({ opened: { id: project.id, name: project.name } });
  }
  const found = findRecent(id);
  if (!found) throw new Error("This project isn't open, and Branch Space doesn't remember where it is. Open it from the start screen.");
  const project = await open(found);
  res.json({ opened: { id: project.id, name: project.name } });
}));

app.post('/api/p/:id/close', wrap(async (req, res) => {
  const project = projects.get(req.params.id);
  if (!project) return res.json({ closed: true });
  close(project);
  res.json({ closed: true });
}));

app.use('/api/p/:id', (req, res, next) => {
  const project = projects.get(req.params.id);
  if (!project) return res.status(404).json({ error: "This project isn't open", notOpen: true });
  project.router(req, res, next);
});

app.use('/api/launcher', launcherRouter({
  openFolder: async (folder) => {
    const project = await open(folder, { remember: true });
    return { id: project.id, name: project.name };
  },
  openProjects: summaries,
  // "Customise Branch Space" copies the code of the version running now (never changing the folder it runs from).
  customise: { appDir, version: appVersion, fallbackBranch: updateBranch ?? 'main' },
  suggestions,
  // With `stopWork` (the customised copy is being thrown away), Claude's work there is stopped first.
  closeFolder: async (folder, { stopWork = false } = {}) => {
    const project = [...projects.values()].find((p) => p.path === path.resolve(folder));
    if (!project) return;
    if (stopWork && project.busyCount() > 0) {
      project.stopWork();
      for (let waited = 0; project.busyCount() > 0 && waited < 20_000; waited += 250) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (project.busyCount() > 0) throw new Error(`Claude is still stopping in ${project.name}. Try again in a moment.`);
    }
    close(project);
  },
  runsCustomised: () => !!liveInstalled(appDir, installed, STATE_DIR)?.customised,
  testCopy: testCopy ? { home: STATE_DIR } : null,
}));

// "Report an issue" in Settings: write an issue for Branch Space's GitHub project, alone or with Claude, and send it.
// "Report an issue": for a problem, the person picks the branch and commit where it went wrong (reportPlaces), and
// only once they agree are the details about it put together (gatherReportDetails).
const reportPlaces = ({ project, branch }) => {
  const open = projects.get(project);
  return open ? listPlaces(open.repo, { branch }) : { branches: [], defaultBranch: null, branch: null, commits: [] };
};
const gatherReportDetails = ({ project, branch, commit }) => {
  const open = project ? projects.get(project) : null;
  return gatherDetails({
    version: appVersion,
    ...(open ? { repo: open.repo, name: open.name, jobs: open.jobs.list(), branch, commit } : {}),
  });
};
// The Claude accounts to choose from, and which one each project uses (start screen and Settings). A project whose
// account changed shows that account's limits (Claude runs already going keep the account they started with).
app.use('/api/accounts', accountsRouter({
  onProjectChange: (folder) => {
    const open = [...projects.values()].find((p) => p.path === folder);
    if (!open) return null;
    open.broadcast({ type: 'graph' });
    // Autopilot paused for the old account's limit carries on; the page hears what still runs on the old account.
    const account = projectAccount(folder);
    const { signedIn } = accountWatch.view(account.id);
    const switched = open.accountChanged({ signedOut: signedIn === false ? account : null });
    if (signedIn == null) accountWatch.tick().catch(() => {}); // the page and autopilot hear once that is known
    return switched;
  },
  // An account got a new name: the pages of the projects using it show it.
  onRename: (id) => {
    for (const p of projects.values()) if (projectAccount(p.path).id === id) p.broadcast({ type: 'graph' });
  },
  onRemove: (id) => claudeLogin.cancel(id),
  onStatus: (account, result) => { if (usingAccount(account.id).length) accountWatch.learn(account, result); },
}));
// "Sign in" to a Claude account from the page (see claudeLogin.js).
const claudeLogin = new ClaudeLogin({
  onDone: async (account) => {
    if (account.pending) confirmAccount(account.id);
    await accountWatch.check(account, { fresh: true });
  },
});
process.on('exit', () => claudeLogin.cancel());
app.use('/api/claude-login', claudeLoginRouter(claudeLogin));
// Settings → Claude models: which model and reasoning level each kind of Claude's work uses, in every project.
app.use('/api/models', modelsRouter());
// Settings → Chats and Console: closed chats to show and the days that make a chat old, in every project. Lowering the number
// of closed chats trims every open project's list at once.
app.use('/api/chat-settings', chatSettingsRouter(undefined, {
  onChange: () => {
    for (const p of projects.values()) p.chatSettingsChanged?.();
  },
}));
// Settings → Notifications: which events to tell the person about, phone alerts, and the live stream for the pages.
app.use('/api/notifications', notifyRouter(notifier));
// Settings → Use leftover Claude allowance: autopilot starts by itself in the ticked projects when part of Claude's
// allowance would otherwise go unused before it starts over (see leftover.js). A ticked project that isn't open is
// opened first (from where it was opened before).
const leftover = new LeftoverPilot({
  limitsFor: (folder) => {
    const account = projectAccount(folder);
    return rateLimits.get(account.id, signInOf({ ...process.env, ...accountEnv(account) }));
  },
  start: async (folder, chance) => {
    let project = [...projects.values()].find((p) => p.path === folder);
    if (!project) {
      if (!fs.existsSync(folder)) return 'gone';
      project = await open(folder);
    }
    return project.startForLeftover(chance);
  },
}).watch();
app.use('/api/leftover', leftoverRouter(leftover, {
  projects: () => {
    const list = summaries().map((p) => ({ path: p.path, name: p.name, open: true }));
    const seen = new Set(list.map((p) => p.path));
    for (const r of readRecent()) {
      if (!seen.has(r.path)) {
        seen.add(r.path);
        list.push({ path: r.path, name: path.basename(r.path), open: false });
      }
    }
    return list;
  },
}));
// Signing in to GitHub from the page ("Sign in to GitHub" wherever GitHub's command-line tool isn't signed in yet).
const githubLogin = new GithubLogin();
process.on('exit', () => githubLogin.cancel());
app.use('/api/github-login', githubLoginRouter(githubLogin));
app.use('/api/report', reportRouter(new IssueReports({ appDir, version: appVersion, gather: gatherReportDetails, places: reportPlaces, folderOf: (id) => projects.get(id)?.path ?? null })));

// Update the app to the latest version: restart now, or as soon as Claude has finished what it is doing.
app.post('/api/update', wrap(async (_req, res) => {
  refuseInTestCopy();
  if (!updater) {
    throw new Error('This copy of the app was not started in a way that lets it update itself (start it with the branch-space command, or npm run self-host)');
  }
  if (liveInstalled(appDir, installed, STATE_DIR)?.trying) throw new Error(TRYING_UPDATE_NOTE);
  await fetchLatest();
  await refreshTried();
  const check = await checkUpdate();
  if (!check?.available) throw new Error('The app is already up to date');
  forgetMyVersion();
  if (myVersion(null)?.clash) throw new Error(CLASH_TEXT);
  downloadOnRestart = !check.restartOnly;
  res.json({ update: { ...(await updateState(null)), ...updater.request() } });
}));

// Settings → App updates: update to every change, or to releases only. Looks for the latest of the new kind at once.
app.post('/api/update/choice', wrap(async (req, res) => {
  refuseInTestCopy();
  if (!updater || !installed) throw new Error('Only a copy of the app started with the branch-space command can choose how it updates');
  saveUpdateChoice(undefined, { releasesOnly: !!req.body?.releasesOnly });
  lastChoice = releasesOnly(); // (told to every open page here, not again by the check above)
  await fetchLatest();
  const update = await updateState(null);
  updater.emit('status', updater.status());
  res.json({ update });
}));

// "Check for updates now": ask GitHub straight away instead of waiting for the next regular check.
app.post('/api/update/check', wrap(async (_req, res) => {
  refuseInTestCopy();
  if (!updater) throw new Error('This copy of the app cannot update itself');
  const reached = installed ? await fetchLatest() : true;
  await refreshTried();
  const update = await updateState(null);
  if (!update) {
    throw new Error(reached ? "Couldn't tell which version of the app is the latest" : "Couldn't reach GitHub to look for a newer version");
  }
  updater.emit('status', updater.status()); // other open pages show the button too
  res.json({ update, reached });
}));

// "Use my version" (from the customised project): run the app from the customisation's main line, with the same
// projects open. The `branch-space` command does it once Claude has finished (see bin/branch-space.js).
app.post('/api/update/my-version', wrap(async (req, res) => {
  refuseInTestCopy();
  if (!updater || !installed) {
    throw new Error('This copy of the app can only run your version when it was started with the branch-space command.');
  }
  if (!switchesVersions) {
    throw new Error('Close Branch Space (Ctrl-C where it runs, or branch-space --stop) and start it again with the branch-space command first: the one running now was started before it could do this.');
  }
  const refusal = switchRefusal('using your version');
  if (refusal) throw new Error(refusal);
  const custom = currentCustomisation();
  if (!custom) throw new Error("There is no customised copy of Branch Space yet: press \"Customise Branch Space…\" to make one.");
  forgetMyVersion();
  const state = myVersion(null);
  if (state && !state.newer && !state.trying) {
    throw new Error(state.running ? 'The app is already running the latest of your version.' : "Your copy doesn't have any changes yet: ask Claude to make some first, and put them on the main line.");
  }
  // A copy made before this existed has no button to come back: say so (the terminal still works).
  const branch = custom.branch || 'main';
  if (!req.body.confirmed && !(await canSwitchFrom(custom.path, branch, 'BRANCH_SPACE_SWITCHES_VERSIONS'))) {
    return res.json({
      confirm:
        'Your copy was made from an older Branch Space, which has no button to go back to the official version. ' +
        `To go back later, you would run ${path.join(STATE_DIR, BACK_SCRIPT)} in a terminal. Use your version anyway?`,
    });
  }
  downloadOnRestart = true;
  res.json({ update: { ...(await updateState(null)), ...updater.request(null, 'mine') }, myVersion: myVersion(null) });
}));

// "Go back to the official version": restart on the official version (once Claude has finished).
app.post('/api/update/official', wrap(async (_req, res) => {
  refuseInTestCopy();
  if (!updater || !installed) throw new Error('This copy of the app cannot switch versions.');
  if (!liveInstalled(appDir, installed, STATE_DIR)?.customised) throw new Error('The app is already running the official version.');
  if (!switchesVersions) {
    throw new Error(`Close Branch Space (Ctrl-C where it runs, or branch-space --stop) and run "branch-space --official" in a terminal instead.`);
  }
  const refusal = switchRefusal('going back', { back: true });
  if (refusal) throw new Error(refusal);
  downloadOnRestart = true;
  res.json({ update: { ...(await updateState(null)), ...updater.request(null, 'official') } });
}));

// For the start screen: whether the app runs a customised version.
app.get('/api/update/my-version', wrap(async (_req, res) => {
  res.json({ myVersion: myVersion(null), update: await updateState(null), testCopy: testCopy ? { home: STATE_DIR } : null });
}));

app.post('/api/update/cancel', wrap(async (_req, res) => {
  refuseInTestCopy();
  if (!updater) throw new Error('This copy of the app cannot update itself');
  res.json({ update: { ...(await updateState(null)), ...updater.cancel() } });
}));

// ---- stopping (`branch-space --stop`, see background.js) ----------------------------------------------------------
// Ends Claude's work and the running commands as their Stop buttons do (what Claude did so far is kept), then this
// server, with exit code 0, so whatever started it ends too. Autopilot stays as it was for the next time.
async function stopApp() {
  stopping = true;
  updater?.cancel();
  console.log('branch-space: stopping, as asked with branch-space --stop');
  for (const p of projects.values()) p.stopWork({ keepAutopilot: true });
  const working = () => {
    const w = waitingFor();
    return w.claude + w.commands > 0;
  };
  for (let waited = 0; working() && waited < 10000; waited += 200) await new Promise((resolve) => setTimeout(resolve, 200));
  await endWork().catch(() => {});
  process.exit(0);
}
app.post('/api/stop', (req, res) => {
  const { status, body, stop } = answerStop(req.body, { ownHome: STATE_DIR, busy: waitingFor() });
  res.status(status).json(body);
  // (Once the answer is on its way. Whatever goes wrong while stopping, it ends.)
  if (stop && !stopping) setTimeout(() => stopApp().catch((err) => (console.error('branch-space: while stopping:', err), process.exit(0))), 100);
});

// Settings → App → Log in another device → the address the other device uses: the public address (see publicUrl.js).
app.use('/api/public-url', publicUrlRouter(STATE_DIR, publicUrl));

// Settings → App → "Start Branch Space when I log in" (see loginStart.js): the next login starts it the way this copy
// was started.
app.use('/api/login-start', loginStartRouter(new LoginStart({
  method: startMethod({ appDir: path.resolve(appDir), repo: repoArg, port: PORT }),
})));

// Settings → App → App log: what the app printed lately (its messages, warnings and errors), newest last, also
// from before the last restart (for example why an update didn't work). `problems=1`: only warnings and errors.
app.get('/api/log', (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 5000);
  res.json({ entries: readLog({ limit, problems: req.query.problems === '1' }), file: logFile() });
});

// "Add to Home Screen": the app's name, icon and colours for the page asking (web/src/homeScreen.js links it), so
// the icon opens that project's page, or the start screen. Under /api/ so the Vite dev page passes it on too.
// (The browser fetches it without its cookies, so without the login token: then no project's name is given away.)
app.get('/api/manifest', (req, res, next) => (req.loggedIn ? manifestNamed(req, res, next) : manifestHandler(() => null)(req, res, next)));
const manifestNamed = manifestHandler((id) => {
  if (projects.has(id)) return projects.get(id).name;
  const found = findRecent(id);
  return found ? path.basename(found) : null;
});

app.all('/api/*', (_req, res) => res.status(404).json({ error: 'Unknown request' }));

// Serve the built frontend when not running under the Vite dev server. Started by the `branch-space` command or
// scripts/self-host.sh (or with BRANCH_SPACE_PAGE_CHECK=1), a page that is missing or older than the app is built again
// first; if that fails, it is served with a banner saying so (see pageBuild.js). BRANCH_SPACE_PAGE_FAILED: the command
// tried just now and failed, so it isn't tried twice. (`npm run dev` and a plain `node server/index.js` leave dist/ be.)
const dist = path.join(appDir, 'dist');
const pageCheck = process.env.BRANCH_SPACE_PAGE_CHECK ?? (process.env.BRANCH_SPACE_SUPERVISED === '1' || updateBranch ? '1' : '0');
const pageProblem = pageCheck === '1'
  ? await ensurePage(appDir, { distDir: dist, rebuild: process.env.BRANCH_SPACE_PAGE_FAILED !== '1' }).catch((err) => {
    console.error(`branch-space: couldn't check the web page: ${err.message}`);
    return null;
  })
  : null;
delete process.env.BRANCH_SPACE_PAGE_FAILED;
const sendPage = (_req, res) => {
  let html = null;
  try {
    html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  } catch {
    if (!pageProblem || pageProblem.ok) return res.status(404).send('Not found');
  }
  // (Never kept by the browser: after an update, a reload must get the new page.)
  res.set('Cache-Control', 'no-cache').type('html').send(pageHtml(html, pageProblem, appDir));
};
app.get(['/', '/index.html'], sendPage);
if (fs.existsSync(dist)) app.use(express.static(dist, { index: false }));
if (fs.existsSync(dist) || (pageProblem && !pageProblem.ok)) app.get('*', sendPage);

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
// (Only Branch Space's own page, at an address it answers to and with the login token, may connect: see routeUpgrade
// in pty.js.)
server.on('upgrade', (req, socket, head) => routeUpgrade(req, socket, head, {
  projectOf: (id) => projects.get(id), wss, hostAllowed: (host) => allowedHost(host, { extra: hosts.names() }), loggedIn: (r) => upgradeLoggedIn(r, tokens, PORT),
}));

updater?.on('status', () => {
  for (const p of projects.values()) p.broadcast({ type: 'graph' });
});

// ---- start ------------------------------------------------------------------------------------------------
if (repoArg) {
  try {
    home = await open(repoArg, { dataDir: process.env.DATA_DIR, cloneDir: process.env.CLONE_DIR });
    if (updater && updateBranch) addSelfHostRoutes(home);
  } catch (err) {
    console.error(`branch-space: ${err.message}`);
    process.exit(1);
  }
}

// After the app restarted for an update, bin/branch-space.js passes the other projects that were open too.
let alsoOpen = [];
try {
  alsoOpen = JSON.parse(process.env.BRANCH_SPACE_ALSO_OPEN || '[]');
} catch {
  /* nothing else to open */
}
for (const target of Array.isArray(alsoOpen) ? alsoOpen : []) {
  open(String(target)).catch((err) => console.error(`branch-space: couldn't open ${target} again: ${err.message}`));
}

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE'
    ? `branch-space: port ${PORT} is already used by another program, or by another Branch Space. Close that one, or choose another port (PORT=3002, or --port with the branch-space command).`
    : `branch-space: could not start at http://127.0.0.1:${PORT}: ${err.message}`);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  // Started by hand (`node server/index.js`), with nothing else keeping a note: leave one, so `branch-space --stop` finds
  // it on its port whatever that is (the command and scripts/self-host.sh keep their own, see running.js).
  if (process.env.BRANCH_SPACE_LOG_BY_PARENT !== '1' && !runningNotes(STATE_DIR).some((n) => n.port === PORT)) {
    process.on('exit', noteRunning({ home: STATE_DIR, port: PORT, way: 'server' }));
  }
  // (With the login token: the page keeps it once opened. The `branch-space` command prints its own address too.)
  // (And, when there is a public address, the login link on it too, for the phone or other device.)
  const links = loginLinks({ local: `http://127.0.0.1:${PORT}/`, publicUrl: publicUrl.current(), token: tokens.current() });
  const lines = loginLines({ links, first: 'branch-space: ', rest: 'branch-space: ' });
  console.log(lines.map((l, i) => (i === 0 && !(home || alsoOpen.length) ? `${l} (start screen: choose a project in the browser)` : l)).join('\n'));
});
