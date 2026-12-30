import { runLogRoute } from './runLog.js';
import express from 'express';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Repo, UNSAVED_CODE } from './repo.js';
import { git } from './git.js';
import { fixBranches, fixPromptNote, isShared, listReleases, markFixBranch, markRelease, releaseDraft, removeRelease } from './releases.js';
import { Jobs } from './jobs.js';
import { Suggestions } from './suggest.js';
import { Chats } from './chat.js';
import { askTopic } from './chatTopic.js';
import { consoleFile, isExecutable, isOtherFile, madeFile, madeFolder, outsideFile, previewFile, previewKind, MAX_PREVIEW_BYTES } from './consoles.js';
import { fromThisComputer, openFile, openFolder, showInFolder } from './openFile.js';
import { browserKind, neverOpened } from './fileKinds.js';
import { CopyProblem, copyMade, copyPlan, copySource, lastCopyFolder, listSubfolders, rememberCopyFolder } from './copyTo.js';
import { ChatJobs } from './chatJobs.js';
import { RunDeps } from './runDeps.js';
import { Deliverables, kindOf } from './deliverables.js';
import { overlaps } from './jobFiles.js';
import { ConsoleTabs } from './consoleTabs.js';
import { addWebSite, readChatSettings } from './chatSettings.js';
import { removesBranchOnSkip, Tasks, titleFor, looksRateLimited, limitResetsAt, taskIssues } from './tasks.js';
import { answerWhat, autopilotWhat, jobOutcome, outcomeOf, passwordWhat } from './notify.js';
import { startedText } from './leftover.js';
import { canContinue, canRestart, limitedModel, originalTask, restartChoices } from './continue.js';
import { PullRequests, prConflicts, catchUpFromRemote, withClosingLines, SEND_SETTLE_MS } from './prs.js';
import { GithubOverview, issueTargets, sendNewIssue } from './github.js';
import { fileDiff } from './codemap.js';
import { reviewView, askedForBranch, askedForPr } from './reviewView.js';
import { CodeSpace, cleanFocus, describePrompt, EVIDENCE_DIR, FOLDER as CODE_SPACE_FOLDER, readCodeSpaceUpkeep, saveCodeSpaceUpkeep } from './codespace.js';
import { Reviews, fetchPr, mergeInto, pickFindings, reviewFixPrompt } from './review.js';
import { OpenPullRequests } from './openPrs.js';
import { askClaude, writePrText, withTagsLine } from './prText.js';
import { GithubSquashes, followedHere } from './githubSquashes.js';
import { Squashes, combinedLanded, combinedMarks, mergeMethodFor, roundBranches, writeSquashMessage } from './squash.js';
import { bringInRemote, checkRemoteBranch, compareWithRemote, sendBranch } from './publish.js';
import { catchUpState, unreachedWords } from './prCatchUp.js';
import { currentCustomisation } from './customise.js';
import { findMerged, removeRemoteBranch, restoreRemoteBranch } from './cleanup.js';
import { removalFiles, removalInfo, removeBranchWith, stopClaudeFirst } from './branchRemoval.js';
import { isRemoteUrl, displayUrl, scrubCredentials, repoNameFromUrl, cloneDirFor, ensureClone, syncFromRemote, fetchRemoteBranches, hasOrigin } from './remote.js';
import { Links, linkedCheckout } from './links.js';
import { LinkSuggestions } from './linkSuggest.js';
import { SetupCard, hasHistory, mainLineHasBranchSpaceWork } from './setupCard.js';
import { changeSkipFolders, readSkipFolders, saveSkipFolders, skipFolderRows, removedDefaults } from './skipFolders.js';
import { MAX_READ_FOLDERS, changeReadFolders, readFolderRows, readReadFolders, saveReadFolders, tildePath } from './chatReadFolders.js';
import { jobLogsDir, readChatJobLogs, saveChatJobLogs } from './chatJobLogs.js';
import { bringAlongOptions, bringAlongState, linkedBringAlong, readBringAlong, saveBringAlong, saveLinkedBringAlong } from './bringAlong.js';
import { cleanChoices, choicesFor, depStatus, finishedHere, madeForState, ownFolder, prTagsFor, projectNamed, setTagsOn, tagsOn } from './deps.js';
import { effectiveEnv, envState, saveEnv } from './projectEnv.js';
import { markInstalled } from './nodeInstall.js';
import { BranchEnvs } from './branchEnvs.js';
import { publicVars, readDotEnv, readVars, saveVars } from './projectVars.js';
import { recentProjects, inspectFolder, STATE_DIR } from './projects.js';
import { checkGithubName, githubNameFor, githubAccount, githubReady, putOnGithub } from './newProject.js';
import { cleanTaskModel, readModelChoices, readPlanModels, withUsedUp } from './models.js';
import { EventEmitter } from 'node:events';
import { MAX_ATTACHMENT_BYTES, cleanAttachments, copyAttachments, findAttachment, saveAttachment } from './attachments.js';
import { EvidenceChecks, checkInView, evidenceView, evidenceMarkdown, readManifests, storedFiles, storedFile, uploadPictures } from './evidence.js';
import { fileRole } from './codemap.js';
import { applyCleanup, cleanableItems, exactCleanupSizes, leftoverCheckCopies, removeCheckCopies, leftoverTestCopies, removeTestCopies, evidenceWasCleaned, measureDataDir, pickCleanup, pickJobOutputs, planView } from './diskUse.js';
import { branchSlugs, moveOldBranchFolders } from './branchFolder.js';
import { dropOutputs, hasOutputs, keepOutputs, keptOutputs, moveIntoProject, outputsDir } from './outputs.js';
import { buildTimeOverview } from './buildTime.js';
import { ModelOutcomes } from './modelOutcomes.js';
import { GitAnswers } from './gitAnswers.js';

/**
 * One open project: a repository with its Claude jobs, ideas, chat and PRs, and the HTTP routes and live updates
 * for it. The server (server/index.js) can keep several of these open at once; each is reached under
 * /api/p/<id>/… and /ws/<id>.
 */

// Branch Space's own folder (~/.branch-space, or the one chosen with --home, see home.js): each project's records
// and downloaded copies go in it.
const HOME_STATE = STATE_DIR;
/** How many commits searched for with "Go to…" (outside the commits the picture loads) a project keeps drawing. */
const SHOWN_COMMITS_MAX = 20;

/** Where the project in `repoArg` (a folder or a remote URL) lives on this computer. */
export function projectPath(repoArg, { cloneDir } = {}) {
  if (isRemoteUrl(repoArg)) return path.resolve(cloneDir || cloneDirFor(repoArg, path.join(HOME_STATE, 'clones')));
  return path.resolve(repoArg);
}

/** A short id for a project, stable across restarts (also the name of its data folder). */
export function projectId(repoPath) {
  return `${path.basename(repoPath)}-${createHash('sha1').update(repoPath).digest('hex').slice(0, 8)}`;
}

/**
 * Open the project in `repoArg`.
 *
 * Options:
 * - `dataDir`, `cloneDir`: where to keep its records and (for a remote URL) its clone; defaults under Branch Space's own
 *   folder (~/.branch-space, or the one chosen with --home).
 * - `refuseWhileUpdating()`: throws if the app is waiting to restart, so no new Claude work is started.
 * - `onBusyChange()`: called when Claude finishes something here, or a job starts or ends (the app may be waiting for
 *   that to restart).
 * - `appState()`: resolves with what the app adds to the state (app updates, the list of open projects).
 * - `onPrCreated({ branch, runApp, defaultBranch })`: lets the app switch to run from a PR's branch; returns a note.
 * - `openProjectAt(path)`: the open project in that folder, or null (for linked projects, see links.js).
 * - `otherProjects()`: the other projects open in the app, [{ id, name }] (a task added here by mistake can be sent to one).
 * - `projectById(id)`: the open project with that id, or null (to send a task to it, see receiveTask).
 * - `log`: console-like.
 * - `checkEvidenceAfterJobs`: when Claude finishes work on a branch, Branch Space checks its evidence by itself (on by default).
 * - `notify(event)`: tell the person something happened here (Settings → Notifications, see notify.js's Notifier.notify).
 * - `signedOutWork()`: Claude's work here stopped because its account was signed out.
 * - `limitHit(resetsAt, model)`: Claude stopped here because its usage limit is used up (resetsAt: when it resets, or
 *   null; model: the model whose own limit it was, when Claude's message names one, see limitedModel in continue.js).
 * - `limits()`: the usage limits Claude last reported for the account this project uses (see limits.js), or null.
 */
export async function openProject(repoArg, opts = {}) {
  const {
    refuseWhileUpdating = () => {},
    onBusyChange = () => {},
    appState = async () => ({}),
    onPrCreated = async () => null,
    openProjectAt = () => null,
    otherProjects = () => [],
    projectById = () => null,
    log = console,
    syncSeconds = Number(process.env.REMOTE_SYNC_SECONDS ?? 120),
    prCheckSeconds = Number(process.env.PR_CHECK_SECONDS ?? 120),
    linkCheckSeconds = Number(process.env.LINK_CHECK_SECONDS ?? 6),
    downloadSeconds = Number(process.env.GITHUB_DOWNLOAD_SECONDS ?? 300),
    checkEvidenceAfterJobs = true,
    notify = () => {},
    limitHit = () => {},
    signedOutWork = () => {},
    limits = () => null,
    resources = async () => null,
    // How "Open folder" and "Open in folder" reach the computer's file manager (tests give stand-ins).
    folders = { open: openFolder, show: showInFolder, openFile },
  } = opts;

  // A remote URL: work on our own clone of it, kept up to date from the remote.
  const remoteUrl = isRemoteUrl(repoArg) ? repoArg : null;
  const repoPath = projectPath(repoArg, opts);
  const name = remoteUrl ? repoNameFromUrl(remoteUrl) : path.basename(repoPath);
  // Whether there is a copy from an earlier time: then the project opens from it at once and the first download runs
  // in the background (an unreachable host can take minutes to give up). The first time, the clone is waited for.
  const hadClone = Boolean(remoteUrl) && fs.existsSync(path.join(repoPath, '.git'));
  if (remoteUrl) await ensureClone(remoteUrl, repoPath);

  const repo = new Repo(repoPath);
  await repo.validate();
  const id = projectId(repoPath);
  const dataDir = opts.dataDir || path.join(HOME_STATE, id);
  // Which branches joined a line as one combined step ("Combine into one step", see squash.js): git can't tell, so
  // Branch Space keeps the record, and the repo uses it whenever it asks whether a branch is finished.
  const squashes = new Squashes(dataDir);
  repo.squashes = squashes;
  // The picture's git answers that never change, kept from the last run, so reopening doesn't ask git about every
  // branch again (see gitAnswers.js).
  const gitAnswers = new GitAnswers(repo, dataDir);
  gitAnswers.load();
  const jobs = new Jobs(repo, dataDir);
  // Results and evidence folders named before branch folder names got their hash (fix_ for fix/ä) take their new
  // names, when one branch alone can own them (see branchFolder.js).
  try {
    const names = (await repo.branches().catch(() => [])).map((b) => b.name);
    moveOldBranchFolders(dataDir, [...names, ...[...jobs.jobs.values()].map((j) => j.branch)]);
  } catch {
    /* they keep their old names: Clean up still knows them */
  }
  const suggestions = new Suggestions(repo, dataDir);
  // Each command the person approves in a chat runs as a job: a card in the chat with its live output, in a
  // pseudo-terminal of its own behind the scenes, with its whole output saved (see chatJobs.js).
  // (For the files each job makes: whether Claude is building in the folder the job runs in, see jobFiles.js.)
  const claudeIn = (folder) => [...jobs.jobs.values()].some((j) => j.status === 'running' && j.worktree && overlaps(j.worktree, folder));
  const chatJobs = new ChatJobs(dataDir, { files: { claudeIn }, projectFolder: repo.path });
  // The shared Console, one for the whole project: jobs as tabs, each with its runs (see consoleTabs.js).
  // Files Claude makes for the person by itself (a deck, a report), with no branch; some are Console tabs too.
  const made = new Deliverables(repo, dataDir, { projectEnv: () => jobs.envOf(repo.path), projectVars: () => jobs.varsOf() });
  const consoleTabs = new ConsoleTabs(dataDir, chatJobs, { keepClosed: () => readChatSettings().keepClosedTabs, made });
  // One conversation per branch; the first message continues the Claude session that built the branch.
  // Which branch of each other project this one's commands (and Claude's work) run against (see runDeps.js): the
  // projects this one uses and the other open ones, when installed straight from their folder into this project's
  // environment. (`links` is made further down; it is only asked for once things run.)
  const heldBy = (get) => {
    try {
      return get() ?? [];
    } catch {
      return [];
    }
  };
  const runDeps = new RunDeps(dataDir, {
    candidates: () => [
      ...links.list().map((p) => ({ path: p, name: openProjectAt(p)?.name ?? path.basename(p), linked: true })),
      ...otherProjects().map((p) => projectById(p.id)).filter((p) => p?.path).map((p) => ({ path: p.path, name: p.name })),
    ].filter((c) => path.resolve(c.path) !== path.resolve(repo.path)),
    projectEnv: () => jobs.envOf(repo.path),
    projectPath: repo.path,
    // What git doesn't keep (compiled parts, .env, data) is brought into those copies as chosen for each project, as for a task's copies.
    bringAlongFor: (p) => jobs.linkedItems(p),
    // (Copies, and the setups pointing at them (a preload, a private go.mod, a cargo home…, or relative path
    // dependencies at the folders they lead to, see pathDeps.js), that a command or Claude still runs with are never removed.)
    inUse: () => [
      ...chatJobs.list().filter((j) => j.status === 'running').flatMap((j) => [...(j.deps ?? []).flatMap((d) => [d.copy, ...(d.setups ?? [])]), ...(j.paths?.setups ?? [])]),
      ...Object.values(jobs.list()).filter((j) => j.status === 'running' || j.status === 'question').flatMap((j) => [...(j.runDeps ?? []).flatMap((d) => [d.copy, ...(d.setups ?? [])]), ...(j.runDepPaths?.setups ?? [])]),
      // (Also what an evidence check's fresh copies and a one-off files run's scratch copy run with; the checks are made
      // further down, so not asked before they are there.)
      ...heldBy(() => evidenceChecks.inUse()),
      ...heldBy(() => made.inUse()),
    ].filter(Boolean),
  });
  jobs.runDeps = runDeps;
  // (The scratch copy one-off files are made in gets its other projects and relative path dependencies the same way.)
  made.runDeps = runDeps;
  // Each branch's own overlay environment for its extra packages, with a conda environment or venv (see branchEnvs.js):
  // used by everything that runs the branch's code, never taken away while something runs on the branch.
  const branchEnvs = new BranchEnvs(dataDir, {
    repo,
    projectEnv: () => jobs.envOf(repo.path),
    busy: (b) => jobs.isRunning(b) || chatJobs.list().some((j) => j.status === 'running' && j.branch === b),
  });
  jobs.branchEnvs = branchEnvs;
  const chats = new Chats(repo, dataDir, {
    jobs: chatJobs,
    runDeps,
    branchEnvs,
    // The computer's memory, CPU and graphics card right now (one line for Claude with each message, see resources.js).
    resources,
    console: consoleTabs,
    made,
    // Settings → Chats and Console (kept for the whole app): closed chats to show, and the days that make a chat old.
    settings: () => readChatSettings(),
    // A site chat Claude asked to open and the person allowed: added to that app-wide list, and every open project's page
    // hears the new settings (as when Settings changes them).
    addSite: (site) => {
      const r = addWebSite(undefined, site);
      if (r.status === 'added') {
        broadcast({ type: 'chatSettings', settings: r.settings });
        for (const p of otherProjects()) projectById(p.id)?.chatSettingsChanged?.();
      }
      return r;
    },
    // Each chat's short topic title for "Earlier chats", written by a small, fast Claude in the background.
    nameTopic: (prompt) => askTopic(prompt, { cwd: dataDir, project: repo.path }),
    buildSession: (branch) => jobs.buildSession(branch),
    // The Claude job on the branch, so the chat can say why it is stuck or what it does (see jobLogNote.js).
    buildJob: (branch) => {
      const job = jobs.jobs.get(branch);
      // (With the commands run after its turn, whose logs the chat is pointed at too, see chatJobLogs.js.)
      return job ? { status: job.status, startedAt: job.startedAt ?? null, endedAt: job.endedAt ?? null, log: job.log ?? null, alive: jobs.children.has(branch) || job.status === 'running', handOvers: job.handOvers ?? [] } : null;
    },
    folderFor: (branch) => jobs.worktreeFor(branch),
    // How the project's code runs (uv, a conda environment, …), as tasks go by: the chat's Claude is told it, and the
    // commands it runs for the person get its environment (see Chats.envFor), with the person's own variables on top.
    projectEnv: () => jobs.envOf(repo.path),
    projectVars: (jobVars) => jobs.varsOf(jobVars),
    // While Claude builds the branch, the chat goes to a separate read-only Claude that sees the work in progress.
    building: (branch) => jobs.liveWork(branch),
    // While Claude waits for an answer on a branch, its question is in the chat and can be talked over there.
    asking: (branch) => (jobs.isAsking(branch) ? { question: jobs.jobs.get(branch).question } : null),
    // A command the person set up in the chat to run once some work has finished waits on these (see chatLater.js):
    // Claude's work on the branch, or nothing running in any open project ("when everything is done").
    workStatus: (branch) => jobs.jobs.get(branch)?.status ?? null,
    busyEverywhere: () => workCount() + otherProjects().reduce((n, p) => n + (projectById(p.id)?.workCount?.() ?? 0), 0),
    // Claude may draft issues for the project's own code only when it is on GitHub (made below, used only later).
    github: () => githubOverview.githubRepo(),
    // Claude in the chat can't open a private project's issues from the web: Branch Space reads the ones a message
    // mentions, and its PRs likewise (and lists the open ones) through the person's own GitHub sign-in, read only.
    issues: (text, told) => githubOverview.chatIssueNote(text, told),
    // Asked in the chat to add a task: it goes on the task list, starting from the branch the chat is about.
    // Claude's suggested model from the task block (by: 'chat') goes with it, like a planning suggestion.
    // An "Issue:" line in the task block links it to those issues of the project's GitHub repository (their titles and
    // addresses looked up here, so the task list can show them).
    // "Branch: this" (onBase): built right on the chat's branch, which the chat checked with onBaseRefusal first.
    addTask: async ({ title, prompt, base, attachments, model, issues, onBase = false }) => {
      const linked = issues?.length ? await githubOverview.issueBasics(issues) : null;
      const task = tasks.add({ title, prompt, base, attachments, model: model?.by === 'chat' ? model : null, onBase: onBase === true, fromChat: true, ...(linked?.length ? { issue: linked } : {}) });
      autopilotTick();
      return task;
    },
    // With "Let Claude choose a model for each task" on in Settings, Claude in the chat may suggest one for a task it
    // adds, from the same models as planning (not those whose usage limit is used up).
    taskModels: () => ({ planModels: tasks.planModels(), buildDefault: readModelChoices().build }),
    // (Defined with the task list below; called only once a chat reply comes in.)
    onBaseRefusal: (branch) => onBaseRefusal(branch),
    // Claude in the chat is told what is on the task list, and may change a waiting task when the person asks.
    listTasks: () => tasks.tasks,
    editTask: async (taskId, changes) => {
      const issues = changes.issues?.length ? await githubOverview.issueBasics(changes.issues) : changes.issues;
      const task = tasks.edit(taskId, { ...changes, ...(issues !== undefined ? { issues } : {}) });
      autopilotTick();
      return task;
    },
    // The person approved removing a task on a card in the chat (see Chats.approveTaskRemove); Undo puts it back as it was.
    removeTask: (taskId) => tasks.removeKeeping(taskId),
    restoreTask: (undo) => {
      const task = tasks.putBack(undo);
      autopilotTick();
      return task;
    },
    // When the person says a task is for another open project, Claude may put it straight on that project's list.
    name,
    otherProjects: () => otherProjects(),
    sendTask: async ({ to, title, prompt, attachments }) => {
      const target = projectById(to.id);
      if (!target || target.id === id) throw new Error(`${to.name} isn't open any more. Open it first, then ask again.`);
      return target.receiveTask({ title, prompt, attachments, fromDir: dataDir, fromName: name, fromChat: true });
    },
    // The person unticked (or ticked again) a file on a chat's task card: on this list, or on the open project it went to.
    setTaskAttachment: async ({ project, taskId, file, keep }) => {
      if (!project || project.id === id) return setTaskAttachment({ taskId, file, keep });
      const target = projectById(project.id);
      if (!target) throw new Error(`${project.name} isn't open any more. Open it first, then try again.`);
      return target.setTaskAttachment({ taskId, file, keep });
    },
  });
  jobs.folderBusy = (branch) =>
    chats.usesFolder(branch) ? `Claude is replying in the chat about '${branch}'. Wait for it to finish, or stop it first.` : null;
  // A question Claude asked is a message in its branch's chat (also for questions asked before the app restarted).
  const questionToChat = (job) => {
    if (job.status === 'question' && job.question) {
      chats.askQuestion(job.branch, { question: job.question, pictures: job.questionPictures, askedAt: job.askedAt ?? job.endedAt ?? null });
    }
  };
  for (const job of jobs.jobs.values()) questionToChat(job);
  const prs = new PullRequests(repo, dataDir);
  const githubOverview = new GithubOverview(repo);
  // PRs combined into one step on GitHub's website, remembered like the ones combined here.
  const githubSquashes = new GithubSquashes(repo, squashes, { details: (n) => githubOverview.mergedRecord(n), followed: () => prs.list() });
  let githubAnswers = false; // did GitHub answer when last asked which PRs were accepted? (see noticeGithubMerges)
  /**
   * Look into PRs noticed as accepted on GitHub; newly recorded ones are drawn right away. Never rejects. After a
   * download (`online: false`) only what is here already is looked at, for combined steps that just came in.
   */
  async function recordGithubSquashes({ online = githubAnswers } = {}) {
    try {
      if (!closed && (await githubSquashes.check({ online, stopped: () => closed })) && !closed) broadcast({ type: 'graph' });
    } catch (err) {
      log.error(`branch-space: couldn't look into how PRs went in on GitHub: ${err.message}`);
    }
  }
  // Open PRs on GitHub, including ones from someone else's fork of the project (drawn as faint lines).
  const openPrs = new OpenPullRequests(repo, prs);
  // Code Space's model of a commit's code and its descriptions (see docs/code-space.md).
  const codeSpace = new CodeSpace(repo);
  const reviews = new Reviews(repo, dataDir, { codeSpace });
  // (Its fresh copies get the other projects and relative path dependencies as a branch's commands do, see runDeps.js.)
  const evidenceChecks = new EvidenceChecks(repo, dataDir, { projectEnv: () => jobs.envOf(repo.path), projectVars: () => jobs.varsOf(), branchEnvs, runDeps });
  // Settings → Claude models: whether planning suggests each task's model, and which models it may pick.
  // A model whose own usage limit is used up right now (by the account's last report, see limits()) is skipped too.
  // How well each task's work held up, per model pick (see modelOutcomes.js): shown in Settings → Claude models, on
  // the task model chip and the branch panel, and, while both its switches are on, told to the planner.
  const outcomes = new ModelOutcomes(repo, dataDir, { prOf: (branch) => prs.get(branch) });
  const tasks = new Tasks(repo, dataDir, { planModels: () => withUsedUp(readPlanModels(), limits()), modelStats: () => outcomes.plannerLines() });
  // A task's Claude may name the model for the tasks it suggests, as the chat may (see suggestionRules in jobs.js).
  jobs.taskModels = () => ({ planModels: tasks.planModels(), buildDefault: readModelChoices().build });
  // Tasks Claude was building when the app stopped didn't finish: say so once (Settings → Notifications).
  const taskTitle = (branch) => tasks.tasks.find((t) => t.branch === branch)?.title ?? titleFor(originalTask(jobs.jobs.get(branch) ?? {}) ?? branch);
  // (The time overview names its longest tasks: by the title the task had when it finished, see Jobs.recordTime.)
  jobs.titleOf = (job) => tasks.tasks.find((t) => t.branch === job.branch)?.title ?? titleFor(originalTask(job) ?? job.branch);
  for (const job of jobs.interruptedAtStart ?? []) {
    if (job.kind !== 'task') continue;
    notify({
      kind: 'unfinished',
      key: `job:${id}:${job.id}:interrupted`,
      project: { id, name },
      title: taskTitle(job.branch),
      what: outcomeOf(job).what,
      open: { branch: job.branch, place: 'branch' },
    });
  }
  tasks.reconcile(jobs.list());
  // Other projects this one uses (see links.js).
  const links = new Links(dataDir, repoPath);
  // Other projects on the start screen's list that seem installed here from their folder but aren't linked yet: the
  // page offers to link them, and remembers "Not now" (see linkSuggest.js).
  const linkSuggestions = new LinkSuggestions(dataDir);
  // ("Not now" also means this project's commands ignore that project, see runDeps.js; once, for earlier answers too.)
  runDeps.takeDismissed(linkSuggestions.dismissed());
  // "Ignore this project" (or "Not now" to linking it): left out of every branch's commands, and every choice saved
  // for it goes (for a branch, a command, a queued job, a task or a branch's work); the waiting cards show it at once.
  const ignoreRunDep = async (p) => {
    runDeps.ignore(p);
    jobs.dropRunDepChoice(p);
    tasks.dropRunDepChoice(p);
    await chats.refreshAllDeps({ ignored: p });
  };
  // Where a linked project keeps its own Branch Space settings (its bring-along list, see bringAlong.js).
  const ownDataDirFor = (p) => openProjectAt(p)?.dataDir ?? path.join(HOME_STATE, projectId(path.resolve(p)));
  jobs.ownDataDirFor = ownDataDirFor;
  jobs.projectName = () => name;
  jobs.tagsOn = await tagsOn(repo).catch(() => true);
  const timers = [];
  const clients = new Set();
  let closed = false;
  // Commits searched for with "Go to…" that may be older than the newest 400 the picture loads: drawn too, while the
  // project is open (the newest SHOWN_COMMITS_MAX of them).
  const shownCommits = new Set();
  // 'change': the picture of this project changed (projects that link to this one redraw too, see index.js).
  const changes = new EventEmitter();

  function broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const client of clients) if (client.readyState === 1) client.send(data);
    // (A redraw because a linked project changed is not a change of this project: two projects can use each other.)
    if (msg.type === 'graph' && !msg.linked) changes.emit('change');
  }

  /** What every linked project has open right now (see linkedCheckout). */
  const linkedState = () =>
    Promise.all(
      links.list().map(async (p) => {
        const open = openProjectAt(p);
        const info = await linkedCheckout(p, { jobs: open?.jobs.list() ?? null }).catch(() => ({ path: p, name: path.basename(p), missing: true, checkout: null, working: [] }));
        return { ...info, openId: open?.id ?? null };
      }),
    );

  /**
   * For each branch here whose work used other projects (see deps.js): which branch of each it used, and whether
   * that branch has moved on, been merged or removed since. `names`: the branches here; `finished`: the ones whose
   * work is in this project's main line already (their cards stay quiet, see depStatus()).
   */
  const depsState = async (names, finished = new Set()) => {
    const out = {};
    const all = jobs.list();
    await Promise.all(
      names.map(async (name) => {
        const job = all[name];
        if (!job?.deps?.length) return;
        out[name] = await Promise.all(
          job.deps.map((d) => depStatus(d, { running: job.status === 'running', finished: finished.has(name) }).catch(() => ({ ...d, state: 'missing', newCommits: 0, unmerged: false }))),
        );
      }),
    );
    return out;
  };

  /**
   * The branches here made for a task in another project (see madeForState() in deps.js), only for branches that are
   * still here. `finished`: the branches here already in the main line.
   */
  const madeForHere = async (names, { branches = [], main = null, finished = new Set() } = {}) => {
    // A branch pulled from elsewhere knows the other project by name only (from its commits' Branch Space tags): a
    // project of that name open here or on the start screen's list; when there are several, the one that uses this
    // project, else none (see projectNamed()).
    const find = async (projectName) => {
      const candidates = [
        ...otherProjects().map((p) => projectById(p.id)).filter(Boolean).map((p) => ({ name: p.name, path: p.path })),
        ...(await recentProjects().catch(() => [])).filter((p) => p.exists).map((p) => ({ name: p.name, path: p.path })),
      ];
      return projectNamed(projectName, candidates, (p) => new Links(ownDataDirFor(p), p).has(repo.path));
    };
    return madeForState(repo, { names, branches, main, find, finished, openIdFor: (p) => openProjectAt(p)?.id ?? null });
  };

  /** The Branch Space tags for a PR of `branch` (see prTagsFor() in deps.js); '' when there are none or they are off. */
  const prTags = async (branch, defaultBranch) =>
    (await tagsOn(repo)) ? prTagsFor(repo, { branch, main: defaultBranch, deps: jobs.list()[branch]?.deps ?? [] }) : '';

  /** How much work is going on in this project right now (Claude's work, ideas, reviews, commands; not chat replies). */
  const workCount = () =>
    Object.values(jobs.list()).filter((j) => j.status === 'running').length +
    Object.values(suggestions.list()).filter((e) => e.status === 'thinking').length +
    chats.commandCount +
    made.runningCount +
    reviews.thinkingCount +
    (tasks.plan.status === 'thinking' ? 1 : 0);
  /** How many things Claude is doing in this project right now. */
  const busyCount = () => workCount() + chats.thinkingCount;

  // ---- keeping a remote-backed clone up to date ------------------------------------------------------------
  const remote = remoteUrl ? { url: displayUrl(remoteUrl), lastSync: null } : null;
  // When GitHub (or the remote) was last reached, and the last failure (see downloadFromGithub below).
  const githubCheck = { okAt: null, error: null, errorAt: null, checking: false };
  let syncing = null;
  function syncRemote() {
    if (!remote) return Promise.resolve(null);
    // One fetch at a time; callers that arrive mid-fetch share its result.
    syncing ??= syncFromRemote(repoPath, { skip: (b) => jobs.isRunning(b) })
      .then((summary) => {
        remote.lastSync = { at: Date.now(), summary };
        Object.assign(githubCheck, { okAt: remote.lastSync.at, error: null, errorAt: null });
        return summary;
      })
      .catch((err) => {
        remote.lastSync = { at: Date.now(), error: scrubCredentials(err.message) };
        Object.assign(githubCheck, { error: remote.lastSync.error, errorAt: remote.lastSync.at });
        throw new Error(remote.lastSync.error);
      })
      .finally(() => {
        syncing = null;
      });
    return syncing;
  }
  if (remote) {
    // Just cloned: bring in its other branches before showing it (the host was reachable a moment ago, so this is
    // quick). Opened from an earlier copy: that copy is shown at once and the download runs in the background (below).
    if (!hadClone) {
      try {
        const s = await syncRemote();
        log.log(`branch-space: fetched from ${remote.url} (${s.created.length} new, ${s.updated.length} updated)`);
      } catch (err) {
        log.error(`branch-space: could not fetch from ${remote.url}; showing what was downloaded before.\n  ${err.message}`);
      }
    }
    if (syncSeconds > 0) {
      timers.push(setInterval(() => syncRemote().then(() => recordGithubSquashes({ online: false })).catch((err) => log.error(`branch-space: fetch failed: ${err.message}`)), syncSeconds * 1000));
    }
  }

  // ---- keeping GitHub's branches downloaded ----------------------------------------------------------------
  // A project opened from a folder only downloads GitHub's branches (into origin/…), never changing the person's own
  // branches or folder, so branches made on GitHub or pushed from another computer (and the branches of PRs opened
  // there) are drawn. A project opened from a URL uses its fuller syncRemote instead. Failures are quiet: they are
  // remembered for "Couldn't reach GitHub" next to the "Check GitHub now" button, not shown as errors.
  let downloading = null;
  /**
   * Download GitHub's branches now (one download at a time). Never rejects; resolves to { changed }, { skipped } or
   * { error }. For a project opened from a URL this is its full "get latest" (syncRemote), and `summary` says what it did.
   */
  function downloadFromGithub() {
    downloading ??= (async () => {
      if (!remote && !(await hasOrigin(repoPath))) return { skipped: true };
      githubCheck.checking = true;
      try {
        let changed;
        let summary;
        if (remote) {
          summary = await syncRemote();
          changed = summary.created.length + summary.updated.length > 0;
        } else changed = (await fetchRemoteBranches(repoPath)).changed.length > 0;
        Object.assign(githubCheck, { okAt: Date.now(), error: null, errorAt: null });
        if (changed && !closed) broadcast({ type: 'graph' });
        if (changed) await recordGithubSquashes({ online: false });
        // The PR tags go on origin/… lines: match them to what was just downloaded.
        if ((await openPrs.refresh().catch(() => false)) && !changed && !closed) broadcast({ type: 'graph' });
        return summary ? { changed, summary } : { changed };
      } catch (err) {
        Object.assign(githubCheck, { error: scrubCredentials(err.message), errorAt: Date.now() });
        return { error: githubCheck.error };
      } finally {
        githubCheck.checking = false;
      }
    })().finally(() => {
      downloading = null;
    });
    return downloading;
  }
  if (remote && hadClone) {
    // Opened from the copy downloaded before: get the latest in the background, then redraw if anything came in.
    timers.push(setTimeout(() => {
      if (closed) return;
      downloadFromGithub().then((r) => {
        if (r.error) log.error(`branch-space: could not fetch from ${remote.url}; showing what was downloaded before.\n  ${r.error}`);
        else if (r.summary) log.log(`branch-space: fetched from ${remote.url} (${r.summary.created.length} new, ${r.summary.updated.length} updated)`);
      });
    }, 0));
  }
  if (!remote) {
    // In the background: opening the project doesn't wait for GitHub.
    const background = () => {
      if (closed) return;
      downloadFromGithub().then((r) => r.error && log.log(`branch-space: couldn't download GitHub's branches for ${name} (will try again): ${r.error}`));
    };
    timers.push(setTimeout(background, 0));
    if (downloadSeconds > 0) timers.push(setInterval(background, downloadSeconds * 1000));
  }

  // ---- routes ------------------------------------------------------------------------------------------------
  const router = express.Router();
  // A rerun's choice of other projects' branches as the page sent it: null when it sent none (the last run's is kept),
  // else the whole new choice (`{}`: none), see Chats.rerun.
  const rerunDeps = (raw) => (raw == null ? null : runDeps.clean(raw) ?? {});
  const wrap = (fn) => (req, res) =>
    fn(req, res).catch((err) => {
      // The project's folder was moved, renamed or deleted while open: git's own error ("spawn git ENOENT") would
      // read as if git were missing, so say what really happened.
      if (!fs.existsSync(repoPath)) {
        return res.status(400).json({
          error: `The project folder ${repoPath} isn't there any more: it was moved, renamed or deleted. Close this project and open it again from where it is now.`,
          folderGone: true,
        });
      }
      log.error(err);
      // A move refused for unsaved changes carries the changed files, so the page opens a window to resolve it.
      res.status(400).json({ error: err.message, ...(err.unsaved ? { code: UNSAVED_CODE, unsaved: err.unsaved } : {}) });
    });

  router.get('/state', wrap(async (_req, res) => {
    const [branches, remoteBranches] = await Promise.all([repo.branches(), repo.remoteBranches()]);
    // Where each branch was first made (`started`), so the picture draws a just-made branch from the one it came from.
    const starts = await repo.branchStarts(branches).catch(() => ({}));
    for (const b of branches) if (starts[b.name]) b.started = starts[b.name];
    const defaultBranch = await repo.defaultBranch(branches);
    // The "Your project folder" pin: what the project's own folder has open. A remote project's clone is ours, not the
    // user's, so it gets no pin.
    const checkout = remote ? null : await repo.checkout(defaultBranch).catch(() => null);
    // Every release is drawn, however old (the commits releases point to, see listReleases), and so is each commit
    // the person searched for that the newest 400 leave out (see /commits/show).
    const releases = await listReleases(repo).catch(() => []);
    const releaseShas = releases.map((r) => r.sha);
    const commits = await repo.commits(400, [...(checkout ? [checkout.sha] : []), ...releaseShas], [...releaseShas, ...shownCommits]);
    // Idle colouring: can each branch merge into the default branch? (Compared by the commit ids just read, so
    // nothing is looked up again for each of possibly thousands of branches.)
    const vsDefault = {};
    const mainTip = branches.find((b) => b.name === defaultBranch)?.sha ?? defaultBranch;
    // Every branch here and on GitHub compared with the main line in one go when the main line moved (or at first).
    await repo.compareAllWith(mainTip, [...branches, ...remoteBranches].map((b) => b.sha)).catch(() => false);
    // After a merge into the main line, only the branches whose answer could change are checked with git again.
    await repo.carryMergeChecks(mainTip, branches.map((b) => b.sha)).catch(() => 0);
    await Promise.all(
      branches
        .filter((b) => b.name !== defaultBranch)
        .map(async (b) => {
          vsDefault[b.name] = await repo.mergeCheck(mainTip, b.sha);
        }),
    );
    // Remote branches (including ones only on GitHub, e.g. a PR opened there): can each be brought into the default
    // branch, and how do they compare with the local copy? Keyed by the drawn name (origin/…); colours PR lines too.
    const remoteVsDefault = await repo.remoteVsDefault(remoteBranches, branches, defaultBranch).catch(() => ({}));
    const remoteVsLocal = await repo.remoteComparison(remoteBranches, branches);
    // Branches that went into the main line as one combined step are finished too, though git doesn't see them as
    // merged (see squash.js): everything that asks the comparison with the main line then treats them so.
    await markCombined(vsDefault, remoteVsDefault, branches, remoteBranches, defaultBranch).catch(() => {});
    // Autopilot's "done" note goes once its gathering branch is in the main line (however it got there) or gone.
    try {
      tasks.clearMergedDoneNote(branches.map((b) => b.name), vsDefault);
    } catch (err) {
      log.error(`branch-space: couldn't clear autopilot's note: ${err.message}`);
    }
    // Branches whose work was merged into some other branch (not the default one: vsDefault already says so).
    const mergedInto = await repo
      .mergedInto(branches, Object.keys(vsDefault).filter((n) => vsDefault[n].status !== 'merged'))
      .catch(() => ({}));
    // Also the ones combined into one step on another branch (a feature on its autopilot round, see squash.js).
    await combinedElsewhere(mergedInto, branches, vsDefault).catch(() => {});
    const commitCounts = await repo.commitCounts(branches, defaultBranch);
    // A copy on GitHub means changes usually go in there as PRs; the UI then steers away from merging here.
    const github = await prs.githubRepo();
    // Is the main line ahead of its shared copy (e.g. on GitHub) after merges here?
    const defaultVsShared = await compareWithRemote(repo, defaultBranch).catch(() => null);
    // Open PRs that can no longer go in as they are (for example after another PR was accepted).
    const prVsBase = await prConflicts(repo, prs.list(), branches).catch(() => ({}));
    // Branches (here and on the remote) whose work is all in the main line, for "Clear merged branches".
    const merged = await findMerged(repo, { defaultBranch, prs: prs.list(), busy: busyToRemove, ownWorktrees }).catch(() => null);
    // Settings' "Main line": the branch chosen (null: worked out) and what working it out gives.
    const mainLine = { chosen: await repo.chosenMainLine(), automatic: await repo.automaticMainLine(new Set(branches.map((b) => b.name))) };
    // The branches here whose work is in the main line already (what they used from other projects is done with).
    const finished = finishedHere(branches, defaultBranch, vsDefault, merged);
    // What git answered for this picture is kept for the next run, a few seconds from now.
    gitAnswers.saveSoon();
    // Branches merged into the main line (also through an autopilot round) or gone: their own extra packages go.
    const names = branches.map((b) => b.name);
    try {
      branchEnvs.sweep({ branches: names, finished });
    } catch (err) {
      log.error(`branch-space: couldn't clear away branches' own environments: ${err.message}`);
    }
    res.json({
      // Settings → "How finished branches join the main line": 'merge' (keep all commits) or 'squash' (squash into one commit).
      mergeMethod: await repo.mergeMethod(),
      // The combined steps among the commits drawn, to mark them with their branch's name (see squash.js).
      combined: combinedMarks(squashes.list(), commits),
      // `onlyHere`: kept on this computer only (no shared copy), so the project menu offers "Put it on GitHub".
      repo: { id, path: repoPath, name, remote, github, onlyHere: !remote && !(await hasOrigin(repoPath)) },
      defaultBranch,
      mainLine,
      releases,
      fixes: await fixBranches(repo).then((all) => Object.fromEntries(Object.entries(all).filter(([b]) => branches.some((x) => x.name === b)))).catch(() => ({})),
      branches,
      remoteBranches,
      remoteVsDefault,
      remoteVsLocal,
      commitCounts,
      defaultVsShared,
      commits,
      checkout,
      vsDefault,
      mergedInto,
      jobs: jobs.list(),
      suggestions: suggestions.list(),
      chats: chats.view(),
      chatArchive: chats.archiveView(),
      // Every job (the commands approved in a chat, and the Console's), without their output: each card or tab fetches its own.
      chatJobs: chatJobs.list(),
      // The files Claude made for the person, each with its runs (see deliverables.js).
      made: made.list(),
      // The shared Console's tabs, open and closed, each with its runs (job ids, see consoleTabs.js).
      consoleTabs: consoleTabs.list(),
      // The order its open tabs are shown in (ids), which the person can change.
      consoleOrder: consoleTabs.order,
      // The number of the newest tab there has been: one up to it that isn't in the list was removed (see tabState on the page).
      consoleLast: consoleTabs.lastN,
      chatSettings: chats.settings,
      // How many slots the project's queue has: lines of jobs that run side by side (see runQueue.js).
      jobSlots: chats.slotCount,
      // Whether the person paused the queue: nothing new starts from it until they resume it (see Chats.setQueuePaused).
      queuePaused: chats.queuePaused,
      prs: prs.list(),
      // PRs accepted here whose main line is being brought up to date, or couldn't be (see runCatchUp).
      prCatchUps: await catchUpNotes().catch(() => []),
      openPrs: openPrs.view(),
      reviews: Object.fromEntries(reviews.entries),
      tasks: tasks.view(),
      // When GitHub's branches were last downloaded, and whether the last try failed (for "Last checked …").
      githubCheck,
      prVsBase,
      merged,
      links: await linkedState(),
      depStatus: await depsState(branches.map((b) => b.name), finished).catch(() => ({})),
      // This project's branches made for a task in another project ("Made for bike-fit · fix-saddle-height").
      madeFor: await madeForHere(branches.map((b) => b.name), { branches, main: defaultBranch, finished }).catch(() => ({})),
      // Whether Branch Space tags go into commits and PRs (Settings → Project).
      branchSpaceTags: jobs.tagsOn,
      // Whether the "Set up this project" card shows (the first time the project is opened, until dismissed).
      setupCard: await setupCard.show().catch(() => false),
      // Branches with results kept from their temporary folders (see outputs.js): the panel lists them.
      outputs: Object.fromEntries(branches.filter((b) => hasOutputs(dataDir, b.name)).map((b) => [b.name, true])),
      // Branches with their own extra packages in an overlay environment (see branchEnvs.js): the panel lists them.
      branchEnvs: branchEnvs.view(names),
      ...(await appState()),
    });
  }));

  /**
   * Mark in `vsDefault` / `remoteVsDefault` (each branch's comparison with the main line) the branches that went into
   * the main line as one combined step and haven't moved since: { status: 'merged', combined: <the step> }.
   */
  async function markCombined(vsDefault, remoteVsDefault, branches, remoteBranches, defaultBranch) {
    if (!squashes.list().length) return;
    const mainSha = branches.find((b) => b.name === defaultBranch)?.sha;
    const contains = (commit, into) => repo.isAncestor(commit, into);
    const here = await combinedLanded(squashes.list(), branches.filter((b) => vsDefault[b.name] && vsDefault[b.name].status !== 'merged'), mainSha, contains);
    for (const [name, r] of Object.entries(here)) vsDefault[name] = { status: 'merged', files: [], combined: r.commit };
    // GitHub's copies are compared with the main line here, or with GitHub's own when there is none here.
    const remoteMain = mainSha ?? remoteBranches.find((r) => r.branch === defaultBranch && r.remote === 'origin')?.sha;
    const there = await combinedLanded(squashes.list(), remoteBranches.filter((r) => remoteVsDefault[r.name] && remoteVsDefault[r.name].status !== 'merged'), remoteMain, contains);
    for (const [name, r] of Object.entries(there)) remoteVsDefault[name] = { status: 'merged', files: [], combined: r.commit };
  }

  /** A branch's own name: a branch only on GitHub (e.g. origin/feature) goes by the name its copy here shares. */
  const ownName = async (source) =>
    (await repo.branchExists(source)) ? source : (await repo.remoteBranches()).find((r) => r.name === source)?.branch ?? source;

  /**
   * Add to `mergedInto` ({ [branch]: [other branches] }) the branches that went into another branch than the main line
   * as one combined step (e.g. a feature into its autopilot round) and haven't moved since.
   */
  async function combinedElsewhere(mergedInto, branches, vsDefault) {
    const tips = new Map(branches.map((b) => [b.name, b.sha]));
    for (const b of branches) {
      if (vsDefault[b.name]?.status === 'merged') continue;
      for (const r of squashes.matching(b.name, b.sha)) {
        const into = r.into && tips.get(r.into);
        if (!into || r.into === b.name || (mergedInto[b.name] ?? []).includes(r.into)) continue;
        if (await repo.isAncestor(r.commit, into)) mergedInto[b.name] = [...(mergedInto[b.name] ?? []), r.into];
      }
    }
  }

  /** The record of the combined step that brought `source` into `target` already (it hasn't moved since), or null. */
  const combinedAlready = async (source, target) => {
    const sha = await repo.resolve(source).catch(() => null);
    return sha ? repo.combinedInto(await ownName(source), sha, `refs/heads/${target}`) : null;
  };

  /** How `source` joins `target`: the project's setting, or `choice` for this merge (see mergeMethodFor). */
  // (`remotes`: so GitHub's own copy of the target, `origin/main` into `main`, always keeps every step.)
  const methodFor = async (source, target, choice = null) => {
    const remotes = new Set(['origin', ...(await repo.remoteBranches().catch(() => [])).map((r) => r.remote).filter(Boolean)]);
    return mergeMethodFor({ source, target, defaultBranch: await currentDefault(), setting: await repo.mergeMethod(), choice, rounds: roundBranches(tasks.view()), remotes });
  };

  /**
   * The message for combining `source` into `target` (at `before`): Claude writes one plain summary of what the branch
   * did; when it can't, the task's title or branch name and the first lines of the branch's steps (see squash.js).
   */
  // The GitHub issues the work on `source` was made for (see Tasks.issuesFor): its merge says "Fixes #N" for each
  // (see withFixesLines in repo.js), and merging it into the main line closes them (see closeIssuesMergedBy).
  const mergedIssues = (source) => {
    const numbers = new Set(tasks.issuesFor(source));
    // A branch where Claude sorted out a clash holds the work of the branch it was merging.
    const job = jobs.list()[source];
    if (job?.kind === 'resolve' && job.mergeSource) for (const n of tasks.issuesFor(job.mergeSource)) numbers.add(n);
    return [...numbers].sort((a, b) => a - b);
  };

  const squashMessageFor = (source, target) => async ({ before }) => {
    const job = jobs.list()[source];
    const task = job && job.kind !== 'resolve' && job.kind !== 'catch-up' ? originalTask(job) : null;
    const title = tasks.tasks.find((t) => t.branch === source)?.title ?? null;
    const ask = (prompt) => askClaude(prompt, { cwd: repo.path, project: repo.path, timeoutMs: 120_000, tooLong: 'Claude took too long to write the message' });
    const { message, steps } = await writeSquashMessage(repo, { source, target, before, title, task, summary: job?.summary ?? null, ask });
    lastSquashSteps.set(source, steps);
    return message;
  };
  const lastSquashSteps = new Map(); // source -> how many steps its last combined step held

  /** Remember that `source` went into `target` as the one combined step a merge() with method 'squash' made. */
  const recordSquash = async (source, target, result) => {
    // A branch where Claude sorted out a clash also carries the branch it was merging: that one is finished too.
    const job = jobs.list()[source];
    const also = [];
    if (job?.kind === 'resolve' && job.mergeSource) {
      const sha = await repo.resolve(`refs/heads/${job.mergeSource}`).catch(() => null);
      if (sha && (await repo.isAncestor(sha, result.head))) also.push({ branch: job.mergeSource, head: sha });
    }
    return squashes.add({ branch: await ownName(source), head: result.head, commit: result.after, into: target, base: result.before, steps: lastSquashSteps.get(source) ?? null, also });
  };

  // Settings → "Branch Space tags": whether commits made in other projects' copies and PR descriptions say which
  // project and branch the work was made for (see tagsOn() in deps.js).
  router.post('/branch-space-tags', wrap(async (req, res) => {
    await setTagsOn(repo, req.body?.on !== false);
    jobs.tagsOn = await tagsOn(repo);
    broadcast({ type: 'graph' });
    res.json({ ok: true, branchSpaceTags: jobs.tagsOn });
  }));

  // Settings → "How finished branches join the main line": 'merge' (keep all commits) or 'squash' (squash into one commit).
  router.post('/merge-method', wrap(async (req, res) => {
    await repo.setMergeMethod(String(req.body?.method ?? ''));
    broadcast({ type: 'graph' });
    res.json({ ok: true, mergeMethod: await repo.mergeMethod() });
  }));

  // A combined step on the main line: which branch it came from, and that branch's original steps (while git still
  // has them), for the commit's side panel.
  router.get('/combined', wrap(async (req, res) => {
    const r = squashes.find(String(req.query.sha ?? ''));
    if (!r) return res.json({ record: null });
    // (A ':' is in the name of a branch in someone else's fork, see followedHere; never in one here.)
    const current = r.branch.includes(':') ? null : await repo.resolve(`refs/heads/${r.branch}`).catch(() => null);
    const steps = r.base ? await repo.details(r.head, r.base).then((d) => d.commits).catch(() => null) : null;
    res.json({ record: r, branchHere: current ? (current === r.head ? 'same' : 'moved') : null, steps });
  }));

  // Settings: choose which branch is the main line (`branch`), or null to let Branch Space work it out.
  router.post('/main-line', wrap(async (req, res) => {
    const branch = req.body?.branch ? String(req.body.branch) : null;
    await repo.setMainLine(branch);
    broadcast({ type: 'graph' });
    res.json({ ok: true, defaultBranch: await repo.defaultBranch() });
  }));

  // Settings → "Bring along into branch copies" (see server/bringAlong.js): files and folders git doesn't keep that
  // are copied or shared into the copies where Claude works and the chat's commands run.
  const bringAlongReply = async (items = readBringAlong(dataDir)) => ({
    // (node_modules where copies install their own packages isn't brought along: marked so, see nodeInstall.js.)
    items: markInstalled(await bringAlongState(repoPath, items), repoPath),
    options: await bringAlongOptions(repoPath),
  });
  router.get('/bring-along', wrap(async (_req, res) => {
    res.json(await bringAlongReply());
  }));
  router.post('/bring-along', wrap(async (req, res) => {
    if (!Array.isArray(req.body?.items)) return res.status(400).json({ error: 'Send the list of items to bring along' });
    res.json(await bringAlongReply(saveBringAlong(dataDir, req.body.items, repoPath)));
  }));

  // Settings → "Bring along into copies of the projects this one uses": the same, for the copies of linked projects
  // a task works with (see deps.js). A project's own list (from its own Settings) is used when it has one; otherwise
  // the one set for it here, which can be changed only then.
  const linkedBringAlongReply = async (p) => {
    const { items, from } = linkedBringAlong({ ownDataDir: ownDataDirFor(p), dataDir, depPath: p });
    const exists = fs.existsSync(p);
    return {
      path: p,
      name: path.basename(p),
      from,
      missing: !exists,
      items: exists ? await bringAlongState(p, items) : items,
      options: exists && from === 'here' ? await bringAlongOptions(p) : [],
    };
  };
  router.get('/links/bring-along', wrap(async (_req, res) => {
    res.json({ projects: await Promise.all(links.list().map(linkedBringAlongReply)) });
  }));
  router.post('/links/bring-along', wrap(async (req, res) => {
    const p = path.resolve(String(req.body?.path ?? ''));
    if (!req.body?.path || !links.has(p)) return res.status(400).json({ error: 'This project doesn’t use that project' });
    if (!Array.isArray(req.body?.items)) return res.status(400).json({ error: 'Send the list of items to bring along' });
    if (linkedBringAlong({ ownDataDir: ownDataDirFor(p), dataDir, depPath: p }).from === 'own') {
      return res.status(409).json({ error: `${path.basename(p)} has its own list in its own Settings: change it there` });
    }
    saveLinkedBringAlong(dataDir, p, req.body.items);
    res.json(await linkedBringAlongReply(p));
  }));

  // The "Set up this project" card (see setupCard.js): shown the first time a project is opened, until dismissed. A
  // project with tasks, jobs (Claude's or the Console's) or Branch Space work in its main line counts as set up already,
  // except on a fresh install (no models.json in the app's home folder yet): then the card shows until answered once.
  const setupCard = new SetupCard(dataDir, {
    stateDir: opts.stateDir ?? HOME_STATE,
    history: async () => hasHistory({
      tasks: tasks.tasks.length,
      // Claude's jobs on branches, and the commands and jobs run from chats and the Console.
      jobs: jobs.jobs.size + chatJobs.items.size,
      squashes: squashes.list().length,
      mergedWork: await mainLineHasBranchSpaceWork(repo, await repo.defaultBranch(await repo.branches()).catch(() => null)),
    }),
  });
  router.post('/setup-card/dismiss', (_req, res) => {
    setupCard.dismiss();
    res.json({ setupCard: false });
    broadcast({ type: 'graph' });
  });

  // Settings → "Folders not looked in for files a run made" (see server/skipFolders.js): the folder names skipped when a
  // finished job's files are listed. Each change is one step: { add }, { remove }, { restore: true } (the defaults taken
  // off come back) or { reset: true }. `removed`: the defaults taken off, for "Restore defaults".
  const skipFoldersReply = (setting = readSkipFolders(dataDir)) => ({
    rows: skipFolderRows(setting),
    removed: removedDefaults(setting),
    changed: setting.removed.length > 0 || setting.added.length > 0,
  });
  router.get('/skip-folders', (_req, res) => res.json(skipFoldersReply()));
  router.post('/skip-folders', (req, res) => {
    const { add, remove, restore, reset } = req.body ?? {};
    let next;
    try {
      next = changeSkipFolders(readSkipFolders(dataDir), { add, remove, restore: restore === true, reset: reset === true });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(skipFoldersReply(saveSkipFolders(dataDir, next)));
  });

  // Settings → "Folders chat Claude may read" (see server/chatReadFolders.js): folders outside the project this project's
  // chats may read. Each change is one step, { add: a path as typed } or { remove: a saved path }; a folder that can't
  // be added is refused with the reason. Also whether chats may read the project's job logs, { jobLogs: true | false }
  // (on by default, see server/chatJobLogs.js). Counts from the next chat message.
  const readFoldersReply = () => ({
    folders: readFolderRows(dataDir, { project: repo.path }).map((r) => ({ ...r, shown: tildePath(r.folder) })),
    max: MAX_READ_FOLDERS,
    jobLogs: readChatJobLogs(dataDir),
    jobLogsFolder: tildePath(jobLogsDir(dataDir)),
  });
  router.get('/chat-read-folders', (_req, res) => res.json(readFoldersReply()));
  router.post('/chat-read-folders', (req, res) => {
    const { add, remove, jobLogs } = req.body ?? {};
    if (typeof jobLogs === 'boolean') {
      saveChatJobLogs(dataDir, jobLogs);
      return res.json(readFoldersReply());
    }
    try {
      saveReadFolders(dataDir, changeReadFolders(readReadFolders(dataDir), { add: typeof add === 'string' ? add : null, remove: typeof remove === 'string' ? remove : null }, { dataDir, project: repo.path }));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(readFoldersReply());
  });

  // Releases (see server/releases.js): named points such as v1.4, kept as git tags with release notes.
  const commitParam = (value) => {
    const sha = String(value ?? '');
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new Error('That is not a commit');
    return sha;
  };
  router.get('/releases/draft', wrap(async (req, res) => {
    res.json(await releaseDraft(repo, commitParam(req.query.sha), { defaultBranch: await currentDefault() }));
  }));
  router.post('/releases', wrap(async (req, res) => {
    const { name: releaseName, notes, share } = req.body ?? {};
    const made = await markRelease(repo, { sha: commitParam(req.body?.sha), name: releaseName, notes, share: !!share });
    // On GitHub, also a GitHub Release with the notes on the project's Releases page. A fix for an older release
    // (off the main line) isn't made GitHub's "latest".
    if (made.shared && (await githubOverview.githubRepo())) {
      try {
        const latest = await repo.isAncestor(made.release.sha, await currentDefault());
        made.githubRelease = await githubOverview.createRelease({ name: made.release.name, notes: made.release.notes, latest });
      } catch (err) {
        made.shareError = `${made.release.name} is on GitHub as a tag, but its release notes couldn't be added to GitHub's Releases page: ${err.message}`;
      }
    }
    broadcast({ type: 'graph' });
    res.json(made);
  }));
  router.get('/releases/shared', wrap(async (req, res) => {
    res.json({ shared: await isShared(repo, String(req.query.name ?? '')) });
  }));
  router.post('/releases/remove', wrap(async (req, res) => {
    const releaseName = String(req.body?.name ?? '');
    // Its GitHub Release first: without its mark, GitHub would keep it as a draft.
    if (req.body?.fromShared) await githubOverview.deleteRelease(releaseName);
    const done = await removeRelease(repo, releaseName, { fromShared: !!req.body?.fromShared });
    broadcast({ type: 'graph' });
    res.json(done);
  }));

  // How would merging `source` into every other branch go? Used while dragging.
  router.get('/mergeability', wrap(async (req, res) => {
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

  // The branch panel's console: what Claude ran on the branch's latest job and what it printed (see server/console.js).
  router.get('/console', wrap(async (req, res) => {
    res.json(jobs.console(String(req.query.branch ?? '')) ?? { jobId: null, running: false, steps: [], dropped: 0, live: null });
  }));

  /**
   * What a branch's work is compared with (its side panel's list of changes, its review view and Code Space's
   * comparison): where Claude's task on it started; with no task, the main line, or, once the branch has been merged
   * into the main line, the main line just before it went in (see mergeInto in server/review.js).
   * { base, label, unreviewable }: `unreviewable` says why the review view would show nothing (the branch is in the
   * main line but no merge shows what it brought in), else null.
   */
  async function branchBase(branch, head, defaultBranch) {
    const job = jobs.jobs.get(branch);
    if (job?.baseSha) return { base: job.baseSha, label: job.base ?? 'where it started', unreviewable: null };
    const merged = await mergeInto(repo, defaultBranch, head).catch(() => ({ merged: false }));
    if (merged.before) return { base: merged.before, label: `${defaultBranch} just before it went in`, unreviewable: null };
    return {
      base: defaultBranch,
      label: defaultBranch,
      unreviewable: merged.merged
        ? `Everything here is already in ${defaultBranch}, and there's no merge that shows what this branch brought in (it went in without one, or has no work of its own), so there's nothing separate to review.`
        : null,
    };
  }

  router.get('/details', wrap(async (req, res) => {
    const branch = String(req.query.branch);
    const branches = await repo.branches();
    const defaultBranch = await repo.defaultBranch(branches);
    const job = jobs.jobs.get(branch);
    // Default branch: just its recent history. Other branches: what changed since they started (see branchBase).
    const compared = branch === defaultBranch ? null : await branchBase(branch, branch, defaultBranch);
    const details = await repo.details(branch, compared?.base ?? null);
    // A branch's copy on the shared copy (GitHub): what "Send this branch to GitHub" would send. The main line's
    // comparison is in the state already (defaultVsShared).
    const shared = branch === defaultBranch ? null : await compareWithRemote(repo, branch).catch(() => null);
    res.json({ branch, comparedTo: compared?.label ?? null, unreviewable: compared?.unreviewable ?? null, ...details, shared, job: job ?? null });
  }));

  // The review view of a branch (see server/reviewView.js): what was asked, what changed in the design, where to
  // look closely and the diffs, compared with where it started (like the side panel's list of changes).
  router.get('/review-view', wrap(async (req, res) => {
    const branch = String(req.query.branch ?? '');
    const branches = await repo.branches();
    const defaultBranch = await repo.defaultBranch(branches);
    const local = branches.some((b) => b.name === branch);
    const remoteBranch = !local && (await repo.remoteBranches()).find((r) => r.name === branch);
    if (!local && !remoteBranch) throw new Error(`There is no branch called '${branch}'`);
    if (branch === defaultBranch) throw new Error(`'${branch}' is the main line: pick another branch to see what it changes`);
    const job = jobs.jobs.get(branch) ?? null;
    const head = remoteBranch ? remoteBranch.sha : `refs/heads/${branch}`;
    // A merged branch is compared with the main line just before it went in, so the view shows what it brought in.
    const { base, label: baseLabel, unreviewable } = await branchBase(branch, head, defaultBranch);
    if (unreviewable) throw new Error(unreviewable);
    const commits = job ? [] : (await repo.details(head, base).catch(() => ({ commits: [] }))).commits;
    const view = await reviewView(codeSpace, { ref: head, base, baseLabel, asked: askedForBranch({ job, commits }) });
    res.json({ branch, comparedTo: baseLabel, ...view, evidence: await evidenceOf(view, local ? branch : null) });
  }));

  // The changes to one file (the diff window): `from`/`to` are the two commits compared (a comparison's mergeBase
  // and head); with `folder=1` instead of `to`, commit `from` is compared with the file as it is in the project's own
  // folder now (its unsaved edits); with `symbol` (and `kind`) only the changes to that class or function.
  router.get('/diff', wrap(async (req, res) => {
    const from = String(req.query.from ?? '');
    const folder = req.query.folder === '1';
    if (folder && remote) throw new Error("This project's copy is downloaded by the app, not a folder of your own");
    const to = folder ? null : String(req.query.to ?? '');
    if (!/^[0-9a-f]{40,64}$/i.test(from) || (!folder && !/^[0-9a-f]{40,64}$/i.test(to))) throw new Error('Those are not commits');
    const file = String(req.query.path ?? '');
    if (!file) throw new Error('Which file?');
    res.json(await fileDiff(repo, from, to, {
      path: file,
      oldPath: req.query.oldPath ? String(req.query.oldPath) : null,
      symbol: req.query.symbol ? String(req.query.symbol) : null,
      kind: req.query.kind ? String(req.query.kind) : null,
    }));
  }));

  // Code Space: the semantic model of a branch or commit (`ref`, default: the main line): its subsystems, files,
  // classes and functions with their descriptions and whether those are up to date. `only`: comma-separated files or
  // folders whose classes and functions to include (all, up to a limit, when not given).
  // Comparing: `base` (a branch or commit) marks what is new, changed or removed since the two parted ways;
  // `compare=1` without `base` compares a branch with where it started (like its review view).
  router.get('/codespace', wrap(async (req, res) => {
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    const ref = req.query.ref ? String(req.query.ref) : defaultBranch;
    const only = req.query.only ? String(req.query.only).split(',').map((s) => s.trim()).filter(Boolean) : null;
    let base = req.query.base ? String(req.query.base) : null;
    let baseLabel = base;
    if (!base && req.query.compare) ({ base, label: baseLabel } = await branchBase(ref, ref, defaultBranch));
    if (req.query.baseLabel) baseLabel = String(req.query.baseLabel).slice(0, 200);
    res.json(await codeSpace.model(ref, { only, base, baseLabel }));
  }));

  // Code Space: one class's or function's source at `ref` (`path`, and `symbol` like Class.method; the whole file
  // without it).
  router.get('/codespace/source', wrap(async (req, res) => {
    const ref = req.query.ref ? String(req.query.ref) : await repo.defaultBranch(await repo.branches());
    res.json(await codeSpace.source(ref, String(req.query.path ?? ''), req.query.symbol ? String(req.query.symbol) : null));
  }));

  // Code Space: whether a branch (`ref`, default: the main line) has a map Claude can start its tasks from.
  router.get('/codespace/has-map', wrap(async (req, res) => {
    const ref = req.query.ref ? String(req.query.ref) : await repo.defaultBranch(await repo.branches());
    res.json({ ref, hasMap: await codeSpace.hasMap(ref) });
  }));

  // "Describe this project": an ordinary task on `code-space/describe` (or -2, -3, … when taken) that writes the
  // project's .branch-space/ descriptions. `parts`: the parts of the project to describe (all when empty), out of
  // `all` (every part's name, so Claude is told which ones to leave out). `missing`: for chosen parts that are partly
  // described, part name -> the code files there with no description yet (Claude describes only those). `stale`:
  // part name -> code files with descriptions that may be out of date (Claude rewrites or confirms them).
  router.post('/codespace/describe', wrap(async (req, res) => {
    refuseWhileUpdating();
    const base = await repo.defaultBranch(await repo.branches());
    const running = Object.values(jobs.list()).find((j) => j.purpose === 'describe' && j.status === 'running');
    if (running) throw new Error(`Claude is already describing this project, on ${running.branch}`);
    const names = (v) => (Array.isArray(v) ? v.map((x) => String(x).trim().slice(0, 200)).filter(Boolean).slice(0, 200) : []);
    const all = names(req.body.all);
    const parts = names(req.body.parts);
    const whole = !parts.length || (all.length > 0 && all.every((a) => parts.includes(a)));
    // Part name -> file paths, for the chosen parts only.
    const byPart = (v) => {
      const out = {};
      const given = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
      for (const [part, files] of Object.entries(given)) {
        const name = String(part).trim().slice(0, 200);
        const list = names(files).slice(0, 500);
        if (name && list.length && (whole || parts.includes(name))) out[name] = list;
      }
      return out;
    };
    const missing = byPart(req.body.missing);
    const stale = byPart(req.body.stale);
    const taken = new Set(await takenNames());
    let branch = 'code-space/describe';
    for (let i = 2; taken.has(branch); i++) branch = `code-space/describe-${i}`;
    const prompt = describePrompt({
      parts: whole ? [] : parts,
      others: whole ? [] : all.filter((a) => !parts.includes(a)),
      existing: await codeSpace.hasMap(base),
      missing,
      stale,
    });
    const job = await jobs.start({ branch, base, prompt, purpose: 'describe' });
    broadcast({ type: 'graph' });
    res.json({ job });
  }));

  // Settings → Project → Code Space. `upkeep`: whether jobs keep the descriptions up to date (kept in the project's
  // own storage, see readCodeSpaceUpkeep); `hasMap`: whether the main line has a .branch-space/ map at all (without
  // one, neither control does anything). POST { upkeep: true | false } changes the setting; nothing in the repo moves.
  const codeSpaceSettings = async () => {
    const base = await repo.defaultBranch(await repo.branches());
    return { base, upkeep: readCodeSpaceUpkeep(dataDir), hasMap: await codeSpace.hasMap(base) };
  };
  router.get('/codespace/settings', wrap(async (_req, res) => res.json(await codeSpaceSettings())));
  router.post('/codespace/settings', wrap(async (req, res) => {
    if (typeof req.body?.upkeep !== 'boolean') return res.status(400).json({ error: 'Say whether to keep the descriptions up to date (upkeep: true or false)' });
    saveCodeSpaceUpkeep(dataDir, req.body.upkeep);
    res.json(await codeSpaceSettings());
  }));

  // "Remove Code Space from this project…": the branch it would make (`code-space/remove`, or -2, -3, … when taken)
  // and the other branches with description changes not on the main line yet (their jobs keep updating them, and
  // merging them after the removal clashes), for the confirmation. Evidence files don't count (new files, no clash).
  const freeRemoveName = async () => {
    const taken = new Set(await takenNames());
    let branch = 'code-space/remove';
    for (let i = 2; taken.has(branch); i++) branch = `code-space/remove-${i}`;
    return branch;
  };
  router.get('/codespace/remove', wrap(async (_req, res) => {
    const base = await repo.defaultBranch(await repo.branches());
    const touching = await repo.branchesChanging(base, CODE_SPACE_FOLDER, { except: EVIDENCE_DIR });
    res.json({ base, branch: await freeRemoveName(), hasMap: await codeSpace.hasMap(base), touching });
  }));
  // Makes that branch from the main line, with one commit that removes .branch-space/ (plain git, no Claude). The main
  // line itself is never changed: the person merges the branch like any other, and not merging it is the undo.
  router.post('/codespace/remove', wrap(async (_req, res) => {
    const base = await repo.defaultBranch(await repo.branches());
    const branch = await freeRemoveName();
    await repo.removeFolderOnNewBranch({
      name: branch,
      base,
      folder: CODE_SPACE_FOLDER,
      message: `Remove Code Space descriptions\n\nRemoves the ${CODE_SPACE_FOLDER}/ folder (Settings → Project → Code Space → Remove Code Space from this project).`,
    });
    broadcast({ type: 'graph' });
    res.json({ branch, base });
  }));

  // "Go to…" (GoTo.jsx): the commit a typed hash names, also one older than the commits drawn; then, once picked,
  // drawn from now on with the rest (see shownCommits).
  router.get('/commits/resolve', wrap(async (req, res) => {
    res.json(await repo.resolveCommit(req.query.hash));
  }));
  // Commits whose message contains the text, from the whole history (not only the commits drawn).
  router.get('/commits/search', wrap(async (req, res) => {
    res.json({ commits: await repo.searchCommits(req.query.q, req.query.limit) });
  }));
  router.post('/commits/show', wrap(async (req, res) => {
    const found = await repo.resolveCommit(req.body?.sha);
    if (found.error) return res.status(404).json({ error: found.error === 'ambiguous' ? 'More than one commit starts with that' : 'No such commit' });
    shownCommits.delete(found.sha);
    shownCommits.add(found.sha);
    while (shownCommits.size > SHOWN_COMMITS_MAX) shownCommits.delete(shownCommits.values().next().value);
    res.json({ commit: found });
  }));

  // One commit, to look at it (clicking a commit dot shows this; making a branch from it is a separate step).
  router.get('/commit', wrap(async (req, res) => {
    const sha = String(req.query.sha ?? '');
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new Error('That is not a commit');
    res.json(await repo.commitInfo(sha, { remote: 'origin', main: await currentDefault() }));
  }));

  router.post('/branches', wrap(async (req, res) => {
    const { from, name: branchName, prompt, idea } = req.body;
    if (!prompt?.trim()) throw new Error('Describe what the new branch should do');
    if (!branchName?.trim()) throw new Error('Give the new branch a name');
    refuseWhileUpdating();
    const deps = await choicesFor(cleanChoices(req.body.deps, links.list()), links.list());
    // "Fix this release": the branch starts from the release, and Claude is told what it is for.
    const fixes = req.body.fixes ? String(req.body.fixes) : null;
    if (fixes && !(await repo.run(['rev-parse', '--verify', '-q', `refs/tags/${fixes}`], { allowFail: true })).stdout.trim()) {
      throw new Error(`There is no release called ${fixes}`);
    }
    const task = fixes ? `${prompt.trim()}\n\n${fixPromptNote(fixes, await currentDefault())}` : prompt.trim();
    // The model and reasoning level picked under "Model" (none: what Settings has for "Building branches").
    const model = cleanTaskModel(req.body.model) ?? undefined;
    const job = await jobs.start({ branch: branchName.trim(), base: from, prompt: task, deps, runDepChoice: runDeps.clean(req.body.runDeps), model, ...(await mapFor(from)) });
    if (fixes) await markFixBranch(repo, job.branch, fixes);
    // Built from one of Claude's ideas: take it off that branch's list.
    if (idea?.branch && idea?.id) suggestions.remove(String(idea.branch), String(idea.id));
    broadcast({ type: 'graph' });
    res.json({ job });
  }));

  // "Keep working on this branch": a new request that Claude builds on the existing `branch` itself, on top of the
  // work already there, instead of on a new branch made from it (see Jobs.workOn).
  router.post('/branches/work-on', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const prompt = String(req.body.prompt ?? '');
    if (!prompt.trim()) throw new Error('Describe what Claude should do on this branch');
    refuseWhileUpdating();
    const mainBranch = await repo.defaultBranch(await repo.branches());
    // (No choices sent: the copies Claude had last time; "doesn't use" for every project: none.)
    const chosen = cleanChoices(req.body.deps, links.list());
    const deps = chosen ? await choicesFor(chosen, links.list()) : undefined;
    const job = await jobs.workOn({ branch, prompt, mainBranch, deps, ...(req.body.runDeps ? { runDepChoice: runDeps.clean(req.body.runDeps) } : {}), model: cleanTaskModel(req.body.model) ?? undefined, ...(await mapFor(branch)) });
    if (req.body.idea?.branch && req.body.idea?.id) suggestions.remove(String(req.body.idea.branch), String(req.body.idea.id));
    broadcast({ type: 'graph' });
    res.json({ job });
  }));

  // "Continue this task": Claude's job on `branch` failed or was interrupted; Claude carries on on the same branch,
  // resuming its saved conversation when it can (see Jobs.continueOn). The earlier attempt stays in the job's history.
  // "Continue with another model…" sends `model` ({ model, effort }): Claude carries on with it, and it becomes the
  // task's own model (as if picked in the task's details), so later continues and answers use it too.
  // While autopilot holds the task stopped there by Claude's usage limit (see Tasks.heldByAutopilot), autopilot is the
  // only one to carry it on: this does what "Carry on now" does (answers { autopilot: true, task } without a job), so
  // an old page or a second click can't start Claude there a second time.
  router.post('/branches/continue', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const picked = req.body.model ? cleanTaskModel(req.body.model) : null;
    res.json(await continueBranch(branch, { model: picked }));
  }));

  /**
   * Carry on the unfinished work on `branch` (see "/branches/continue"): { job }, or { autopilot: true, task, tasks }
   * when autopilot holds its task and carries it on itself. Work stopped by Claude's usage limit goes on in the same
   * conversation, on the account the project uses now (spawnClaude looks it up as Claude starts).
   */
  async function continueBranch(branch, { model: picked = null } = {}) {
    refuseWhileUpdating();
    const held = tasks.carryOnHeld(branch, { model: picked });
    if (held) {
      await autopilotTick();
      return { autopilot: true, task: held, tasks: tasks.view() };
    }
    const job = await jobs.continueOn({ branch, ...(picked ? { model: picked } : taskModelFor(branch)) });
    // The task list shows it with the unfinished tasks while Claude carries on, and as done once it has finished.
    tasks.continued({ from: branch, branch, prompt: job.originalPrompt, base: job.base, attempt: job.attempt, model: picked });
    broadcast({ type: 'graph' });
    return { job };
  }

  // "Continue at 13:10": work stopped by Claude's usage limit carries on by itself at `at` (ms), when the limit of the
  // account it ran on resets; `at` null: not by itself after all. See continueDue below.
  router.post('/branches/continue-later', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const at = req.body.at == null ? null : Number(req.body.at);
    const job = jobs.continueLater(branch, at);
    broadcast({ type: 'job', job });
    res.json({ job });
  }));

  // "Continue them on <account>": every branch whose work Claude's usage limit stopped carries on, on the account the
  // project uses now (after the person switched accounts, or signed in again); `branches` in the body limits it to those (still stopped). { continued: [branch], problems: [{ branch, error }] }.
  router.post('/branches/continue-stopped', wrap(async (req, res) => {
    res.json(await continueStopped(Array.isArray(req.body?.branches) ? req.body.branches.map(String) : null));
  }));

  async function continueStopped(only = null) {
    const continued = [];
    const problems = [];
    // With a list (the branches the page showed), exactly those that are still stopped; otherwise all that are.
    const stopped = [...jobs.stoppedByLimit(), ...jobs.stoppedBySignIn()];
    for (const branch of only ? stopped.filter((b) => only.includes(b)) : stopped) {
      try {
        await continueBranch(branch);
        continued.push(branch);
      } catch (err) {
        problems.push({ branch, error: err.message });
      }
    }
    return { continued, problems };
  }

  /**
   * Work stopped by the usage limit that the person asked to carry on at the reset time (see continue-later): carry
   * it on once that time has come. If it can't be (say, the app is waiting to update), it is tried again on the next
   * check; a reason it never can (the branch is gone) is kept on the job, for the branch panel, and it stops trying.
   */
  let continuingDue = false;
  async function continueDue() {
    if (continuingDue || closed) return;
    continuingDue = true;
    try {
      for (const branch of jobs.dueToContinue()) {
        try {
          await continueBranch(branch);
        } catch (err) {
          if (/updat|restart/i.test(err.message)) continue; // the app is about to update: next time
          const job = jobs.list()[branch];
          if (job?.status === 'limit') {
            jobs.update(job, { continueAt: undefined, continueError: err.message });
            jobs.save();
          }
          log.error(`branch-space: couldn't carry on ${branch} after the usage limit: ${err.message}`);
        }
      }
    } finally {
      continuingDue = false;
    }
  }
  timers.push(setInterval(() => continueDue().catch(() => {}), 15_000));

  // "Stop": end Claude's work on `branch` now. The work so far is kept; the job ends as 'stopped' (see Jobs.stop), so
  // it can be continued above or started over from another branch below.
  router.post('/branches/stop', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    // "Stop Claude and autopilot": autopilot goes off first, so no new task starts when this one ends. As with the task
    // list's "Stop both", the branch's task isn't marked failed: it goes back to the queue to carry on from its branch
    // when autopilot is started again (see Tasks.stopAutopilotWithTask and jobEnded).
    const marked = req.body.andAutopilot ? tasks.stopAutopilotWithTask(branch) : null;
    let job;
    try {
      job = jobs.stop(branch);
    } catch (err) {
      if (marked) delete marked.stopWithAutopilot; // nothing was stopped: the mark mustn't catch a later ending
      throw err;
    }
    res.json({ job, ...(req.body.andAutopilot ? { tasks: tasks.view() } : {}) });
  }));

  // "Start over from another branch": Claude's unfinished task on `branch` (stopped, failed or interrupted) is thrown
  // away and started afresh, with the same request, on a branch of the same name made from `from` (e.g. when it was
  // started from the wrong branch by mistake). The old work can be brought back with the usual undo of a removal.
  router.post('/branches/restart', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const from = String(req.body.from ?? '').trim();
    refuseWhileUpdating();
    const previous = jobs.list()[branch];
    if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}': stop it first`);
    if (tasks.heldByAutopilot(branch)) throw new Error('Autopilot carries on this task here by itself. To start it over instead, stop autopilot first.');
    // A task built right on an existing branch (onBase): starting over would throw away that branch's earlier work too.
    if ((tasks.waitingOn(branch) ?? tasks.taskOn(branch))?.onBase) {
      throw new Error(`This task continued the existing branch '${branch}', so starting it over here would throw away that branch's earlier work too. Continue it instead, or put it back in the list.`);
    }
    if (!canRestart(previous)) throw new Error(`Claude's task on '${branch}' isn't unfinished, so there is nothing to start over`);
    if (!from) throw new Error('Pick the branch to start the task from');
    if (from === branch) throw new Error(`The task can't start from '${branch}' itself: pick another branch`);
    if (!(await repo.branchExists(from))) throw new Error(`There is no branch called '${from}'`);
    const busy = busyWith(branch);
    if (busy) throw new Error(`${busy}. Wait for it to finish first.`);
    const prompt = originalTask(previous);
    const deps = await choicesFor(cleanChoices(restartChoices(previous, links.list()), links.list()), links.list());
    const sha = await removeLocal(branch);
    outcomes.rebuilt({ branch }); // started over: the earlier build counts as needing rework
    let job;
    try {
      const own = taskModelFor(branch);
      job = await jobs.start({ branch, base: from, prompt, deps, purpose: previous.purpose, model: 'model' in own ? own.model : previous.model, ...(await mapFor(from)) });
    } catch (err) {
      // Couldn't start: put the old work back as it was.
      const saved = removed.get(branch);
      await repo.restoreBranch(branch, sha).catch(() => {});
      if (saved) {
        removed.delete(branch);
        restoreRemoved(branch, saved);
      }
      broadcast({ type: 'graph' });
      throw err;
    }
    tasks.restarted({ branch, base: from });
    broadcast({ type: 'graph' });
    res.json({ job, sha, tasks: tasks.view() });
  }));

  // Claude stopped its work on `branch` to ask something: the person's answer (or `decide`: let Claude choose) and
  // Claude carries on on the same branch, in its saved conversation when it can (see Jobs.answer). What was said
  // about the question in the branch's chat goes along, and the chat shows the answer under the question.
  router.post('/branches/answer', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    const job = await jobs.answer({ branch, answer: req.body.answer, decide: !!req.body.decide, talk: chats.questionTalk(branch), ...taskModelFor(branch) });
    const given = job.questions?.at(-1);
    chats.questionAnswered(branch, { answer: given?.decided ? '' : given?.answer, decided: !!given?.decided });
    tasks.answered(branch);
    broadcast({ type: 'graph' });
    res.json({ job, tasks: tasks.view() });
  }));

  // Remove a branch. What was removed is remembered (until the app restarts) so it can be undone.
  const removed = new Map(); // branch -> { sha, job, ideas }
  const ownWorktrees = path.join(dataDir, 'worktrees');
  // Why `branch` can't be removed right now (Claude is busy with it), or null.
  const busyWith = (branch) => {
    if (jobs.isRunning(branch)) return `Claude is still working on '${branch}'`;
    if (chats.isThinking(branch)) return `Claude is replying in the chat about '${branch}'`;
    if (suggestions.list()[branch]?.status === 'thinking') return `Claude is still thinking of ideas for '${branch}'`;
    return null;
  };
  /**
   * Why `branch` can't be removed now (busyWith), also when it is autopilot's gathering branch and tasks' work is still
   * on its way into it (see Tasks.inFlightFor): removing it then, e.g. after it was merged into the main line part-way
   * through a run, would leave that work out ("that branch isn't there any more").
   */
  const busyToRemove = (branch) => {
    const busy = busyWith(branch);
    if (busy) return busy;
    const coming = tasks.inFlightFor(branch).length;
    return coming ? `Autopilot still adds the work of ${coming === 1 ? 'a task' : `${coming} tasks`} to '${branch}'` : null;
  };
  const removeLocal = async (branch) => {
    const sha = await repo.removeBranch(branch, { ownWorktrees, beforeRemove: (folder) => keepOutputs(folder, outputsDir(dataDir, branch)) });
    // (An earlier removal of a branch of the same name can't be undone any more: what its chats' commands left goes now.)
    const earlier = removed.get(branch);
    if (earlier) chats.forgetForGood(earlier.chat);
    removed.set(branch, { sha, job: jobs.forget(branch), ideas: suggestions.forget(branch), pr: prs.forget(branch), chat: chats.forget(branch), runDeps: runDeps.forget(branch) });
    // (Its own extra packages go too; undo brings the branch back, and its overlay is built again when something runs.)
    branchEnvs.remove(branch);
    return sha;
  };
  // Put back what was removed with a branch (undo).
  const restoreRemoved = (branch, saved) => {
    jobs.restore(saved.job);
    suggestions.restore(saved.ideas);
    prs.restore(saved.pr);
    chats.restore(saved.chat);
    runDeps.restore(branch, saved.runDeps);
  };
  // Its window first asks what else may go (see branchRemoval.js): its jobs in the Console, each ticked or not, and the
  // files its commands made (`tabs=<id>,<id>`: also those of the ticked jobs' runs), as the Console's own Remove window
  // offers them.
  const removal = { chats, consoleTabs };
  const tabIds = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(String).filter(Boolean);
  router.get('/branches/remove-info', wrap(async (req, res) => res.json(removalInfo(removal, String(req.query.branch ?? '')))));
  router.get('/branches/remove-files', wrap(async (req, res) => res.json(await removalFiles(removal, String(req.query.branch ?? ''), { tabs: tabIds(req.query.tabs) }))));
  // `tabs`: the ids of its jobs in the Console to remove too (the others stay); `files`: which of the files remove-files
  // offered go to the bin first; `stopClaude`: Claude still builds it, and is stopped first. Neither comes back with undo; the commands in its chats do (they go with the chats,
  // see Chats.forget).
  router.post('/branches/remove', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    if (branch === defaultBranch) throw new Error(`'${branch}' is the main line and can't be removed`);
    // `stopClaude`: the person was told Claude stops and its work in progress is lost (see RemoveBranch.jsx).
    if (req.body.stopClaude === true) await stopClaudeFirst(jobs, branch);
    const busy = busyToRemove(branch);
    if (busy) throw new Error(`${busy}. Wait for it to finish first.`);
    const files = Array.isArray(req.body.files) ? req.body.files : [];
    const done = await removeBranchWith(removal, branch, { tabs: req.body.tabs === true ? true : tabIds(req.body.tabs), files }, removeLocal);
    broadcast({ type: 'graph' });
    res.json({ branch, ...done });
  }));

  // "Get the newest version from GitHub": a branch here that is only behind its copy on GitHub (for example after a
  // PR's clash was fixed and sent from another copy of the project) takes that copy's newest changes. Only ever
  // moves the branch forward: one with changes of its own, or open in a folder with unsaved changes, is left alone.
  router.post('/branches/get-newest', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!branch || !(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' here`);
    const busy = busyWith(branch);
    if (busy) throw new Error(`${busy}. Wait for it to finish first.`);
    const where = (await prs.githubRepo().catch(() => null)) ? 'GitHub' : 'the shared copy';
    const result = await catchUpFromRemote(repoPath, branch, { skip: (b) => !!busyWith(b) }).catch(() => 'failed');
    if (result === 'moved') {
      log.log(`branch-space: brought ${branch} up to date with ${where}`);
      // Its PR on GitHub has exactly this now: nothing is waiting to be sent.
      prs.tookNewest(branch, await repo.resolve(`refs/heads/${branch}`));
      broadcast({ type: 'graph' });
      return res.json({ branch, result });
    }
    broadcast({ type: 'graph' }); // what was downloaded may have changed the picture anyway
    // Is it the project's own folder that has it open (rather than one of the app's temporary ones)?
    const here = result === 'dirty' && !remote
      && (await repo.run(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true })).stdout.trim() === branch;
    const why = {
      current: `${branch} here is already the same as on ${where}.`,
      diverged: `${branch} here has changes of its own that ${where} doesn't have, so it can't simply take ${where}'s version. Nothing was changed.`,
      offline: `Couldn't reach ${where} to get its newest version. Check the connection and try again. Nothing was changed.`,
      dirty: `${branch} is open in ${here ? 'your project folder' : 'a folder'} with uncommitted changes, so it was left as it is. Commit or stash them first, then try again.`,
      busy: `Claude is busy with ${branch}. Wait for it to finish first.`,
      failed: `Couldn't bring ${branch} up to date (something in its folder is in the way). Nothing was changed.`,
    }[result] ?? `Couldn't bring ${branch} up to date. Nothing was changed.`;
    throw new Error(why);
  }));

  // "Bring in GitHub's changes": a branch here and its copy on GitHub have both changed. Downloads the copy's newest
  // version, tries joining the two in memory, and only when nothing clashes merges it in (as dragging the copy's
  // end-dot onto the branch does; see bringInRemote). A clash changes nothing and is answered with `result: 'clash'`
  // and the files, so the page opens "These branches clash". Sending the result to GitHub stays a separate press.
  // When it turns out only GitHub has changed, the branch simply takes its newest version (as get-newest does).
  router.post('/branches/bring-in-remote', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!branch || !(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' here`);
    const busy = busyWith(branch);
    if (busy) throw new Error(`${busy}. Wait for it to finish first.`);
    const where = (await prs.githubRepo().catch(() => null)) ? 'GitHub' : 'the shared copy';
    const done = await bringInRemote(repo, branch);
    broadcast({ type: 'graph' }); // what was downloaded may have changed the picture anyway
    const n = (count) => `${count} ${count === 1 ? 'commit' : 'commits'}`;
    if (done.result === 'merged') {
      log.log(`branch-space: brought ${where}'s changes into ${branch}`);
      const isDefault = branch === (await currentDefault());
      return res.json({
        branch, result: 'merged', brought: done.brought, before: done.before, after: done.after, isDefault, label: where,
        message: `Brought in ${n(done.brought)} from ${where}. Nothing clashed.`,
      });
    }
    if (done.result === 'clash') {
      return res.json({
        branch, result: 'clash', source: done.source, target: branch, files: done.files, unresolved: done.unresolved, unrelated: done.unrelated,
        message: `${where}'s changes clash with ${branch} here, so nothing was changed.`,
      });
    }
    if (done.result === 'only-theirs') {
      // Nothing of its own is missing there after all: the existing "Get the newest version" way.
      const moved = await catchUpFromRemote(repoPath, branch, { skip: (b) => !!busyWith(b) }).catch(() => 'failed');
      if (moved === 'moved') {
        prs.tookNewest(branch, await repo.resolve(`refs/heads/${branch}`));
        broadcast({ type: 'graph' });
        return res.json({ branch, result: 'moved', label: where, message: `${branch} now has the newest version from ${where}.` });
      }
      done.result = moved === 'dirty' ? 'dirty' : moved === 'offline' ? 'offline' : 'failed';
    }
    // Is it the project's own folder that has it open (rather than one of the app's temporary ones)?
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    const here = done.result === 'dirty' && !remote && (done.folder
      ? real(done.folder) === real(repoPath)
      : (await repo.run(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true })).stdout.trim() === branch);
    const why = {
      current: `${branch} here already has everything from ${where}. Nothing was changed.`,
      missing: `${where} has no copy of ${branch}, so there is nothing to bring in.`,
      'no-remote': `This project has no shared copy to bring changes in from.`,
      offline: `Couldn't reach ${where} to get its newest changes. Check the connection and try again. Nothing was changed.`,
      dirty: `${branch} is open in ${here ? 'your project folder' : 'a folder'} with uncommitted changes, so it was left as it is. Commit or stash them first, then try again.`,
    }[done.result] ?? `Couldn't bring ${where}'s changes into ${branch}. Nothing was changed.`;
    throw new Error(why);
  }));

  // "Clear merged branches": which branches here and on the remote have work that is all in the main line already
  // (also sent with the state, as `merged`).
  const findMergedNow = async () =>
    findMerged(repo, { defaultBranch: await currentDefault(), prs: prs.list(), busy: busyToRemove, ownWorktrees });

  // Remove the merged branches picked in the dialog: `local` (names here) and `remote` (like 'origin/feature').
  // Each is checked again first; ones that are no longer merged (or are busy now) are left alone and reported.
  const removedRemote = new Map(); // 'origin/feature' -> { remote, branch, sha }
  router.post('/branches/clear-merged', wrap(async (req, res) => {
    const wantLocal = new Set((req.body.local ?? []).map(String));
    const wantRemote = new Set((req.body.remote ?? []).map(String));
    const now = await findMergedNow();
    const result = { local: [], remote: [], failed: [] };
    for (const name of wantLocal) {
      const b = now.local.find((x) => x.name === name);
      if (!b) {
        const skipped = now.skipped.find((x) => x.name === name);
        result.failed.push({ name, error: skipped ? `${name} was left alone: ${skipped.why}` : `${name} isn't fully in ${now.defaultBranch} any more, so it was left alone` });
        continue;
      }
      try {
        await removeLocal(name);
        result.local.push(name);
      } catch (err) {
        result.failed.push({ name, error: err.message });
      }
    }
    for (const name of wantRemote) {
      const r = now.remote.find((x) => x.name === name);
      if (!r) {
        const skipped = now.skipped.find((x) => x.name === name);
        result.failed.push({ name, error: skipped ? `${name} was left alone: ${skipped.why}` : `${name} isn't fully in ${now.defaultBranch} any more, so it was left alone` });
        continue;
      }
      try {
        await removeRemoteBranch(repo, r);
        removedRemote.set(name, { remote: r.remote, branch: r.branch, sha: r.sha });
        result.remote.push(name);
      } catch (err) {
        result.failed.push({ name, error: err.message });
      }
    }
    if (result.local.length || result.remote.length) broadcast({ type: 'graph' });
    res.json(result);
  }));

  // Undo "Clear merged branches": put the branches back, here and on the remote.
  router.post('/branches/clear-merged/undo', wrap(async (req, res) => {
    const result = { local: [], remote: [], failed: [] };
    for (const branch of (req.body.local ?? []).map(String)) {
      const saved = removed.get(branch);
      try {
        if (!saved) throw new Error(`${branch} can't be brought back (was the app restarted since?)`);
        await repo.restoreBranch(branch, saved.sha);
        removed.delete(branch);
        restoreRemoved(branch, saved);
        result.local.push(branch);
      } catch (err) {
        result.failed.push({ name: branch, error: err.message });
      }
    }
    for (const name of (req.body.remote ?? []).map(String)) {
      const saved = removedRemote.get(name);
      try {
        if (!saved) throw new Error(`${name} can't be put back (was the app restarted since?)`);
        await restoreRemoteBranch(repo, saved);
        removedRemote.delete(name);
        result.remote.push(name);
      } catch (err) {
        result.failed.push({ name, error: err.message });
      }
    }
    broadcast({ type: 'graph' });
    res.json(result);
  }));

  // Undo a removal.
  router.post('/branches/restore', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const saved = removed.get(branch);
    if (!saved) throw new Error(`'${branch}' can't be brought back (was the app restarted since it was removed?)`);
    await repo.restoreBranch(branch, saved.sha);
    removed.delete(branch);
    restoreRemoved(branch, saved);
    broadcast({ type: 'graph' });
    res.json({ branch });
  }));

  // Ask Claude (read-only) for ideas for the next branches to make from `branch`.
  router.post('/suggestions', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    refuseWhileUpdating();
    const branches = await repo.branches();
    const defaultBranch = await repo.defaultBranch(branches);
    const { commits } = await repo.details(branch, null);
    const entry = await suggestions.start(branch, {
      defaultBranch,
      branches: branches.map((b) => b.name),
      tasks: [
        ...Object.values(jobs.list()).map((j) => j.prompt.replace(/\s+/g, ' ').slice(0, 300)),
        ...tasks.tasks.filter((t) => t.status === 'waiting').map((t) => `(planned, not started yet) ${t.title}`),
      ],
      commits: commits.map((c) => c.subject),
    });
    res.json({ entry });
  }));

  // Drop one idea from a branch's list.
  router.post('/suggestions/dismiss', wrap(async (req, res) => {
    suggestions.remove(String(req.body.branch), String(req.body.id));
    res.json({ ok: true });
  }));

  // Chat with Claude about a branch (read-only: nothing is built or changed).
  router.post('/chat', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    refuseWhileUpdating();
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    const attachments = cleanAttachments(dataDir, req.body.attachments);
    // (`runs`: the Console runs the message asks about, from "Ask Claude" on a job's tab; see runAsk.js.)
    res.json({ branch, chat: await chats.send(req.body.text, branch, { defaultBranch, attachments, runs: req.body.runs }) });
  }));

  // A file or picture attached to a new task or a chat message: the page sends the file itself (any type, as
  // application/octet-stream so no other body reader takes it) with its name and type in the address. The reply is
  // its record, which the page sends along with the task or message.
  router.post('/attachments', express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES + 1024 }), wrap(async (req, res) => {
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.json({ attachment: saveAttachment(dataDir, { name: req.query.name, type: req.query.type, data }) });
  }));

  // Look at an attached file again (pictures are shown in the chat and the task's window).
  router.get('/attachments/:id', (req, res) => {
    const found = findAttachment(dataDir, req.params.id);
    if (!found) return res.status(404).json({ error: 'That file isn\'t there any more' });
    res.sendFile(found.path, { headers: { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(found.name)}`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
  });

  // Send the last message again after Claude's reply to it didn't come (a usage limit, say).
  router.post('/chat/resend', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    refuseWhileUpdating();
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    res.json({ branch, chat: await chats.resend(branch, { defaultBranch }) });
  }));

  router.post('/chat/stop', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    chats.stop(branch);
    res.json({ branch, chat: chats.viewOf(branch) });
  }));

  // A command Claude asked to run in the chat: the person runs it once, always allows that exact command, or skips
  // it; one that runs can be stopped. The output goes into the chat and back to Claude.
  router.post('/chat/run/approve', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    res.json({ branch, chat: await chats.approveRun(branch, String(req.body.id ?? ''), { always: !!req.body.always, queue: !!req.body.queue, inConsole: req.body.inConsole == null ? null : !!req.body.inConsole, slot: req.body.slot ?? null, vars: req.body.vars ?? null }) });
  }));

  // "Switch the folder to <branch> and run": the project folder (on another branch than the chat) is moved to the
  // chat's branch, where it stays, and the command then runs; refused in plain words when that isn't safe.
  router.post('/chat/run/switch', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    if (remote) throw new Error("This project's copy is downloaded by the app, not a folder of your own, so there is no folder to switch");
    try {
      // `unsaved` ({ how, stamp }): from the "unsaved changes" window, what to do with the folder's edits first.
      const u = req.body.unsaved;
      const unsaved = u ? { how: String(u.how ?? ''), stamp: u.stamp ? String(u.stamp) : null } : null;
      res.json({ branch, chat: await chats.switchFolderAndRun(branch, String(req.body.id ?? ''), { inConsole: req.body.inConsole == null ? null : !!req.body.inConsole, unsaved, vars: req.body.vars ?? null }) });
    } finally {
      // (The "Your project folder" pin in the picture moves along.)
      broadcast({ type: 'graph' });
    }
  }));

  // A command waiting in the project's queue (see runQueue.js): "Start now" runs it at once, outside the queue;
  // "Remove from queue" takes it out without running it.
  router.post('/chat/run/start-now', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    res.json({ branch, chat: await chats.startRunNow(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/run/unqueue', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.unqueueRun(branch, String(req.body.id ?? '')) });
  }));

  // The person picked which branch of another project the command runs against, for it only or (`remember`) for
  // every command on its branch.
  router.post('/chat/run/deps', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.chooseRunDep(branch, String(req.body.id ?? ''), { depPath: String(req.body.path ?? ''), use: req.body.use ? String(req.body.use) : null, remember: !!req.body.remember }) });
  }));

  // The person changed the command before running it; it still waits for them.
  router.post('/chat/run/edit', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.editRun(branch, String(req.body.id ?? ''), String(req.body.command ?? ''), req.body.on ? String(req.body.on) : null) });
  }));

  router.post('/chat/run/skip', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.skipRun(branch, String(req.body.id ?? '')) });
  }));

  // "Run it after all": a command left when the person wrote a new message instead waits for their approval again
  // (refused for any card not in that state, see Chats.restoreRun).
  router.post('/chat/run/restore', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.restoreRun(branch, String(req.body.id ?? '')) });
  }));

  // Claude asked (in a ```job block) to stop a job, close or remove a Console tab, or take a command off the queue: the
  // person approves it (it is then done, see Chats.approveJobAction) or says no. Nothing happens without that.
  // (The page hears the chat through its live updates, in order: a job stopped this way often ends at once, and an
  // answer here carrying the chat as it was a moment before could arrive after that and show it running again.)
  router.post('/chat/run/action-approve', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    chats.approveJobAction(branch, String(req.body.id ?? ''));
    res.json({ branch });
  }));
  router.post('/chat/run/action-skip', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.skipJobAction(branch, String(req.body.id ?? '')) });
  }));
  // "Do it after all": a request left when the person wrote a new message instead waits for them again.
  router.post('/chat/run/action-restore', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.restoreJobAction(branch, String(req.body.id ?? '')) });
  }));

  router.post('/chat/run/stop', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    chats.stopRun(branch, req.body.id ? String(req.body.id) : null);
    res.json({ branch, chat: chats.viewOf(branch) });
  }));

  // After Stop, for a command that doesn't finish by itself: end it at once.
  router.post('/chat/run/force', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    chats.forceStopRun(branch, req.body.id ? String(req.body.id) : null);
    res.json({ branch, chat: chats.viewOf(branch) });
  }));

  // ---- jobs: each approved command's card in the chat (see chatJobs.js) ----------------------------------------
  // The end of a job's output as the terminal showed it (the card adds what it prints next, see 'chatJobOutput').
  router.get('/chat-jobs/:id/output', wrap(async (req, res) => res.json(chatJobs.output(req.params.id))));
  // The person types to a running job (answering its question). What they type is never kept or given to Claude (nor
  // in the error below).
  router.post('/chat-jobs/:id/input', (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      res.json({ job: chatJobs.send(req.params.id, text) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  // Keys pressed in a job's Terminal view, straight to its program (see ChatJobs.keys). Never kept, nor in the error.
  router.post('/chat-jobs/:id/keys', (req, res) => {
    try {
      res.json({ job: chatJobs.keys(req.params.id, typeof req.body?.data === 'string' ? req.body.data : '') });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  // A job's Terminal view opened or changed size ({ viewer, cols, rows }), or closed ({ viewer, close: true }).
  // (Not logged when it fails: a view closing after its job was removed is nothing to note.)
  router.post('/chat-jobs/:id/size', (req, res) => {
    try {
      const { viewer, cols, rows, close } = req.body ?? {};
      res.json({ size: chatJobs.terminalSize(req.params.id, viewer, close ? null : { cols, rows }) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  router.post('/chat-jobs/:id/stop', wrap(async (req, res) => res.json({ job: chatJobs.stop(req.params.id) })));
  router.post('/chat-jobs/:id/force', wrap(async (req, res) => res.json({ job: chatJobs.force(req.params.id) })));
  // The same for a job waiting in the queue in a Console tab (`id`: the job).
  router.post('/chat-jobs/:id/start-now', wrap(async (req, res) => {
    refuseWhileUpdating();
    res.json({ job: await chats.startNow(req.params.id) });
  }));
  router.post('/chat-jobs/:id/move', wrap(async (req, res) => {
    const to = ['up', 'down', 'first'].includes(req.body?.to) ? req.body.to : 'up';
    res.json({ job: chats.moveInQueue(req.params.id, to) });
  }));
  router.post('/chat-jobs/:id/unqueue', wrap(async (req, res) => res.json({ job: chats.unqueue(req.params.id) })));
  // "Move to another slot" on a waiting job (see runQueue.js): to the end of that slot's line.
  router.post('/chat-jobs/:id/slot', wrap(async (req, res) => res.json({ job: chats.moveToSlot(req.params.id, req.body?.slot) })));
  // Settings → Project → "Job slots": how many lines of the queue run side by side (1 by default).
  router.get('/job-slots', (_req, res) => res.json({ slots: chats.slotCount }));
  router.post('/job-slots', wrap(async (req, res) => res.json({ slots: chats.setSlotCount(req.body?.slots) })));
  // "Pause the queue" / "Resume the queue" (the whole queue, all slots): while paused nothing new starts from it.
  router.get('/queue-paused', (_req, res) => res.json({ paused: chats.queuePaused }));
  router.post('/queue-paused', wrap(async (req, res) => {
    if (typeof req.body?.paused !== 'boolean') throw new Error('Say whether to pause the queue (true) or resume it (false)');
    res.json({ paused: chats.setQueuePaused(req.body.paused) });
  }));
  // A picture or web page a job made (or a file such a page loads next to itself), or another file on its "Other files"
  // list. (A page runs in a sandbox of its own: it can't reach Branch Space or the person's other pages.) The list's
  // links say how they want such a file (`?as=open` or `?as=download`): kinds with no preview, and PDFs too big to
  // preview, are always downloaded; a PDF opens in the browser's own viewer (which a sandbox would block); tables and
  // text open as plain text, never as a page. Such a file asked for without that (say, loaded by one of the job's
  // pages next to it) is served as before.
  router.get('/chat-jobs/:id/files/*', (req, res) => {
    const j = chatJobs.items.get(req.params.id);
    const rel = String(req.params[0] ?? '');
    const full = j ? consoleFile(j, rel) : null;
    if (!full) return res.status(404).json({ error: 'That file isn\'t there any more' });
    const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' };
    const hasPage = (j.pictures ?? []).some((p) => p.kind === 'page');
    if (isOtherFile(j, rel) && (req.query.as || !hasPage)) {
      const kind = previewKind(full);
      const big = fs.statSync(full).size > MAX_PREVIEW_BYTES;
      // `as=view` (another device, a name the browser can show itself): shown inline in a sandbox, never run as a page.
      const view = req.query.as === 'view' ? browserKind(full) : null;
      if (view && view !== 'pdf') {
        const type = view === 'text' ? { 'Content-Type': 'text/plain; charset=utf-8' } : {};
        return res.sendFile(full, { headers: { ...headers, ...type, 'Content-Security-Policy': 'sandbox' } });
      }
      if (view === 'pdf') return res.sendFile(full, { headers: { ...headers, 'Content-Type': 'application/pdf' } });
      if (req.query.as !== 'open' || !kind || big) return res.download(full, path.basename(full), { headers: { ...headers, 'Content-Security-Policy': 'sandbox' } });
      if (kind === 'pdf') return res.sendFile(full, { headers: { ...headers, 'Content-Type': 'application/pdf' } });
      return res.sendFile(full, { headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': 'sandbox' } });
    }
    res.sendFile(full, { headers: { ...headers, 'Content-Security-Policy': 'sandbox allow-scripts' } });
  });
  // A picture a job saved outside its folder (number `n` on its record, see findOutsidePictures): only one on that list,
  // and still a picture. "Show in folder" shows it in its folder on this computer.
  router.get('/chat-jobs/:id/outside/:n', (req, res) => {
    const full = outsideFile(chatJobs.items.get(req.params.id), req.params.n);
    if (!full) return res.status(404).json({ error: 'That picture isn\'t there any more' });
    res.sendFile(full, { headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', 'Content-Security-Policy': 'sandbox' } });
  });
  router.post('/chat-jobs/:id/outside/:n/show', wrap(async (req, res) => {
    const full = outsideFile(chatJobs.items.get(req.params.id), req.params.n);
    if (!full) throw new Error('That picture isn\'t there any more.');
    await showInFolder(full);
    res.json({ ok: true });
  }));
  // "Open folder" (`folder`) and "Open in folder" (`file`) on a job's "Other files" list: opens that folder, or the folder a
  // file is in with the file picked out, in the file manager of the computer Branch Space runs on. Only for a page open
  // on that computer, and only a folder the job's listed files are in or one of those files (see madeFolder and
  // consoleFile): the path that is opened is the server's own, never the one in the request.
  router.post('/chat-jobs/:id/open-folder', wrap(async (req, res) => {
    if (!fromThisComputer(req)) return res.status(403).json({ error: 'Folders can only be opened from the computer Branch Space runs on. Download the files instead.' });
    const j = chatJobs.items.get(req.params.id);
    const { folder, file } = req.body ?? {};
    if (file != null) {
      const full = j ? madeFile(j, file) : null;
      if (!full) return res.status(404).json({ error: 'That file isn\'t there any more.' });
      await folders.show(full);
    } else {
      const full = j ? madeFolder(j, folder) : null;
      if (!full) return res.status(404).json({ error: 'That folder isn\'t there any more.' });
      await folders.open(full);
    }
    res.json({ ok: true });
  }));
  // Clicking a file's name on a job's "Other files" list, on the computer Branch Space runs on: opens one of its listed
  // files (`file`) with the computer's own program for it. Only for a page open on that computer, only a file inside the
  // job's folder (see madeFile), and never one that would run as a program, by its name or its execute bit (see
  // neverOpened): that is refused (400) and the page shows it in its folder instead.
  router.post('/chat-jobs/:id/open-file', wrap(async (req, res) => {
    if (!fromThisComputer(req)) return res.status(403).json({ error: 'Files can only be opened from the computer Branch Space runs on. Download the file instead.' });
    const j = chatJobs.items.get(req.params.id);
    const { file } = req.body ?? {};
    const full = j ? madeFile(j, file) : null;
    if (!full || !isOtherFile(j, file)) return res.status(404).json({ error: 'That file isn\'t there any more.' });
    // (The name it has and the one it really has, when it is a link; and the bit as it is now, not as listed.)
    if (neverOpened(file, isExecutable(fs.statSync(full))) || neverOpened(full)) {
      return res.status(400).json({ error: 'This kind of file runs as a program when opened, so Branch Space doesn\'t open it. Use "Show in its folder" instead.' });
    }
    await folders.openFile(full);
    res.json({ ok: true });
  }));
  // "Copy to…" on a job's "Other files" list (see copyTo.js): copies one of its made files (`file`) or folders (`folder`),
  // as listed, into folder `to` (a full path, `~` for the home folder) on the computer Branch Space runs on. Only from a
  // page on that computer. Something already there is refused (409, `exists`) unless `replace`; `check` only says where
  // it would go and whether something is there, copying nothing. The folder used is remembered for the project.
  router.post('/chat-jobs/:id/copy-to', async (req, res) => {
    if (!fromThisComputer(req)) return res.status(403).json({ error: 'Files can only be copied from the computer Branch Space runs on. Download them instead.' });
    const { file, folder, to, replace, check } = req.body ?? {};
    try {
      if (typeof to !== 'string') throw new CopyProblem('Say which folder to copy it to.');
      const src = copySource(chatJobs.items.get(req.params.id), { file, folder });
      if (check) return res.json({ ...(await copyPlan(src, to)), folder: src.folder });
      const done = await copyMade(src, to, { replace: replace === true });
      rememberCopyFolder(dataDir, to.trim());
      res.json(done);
    } catch (err) {
      if (!(err instanceof CopyProblem)) log.error(err);
      res.status(err.status ?? 400).json({ error: err.message, ...(err.exists ? { exists: true, path: err.path } : {}) });
    }
  });
  // The subfolders of folder `path` (full, `~` for the home folder), for the "Copy to…" field's suggestions, with the
  // home folder (the page writes paths in it with ~) and the last folder copied to in this project. Only reads, and
  // only for a page on the computer Branch Space runs on.
  router.get('/folders', async (req, res) => {
    if (!fromThisComputer(req)) return res.status(403).json({ error: 'Folders can only be listed on the computer Branch Space runs on.' });
    const home = os.homedir();
    try {
      const listed = req.query.path == null ? { path: null, folders: [], exists: false } : await listSubfolders(String(req.query.path), { home });
      res.json({ ...listed, home, last: lastCopyFolder(dataDir) });
    } catch (err) {
      res.status(err.status ?? 400).json({ error: err.message });
    }
  });
  // A quick look at one of the other files on a job's "Other files" list: the start of a table or text file, or why
  // there is none (see previewFile).
  router.get('/chat-jobs/:id/preview/*', (req, res) => {
    const j = chatJobs.items.get(req.params.id);
    const rel = String(req.params[0] ?? '');
    const full = j && isOtherFile(j, rel) ? consoleFile(j, rel) : null;
    if (!full) return res.status(404).json({ error: 'That file isn\'t there any more' });
    try {
      res.json(previewFile(full));
    } catch {
      res.status(404).json({ error: 'That file isn\'t there any more' });
    }
  });

  // ---- files Claude makes for the person, with no branch (see deliverables.js) -----------------------------------
  // Start on the card in the chat: the person's one approval of this request. Nothing has run before it.
  router.post('/chat/files/start', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    res.json({ branch, chat: await chats.startFiles(branch, String(req.body.id ?? ''), { inConsole: req.body.inConsole == null ? null : !!req.body.inConsole }) });
  }));
  // A task Claude asked to remove (a ```task-remove block): the person presses "Remove task" on its card (the one approval),
  // says no, or undoes a removal.
  // The person ticked or unticked a file on the card of a task Claude added in the chat (see Chats.setTaskFile).
  router.post('/chat/task-file', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const { taskId, project = null, fileId, keep } = req.body;
    res.json({ branch, chat: await chats.setTaskFile(branch, { taskId, project, fileId, keep: keep === true }) });
  }));
  router.post('/chat/task-remove/approve', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    res.json({ branch, chat: await chats.approveTaskRemove(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/task-remove/decline', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.declineTaskRemove(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/task-remove/undo', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    res.json({ branch, chat: await chats.undoTaskRemove(branch, String(req.body.id ?? '')) });
  }));
  // A folder Claude asked to read (a ```read-folder block): "Allow for this project" adds it to the list Settings shows
  // (Settings → Project → Folders chat Claude may read, with the same checks), "Not now" leaves it out.
  router.post('/chat/read-folder/allow', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.allowReadFolder(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/read-folder/decline', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.declineReadFolder(branch, String(req.body.id ?? '')) });
  }));
  // A site Claude asked to open (an ```open-site block): "Allow" adds it to Settings → What chat Claude may open (for
  // every project, with the same checks), "Not now" leaves it out.
  router.post('/chat/open-site/allow', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.allowOpenSite(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/open-site/decline', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.declineOpenSite(branch, String(req.body.id ?? '')) });
  }));
  router.post('/chat/files/decline', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.declineFiles(branch, String(req.body.id ?? '')) });
  }));
  // "Ask for a change" (a new run, from the files of run `from`, or of the latest finished one) and "Try again".
  router.post('/made/:id/change', wrap(async (req, res) => {
    refuseWhileUpdating();
    const { request, from } = req.body;
    res.json({ made: made.change(req.params.id, { request, from: from == null ? null : Number(from), attachments: cleanAttachments(dataDir, req.body.attachments) }) });
  }));
  router.post('/made/:id/retry', wrap(async (req, res) => {
    refuseWhileUpdating();
    res.json({ made: made.retry(req.params.id, Number(req.body.run)) });
  }));
  router.post('/made/:id/stop', wrap(async (req, res) => res.json({ made: made.stop(req.params.id) })));
  // "Move to Console": a tab of its own, for this and every later run.
  router.post('/made/:id/console', wrap(async (req, res) => {
    const d = made.mustGet(req.params.id);
    res.json({ tab: consoleTabs.openMade(d.id, { from: d.chat ? { chat: d.chat.id, branch: d.chat.branch } : null }) });
  }));
  router.get('/made/:id/runs/:n/steps', wrap(async (req, res) => res.json(made.steps(req.params.id, req.params.n))));
  // "Open" and "Show in folder", on this computer. The page names a run and one of its files; which file that is, and
  // whether it may be opened, is decided by the server's own record of the run.
  router.post('/made/:id/open', wrap(async (req, res) => {
    await made.open(req.params.id, req.body.run, req.body.file);
    res.json({ ok: true });
  }));
  router.post('/made/:id/show', wrap(async (req, res) => {
    await made.show(req.params.id, req.body.run, req.body.file);
    res.json({ ok: true });
  }));
  // A finished file itself (pictures shown on the card; the rest to download, for a page on another device), or a preview
  // picture. Likewise only ones on the run's record, and never as something that runs in the page.
  const sendMade = (full, res, { download = true } = {}) => {
    if (!full) return res.status(404).json({ error: 'That file isn\'t there any more' });
    return res.sendFile(full, {
      dotfiles: 'allow',
      headers: {
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(path.basename(full))}`,
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-cache',
      },
    });
  };
  router.get('/made/:id/runs/:n/files/*', (req, res) => {
    const file = String(req.params[0] ?? '');
    sendMade(made.fileOf(req.params.id, req.params.n, file), res, { download: !(req.query.show && kindOf(file) === 'image') });
  });
  router.get('/made/:id/runs/:n/previews/:name', (req, res) => sendMade(made.previewOf(req.params.id, req.params.n, req.params.name), res, { download: false }));
  // Removed for good: what `/files` offers may go to the computer's bin with it; what isn't picked stays where it is.
  router.get('/made/:id/files', wrap(async (req, res) => res.json(await made.offer(req.params.id))));
  router.post('/made/:id/remove', wrap(async (req, res) => {
    const files = Array.isArray(req.body?.files) ? req.body.files.filter((k) => typeof k === 'string') : [];
    const done = await made.remove(req.params.id, files);
    res.json({ ...done, removed: done.removed ? [req.params.id] : [] });
  }));

  // ---- the shared Console: jobs as tabs, each with its runs (see consoleTabs.js) ---------------------------------
  // "Move to Console" on the card of a command set up to run later in the chat about `branch` (`id`: its card): it gets
  // a tab of its own.
  router.post('/console/move', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const tab = chats.moveToConsole(branch, String(req.body.id ?? ''));
    res.json({ tab, chat: chats.viewOf(branch) });
  }));
  // "Keep as a job" on a finished command's card in the chat about `branch` (`id`: its card): it becomes a job in the
  // Console, kept and run again from there.
  router.post('/console/keep', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const tab = chats.keepAsJob(branch, String(req.body.id ?? ''));
    res.json({ tab, chat: chats.viewOf(branch) });
  }));
  // "New job": a command the person typed, run on the latest version of `branch` in a tab of its own (no approval needed).
  router.post('/console/jobs', wrap(async (req, res) => {
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    res.json(await chats.consoleRun({ command: String(req.body.command ?? ''), branch: String(req.body.branch ?? ''), defaultBranch, name: req.body.name ?? null, queue: !!req.body.queue, depChoice: runDeps.clean(req.body.deps), slot: req.body.slot ?? null, jobVars: chats.jobVarsFrom(req.body.vars ?? null) }));
  }));
  // "+ Terminal" (on the branch picked in its small picker): the person's own shell in `branch`'s folder, with the environment a
  // job there gets, in a tab of its own; never queued (see Chats.openTerminal).
  router.post('/console/terminals', wrap(async (req, res) => {
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    res.json(await chats.openTerminal({ branch: String(req.body.branch ?? ''), defaultBranch }));
  }));
  // "Make a job from a command here" on a terminal's tab: the commands typed in it, newest first (see ChatJobs.history),
  // with the branch it runs on.
  router.get('/console/tabs/:id/history', wrap(async (req, res) => {
    const t = consoleTabs.mustGet(req.params.id);
    const last = chatJobs.items.get(t.runs.at(-1));
    if (!last?.terminal) throw new Error('That tab is no terminal');
    res.json({ branch: last.branch, commands: chatJobs.history(last.id) });
  }));
  // "Close terminal": ends its shell and closes the tab; while something still runs there, asks first ({ ask }), unless `sure`.
  router.post('/console/tabs/:id/close-terminal', wrap(async (req, res) => res.json(await consoleTabs.closeTerminal(req.params.id, { sure: !!req.body?.sure }))));
  // "Re-run" (or "Edit and re-run") on a tab: its command (or `command`) again, on the latest version of `branch` (by
  // default the branch of its latest run), as the tab's next run.
  // It uses the branches of other projects its latest run used, unless `deps` (the whole choice for this run, `{}` for
  // none) says otherwise; refused when one of those branches is gone (see Chats.rerun).
  router.post('/console/tabs/:id/rerun', wrap(async (req, res) => {
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    const command = req.body.command == null ? null : String(req.body.command);
    res.json(await chats.rerun(req.params.id, { branch: req.body.branch ? String(req.body.branch) : null, command, defaultBranch, queue: req.body.queue == null ? null : !!req.body.queue, depChoice: rerunDeps(req.body.deps), slot: req.body.slot ?? null, vars: req.body.vars === undefined ? undefined : req.body.vars }));
  }));
  // What "Run again" on a tab would use from other projects (on `branch`, by default its latest run's; with `deps` as
  // rerun takes it), for its hover text and the warning when a branch it would use is gone (see Chats.rerunPlan).
  router.post('/console/tabs/:id/rerun-plan', wrap(async (req, res) => {
    res.json(await chats.rerunPlan(req.params.id, { branch: req.body?.branch ? String(req.body.branch) : null, depChoice: rerunDeps(req.body?.deps) }));
  }));

  // A secret variable a job was given for itself only, shown when the person presses "Show" in "Edit and run again".
  router.post('/console/vars/reveal', wrap(async (req, res) => {
    const name = String(req.body?.name ?? '');
    const found = chatJobs.ownVars(String(req.body?.job ?? '')).find((v) => v.name === name);
    if (!found) return res.status(404).json({ error: `${name || 'That variable'} isn't kept with that job` });
    res.json({ name, value: found.value });
  }));

  // ---- which branch of each other project commands run against (see runDeps.js) ---------------------------------
  // What a command on `branch` would run with now (`deps`: a choice for that command only), for the Console's form and
  // the new-task form.
  // (Each found in the folder its commands run in: its node_modules, package.json, go.mod, go.work, Cargo.toml.)
  const runDepFolder = async (branch) => (branch ? chats.plannedRunFolder(branch).catch(() => null) : null);
  router.post('/run-deps/view', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const folder = await runDepFolder(branch);
    const deps = branch ? await runDeps.view(branch, runDeps.clean(req.body.deps), { folder }) : [];
    res.json({ branch, deps, ignored: runDeps.ignoredList({ folder }), paths: branch ? runDeps.pathsView(folder, deps) : [] });
  }));
  // "Ignore this project" (`ignore`: true) for every branch, or stop ignoring it (which links nothing).
  router.post('/run-deps/ignore', wrap(async (req, res) => {
    const p = path.resolve(String(req.body.path ?? ''));
    if (!req.body.path) throw new Error('Which project?');
    if (req.body.ignore === false) {
      runDeps.unignore(p);
      await chats.refreshAllDeps();
    } else {
      if (!runDeps.candidates().some((c) => path.resolve(c.path) === p)) throw new Error('That project isn\'t one this project\'s commands can use');
      await ignoreRunDep(p);
    }
    res.json({ ignored: runDeps.ignoredList() });
  }));
  // The branches of one of those projects, for the picker.
  router.get('/run-deps/branches', wrap(async (req, res) => res.json(await runDeps.branchesOf(String(req.query.path ?? '')))));
  // The new choice for every command on `branch` (`use`: a branch of the project in `path`, or none: its own folder).
  router.post('/run-deps/set', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const p = path.resolve(String(req.body.path ?? ''));
    const use = req.body.use ? String(req.body.use) : null;
    if (!branch || !(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    if (!runDeps.clean({ [p]: use })) throw new Error('That project isn\'t one this project\'s commands can use');
    if (use && !(await runDeps.tip(p, use))) throw new Error(`That project has no branch called '${use}'`);
    const folder = await runDepFolder(branch);
    // (A project whose branches can't be used for commands there takes only its own folder: see RunDeps.view.)
    const fixed = use ? (await runDeps.view(branch, { [p]: use }, { folder })).find((d) => d.path === p)?.fixed : null;
    if (fixed) throw new Error(fixed);
    runDeps.set(branch, p, use);
    await chats.refreshDeps(branch);
    res.json({ branch, deps: await runDeps.view(branch, null, { folder }) });
  }));
  // A finished tab is closed (kept among the closed ones), or a closed one opened again, or renamed.
  router.post('/console/tabs/:id/close', wrap(async (req, res) => res.json({ tab: consoleTabs.close(req.params.id) })));
  router.post('/console/tabs/:id/reopen', wrap(async (req, res) => res.json({ tab: consoleTabs.reopen(req.params.id) })));
  // Closed tabs removed for good, with their runs and saved output: one, or all of them (open tabs are refused).
  // With `files` (which of the files `/files` offered, by the names it gave them) those go to the computer's bin first; the
  // server goes by its own record of them, never by a path from the page (see removeWithFiles).
  router.get('/console/tabs/:id/files', wrap(async (req, res) => res.json(await consoleTabs.files(req.params.id))));
  router.post('/console/tabs/:id/remove', wrap(async (req, res) => {
    const files = Array.isArray(req.body?.files) ? req.body.files.filter((k) => typeof k === 'string') : [];
    res.json(files.length || consoleTabs.get(req.params.id)?.made ? await consoleTabs.removeWithFiles(req.params.id, files) : { removed: [consoleTabs.remove(req.params.id)] });
  }));
  router.post('/console/closed/remove', wrap(async (req, res) => res.json({ removed: consoleTabs.removeClosed() })));
  // One finished run of a tab removed for good, with its saved output (the tab goes too when it was its last run).
  // One run's saved output as a plain-text file (see runLog.js); takes the tab and run number only.
  router.get('/console/tabs/:id/runs/:n/log', runLogRoute(consoleTabs, chatJobs));
  router.post('/console/tabs/:id/runs/:job/remove', wrap(async (req, res) => res.json(consoleTabs.removeRun(req.params.id, req.params.job))));
  // Show the tab just before tab `before`, or after all the others (null). Only how the row looks: nothing else changes.
  router.post('/console/tabs/:id/move', wrap(async (req, res) => res.json({ order: consoleTabs.move(req.params.id, req.body.before == null ? null : String(req.body.before)) })));
  router.post('/console/tabs/:id/rename', wrap(async (req, res) => res.json({ tab: consoleTabs.rename(req.params.id, req.body.name ?? null) })));

  // A command set up in the chat to run by itself once some work has finished: the person approves it once (it then
  // waits), or doesn't want it; one that runs can be stopped.
  router.post('/chat/run/later-approve', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: await chats.approveLater(branch, String(req.body.id ?? '')) });
  }));

  router.post('/chat/run/later-edit', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.editLater(branch, String(req.body.id ?? ''), String(req.body.command ?? '')) });
  }));

  router.post('/chat/run/later-cancel', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.cancelLater(branch, String(req.body.id ?? '')) });
  }));

  router.post('/chat/run/later-stop', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.stopLater(branch, String(req.body.id ?? '')) });
  }));

  router.post('/chat/run/later-force', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    res.json({ branch, chat: chats.forceStopLater(branch, String(req.body.id ?? '')) });
  }));

  // Ask again before running a command that was always allowed.
  router.post('/chat/run/forget', wrap(async (req, res) => {
    chats.forgetAllowed(String(req.body.command ?? ''));
    res.json({ ok: true });
  }));

  // Go back to a conversation closed with "New chat", or delete one for good.
  router.post('/chat/reopen', wrap(async (req, res) => {
    const id = String(req.body.id ?? '');
    const closed = chats.archive.find((c) => c.id === id);
    if (closed && !(await repo.branchExists(closed.branch))) throw new Error(`The branch ${closed.branch} isn't there any more, so this chat can't be continued`);
    const branch = chats.reopen(id);
    res.json({ branch, chat: chats.viewOf(branch), archive: chats.archiveView() });
  }));

  // The × by a chat about another branch in "Earlier chats": that chat is deleted for good with its jobs (not
  // kept among the closed ones; refused while Claude replies or a question waits there, and while a program runs in
  // its jobs unless `stop`: the page asks first, see Chats.checkRunning).
  router.post('/chat/close', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    await chats.closeChat(branch, { stop: req.body.stop === true });
    res.json({ branch, chat: chats.viewOf(branch) });
  }));

  // "Close N chats older than a day": the chats about other branches not used for that long (Settings → Chats and Console) are
  // deleted for good in one go (the page asks first; not the one on show, one Claude replies in, or one on a branch
  // whose work waits on a question).
  router.post('/chat/close-old', wrap(async (req, res) => {
    const except = req.body.except ? String(req.body.except) : null;
    const branches = (await repo.branches()).map((b) => b.name);
    // (`only`: the branches the "Branches" group of "Earlier chats" counted, so no other chat goes.)
    const only = Array.isArray(req.body.only) ? req.body.only.map(String) : null;
    const closed = await chats.closeOlderThan({ except, branches, only, stop: req.body.stop === true });
    res.json({ closed, chats: Object.fromEntries(closed.map((b) => [b, chats.viewOf(b)])), archive: chats.archiveView() });
  }));

  // A closed chat deleted for good, with its jobs (one still running only with `stop`, after asking).
  router.post('/chat/forget-closed', wrap(async (req, res) => {
    chats.removeClosed(String(req.body.id ?? ''), { stop: req.body.stop === true });
    res.json({ archive: chats.archiveView() });
  }));

  // "Delete N closed chats older than a day": every closed chat closed longer ago than Settings → Chats and Console says, deleted
  // for good in one go (the page asks first; those where a program still runs only with `stop`).
  router.post('/chat/forget-closed-old', wrap(async (req, res) => {
    // (`ids`: the set-aside chats one group of "Earlier chats" counted, the main line's or the branches'.)
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
    const deleted = chats.removeClosedOlderThan({ stop: req.body?.stop === true, ids });
    res.json({ deleted, archive: chats.archiveView() });
  }));

  // The quiet line under a task in a chat ("open its chat"): the chat on the task's branch is opened, and when it is
  // still empty it starts with a short handoff note about the task (see Chats.handoff).
  router.post('/chat/handoff', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}'`);
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    const added = chats.handoff(branch, { from: req.body.from ? String(req.body.from) : null, taskId: req.body.taskId ?? null, defaultBranch });
    res.json({ branch, added, chat: chats.viewOf(branch) });
  }));

  router.post('/chat/clear', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    chats.reset(branch);
    res.json({ branch, chat: chats.viewOf(branch) });
  }));

  // ---- the task list ------------------------------------------------------------------------------------------
  const takenNames = async () => (await repo.branches()).map((b) => b.name);
  // The model of the task on the list built on `branch`, as it is now (it may have been changed in the task's
  // details): { model } for Jobs.continueOn/answer, or {} when no task is built there (the job keeps its own).
  const taskModelFor = (branch) => {
    // (Also the task waiting to carry on there after a usage limit: continuing the branch takes it over.)
    const task = tasks.waitingOn(branch) ?? tasks.taskOn(branch);
    return task ? { model: task.model ?? null } : {};
  };
  const startTaskJob = async ({ branch, base, prompt, deps, runDepChoice = null, focus, useMap = true, attachments, model, issues }) => {
    refuseWhileUpdating();
    if (!(await repo.branchExists(base))) throw new Error(`The branch '${base}' it starts from isn't there any more`);
    // The other projects' branches picked for the task (only for projects still linked); the rest are not used.
    const choices = await choicesFor(cleanChoices(deps ?? [], links.list()), links.list());
    // The person's other open projects: Claude may say the task is meant for one of them (see elsewhereRules).
    const others = [...new Set(otherProjects().map((p) => p.name).filter((n) => n && n !== name))];
    const job = await jobs.start({ branch, base, prompt, deps: choices, runDepChoice: runDeps.clean(runDepChoice), attachments, otherProjects: others, model, issues, ...(await mapFor(base, { focus, useMap })) });
    broadcast({ type: 'graph' });
    return job;
  };
  // A task stopped by Claude's usage limit carries on on its own branch (null when that work can't be continued).
  const continueTaskJob = async ({ branch, reason, model }) => {
    refuseWhileUpdating();
    if (!canContinue(jobs.list()[branch]) || !(await repo.branchExists(branch))) return null;
    const job = await jobs.continueOn({ branch, reason, model });
    broadcast({ type: 'graph' });
    return job;
  };
  const currentDefault = async () => repo.defaultBranch(await repo.branches());
  // A task built right on an existing branch (onBase, see Tasks.startOnBase): Claude works on that branch itself, on top
  // of what is there (see Jobs.workOn), with the task's other projects, files, model and issues.
  const workOnTaskJob = async ({ branch, prompt, mainBranch, deps, runDepChoice = null, focus, useMap = true, attachments, model, issues }) => {
    refuseWhileUpdating();
    const choices = deps ? await choicesFor(cleanChoices(deps, links.list()), links.list()) : undefined;
    const others = [...new Set(otherProjects().map((p) => p.name).filter((n) => n && n !== name))];
    const job = await jobs.workOn({ branch, prompt, mainBranch, deps: choices, ...(runDepChoice ? { runDepChoice: runDeps.clean(runDepChoice) } : {}), attachments, issues, otherProjects: others, model, ...(await mapFor(branch, { focus, useMap })) });
    broadcast({ type: 'graph' });
    return job;
  };
  /**
   * Why `branch` is busy for a task that continues it (a plain phrase), or null: Claude works there (or waits for an
   * answer there), Claude replies in its chat in a checkout of it, or a command (chat or Console) runs in its folder.
   * Tasks on the list working there are counted by the task list itself (see taskBusyOn).
   */
  const branchBusy = (branch) => {
    if (jobs.isRunning(branch)) return `Claude is working on ${branch}`;
    if (jobs.isAsking(branch)) return `Claude is waiting for your answer on ${branch}`;
    if (chats.usesFolder(branch)) return `Claude is replying in the chat about ${branch}`;
    if (chats.folderInUse(chats.ownRunFolder(branch))) return `a command is running on ${branch}`;
    return null;
  };
  /**
   * Why a task can't continue `branch` now because a folder it is checked out in has uncommitted changes (a note asking
   * to commit or discard them), or null. Never touches those changes.
   */
  const branchDirty = async (branch) => {
    const open = (await repo.worktrees().catch(() => [])).filter((w) => w.branch === branch && fs.existsSync(w.path));
    for (const w of open) {
      const { code, stdout } = await git(['status', '--porcelain', '--untracked-files=normal'], { cwd: w.path, allowFail: true });
      if (code === 0 && stdout.trim()) {
        return `${branch} has uncommitted changes in ${w.path}. Commit or discard them first, then build this task again.`;
      }
    }
    return null;
  };
  /**
   * Why a task can't be built right on `branch` (a plain phrase), or null: it is the main line, or already merged into
   * it. (Claude working there now doesn't stop it: the task waits its turn.)
   */
  const onBaseRefusal = async (branch, main = null) => {
    main ??= await currentDefault();
    if (branch === main) return `${branch} is the main line, and Claude doesn't work on it directly`;
    if (await tasks.containedIn(branch, main)) return `${branch} is already merged into ${main}`;
    return null;
  };
  // Starting tasks, by the person or by autopilot: everything start() needs.
  const startOpts = () => ({ startJob: startTaskJob, continueJob: continueTaskJob, workOnJob: workOnTaskJob, isRunning: (b) => jobs.isRunning(b), taken: takenNames, defaultBranch: currentDefault, busyBranch: branchBusy, branchDirty });
  /**
   * Tasks continuing a branch that the person asked to build while it was busy: started once it is free (after work
   * there ends, and every half minute in case a chat reply or command ended).
   */
  const startTurns = async () => {
    if (closed) return;
    for (const task of tasks.turnsDue(branchBusy)) {
      try {
        refuseWhileUpdating();
        await tasks.start(task.id, startOpts());
      } catch (err) {
        log.error(`branch-space: couldn't start "${task.title}" on ${task.base}: ${err.message}`);
      }
    }
  };
  // Code Space (stage 4): what a task starting from `base` gets from the map: { focus, digest } for jobs.start.
  // Never stops a task from starting.
  const mapFor = async (base, { focus = null, useMap = true } = {}) => {
    try {
      if (!(await codeSpace.hasMap(base))) return { focus: focus ?? undefined };
      if (!useMap) return { focus: focus ?? undefined };
      const digest = await codeSpace.digest(base, focus);
      return { focus: focus ?? undefined, digest: digest ?? undefined };
    } catch (err) {
      log.error(`branch-space: map digest: ${err.message}`);
      return { focus: focus ?? undefined };
    }
  };
  // What Claude is told when it plans the order of the waiting tasks (by the button, or by autopilot first).
  const planContext = async () => {
    const branches = await repo.branches();
    return {
      defaultBranch: await repo.defaultBranch(branches),
      branches: branches.map((b) => b.name),
      running: Object.values(jobs.list()).filter((j) => j.status === 'running').map((j) => `${j.branch}: ${j.prompt.replace(/\s+/g, ' ').slice(0, 200)}`),
      // What "Building branches" uses in Settings, so Claude knows what keeping the usual choice means.
      buildDefault: readModelChoices().build,
    };
  };
  const autopilotTick = () =>
    closed ? null : tasks.tick({ ...startOpts(), canStart: refuseWhileUpdating, planContext, log })
      .catch((err) => log.error(`branch-space: autopilot: ${err.message}`));

  // Gathering: a finished autopilot task's work is merged into the gathering branch (see server/tasks.js). If it
  // clashes with what is there already, Claude brings the gathering branch into the task's branch once and sorts
  // the clash out there; then it is merged again. One merge at a time, so finished tasks don't trip over each other.
  let gatherChain = Promise.resolve();
  const gatherTask = (task) => {
    gatherChain = gatherChain.then(() => gatherOne(task)).catch((err) => log.error(`branch-space: gathering: ${err.message}`));
    return gatherChain;
  };
  async function gatherOne(task) {
    if (closed || task.status !== 'done' || !task.gatherInto || task.gathered === 'merged' || task.gathered === 'clash') return;
    const into = task.gatherInto;
    if (jobs.isRunning(task.branch) || jobs.isRunning(into)) return; // tried again when that job ends
    if (!(await repo.branchExists(into))) {
      tasks.setGathered(task.id, 'clash', { note: `Not added to ${into}: that branch isn't there any more` });
      return;
    }
    if (!(await repo.branchExists(task.branch))) {
      tasks.setGathered(task.id, 'clash', { note: `Not added to ${into}: its branch isn't there any more` });
      return;
    }
    let result;
    // Each feature joins the round in the project's usual way (perhaps combined into one step); the round itself
    // later joins the main line with a normal merge (see mergeMethodFor).
    const method = await methodFor(task.branch, into);
    try {
      result = await repo.merge(task.branch, into, { method, message: method === 'squash' ? squashMessageFor(task.branch, into) : null, issues: mergedIssues(task.branch) });
      if (result.status === 'clean' && result.method === 'squash') await recordSquash(task.branch, into, result);
    } catch (err) {
      tasks.setGathered(task.id, 'clash', { note: `Couldn't add it to ${into}: ${err.message}` });
      return;
    }
    if (result.status !== 'conflict') {
      tasks.setGathered(task.id, 'merged', { note: null });
      broadcast({ type: 'graph' });
      return;
    }
    if (result.unrelated) {
      tasks.setGathered(task.id, 'clash', { note: `Not added to ${into}: the two have no history in common, so they can't be merged` });
      return;
    }
    if (task.gatherTried) {
      tasks.setGathered(task.id, 'clash', { note: `It still clashes with the other work on ${into}. Drag its branch onto ${into} to sort it out.` });
      return;
    }
    try {
      refuseWhileUpdating();
    } catch {
      return; // the app is about to restart; tried again afterwards
    }
    try {
      await jobs.catchUp({ branch: task.branch, mergeSource: into, purpose: 'gather' });
    } catch (err) {
      tasks.setGathered(task.id, 'clash', { note: `It clashes with the other work on ${into}, and Claude couldn't start sorting it out: ${err.message}` });
      return;
    }
    tasks.setGathered(task.id, 'catching-up', { note: null, tried: true });
    broadcast({ type: 'graph' });
  }
  /** Gather every finished task that isn't in its gathering branch yet (after a restart, or after a clash was sorted). */
  const gatherPending = () => Promise.all(tasks.toGather().map((t) => {
    if (t.gathered === 'catching-up') {
      if (jobs.isRunning(t.branch)) return null;
      // Claude finished fitting it in: try the merge again, unless that session didn't finish.
      const job = jobs.list()[t.branch];
      if (job && job.status !== 'done') {
        tasks.setGathered(t.id, 'clash', { note: `Claude couldn't fit it together with the other work on ${t.gatherInto}. Drag its branch onto ${t.gatherInto} to sort it out.` });
        return null;
      }
      tasks.setGathered(t.id, null);
    }
    return gatherTask(t);
  }));

  router.post('/tasks', wrap(async (req, res) => {
    const base = String(req.body.base ?? '');
    if (!(await repo.branchExists(base))) throw new Error(`There is no branch called '${base}'`);
    // `onBase`: built right on `base` (continuing its work), not on a new branch from it.
    const onBase = req.body.onBase === true;
    const refusal = onBase ? await onBaseRefusal(base) : null;
    if (refusal) throw new Error(`The task can't be built right on ${base}: ${refusal}. Build it on a new branch from it instead.`);
    const task = tasks.add({
      onBase,
      prompt: req.body.prompt, base, title: req.body.title, issue: req.body.issue, deps: cleanChoices(req.body.deps, links.list()), runDepChoice: runDeps.clean(req.body.runDeps),
      focus: cleanFocus(req.body.focus), useMap: req.body.useMap !== false, attachments: cleanAttachments(dataDir, req.body.attachments),
      model: req.body.model, draft: req.body.draft === true,
    });
    // Made from one of Claude's ideas: take it off that branch's list.
    if (req.body.idea?.branch && req.body.idea?.id) suggestions.remove(String(req.body.idea.branch), String(req.body.idea.id));
    autopilotTick();
    res.json({ task, tasks: tasks.view() });
  }));

  // Send a task added here by mistake to another open project: it goes on that project's list (from its main line,
  // with its attached files) and comes off this one.
  router.post('/tasks/send', wrap(async (req, res) => {
    const id = String(req.body.id);
    const target = projectById(String(req.body.to ?? ''));
    if (!target || target.id === id) throw new Error('That project isn\'t open any more. Open it first, then send the task there.');
    const parcel = tasks.parcel(id);
    // Off this list first: with the task still here during the (slow) hand-over, autopilot could start it here and
    // leave it on both lists. If the other project can't take it, it goes back exactly where it was.
    const { undo } = tasks.removeKeeping(id, { forSending: true });
    let task;
    try {
      task = await target.receiveTask({ ...parcel, fromDir: dataDir, fromName: name });
    } catch (e) {
      try { tasks.putBack(undo); } catch { /* it is on the list again already */ }
      throw e;
    }
    res.json({ sent: { to: { id: target.id, name: target.name }, task }, tasks: tasks.view() });
  }));

  // The person accepted a task Claude suggested while working on another: it joins the waiting tasks.
  router.post('/tasks/accept', wrap(async (req, res) => {
    tasks.acceptSuggestion(String(req.body.id));
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/remove', wrap(async (req, res) => {
    tasks.remove(String(req.body.id));
    res.json({ tasks: tasks.view() });
  }));

  // Change a waiting task's description, title or starting branch.
  router.post('/tasks/edit', wrap(async (req, res) => {
    const base = req.body.base == null ? null : String(req.body.base);
    if (base && !(await repo.branchExists(base))) throw new Error(`There is no branch called '${base}'`);
    // `issues`: the GitHub issue numbers the task fixes from now on ([] for none); left out, they stay. Ones it already
    // had keep their title and address; new ones are looked up on GitHub.
    let issues;
    if (Array.isArray(req.body.issues)) {
      const had = taskIssues(tasks.get(String(req.body.id)));
      issues = await githubOverview.issueBasics(req.body.issues.map((n) => had.find((i) => i.number === Number(n)) ?? { number: n }));
    }
    // `onBase`: true to build it right on its branch, false for a new branch from it (left out: as it was).
    const onBase = typeof req.body.onBase === 'boolean' ? req.body.onBase : undefined;
    if (onBase || (onBase === undefined && base && tasks.get(String(req.body.id)).onBase)) {
      const on = base ?? tasks.get(String(req.body.id)).base;
      const refusal = await onBaseRefusal(on);
      if (refusal) throw new Error(`The task can't be built right on ${on}: ${refusal}. Build it on a new branch from it instead.`);
    }
    // `attachments`: the files attached to it from now on (only ones really kept here; [] for none); left out, they stay.
    const attachments = Array.isArray(req.body.attachments) ? cleanAttachments(dataDir, req.body.attachments) : undefined;
    tasks.edit(String(req.body.id), { prompt: req.body.prompt, title: req.body.title, base, onBase, ...(issues ? { issues } : {}), ...(attachments ? { attachments } : {}) });
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  // The person picked the model and reasoning level for a task in its details (model: null goes back to Settings).
  router.post('/tasks/model', wrap(async (req, res) => {
    tasks.setModel(String(req.body.id), req.body.model ?? null);
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/plan/dismiss', wrap(async (_req, res) => {
    tasks.dismissPlan();
    res.json({ tasks: tasks.view() });
  }));

  // The person's answer to Claude's suggestion (from planning) to do several tasks as one.
  router.post('/tasks/plan/merge', wrap(async (req, res) => {
    if (req.body.accept) tasks.acceptMerge(String(req.body.key));
    else tasks.declineMerge(String(req.body.key));
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/clear-finished', wrap(async (_req, res) => {
    tasks.clearFinished();
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/retry', wrap(async (req, res) => {
    // carryOn ("Put back to continue"): it waits to carry on from its branch's work instead of starting over.
    const carryOn = !!req.body.carryOn;
    tasks.retry(String(req.body.id), { prompt: req.body.prompt, carryOn });
    if (!carryOn) outcomes.rebuilt({ taskId: String(req.body.id) }); // built again: the earlier build counts as needing rework
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/move', wrap(async (req, res) => {
    tasks.move(String(req.body.id), Number(req.body.delta) < 0 ? -1 : 1);
    res.json({ tasks: tasks.view() });
  }));

  // Build one task now (whatever its place in the queue). `plan`: "Plan and build", where Claude first picks the
  // model and reasoning level the task needs (see Tasks.planAndStart); answers once the task has started.
  // A task autopilot holds after Claude's usage limit ("↻ Continue this task" in its window, from an older page) is
  // carried on by autopilot, as with "Carry on now", not started separately.
  router.post('/tasks/start', wrap(async (req, res) => {
    const id = String(req.body.id);
    const waiting = tasks.view().tasks.find((t) => t.id === id && t.status === 'waiting' && t.resumeFrom);
    if (waiting && tasks.heldByAutopilot(waiting.resumeFrom)) {
      refuseWhileUpdating();
      tasks.carryOnHeld(waiting.resumeFrom);
      await autopilotTick();
      res.json({ autopilot: true, task: tasks.get(id), tasks: tasks.view() });
      return;
    }
    const task = req.body.plan
      ? await tasks.planAndStart(id, { buildDefault: readModelChoices().build, ...startOpts() })
      : await tasks.start(id, startOpts());
    res.json({ task, tasks: tasks.view() });
  }));

  router.post('/tasks/plan', wrap(async (_req, res) => {
    refuseWhileUpdating();
    await tasks.startPlan({ ...(await planContext()), buildDefault: readModelChoices().build });
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/autopilot', wrap(async (req, res) => {
    const { on, maxParallel, gather, gatherFrom, resumeAfterLimit, only, stopRunning } = req.body;
    if (on) refuseWhileUpdating();
    // "Stop autopilot and its tasks": autopilot goes off first, then the jobs of the tasks it is building are stopped
    // (only those: not chats, commands or reviews). Those tasks go back to the queue and carry on from their branches
    // when autopilot is started again (see Tasks.stopAutopilotWithTasks and jobEnded).
    if (on === false && stopRunning) {
      const building = tasks.stopAutopilotWithTasks({ maxParallel, gather, gatherFrom, resumeAfterLimit });
      for (const branch of building) {
        try {
          jobs.stop(branch);
        } catch {
          /* it ended meanwhile */
        }
      }
      res.json({ tasks: tasks.view() });
      return;
    }
    if (gatherFrom && !(await repo.branchExists(String(gatherFrom)))) throw new Error(`There is no branch called '${gatherFrom}'`);
    // only: the tasks the person picked for autopilot (left out: all of them).
    tasks.setAutopilot({ on, maxParallel, gather, gatherFrom, resumeAfterLimit, only: Array.isArray(only) ? only : undefined });
    // Switched on: make the gathering branch right away, so it shows up in the picture.
    if (on) {
      try {
        await tasks.ensureGatherBranch({ defaultBranch: await currentDefault(), fresh: true });
      } catch (err) {
        tasks.setAutopilot({ on: false });
        throw err;
      }
      broadcast({ type: 'graph' });
    }
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  // "Autopilot: on / off" on a waiting task's card: build it or leave it, without stopping autopilot. The next tick
  // plans it in if needed, or stops autopilot when nothing is left for it.
  router.post('/tasks/autopilot/task', wrap(async (req, res) => {
    tasks.setAutopilotTask(String(req.body.id), !!req.body.on);
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  // Paused for Claude's usage limit: carry on now instead of waiting for the reset (autopilot also carries on by
  // itself once the reset time has passed: the 30-second tick below).
  // The × on autopilot's note (while it is off): hide the note for good.
  router.post('/tasks/autopilot/hide-note', wrap(async (_req, res) => {
    tasks.hideNote();
    res.json({ tasks: tasks.view() });
  }));

  router.post('/tasks/autopilot/resume', wrap(async (_req, res) => {
    refuseWhileUpdating();
    tasks.resume();
    autopilotTick();
    res.json({ tasks: tasks.view() });
  }));

  // What a merge would do, shown before asking "Merge?".
  router.get('/merge-preview', wrap(async (req, res) => {
    const source = String(req.query.source ?? '');
    const target = String(req.query.target ?? '');
    if (!(await repo.branchExists(target))) {
      throw new Error(`'${target}' is a branch on the remote; changes can only be brought into branches here`);
    }
    // Went in as one combined step already: nothing would change (see squash.js).
    if (await combinedAlready(source, target)) return res.json({ source, target, status: 'merged', files: [], commits: 0, changed: [], combined: true });
    res.json({ source, target, ...(await repo.mergePreview(target, source)), method: await methodFor(source, target) });
  }));

  // Take back a merge made a moment ago (the Undo button after merging).
  router.post('/merge/undo', wrap(async (req, res) => {
    const { target, before, after } = req.body;
    if (![target, before, after].every((v) => typeof v === 'string' && v)) throw new Error('Nothing to undo');
    if (jobs.isRunning(target)) throw new Error(`Claude is working on '${target}' now, so the merge can't be undone`);
    await repo.undoMerge(target, before, after);
    squashes.forget(after); // a combined step that was taken back out leaves its branch unfinished again
    broadcast({ type: 'graph' });
    // Issues that merge closed on GitHub are opened again.
    let reopenedIssues = [];
    const closed = closedByMerge.get(after);
    if (closed) {
      closedByMerge.delete(after);
      const comment = `Reopened by Branch Space: the merge of \`${closed.source}\` into \`${closed.target}\` was taken back.`;
      const { reopened, failed } = await githubOverview.reopenIssues(closed.numbers, comment)
        .catch((err) => ({ reopened: [], failed: closed.numbers.map((number) => ({ number, error: err.message })) }));
      for (const f of failed) log.error(`branch-space: couldn't reopen issue #${f.number} on GitHub: ${f.error}`);
      reopenedIssues = reopened;
    }
    res.json({ target, sha: before, reopenedIssues });
  }));

  // ---- rolling a branch back to one of its earlier commits ----------------------------------------------------
  const rollbackBusy = (branch) => {
    if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
    if (chats.isThinking(branch)) throw new Error(`Claude is replying in the chat about '${branch}'. Wait for it to finish first.`);
  };
  const localBranch = async (branch) => {
    if (!(await repo.branchExists(branch))) {
      throw new Error(`'${branch}' isn't a branch here, so it can't be rolled back from here`);
    }
  };

  // What rolling back would do, shown before asking "Roll back?".
  router.get('/rollback-preview', wrap(async (req, res) => {
    const branch = String(req.query.branch ?? '');
    await localBranch(branch);
    res.json(await repo.rollbackPreview(branch, String(req.query.sha ?? '')));
  }));

  // Roll back: `mode` 'move' takes the newer commits off; 'restore' adds a commit that puts the files back.
  router.post('/rollback', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    await localBranch(branch);
    rollbackBusy(branch);
    const result = await repo.rollback(branch, String(req.body.sha ?? ''), {
      mode: req.body.mode === 'restore' ? 'restore' : 'move',
      expectHead: req.body.expectHead ? String(req.body.expectHead) : undefined,
    });
    broadcast({ type: 'graph' });
    res.json({ branch, ...result });
  }));

  // Take a roll back back (the Undo button afterwards).
  router.post('/rollback/undo', wrap(async (req, res) => {
    const { branch, before, after } = req.body;
    if (![branch, before, after].every((v) => typeof v === 'string' && v)) throw new Error('Nothing to undo');
    rollbackBusy(branch);
    await repo.putBack(branch, before, after, { what: 'roll back' });
    broadcast({ type: 'graph' });
    res.json({ branch, sha: before });
  }));

  // ---- moving the "Your project folder" pin: open another commit in the project's own folder --------------------------
  // Body: { sha } (from dragging the pin onto a commit) or { branch } (Undo, back onto the branch it was on). Refused
  // with code UNSAVED_CODE and the changed files when tracked files have unsaved edits; the "unsaved changes" window
  // then sends the same body again with `unsaved`: { how: 'discard' | 'keep', stamp } (see Repo.moveHere).
  router.post('/move-here', wrap(async (req, res) => {
    if (remote) throw new Error("This project's copy is downloaded by the app, not a folder of your own, so there is no pin to move");
    const defaultBranch = await repo.defaultBranch();
    const u = req.body.unsaved;
    let result;
    try {
      result = await repo.moveHere({
        sha: req.body.sha ? String(req.body.sha) : undefined,
        branch: req.body.branch ? String(req.body.branch) : null,
        detach: req.body.detach === true,
        defaultBranch,
        unsaved: u ? { how: String(u.how ?? ''), stamp: u.stamp ? String(u.stamp) : null } : null,
      });
    } finally {
      // (Even a move that failed partway may have made the new branch keeping the edits: the picture shows it.)
      broadcast({ type: 'graph' });
    }
    res.json(result);
  }));

  // ---- the project folder's unsaved edits, seen and sorted out without moving it (clicking the pin's note) -----------
  // GET: { sha, branch, files, total, stamp, untracked, untrackedTotal } (see Repo.unsavedInfo).
  // POST { how: 'keep' | 'discard', stamp }: keep the edits on a new branch saved/<date> or throw them away, leaving the
  // folder on its branch; refused with code UNSAVED_CODE and the new list when the files changed (see Repo.resolveUnsaved).
  router.get('/unsaved', wrap(async (req, res) => {
    if (remote) throw new Error("This project's copy is downloaded by the app, not a folder of your own, so it has no uncommitted changes to show");
    const info = await repo.unsavedInfo(await repo.defaultBranch());
    if (!info) throw new Error('This project has no folder of its own, so there are no uncommitted changes to show');
    res.json(info);
  }));
  router.post('/unsaved', wrap(async (req, res) => {
    if (remote) throw new Error("This project's copy is downloaded by the app, not a folder of your own, so it has no uncommitted changes to sort out");
    const defaultBranch = await repo.defaultBranch();
    try {
      res.json(await repo.resolveUnsaved({ how: String(req.body.how ?? ''), stamp: req.body.stamp ? String(req.body.stamp) : null, defaultBranch }));
    } finally {
      // The pin's note changes (and a kept edit's new branch shows), even when it failed partway.
      broadcast({ type: 'graph' });
    }
  }));


  router.post('/merge', wrap(async (req, res) => {
    const { source, target, unfinishedOk } = req.body;
    // `method`: how it joins just this time ('merge' or 'squash'), when the person switched it on the merge button.
    if (!(await repo.branchExists(target))) {
      throw new Error(`'${target}' is a branch on the remote; changes can only be brought into branches here`);
    }
    if (jobs.isRunning(source)) throw new Error(`Claude is still working on '${source}'`);
    if (jobs.isRunning(target)) throw new Error(`Claude is still working on '${target}'`);
    // The page asks "Merge unfinished work?" first and then says yes here; anything else is turned away.
    if (jobs.isUnfinished(source) && !unfinishedOk) {
      throw new Error(`Claude didn't finish its work on '${source}'. Confirm that you want to merge it anyway.`);
    }
    if (await combinedAlready(source, target)) return res.json({ status: 'merged', files: [], combined: true });
    const method = await methodFor(source, target, req.body.method ?? null);
    const result = await repo.merge(source, target, { method, message: method === 'squash' ? squashMessageFor(source, target) : null, issues: mergedIssues(source) });
    if (result.status !== 'clean') return res.json(result);
    if (result.method === 'squash') await recordSquash(source, target, result);
    // Merged into the main line: the branch's own extra packages are done with (the person updates their own environment).
    if (target === (await currentDefault()) && !branchEnvs.busy(source)) branchEnvs.remove(source);
    outcomes.soon(); // the work that went in counts as merged for its model pick (see modelOutcomes.js)
    broadcast({ type: 'graph' });
    res.json({ ...result, ...(await closeIssuesMergedBy(source, target, result)) });
  }));

  // Work made from a GitHub issue that is merged into the main line here closes that issue on GitHub straight away,
  // when the app's GitHub sign-in may (a PR does the same through its "Closes #N" lines; the merge's own "Fixes #N"
  // lines close it once the main line is sent there, if it couldn't be closed now). Remembered by where the merge left the main line, so Undo can reopen them.
  const closedByMerge = new Map(); // after sha -> { numbers, source, target }
  async function closeIssuesMergedBy(source, target, { after }) {
    if (target !== (await currentDefault())) return {};
    const numbers = mergedIssues(source);
    if (!numbers.length) return {};
    const comment = `Closed by Branch Space: the work for this issue (branch \`${source}\`) was merged into \`${target}\`.`;
    const { closed, failed } = await githubOverview.closeIssues(numbers, comment)
      .catch((err) => ({ closed: [], failed: numbers.map((number) => ({ number, error: err.message })) }));
    if (closed.length && after) closedByMerge.set(after, { numbers: closed, source, target });
    for (const f of failed) log.error(`branch-space: couldn't close issue #${f.number} on GitHub: ${f.error}`);
    const notClosed = failed.map((f) => f.number);
    // Those it couldn't close now still close by themselves once the merge (whose message says "Fixes #N") is sent to
    // GitHub: `issuesOnceSent` while the main line there doesn't have it yet, so the page can say so.
    const sent = notClosed.length && after ? await repo.isAncestor(after, `refs/remotes/origin/${target}`).catch(() => false) : false;
    return { closedIssues: closed, issuesNotClosed: notClosed, issueError: failed[0]?.error ?? null, issuesOnceSent: sent ? [] : notClosed };
  }

  // Conflicting merge: let Claude resolve it on a fresh branch made from the target.
  router.post('/resolve', wrap(async (req, res) => {
    const { source, target } = req.body;
    refuseWhileUpdating();
    let branchName = `resolve/${source}-into-${target}`.replace(/[^\w./-]+/g, '-');
    for (let i = 2; await repo.branchExists(branchName); i++) branchName = `resolve/${source}-into-${target}-${i}`.replace(/[^\w./-]+/g, '-');
    const job = await jobs.start({
      branch: branchName,
      base: target,
      kind: 'resolve',
      mergeSource: source,
      prompt: `Merge branch \`${source}\` into \`${target}\` (the merge has already been started in this worktree) and resolve all conflicts.`,
    });
    broadcast({ type: 'graph' });
    res.json({ job });
  }));


  // ---- evidence (see server/evidence.js) ---------------------------------------------------------------------
  // The review view's Evidence step for a comparison: Claude's evidence files in it, Branch Space's latest checks,
  // and the pictures kept for `branch` (a local branch, or null).
  async function evidenceOf(view, branch) {
    const { from, to } = view.compared;
    const manifests = await readManifests(repo, from, to).catch(() => []);
    const fileUrl = branch ? (name) => `/api/evidence/file?branch=${encodeURIComponent(branch)}&name=${encodeURIComponent(name)}` : null;
    return evidenceView({ manifests, asked: view.asked, design: view.design, check: evidenceChecks.get(from, to), stored: storedFiles(dataDir, branch), fileUrl, cleaned: evidenceWasCleaned(dataDir, branch) });
  }

  /** The test files the comparison from..to added or changed (as they are at `to`). */
  async function changedTestFiles(from, to) {
    const { stdout } = await repo.run(['diff', '--name-only', '--no-renames', '--diff-filter=AM', from, to], { allowFail: true });
    return stdout.split('\n').map((p) => p.trim()).filter((p) => p && !p.startsWith('.branch-space/') && fileRole(p) === 'test');
  }

  /**
   * Start Branch Space's own check of the comparison from..to: the new and changed tests on the old code and the
   * new, and Claude's evidence commands rerun, in fresh copies. `deps`: the other projects the work used (a job's).
   */
  async function checkEvidence({ from, to, deps = [], auto = false, branch = null }) {
    if (!/^[0-9a-f]{40,64}$/i.test(from) || !/^[0-9a-f]{40,64}$/i.test(to)) throw new Error('Those are not commits');
    const [tests, manifests] = await Promise.all([changedTestFiles(from, to), readManifests(repo, from, to)]);
    // (`branch`: a local branch whose newest commit is `to`, so its new code runs with its own packages, see branchEnvs.js.)
    const here = branch && (await repo.resolve(`refs/heads/${branch}`).catch(() => null)) === to ? branch : null;
    return evidenceChecks.start({ from, to, tests, manifests, deps, auto, branch: here });
  }

  /**
   * When Claude finishes work on one of the person's branches, check its evidence in the background, comparing it
   * the way its review does (from where the job started), so the result is there when the review opens.
   */
  async function checkFinishedJob(job) {
    const branches = await repo.branches();
    const defaultBranch = await repo.defaultBranch(branches);
    const tip = branches.find((b) => b.name === job.branch);
    if (!tip || job.branch === defaultBranch) return null;
    const mb = await repo.run(['merge-base', job.baseSha ?? defaultBranch, tip.sha], { allowFail: true });
    const from = mb.stdout.trim();
    if (mb.code !== 0 || !from || from === tip.sha) return null;
    const had = evidenceChecks.get(from, tip.sha);
    if (had && had.status !== 'failed') return had; // already checked (or being checked) as it is now
    return checkEvidence({ from, to: tip.sha, deps: job.deps ?? [], auto: true, branch: job.branch });
  }

  // "Check again" (or, for a PR, "Let Branch Space check"): check a comparison's evidence now (this runs commands
  // written in the branch on this computer). `branch`: the local branch it is about, so the other projects its job
  // used are copied too.
  router.post('/evidence/check', wrap(async (req, res) => {
    const branch = req.body.branch ? String(req.body.branch) : null;
    const deps = branch ? jobs.jobs.get(branch)?.deps ?? [] : [];
    res.json({ check: checkInView(await checkEvidence({ from: String(req.body.from ?? ''), to: String(req.body.to ?? ''), deps, branch })) });
  }));

  // "Rebuild" in the branch panel: make the branch's own overlay environment for its extra packages afresh (see
  // branchEnvs.js), in the background; the panel shows it being built, then the packages or what went wrong.
  router.post('/branch-env/rebuild', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!branch || !(await repo.branchExists(branch))) throw new Error(`There is no branch called '${branch}' here`);
    if (branchEnvs.busy(branch)) throw new Error(`Something runs on '${branch}' right now. Rebuild once it has finished.`);
    const done = branchEnvs.ensure(branch, { rebuild: true });
    broadcast({ type: 'graph' });
    done.then((r) => {
      if (r.error) log.error(`branch-space: ${branch}: ${r.error}`);
      broadcast({ type: 'graph' });
    });
    res.json({ branch, building: true });
  }));

  // How a check is going (the page asks now and then while it runs).
  router.get('/evidence/check', wrap(async (req, res) => {
    res.json({ check: checkInView(evidenceChecks.get(String(req.query.from ?? ''), String(req.query.to ?? ''))) });
  }));

  // Results kept from a branch's temporary folders (see server/outputs.js): what they are, and where they are.
  router.get('/outputs', wrap(async (req, res) => {
    res.json({ outputs: keptOutputs(dataDir, String(req.query.branch ?? '')) });
  }));
  // Move them into the project's own folder (at the same places), never replacing a file that is there already.
  router.post('/outputs/move', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (remote) throw new Error("This project is a downloaded copy kept by Branch Space, so the results can't be moved into it. They stay in the results folder.");
    if (!keptOutputs(dataDir, branch)) throw new Error("There are no untracked files kept from Claude's copy of this branch");
    const result = moveIntoProject(dataDir, branch, repoPath);
    broadcast({ type: 'graph' });
    res.json({ ...result, outputs: keptOutputs(dataDir, branch) });
  }));
  // Delete them.
  router.post('/outputs/delete', wrap(async (req, res) => {
    dropOutputs(dataDir, String(req.body.branch ?? ''));
    broadcast({ type: 'graph' });
    res.json({ ok: true });
  }));

  // ---- disk use (see server/diskUse.js) -------------------------------------------------------------------------
  // Settings → Project → Disk use: how much room the project's data folder takes, and what "Clean up" would free.
  // What Clean up picks: the logs and evidence of branches that are finished (all in the main line) or removed, and the
  // results kept from a removed branch's runs; never of the main line, of a branch still in progress, or of one
  // something is going on in right now.
  const cleanupPlan = async () => {
    const [items, merged, branches, remoteBranches] = await Promise.all([
      cleanableItems(dataDir), findMergedNow(), repo.branches(), repo.remoteBranches(),
    ]);
    const doneHere = new Set(merged.local.map((b) => b.name));
    const doneThere = new Set(merged.remote.map((r) => r.name));
    const busy = branches.map((b) => b.name).filter((name) => busyWith(name));
    return pickCleanup({
      items,
      defaultBranch: merged.defaultBranch,
      branches: [
        ...branches.map((b) => ({ name: b.name, finished: doneHere.has(b.name) })),
        ...remoteBranches.filter(Boolean).map((r) => ({ name: r.branch, finished: doneThere.has(r.name) })),
      ],
      inProgress: busy,
      jobs: [...jobs.jobs.values()],
    });
  };
  // The saved output of Console jobs whose tab was closed a long time ago (see pickJobOutputs).
  const jobOutputsPlan = () => pickJobOutputs({
    // (Never those with files Claude made: they go only when the person removes them.)
    tabs: consoleTabs.list().filter((t) => !t.made),
    isRunning: (id) => chatJobs.items.get(id)?.status === 'running',
    filesOf: (id) => [chatJobs.logFile(id), chatJobs.textFile(id), chatJobs.files.file(id)].filter(Boolean),
    now: Date.now(),
  });
  // Measuring a big folder takes a moment: one measurement at a time, shared by whoever asks meanwhile.
  let measuring = null;
  const diskUse = () => {
    measuring ??= Promise.all([measureDataDir(dataDir), cleanupPlan(), jobOutputsPlan(), leftoverTestCopies(HOME_STATE), runDeps.idleParts(), leftoverCheckCopies(evidenceChecks)])
      // (Sizes are what all of it frees together: a hard-linked file another copy keeps frees nothing.)
      .then(async ([use, plan, outputs, copies, deps, checkCopies]) => {
        await exactCleanupSizes({ plan, outputs, testCopies: copies, depParts: deps, checkCopies });
        return { ...use, cleanup: planView(plan, outputs, copies, deps, checkCopies) };
      })
      .finally(() => { measuring = null; });
    return measuring;
  };
  // Settings → Project → "Where build time goes": worked out here from the finished tasks' saved times (see
  // buildTime.js), so the page gets the averages, not every job.
  router.get('/build-time', (_req, res) => res.json(buildTimeOverview(jobs.timeHistory())));

  // ---- how model picks hold up (see modelOutcomes.js) ----------------------------------------------------------
  // GET: the switches and the numbers added up per pick (from the kept records only: no git work here), with each
  // branch's own signals; nothing while tracking is off. POST /settings { track, suggest }; POST /clear drops the records.
  router.get('/model-outcomes', (_req, res) => res.json(outcomes.view()));
  router.post('/model-outcomes/settings', wrap(async (req, res) => {
    const body = req.body ?? {};
    outcomes.setSettings({ ...('track' in body ? { track: body.track === true } : {}), ...('suggest' in body ? { suggest: body.suggest === true } : {}) });
    if (outcomes.tracking) outcomes.soon();
    res.json(outcomes.view());
  }));
  router.post('/model-outcomes/clear', wrap(async (_req, res) => {
    outcomes.clear();
    res.json(outcomes.view());
  }));
  router.get('/disk-use', wrap(async (req, res) => {
    res.json(await diskUse());
  }));
  // "Clean up": picks again what to remove (never trusting an older list), removes it, and measures again.
  router.post('/disk-use/clean', wrap(async (req, res) => {
    await measuring?.catch(() => null);
    const plan = await cleanupPlan();
    // What each part frees when all of it goes (a hard-linked file another copy keeps frees nothing), so "freed" is
    // exact; the removals below look their parts up again and use these sizes for them.
    const outputsPlan = await jobOutputsPlan();
    const [copiesNow, depsNow, checksNow] = await Promise.all([leftoverTestCopies(HOME_STATE), runDeps.idleParts(), leftoverCheckCopies(evidenceChecks)]);
    await exactCleanupSizes({ plan, outputs: outputsPlan, testCopies: copiesNow, depParts: depsNow, checkCopies: checksNow });
    const sizes = new Map([...copiesNow, ...depsNow, ...checksNow].map((x) => [x.path, x.bytes]));
    // Just before each removal: nothing may have started on that branch since.
    const stillFree = (slug) => ![...jobs.jobs.values()].some((j) => (j.status === 'running' || j.status === 'question') && branchSlugs(j.branch).includes(slug));
    const done = await applyCleanup(dataDir, plan, { stillFree });
    jobs.markLogsCleaned(done.removed);
    // Console jobs' output: picked again now; a tab reopened or a run started since is left alone (drop checks it).
    let outputBytes = 0;
    let outputTabs = 0;
    for (const o of outputsPlan) {
      if (!consoleTabs.tabs.get(o.tab)?.closed) continue;
      consoleTabs.drop(o.tab);
      if (!consoleTabs.tabs.has(o.tab)) {
        outputBytes += o.bytes;
        outputTabs += 1;
      }
    }
    // Folders old "test copies" left in Branch Space's own folder (shared by all projects).
    const copies = await removeTestCopies(HOME_STATE, sizes);
    outputBytes += copies.bytes;
    outputTabs += copies.removed;
    // Copies evidence checks left behind (never while a check runs).
    const checkCopies = await removeCheckCopies(evidenceChecks, sizes);
    outputBytes += checkCopies.bytes;
    outputTabs += checkCopies.removed;
    // Other projects' copies and setups nothing runs with (made again when a command needs them).
    const deps = await runDeps.removeIdle(sizes);
    outputBytes += deps.bytes;
    outputTabs += deps.removed;
    log.log(`branch-space: cleaned up ${done.removed.length} logs, evidence and results folders and the output of ${outputTabs} closed Console tabs and ${copies.removed} leftover test copies and ${checkCopies.removed} leftover evidence-check copies and ${deps.removed} copies and setups of other projects in ${name}, freeing ${done.bytes + outputBytes} bytes`);
    res.json({ freed: done.bytes + outputBytes, removed: done.removed.length + outputTabs, ...(await diskUse()) });
  }));

  // A picture, GIF or other output Claude kept as evidence for a branch (Branch Space's storage, not the project).
  router.get('/evidence/file', (req, res) => {
    const file = storedFile(dataDir, String(req.query.branch ?? ''), String(req.query.name ?? ''));
    if (!file) return res.status(404).json({ error: "That file isn't there any more" });
    res.sendFile(file, { headers: { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
  });

  // After a PR is made: its evidence as a comment on it, with the pictures where its readers can see them.
  async function postEvidence(branch, pr, defaultBranch) {
    const job = jobs.jobs.get(branch) ?? null;
    const base = job?.baseSha ?? defaultBranch;
    const view = await reviewView(codeSpace, { ref: `refs/heads/${branch}`, base, asked: askedForBranch({ job }) });
    const evidence = await evidenceOf(view, branch);
    if (!evidence.hasManifest) return;
    const used = [...new Set(evidence.claims.flatMap((c) => c.evidence.map((e) => e.stored?.name).filter(Boolean)))];
    const files = used.map((name) => ({ name, path: storedFile(dataDir, branch, name) })).filter((f) => f.path);
    const upstream = await prs.githubRepo();
    const { pictures, note } = files.length && upstream ? await uploadPictures({ files, upstream, gh: (args) => prs.gh(args) }) : { pictures: {}, note: null };
    const text = evidenceMarkdown(evidence, { pictures, picturesNote: note });
    if (text) await prs.gh(['pr', 'comment', pr.url, '--body', text]);
  }

  // ---- proposing a branch's changes on GitHub (a PR) --------------------------------------------------------
  // Send a branch to GitHub as a PR into the default branch. With `runApp`, the app may also switch to run from
  // that branch (see onPrCreated in server/index.js).
  router.post('/prs', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    // Work made from a GitHub issue says "Closes #N", so GitHub closes the issue when the PR is accepted.
    // "Branch Space tags: made-for=…; uses=…": what other project's branch this work was made for or needs (see deps.js).
    const body = withTagsLine(withClosingLines(req.body.body, tasks.issuesFor(branch)), await prTags(branch, defaultBranch).catch(() => ''));
    const hadUrl = prs.get(branch)?.state === 'open' ? prs.get(branch)?.url : null;
    await prs.create({ branch, base: defaultBranch, title: req.body.title, body, runApp: !!req.body.runApp });
    const made = prs.get(branch);
    // Only a new PR gets the evidence comment (sending newer work to an open one doesn't repeat it).
    if (made?.url && made.url !== hadUrl) postEvidence(branch, made, defaultBranch).catch((err) => console.warn(`Couldn't add the evidence to the PR: ${err.message}`));
    const note = req.body.runApp ? await onPrCreated({ branch, defaultBranch }) : null;
    broadcast({ type: 'graph' });
    res.json({ pr: prs.get(branch) && { branch, ...prs.get(branch) }, note, update: (await appState()).update ?? null });
  }));

  // Claude writes the title and description for a new PR from what the branch changes (shown in "Create a PR…",
  // where the person can still edit them). Nothing is sent to GitHub here.
  router.post('/prs/draft', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    const text = await writePrText(repo, {
      branch,
      base: defaultBranch,
      job: jobs.list()[branch] ?? null,
      issues: tasks.issuesFor(branch),
      closingLines: withClosingLines,
    });
    // (Shown in "Create a PR…" already; sending it adds them again anyway, see above.)
    res.json({ ...text, body: withTagsLine(text.body, await prTags(branch, defaultBranch).catch(() => '')) });
  }));

  // Send the newest commits on a branch to its open PR.
  router.post('/prs/update', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
    const before = prs.get(branch)?.headSha;
    const pr = await prs.sendUpdate(branch);
    broadcast({ type: 'graph' });
    if (pr.headSha !== before) {
      // GitHub's list of open PRs still has the older changes (and what it said about them): ask again next time.
      githubOverview.last = null;
      // GitHub works out whether the new changes clash a little later: ask again once it has had time to.
      if (prCheckSeconds > 0 && !closed) timers.push(setTimeout(() => !closed && checkPrs().catch(() => {}), SEND_SETTLE_MS + 5000));
    }
    res.json({ pr });
  }));

  // Stop (or start) following a PR with the app: whether to go back to the default branch once it is accepted.
  router.post('/prs/run-app', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    if (!prs.get(branch)) throw new Error(`'${branch}' has no PR`);
    prs.setRunApp(branch, !!req.body.runApp);
    broadcast({ type: 'graph' });
    res.json({ pr: { branch, ...prs.get(branch) } });
  }));

  // A PR clashes with newer changes on GitHub's main line: let Claude bring those into the PR's branch and sort
  // out the clash there. Afterwards "Send the newest changes" updates the PR (nothing is sent by itself).
  router.post('/prs/catch-up', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    refuseWhileUpdating();
    const job = await catchUpPrBranch(branch);
    broadcast({ type: 'graph' });
    res.json({ job });
  }));

  // Claude brings the newest version of the branch the PR on `branch` goes into (GitHub's copy, when there is one)
  // into `branch` and sorts out the clash there.
  async function catchUpPrBranch(branch) {
    const pr = prs.get(branch);
    if (!pr || pr.state !== 'open') throw new Error(`'${branch}' has no open PR`);
    const remoteBase = `refs/remotes/origin/${pr.base}`;
    const hasRemoteBase = (await repo.run(['rev-parse', '--verify', '-q', `${remoteBase}^{commit}`], { allowFail: true })).code === 0;
    return jobs.catchUp({ branch, mergeSource: hasRemoteBase ? `origin/${pr.base}` : pr.base });
  }

  // The branch here that open PR `number` is followed on (made here, or taken in by fix-clash), or null.
  async function prBranchHere(number) {
    for (const [branch, pr] of Object.entries(prs.list())) {
      if (pr.number === number && pr.state === 'open' && (await repo.branchExists(branch))) return branch;
    }
    return null;
  }

  // A branch here with the work of open PR `pr` (as the review view has it), followed as that PR from now on.
  // It gets the PR's own branch name when that is free (or is already this work), else `pr-<number>-<name>`.
  async function branchForPr(pr) {
    const refs = await fetchPr(repo, pr.number, { base: pr.base, branch: pr.branch });
    const headSha = await repo.resolve(refs.head);
    const wanted = pr.branch && (await repo.validBranchName(pr.branch)) ? pr.branch : null;
    let branch = null;
    if (wanted && (await repo.branchExists(wanted))) {
      const localSha = await repo.resolve(`refs/heads/${wanted}`);
      // The same work (perhaps with more on top): use it as it is.
      if (localSha === headSha || (await repo.isAncestor(headSha, localSha))) branch = wanted;
    } else if (wanted) {
      await repo.run(['branch', wanted, headSha]);
      branch = wanted;
    }
    if (!branch) {
      const stem = `pr-${pr.number}-${pr.branch ?? 'changes'}`.replace(/[^\w./-]+/g, '-');
      branch = stem;
      for (let i = 2; (await repo.branchExists(branch)) || !(await repo.validBranchName(branch)); i++) branch = `${stem}-${i}`;
      await repo.run(['branch', branch, headSha]);
    }
    prs.adopt(branch, { url: pr.url, number: pr.number, title: pr.title, base: pr.base, headSha, headBranch: pr.branch, fromFork: pr.fromFork });
    return branch;
  }

  // A PR clashes with the branch it should go into, wherever it was made: let Claude sort out the clash on a branch
  // here. When the PR's branch isn't here yet (it is only on GitHub, or in someone else's fork), it is made first,
  // with the PR's own branch name when that is free, and followed as that PR. Nothing is sent by itself: afterwards
  // the person checks the result and presses "Send the newest changes" (or, when that can't reach the PR, makes a
  // new PR from the branch). Answers { branch, job, made, fromFork }.
  router.post('/prs/:number/fix-clash', wrap(async (req, res) => {
    const number = Number(req.params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('That is not a PR number');
    refuseWhileUpdating();
    let branch = await prBranchHere(number);
    let made = false;
    if (!branch) {
      const { pr } = await githubOverview.prForReview(number);
      if (pr.state !== 'open') throw new Error(`PR #${number} is no longer open, so there is nothing to fix`);
      if (!pr.base) throw new Error(`GitHub didn't say which branch PR #${number} goes into`);
      const before = new Set((await repo.branches()).map((b) => b.name));
      branch = await branchForPr(pr);
      made = !before.has(branch);
    }
    let job;
    try {
      job = await catchUpPrBranch(branch);
    } catch (err) {
      // Couldn't start: don't leave a half-made branch behind.
      if (made) {
        prs.forget(branch);
        await repo.run(['branch', '-D', branch], { allowFail: true });
      }
      throw err;
    }
    broadcast({ type: 'graph' });
    res.json({ branch, job, made, fromFork: !!prs.get(branch)?.fromFork });
  }));

  // Claude fixes the findings the person ticked in Claude's review of PR `number` (`findings`: their positions in the
  // review's list), on the PR's branch here, or, when that isn't here yet (the PR was made elsewhere, such as in a
  // cloud session, or in someone else's fork), on a branch made here from the PR's work on GitHub, like fix-clash.
  // A branch here that is only behind the PR on GitHub takes its newest version first, so Claude works on what the PR
  // has now. Claude gets the ticked findings with the PR's title and description, fixes them and commits; nothing is
  // sent by itself: afterwards "Send the newest changes" updates the PR. Answers { branch, job, made, fromFork }.
  router.post('/prs/:number/fix-review', wrap(async (req, res) => {
    const number = Number(req.params.number);
    if (!Number.isInteger(number) || number <= 0) throw new Error('That is not a PR number');
    refuseWhileUpdating();
    const entry = reviews.get(number);
    if (entry?.status === 'thinking') throw new Error(`Claude is still reviewing PR #${number}. Wait for the review to finish first.`);
    if (!entry?.review) throw new Error(`Claude hasn't reviewed PR #${number} yet, so there is nothing to fix`);
    const findings = pickFindings(entry.review, req.body?.findings);
    if (!findings.length) throw new Error('Tick at least one finding for Claude to fix');
    const { pr } = await githubOverview.prForReview(number);
    if (pr.state !== 'open') throw new Error(`PR #${number} is no longer open, so there is nothing to fix`);
    let branch = await prBranchHere(number);
    let made = false;
    if (branch) {
      if (jobs.isRunning(branch)) throw new Error(`Claude is already working on '${branch}'. Wait for it to finish first.`);
      // Newer work on the PR (sent from another copy, or a cloud session): take it when the branch here is only behind.
      const refs = await fetchPr(repo, number, { base: pr.base, branch: pr.branch }).catch(() => null);
      const prSha = refs && (await repo.resolve(refs.head).catch(() => null));
      const localSha = await repo.resolve(`refs/heads/${branch}`);
      const open = (await repo.worktrees()).some((w) => w.branch === branch);
      if (prSha && prSha !== localSha && !open && (await repo.isAncestor(localSha, prSha))) {
        await repo.run(['update-ref', `refs/heads/${branch}`, prSha, localSha]);
        // The PR on GitHub has exactly this now: nothing is waiting to be sent.
        const record = prs.get(branch);
        if (record && record.headSha !== prSha) {
          const next = { ...record, headSha: prSha };
          delete next.sendError;
          prs.set(branch, next);
        }
        log.log(`branch-space: brought ${branch} up to date with PR #${number} before fixing its review's findings`);
      }
    } else {
      if (!pr.base) throw new Error(`GitHub didn't say which branch PR #${number} goes into`);
      const before = new Set((await repo.branches()).map((b) => b.name));
      branch = await branchForPr(pr);
      made = !before.has(branch);
    }
    const outdated = !!(entry.headSha && pr.headSha && entry.headSha !== pr.headSha);
    let job;
    try {
      const mainBranch = await repo.defaultBranch(await repo.branches());
      job = await jobs.workOn({
        branch,
        mainBranch,
        purpose: 'review-fix',
        prompt: reviewFixPrompt({ pr, findings, branch, outdated }),
        ...(await mapFor(branch)),
      });
    } catch (err) {
      // Couldn't start: don't leave a half-made branch behind.
      if (made) {
        prs.forget(branch);
        await repo.run(['branch', '-D', branch], { allowFail: true });
      }
      throw err;
    }
    broadcast({ type: 'graph' });
    res.json({ branch, job, made, fromFork: !!prs.get(branch)?.fromFork });
  }));

  // Does PR `number` clash with the branch it goes into? Works out from its code downloaded from GitHub (like the
  // review view): { number, status: 'clean' | 'conflict' | 'merged', files, unrelated, against, branchHere }.
  // `branchHere` is the branch here the PR is followed on, if any.
  router.get('/prs/:number/clash', wrap(async (req, res) => {
    const number = Number(req.params.number);
    const base = req.query.base ? String(req.query.base) : null;
    const branch = req.query.branch ? String(req.query.branch) : null;
    const refs = await fetchPr(repo, number, { base, branch });
    const branchHere = await prBranchHere(number);
    if (/^[0-9a-f]{40}$/.test(refs.base)) return res.json({ number, status: 'merged', files: [], against: base, branchHere });
    const check = await repo.mergeCheck(refs.base, refs.head);
    res.json({
      number,
      status: check.status,
      files: check.files ?? [],
      unrelated: !!check.unrelated,
      against: refs.base.replace(/^refs\/(remotes|heads)\//, ''),
      branchHere,
    });
  }));

  // Everything open on GitHub (all PRs and issues, not only the ones made here). `?fresh=1` asks GitHub again now.
  router.get('/github', wrap(async (req, res) => {
    res.json(await githubOverview.view({ fresh: req.query.fresh === '1' }));
  }));

  // One issue in full, turned into a task description (for "Make a task from this issue").
  router.get('/github/issues/:number', wrap(async (req, res) => {
    res.json(await githubOverview.issueForTask(req.params.number));
  }));

  // The open projects a new issue can be posted on: this one first, then the other open ones on GitHub.
  router.get('/github/issue-targets', wrap(async (req, res) => {
    const others = otherProjects().map((p) => projectById(p.id)).filter(Boolean);
    res.json({ targets: await issueTargets({ id, name, githubOverview }, others) });
  }));

  // A new issue on the GitHub repository of this project, or of another open one (`to`: its id), written by the
  // person (or drafted by Claude in the chat and checked by the person), sent only when they press send. With
  // `task`, a task linked to it goes on that project's list too (here from `base`, else the main line; there from its
  // main line), so the issue closes by itself once that work is merged.
  router.post('/github/issues', wrap(async (req, res) => {
    const toId = req.body?.to ? String(req.body.to) : id;
    let to;
    if (toId === id) {
      let base = null;
      if (req.body?.task) {
        base = String(req.body.base || (await repo.defaultBranch()));
        if (!(await repo.branchExists(base))) throw new Error(`There is no branch called '${base}'`);
      }
      to = {
        id, name, githubOverview,
        addTask: (t) => {
          const task = tasks.add({ ...t, base });
          autopilotTick();
          return task;
        },
      };
    } else {
      const target = projectById(toId);
      if (!target || target.id === id) throw new Error('That project isn\'t open any more. Open it first, then send the issue there.');
      to = { id: target.id, name: target.name, githubOverview: target.githubOverview, addTask: (t) => target.receiveTask({ ...t, fromName: name }) };
    }
    const sent = await sendNewIssue({ to, title: req.body?.title, body: req.body?.body, task: !!req.body?.task, current: toId === id });
    res.json({ ...sent, tasks: tasks.view(), overview: toId === id ? await githubOverview.view() : null });
  }));

  // ---- reviewing a PR ----------------------------------------------------------------------------------------
  // One PR in full for the review view: what it is, what reviewers said, and Claude's review if there is one.
  router.get('/prs/:number/review', wrap(async (req, res) => {
    const data = await githubOverview.prForReview(req.params.number);
    res.json({ ...data, claude: reviews.get(data.pr.number) });
  }));

  // The review view of a PR (see server/reviewView.js), from its code downloaded from GitHub. Step 1 (what was
  // asked) is the PR's description, when GitHub can be asked for it.
  router.get('/prs/:number/review-view', wrap(async (req, res) => {
    const number = Number(req.params.number);
    const base = req.query.base ? String(req.query.base) : null;
    const branch = req.query.branch ? String(req.query.branch) : null;
    const [refs, pr] = await Promise.all([
      fetchPr(repo, number, { base, branch }),
      githubOverview.prForReview(number).then((d) => d.pr).catch(() => null),
    ]);
    // An accepted PR is compared with its base as it was just before it went in (refs.base is then a commit).
    const comparedTo = /^[0-9a-f]{40}$/.test(refs.base) ? `${base ?? 'the main line'} just before it went in` : refs.base.replace(/^refs\/(remotes|heads)\//, '');
    const view = await reviewView(codeSpace, { ref: refs.head, base: refs.base, baseLabel: comparedTo, asked: pr ? askedForPr(pr) : null });
    res.json({ number, comparedTo, ...view, evidence: await evidenceOf(view, branch) });
  }));

  // A PR's code for Code Space: downloads it (like the review view) and says which commits to compare:
  // { number, head, base, comparedTo }. Code Space then asks for /codespace?ref=<head>&base=<base>.
  router.get('/prs/:number/codespace', wrap(async (req, res) => {
    const number = Number(req.params.number);
    const base = req.query.base ? String(req.query.base) : null;
    const branch = req.query.branch ? String(req.query.branch) : null;
    const refs = await fetchPr(repo, number, { base, branch });
    const comparedTo = /^[0-9a-f]{40}$/.test(refs.base) ? `${base ?? 'the main line'} just before it went in` : refs.base.replace(/^refs\/(remotes|heads)\//, '');
    const sha = async (ref) => (await repo.run(['rev-parse', '--verify', `${ref}^{commit}`])).stdout.trim();
    res.json({ number, head: await sha(refs.head), base: await sha(refs.base), comparedTo });
  }));

  // Ask Claude (read-only) to review a PR's architecture. Nothing is posted on GitHub.
  router.post('/prs/:number/review', wrap(async (req, res) => {
    refuseWhileUpdating();
    const data = await githubOverview.prForReview(req.params.number);
    reviews.start(data).catch((err) => log.error(`branch-space: review: ${err.message}`));
    res.json({ claude: reviews.get(data.pr.number) });
  }));

  router.post('/prs/:number/review/stop', wrap(async (req, res) => {
    reviews.stop(req.params.number);
    res.json({ ok: true });
  }));

  // Post on a PR on GitHub (a comment, an approval, or asking for changes). The page asks "are you sure?" first.
  router.post('/prs/:number/post', wrap(async (req, res) => {
    const result = await githubOverview.postReview(req.params.number, { action: String(req.body.action ?? 'comment'), body: req.body.body });
    res.json({ ...result, ...(await githubOverview.prForReview(req.params.number).catch(() => ({}))) });
  }));

  // Accept a PR on GitHub (its changes go into the branch it was made for). The page asks "are you sure?" first.
  router.post('/prs/:number/accept', wrap(async (req, res) => {
    // How it joins: `method` picked for this PR, else the project's setting (an autopilot round, or a PR into another
    // branch than the main line, always keeps all its steps; see mergeMethodFor).
    const choice = req.body?.method ?? null;
    const result = await githubOverview.acceptPr(req.params.number, {
      method: async (pr) => (pr ? methodFor(pr.headRefName, pr.baseRefName, choice) : 'merge'),
    });
    if (result.combined) {
      try {
        squashes.add(followedHere(result.combined, prs.list()));
        broadcast({ type: 'graph' });
      } catch (err) {
        log.error(`branch-space: couldn't remember how PR #${result.number} went in: ${err.message}`);
      }
    }
    const data = await githubOverview.prForReview(req.params.number).catch(() => ({}));
    // Bring the main line here up to date with GitHub's straight away (see runCatchUp), once the page has its answer.
    const base = result.base ?? data.pr?.base ?? null;
    const catchUp = base
      ? startCatchUp({ number: result.number, branch: result.branch ?? data.pr?.branch ?? null, base, title: data.pr?.title ?? null,
        from: await baseTipHere(base), head: result.head ?? null, commit: result.combined?.commit ?? null })
      : null;
    res.json({ ...result, ...data, catchUp });
    if (catchUp) runCatchUp(result.number);
  }));

  // ---- catching up right after a PR is accepted here -------------------------------------------------------------
  // Accepting a PR only tells GitHub to take it in; the main line here would otherwise wait for the next regular
  // check. So right after an accept the same steps as "Check GitHub now" run for this project: download GitHub's
  // branches, mark the PR as accepted, move the main line here forward when it can simply move ahead (never a merge
  // or a forced move: see catchUpFromRemote), refresh the open PRs and redraw. Each accepted PR has an entry here
  // while that happens and when it didn't work out, for the note on the picture (`prCatchUps` in /state):
  // { number, branch, base, title, state, ahead, reason, error, at }, where `state` is
  // - 'going': being brought in (the PR's line fades and pulses toward the main line);
  // - 'diverged': the main line here has `ahead` changes of its own not sent to GitHub, so it can't simply move on;
  // - 'held': it can simply move on but not right now (`reason`: 'busy' Claude works on it, 'dirty' unsaved edits in
  //   the project folder, 'failed' something there is in the way); later checks keep trying;
  // - 'failed': GitHub couldn't be asked (`error`, in plain words); "Try again" runs the same steps.
  // An entry goes away once the main line here has everything GitHub's has (and when the person puts the note away).
  // A 'going' entry also keeps where the main line here was when it started (`from`), the PR's last commit (`head`)
  // and, when it was squashed, GitHub's one commit for it (`commit`): it ends the moment the main line here has moved
  // on to hold the PR (see goingLanded), checked whenever /state is read, so the page never gets the main line's new
  // commits together with the PR still 'going' (its line would follow the main line's end-dot to the new commit).
  const prCatchUps = new Map();
  const catchUpRuns = new Map();
  function setCatchUp(n, fields) {
    const entry = { ...prCatchUps.get(n), ...fields, at: Date.now() };
    prCatchUps.set(n, entry);
    if (!closed) broadcast({ type: 'graph' });
    return entry;
  }
  function startCatchUp({ number, branch, base, title, from = null, head = null, commit = null }) {
    // (A run may still be finishing after its entry ended because the PR landed here: then a fresh entry.)
    if (catchUpRuns.has(number) && prCatchUps.has(number)) return prCatchUps.get(number);
    return setCatchUp(number, { number, branch, base, title, state: 'going', ahead: 0, reason: null, error: null, from, head, commit });
  }
  /** Where the branch `base` here is now (its commit id), or null when there is no such branch here. */
  async function baseTipHere(base) {
    const { code, stdout } = await repo.run(['rev-parse', '--verify', '-q', `refs/heads/${base}^{commit}`], { allowFail: true });
    return code === 0 ? stdout.trim() || null : null;
  }
  /**
   * Whether the 'going' entry `entry` has landed: its main line here has moved since the entry started and now holds
   * the PR (its last commit, or GitHub's squashed commit for it; when neither is known, as after a rebase, moving on
   * is enough).
   */
  async function goingLanded(entry) {
    if (entry?.state !== 'going' || !entry.from || !entry.base) return false;
    const tip = await baseTipHere(entry.base);
    if (!tip || tip === entry.from) return false;
    const known = [entry.head, entry.commit].filter(Boolean);
    if (known.length === 0) return true;
    for (const sha of known) {
      if ((await repo.run(['merge-base', '--is-ancestor', sha, tip], { allowFail: true })).code === 0) return true;
    }
    return false;
  }
  /** Run the catch-up for PR `n` (one at a time for each PR). Never rejects. */
  function runCatchUp(n) {
    if (!catchUpRuns.has(n)) {
      catchUpRuns.set(n, catchUpAfterAccept(n)
        .catch((err) => {
          log.error(`branch-space: couldn't bring PR #${n} in here: ${err.message}`);
          if (prCatchUps.has(n)) setCatchUp(n, { state: 'failed', error: 'Something went wrong while bringing it in here.' });
        })
        .finally(() => catchUpRuns.delete(n)));
    }
    return catchUpRuns.get(n);
  }
  async function catchUpAfterAccept(n) {
    // (Kept, since the entry may end while this runs, once the main line here holds the PR: see goingLanded.)
    const start = prCatchUps.get(n);
    const base = start?.base;
    if (!base || closed) return;
    const settle = (fields) => setCatchUp(n, { ...start, ...fields, from: null });
    const download = await downloadFromGithub();
    if (download.error) {
      settle({ state: 'failed', error: unreachedWords(download.error) });
      return;
    }
    // Mark the PR as accepted (made here, or anywhere else), then move the main line here on when it can.
    await checkPrs().catch(() => {});
    await noticeGithubMerges().catch(() => {});
    let result = null;
    if (!remote) {
      basesToCatchUp.add(base);
      caughtUp.delete(base);
      await catchUpBases();
      // (A round already under way may have finished without this main line: then one more.)
      if (!caughtUp.has(base) && basesToCatchUp.has(base)) await catchUpBases();
      result = caughtUp.get(base) ?? null;
    }
    await recordGithubSquashes();
    await openPrs.refresh().catch(() => false);
    if (closed) return;
    if (result === 'offline') {
      settle({ state: 'failed', error: unreachedWords('') });
      return;
    }
    const outcome = await catchUpOutcome(base, result);
    if (outcome.state === 'done') {
      prCatchUps.delete(n);
      log.log(`branch-space: PR #${n} is in ${base} here too`);
      broadcast({ type: 'graph' });
    } else settle(outcome);
  }
  /** Where the main line `base` here stands against GitHub's after a catch-up that gave `result` (or none). */
  async function catchUpOutcome(base, result) {
    const cmp = await compareWithRemote(repo, base).catch(() => null);
    return catchUpState(cmp, result, { busy: jobs.isRunning(base) });
  }
  /**
   * The catch-up notes for /state, leaving out the ones whose main line has caught up since (by any route; for one
   * that failed to reach GitHub, only once GitHub has been reached since, so the comparison is with its newest).
   */
  async function catchUpNotes() {
    for (const [n, entry] of prCatchUps) {
      // Brought in already (the rest of its catch-up may still be running): no longer 'going' (see goingLanded).
      if (await goingLanded(entry)) {
        prCatchUps.delete(n);
        continue;
      }
      const reachedSince = entry.state === 'failed' && githubCheck.okAt != null && githubCheck.okAt > entry.at;
      if (entry.state !== 'diverged' && entry.state !== 'held' && !reachedSince) continue;
      if ((await catchUpOutcome(entry.base, null)).state === 'done') prCatchUps.delete(n);
    }
    return [...prCatchUps.values()];
  }

  // Try again to bring the main line here up to date after PR `number` was accepted (the note's "Try again"), or put
  // the note about it away ("dismiss"). Answers at once; the page hears how it went through the redraws.
  router.post('/prs/:number/catch-up', wrap(async (req, res) => {
    const n = Number(req.params.number);
    const known = prCatchUps.get(n);
    if (!known && !req.body?.base) throw new Error(`There is nothing to bring in for PR #${req.params.number}.`);
    const ask = known ?? { number: n, branch: req.body.branch ?? null, base: String(req.body.base), title: req.body.title ?? null };
    const entry = startCatchUp({ ...ask, from: await baseTipHere(ask.base) });
    res.json({ catchUp: entry });
    runCatchUp(n);
  }));
  router.post('/prs/:number/catch-up/dismiss', wrap(async (req, res) => {
    const n = Number(req.params.number);
    if (prCatchUps.get(n)?.state !== 'going' && prCatchUps.delete(n)) broadcast({ type: 'graph' });
    res.json({ ok: true });
  }));

  // Ask GitHub now whether any PR has been accepted.
  router.post('/prs/check', wrap(async (_req, res) => {
    const changed = await checkPrs();
    // Also PRs accepted on GitHub itself: bring their main lines up to date.
    await noticeGithubMerges().catch(() => {});
    await catchUpBases().catch(() => {});
    await recordGithubSquashes();
    if (await openPrs.refresh().catch(() => false)) broadcast({ type: 'graph' });
    res.json({ changed, prs: prs.list() });
  }));

  // "Check GitHub now" on the main view: download GitHub's branches, ask about the PRs made here, and refresh the
  // open PRs, all at once. For a project opened from a URL the download is also its "get latest" (syncRemote), so
  // the page needs only this one button. Being offline isn't an error here: the answer says when GitHub was last
  // reached, what the download did (`download`) and, separately, why asking about the PRs failed (`prsError`).
  router.post('/github/check', wrap(async (_req, res) => {
    let prsError = null;
    const [download, changed] = await Promise.all([
      downloadFromGithub(),
      checkPrs().catch((err) => {
        prsError = scrubCredentials(err.message);
        return [];
      }),
    ]);
    // A PR that couldn't be asked about keeps its reason (see Prs.refresh); report the first one.
    prsError ??= Object.values(prs.list()).find((p) => p.state === 'open' && p.checkError)?.checkError ?? null;
    await noticeGithubMerges().catch(() => {});
    await catchUpBases().catch(() => {});
    await recordGithubSquashes();
    if ((await openPrs.refresh().catch(() => false)) && !closed) broadcast({ type: 'graph' });
    res.json({ download, changed, prsError: prsError && scrubCredentials(prsError), prs: prs.list(), githubCheck });
  }));

  // "Put it on GitHub" in the project menu, for a project kept on this computer only (made without GitHub, or whose
  // GitHub step failed on the start screen): the same step as there (see putOnGithub in newProject.js), sending the
  // main line. GET says whether GitHub's command-line tool is ready and suggests a name; POST does it.
  const onlyHereCheck = async () => {
    if (remote || (await hasOrigin(repoPath))) throw new Error(`${name} is connected to a shared copy already, so it can't be put on GitHub again from here.`);
  };
  router.get('/github/put-on', wrap(async (_req, res) => {
    await onlyHereCheck();
    const ready = await githubReady();
    res.json({ ...ready, name: githubNameFor(name), login: ready.ready ? await githubAccount() : null });
  }));
  router.post('/github/put-on', wrap(async (req, res) => {
    await onlyHereCheck();
    const ghName = checkGithubName(req.body.name);
    const visibility = req.body.visibility === 'public' ? 'public' : 'private';
    const branch = await repo.defaultBranch(await repo.branches());
    const r = await putOnGithub(repoPath, { name: ghName, visibility, branch });
    if (!r.ok) throw new Error(`${name} wasn't put on GitHub: ${r.message}`);
    log.log(`branch-space: put ${name} on GitHub${r.url ? ` at ${r.url}` : ''} (${visibility})`);
    if (!closed) broadcast({ type: 'graph' });
    downloadFromGithub().catch(() => {});
    res.json({ ok: true, url: r.url, visibility, branch, note: r.sendFailed ?? null });
  }));

  let checkingPrs = null;
  function checkPrs() {
    checkingPrs ??= prs.refresh().finally(() => {
      checkingPrs = null;
    });
    return checkingPrs;
  }
  prs.on('pr', (pr) => {
    broadcast({ type: 'graph' });
    if (pr?.state === 'closed') outcomes.soon(); // closed unmerged on GitHub: its work counts as discarded
  });

  // Main lines (PR bases) that should catch up with GitHub because a PR into them was accepted. Catching up only
  // happens when it can't lose anything: the main line is simply behind and has no unsaved changes, and Claude
  // isn't working on it. When that isn't the case yet (offline, unsaved edits, Claude busy), it is tried again on
  // every PR check until it works. A main line with changes of its own is left for the person to sort out.
  // (A project opened from a URL doesn't need this: its regular download already does the same for every branch.)
  const basesToCatchUp = new Set();
  // What the last try for each main line gave (see catchUpFromRemote), for the catch-up right after an accept.
  const caughtUp = new Map();
  let catchingUp = null;
  function catchUpBases() {
    if (remote || closed || basesToCatchUp.size === 0) return Promise.resolve();
    catchingUp ??= (async () => {
      let moved = false;
      // (Iterating the set itself also picks up main lines added while this runs.)
      for (const base of basesToCatchUp) {
        const result = await catchUpFromRemote(repoPath, base, { skip: (b) => jobs.isRunning(b) }).catch(() => 'failed');
        caughtUp.set(base, result);
        if (result === 'moved') {
          moved = true;
          log.log(`branch-space: brought ${base} up to date with GitHub after a PR was accepted`);
        }
        if (result === 'moved' || result === 'current' || result === 'diverged') basesToCatchUp.delete(base);
      }
      if (moved) broadcast({ type: 'graph' });
    })().finally(() => {
      catchingUp = null;
    });
    return catchingUp;
  }
  // PRs accepted while the app wasn't running (or before it caught up main lines): check their main lines once.
  for (const pr of Object.values(prs.list())) if (pr.state === 'merged' && pr.base) basesToCatchUp.add(pr.base);

  // A PR was accepted: download GitHub's main line, so the other open PRs are checked against it (they may clash
  // with what just went in), and bring the main line here up to date when it is only behind (never loses anything).
  prs.on('merged', async (pr) => {
    try {
      if (remote) await syncRemote().catch(() => null);
      else if (pr.base) {
        basesToCatchUp.add(pr.base);
        await catchUpBases();
      }
    } catch {
      /* offline etc.: the next check tries again */
    }
    broadcast({ type: 'graph' });
    // GitHub works out whether the other PRs still fit a little while after a merge: ask again then.
    if (prCheckSeconds > 0 && !closed) timers.push(setTimeout(() => !closed && checkPrs().catch(() => {}), 20000));
  });
  // PRs accepted on GitHub itself (someone pressed "Merge" there, or the PR wasn't made in this app) bring their
  // main lines up to date in the same way. The first look also covers PRs accepted while the app was closed. They are
  // also looked into for having been combined into one step there (recordGithubSquashes), once this is done.
  let lookingForMerges = null;
  let firstLook = true;
  function noticeGithubMerges() {
    if (closed) return Promise.resolve();
    lookingForMerges ??= (async () => {
      let merged;
      try {
        merged = await prs.newlyMergedOnGithub();
        githubAnswers = true;
      } catch {
        githubAnswers = false;
        return; // offline, or `gh` missing / not signed in: try again on the next check
      }
      const wasFirst = firstLook;
      firstLook = false;
      if (merged.length === 0) return;
      githubSquashes.notice(merged);
      if (remote) return; // its regular download already brings every main line up to date
      for (const pr of merged) basesToCatchUp.add(pr.base);
      if (!wasFirst) {
        log.log(`branch-space: noticed ${merged.map((p) => `#${p.number}`).join(', ')} accepted on GitHub`);
        // The other open PRs may clash with what just went in; GitHub works that out a little later.
        if (prCheckSeconds > 0 && Object.values(prs.list()).some((p) => p.state === 'open')) {
          timers.push(setTimeout(() => !closed && checkPrs().catch(() => {}), 20000));
        }
      }
    })().finally(() => {
      lookingForMerges = null;
    });
    return lookingForMerges;
  }

  if (prCheckSeconds > 0) {
    const tick = () => {
      if (closed) return;
      if (Object.values(prs.list()).some((p) => p.state === 'open')) {
        checkPrs().catch((err) => log.error(`branch-space: could not check PRs: ${err.message}`));
      }
      openPrs
        .refresh()
        .then((changed) => changed && !closed && broadcast({ type: 'graph' }))
        .catch(() => {});
      noticeGithubMerges()
        .catch(() => {})
        .then(() => catchUpBases())
        .catch(() => {})
        .then(() => recordGithubSquashes());
    };
    timers.push(setTimeout(tick, 5000));
    timers.push(setInterval(tick, prCheckSeconds * 1000));
  }

  // Send the main line's new changes to its shared copy (GitHub). Never overwrites anything there.
  let sendingMain = null;
  router.post('/send-main', wrap(async (_req, res) => {
    // The customised copy offers its changes through "Suggest", never straight to the official Branch Space.
    if (currentCustomisation()?.path === repoPath) {
      throw new Error('This is your customised copy, so its main line can\'t be sent to Branch Space directly. Use "Suggest all of my version" at the top instead.');
    }
    const defaultBranch = await repo.defaultBranch(await repo.branches());
    if (jobs.isRunning(defaultBranch)) throw new Error(`Claude is still working on '${defaultBranch}'. Wait for it to finish first.`);
    if (sendingMain) throw new Error(`${defaultBranch} is being sent already`);
    sendingMain = sendBranch(repo, defaultBranch, 'origin', { customisation: currentCustomisation()?.path === repoPath });
    try {
      const result = await sendingMain;
      res.json({ branch: defaultBranch, ...result });
    } finally {
      sendingMain = null;
      broadcast({ type: 'graph' });
    }
  }));

  // Send one branch (not the main line: that is /send-main) to its shared copy, without a PR: a copy there to keep, to
  // carry on from another computer or to show someone. A normal push: it never overwrites anything there.
  const sendingBranches = new Set();
  // A branch that may be sent on its own: here, not the main line, not the customised copy's. Resolves to its name.
  const sendableBranch = async (body) => {
    const branch = String(body?.branch ?? '');
    const branches = await repo.branches();
    if (!branches.some((b) => b.name === branch)) throw new Error(`There is no branch called '${branch}' here`);
    const defaultBranch = await repo.defaultBranch(branches);
    if (branch === defaultBranch) throw new Error(`'${branch}' is the main line: use "Send ${branch}" instead`);
    if (currentCustomisation()?.path === repoPath) {
      throw new Error('This is your customised copy, so its branches can\'t be sent to Branch Space directly. Use "Suggest this to Branch Space" on the branch instead.');
    }
    return branch;
  };
  router.post('/send-branch', wrap(async (req, res) => {
    const branch = await sendableBranch(req.body);
    if (jobs.isRunning(branch)) throw new Error(`Claude is still working on '${branch}'. Wait for it to finish first.`);
    if (sendingBranches.has(branch)) throw new Error(`${branch} is being sent already`);
    sendingBranches.add(branch);
    try {
      res.json({ branch, ...(await sendBranch(repo, branch, 'origin', { ownBranch: true })) });
    } finally {
      sendingBranches.delete(branch);
      broadcast({ type: 'graph' });
    }
  }));

  // Before the side panel offers to send a branch: what GitHub has of it now (not as last downloaded: it may have been
  // sent there from another computer since), and who can see it there ("public" or "private"; null when unknown or
  // not on GitHub), so the panel can say who will see the branch once it is sent.
  let githubVisibility = null; // a promise, kept once GitHub has answered
  const visibilityOnGithub = async () => {
    const github = await prs.githubRepo().catch(() => null);
    if (!github) return null;
    githubVisibility ??= prs.gh(['repo', 'view', github, '--json', 'visibility', '--jq', '.visibility'])
      .then((v) => v.trim().toLowerCase() || null);
    try {
      return await githubVisibility;
    } catch {
      githubVisibility = null; // ask again next time
      return null;
    }
  };
  router.post('/branch-copy', wrap(async (req, res) => {
    const branch = await sendableBranch(req.body);
    const copyThere = () => repo.resolve(`refs/remotes/origin/${branch}`).catch(() => null);
    const before = await copyThere();
    const [shared, visibility] = await Promise.all([checkRemoteBranch(repo, branch), visibilityOnGithub()]);
    if ((await copyThere()) !== before) broadcast({ type: 'graph' }); // the picture shows GitHub's copy as it is now
    res.json({ branch, shared, visibility });
  }));

  // Get the latest branches from the remote the project was opened from.
  router.post('/sync', wrap(async (_req, res) => {
    if (!remote) throw new Error('This repository was opened from a folder, not from a remote address');
    const summary = await syncRemote();
    res.json({ summary });
  }));

  // ---- how the code runs (its Python environment, see projectEnv.js) ------------------------------------------
  // The project menu's "How the code runs…": what is saved, the guess from the project's files, and what jobs go by;
  // also what each project this one uses goes by (set in that project's own menu), so the window can show it.
  const environmentReply = () => ({
    ...envState({ dataDir, projectPath: repoPath }),
    linked: links.list().map((p) => {
      let effective = null;
      try {
        effective = effectiveEnv({ dataDir: ownDataDirFor(p), projectPath: p });
      } catch {
        /* that project can't be read */
      }
      return { path: p, name: path.basename(p), effective };
    }),
  });
  router.get('/environment', wrap(async (_req, res) => {
    res.json(environmentReply());
  }));
  router.post('/environment', wrap(async (req, res) => {
    try {
      saveEnv(dataDir, req.body ?? null);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(environmentReply());
  }));

  // ---- the person's own environment variables for the project (see projectVars.js) --------------------------------
  // In the same window: NAME = value rows, kept in Branch Space's data folder (never the project's files). A secret's
  // value never comes back to the page unless the person asks to see that one ("Show").
  const variablesReply = () => {
    const { vars, useDotEnv } = readVars(dataDir);
    const dotEnv = readDotEnv(repoPath);
    return { vars: publicVars(vars), useDotEnv, dotEnv: dotEnv ? { names: dotEnv.map((v) => v.name) } : null };
  };
  router.get('/variables', wrap(async (_req, res) => {
    res.json(variablesReply());
  }));
  router.post('/variables', wrap(async (req, res) => {
    try {
      saveVars(dataDir, req.body ?? {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(variablesReply());
  }));
  router.post('/variables/reveal', wrap(async (req, res) => {
    const name = String(req.body?.name ?? '');
    const found = readVars(dataDir).vars.find((v) => v.name === name);
    if (!found) return res.status(404).json({ error: `${name || 'That setting'} isn't saved` });
    res.json({ name, value: found.value });
  }));

  // ---- linked projects ("this project uses project B") ------------------------------------------------------
  // The projects that can be linked: the start screen's list, plus any linked one that has dropped off it.
  router.get('/links', wrap(async (_req, res) => {
    const recent = await recentProjects();
    const linked = links.list();
    const options = recent
      .filter((r) => path.resolve(r.path) !== repoPath)
      .map((r) => ({ path: path.resolve(r.path), name: r.name, exists: r.exists, linked: linked.includes(path.resolve(r.path)) }));
    for (const p of linked) {
      if (!options.some((o) => o.path === p)) options.push({ path: p, name: path.basename(p), exists: fs.existsSync(p), linked: true });
    }
    res.json({ links: linked, options });
  }));

  // The branches of each linked project, for "which branch should the task work against?" in the new-task form.
  router.get('/links/branches', wrap(async (_req, res) => {
    const out = await Promise.all(
      links.list().map(async (p) => {
        const name = path.basename(p);
        try {
          const other = new Repo(p);
          await other.validate();
          const branches = await other.branches();
          const defaultBranch = await other.defaultBranch(branches);
          const names = branches.map((b) => b.name).sort((a, b) => (a === defaultBranch ? -1 : b === defaultBranch ? 1 : a.localeCompare(b)));
          // Which branch its own folder has open and how many files there aren't saved yet (Claude won't see those).
          const { open, unsaved } = await ownFolder(p);
          return { path: p, name, defaultBranch, branches: names, open, unsaved };
        } catch {
          return { path: p, name, missing: true, defaultBranch: null, branches: [] };
        }
      }),
    );
    res.json({ projects: out });
  }));

  router.post('/links', wrap(async (req, res) => {
    const wanted = Array.isArray(req.body.paths) ? req.body.paths.map(String) : null;
    if (!wanted) throw new Error('Which projects does this one use?');
    const already = links.list();
    for (const p of wanted) {
      const abs = path.resolve(p);
      if (abs === repoPath) throw new Error("A project can't use itself");
      // Newly linked folders must be projects; ones linked before may stay even if their folder has gone.
      if (!already.includes(abs) && !(await inspectFolder(abs)).isRepo) throw new Error(`${abs} isn't a project folder (a git repository)`);
    }
    const saved = links.set(wanted);
    lastLinked = null;
    broadcast({ type: 'graph' });
    res.json({ links: saved });
  }));

  // "This project seems to use bike-fit (it's installed here from its folder). Link it?": the other projects on the
  // start screen's list installed into this project straight from their folder, not linked and not turned down yet.
  const linkSuggestReply = async () => {
    const recent = await recentProjects();
    const candidates = recent.filter((r) => path.resolve(r.path) !== repoPath).map((r) => ({ path: path.resolve(r.path), name: r.name, exists: r.exists }));
    return { suggestions: linkSuggestions.suggest({ projectPath: repoPath, candidates, linked: links.list(), env: jobs.envOf(repoPath) }) };
  };
  router.get('/links/suggestions', wrap(async (_req, res) => {
    res.json(await linkSuggestReply());
  }));
  // "Link it": adds that one project to "Projects this one uses", keeping the others.
  router.post('/links/suggestions/accept', wrap(async (req, res) => {
    const abs = path.resolve(String(req.body?.path ?? ''));
    if (!req.body?.path) throw new Error('Which project?');
    if (abs === repoPath) throw new Error("A project can't use itself");
    if (!links.has(abs)) {
      if (!(await inspectFolder(abs)).isRepo) throw new Error(`${abs} isn't a project folder (a git repository)`);
      links.add(abs);
      lastLinked = null;
      broadcast({ type: 'graph' });
    }
    res.json({ links: links.list(), ...(await linkSuggestReply()) });
  }));
  // "Not now": that project isn't suggested here again.
  router.post('/links/suggestions/dismiss', wrap(async (req, res) => {
    if (!req.body?.path) throw new Error('Which project?');
    linkSuggestions.dismiss(String(req.body.path));
    await ignoreRunDep(path.resolve(String(req.body.path)));
    res.json(await linkSuggestReply());
  }));

  // "This branch doesn't use <project>": forget that the work on `branch` used the other project in `path`, so the
  // faint line from it goes (clicked on that line, see linked.js).
  router.post('/links/unuse', wrap(async (req, res) => {
    const branch = String(req.body.branch ?? '');
    const depPath = String(req.body.path ?? '');
    if (!branch || !depPath) throw new Error('Which branch, and which project?');
    const dropped = jobs.dropDep(branch, depPath);
    if (dropped) broadcast({ type: 'graph' });
    res.json({ dropped });
  }));

  // Linked projects that aren't open in the app have nobody watching them: look at them now and then. (Open ones
  // tell this project themselves when they change, see index.js.)
  let lastLinked = null;
  let checkingLinks = false;
  if (linkCheckSeconds > 0) {
    timers.push(
      setInterval(async () => {
        const unwatched = links.list().filter((p) => !openProjectAt(p));
        const usesOthers = Object.values(jobs.list()).some((j) => j.deps?.length);
        if (closed || checkingLinks || (unwatched.length === 0 && !usesOthers)) return;
        checkingLinks = true;
        try {
          const now = JSON.stringify([
            await Promise.all(unwatched.map((p) => linkedCheckout(p).catch(() => null))),
            // The other projects' branches used by branches here: moved on, merged or removed?
            usesOthers ? await depsState((await repo.branches()).map((b) => b.name)).catch(() => null) : null,
          ]);
          if (lastLinked !== null && now !== lastLinked) broadcast({ type: 'graph', linked: true });
          lastLinked = now;
        } finally {
          checkingLinks = false;
        }
      }, linkCheckSeconds * 1000),
    );
  }

  // ---- live updates -----------------------------------------------------------------------------------------
  let lastPush = 0;
  const lastJobStatus = new Map();
  jobs.on('job', (job) => {
    questionToChat(job);
    const before = lastJobStatus.get(job.branch);
    if (before !== job.status) {
      lastJobStatus.set(job.branch, job.status);
      tellJobEnded(before, job);
      changes.emit('change');
      // A command set up in the chat may wait for this work to finish.
      chats.checkLater().catch((err) => log.error(`branch-space: couldn't check the commands waiting to run: ${err.message}`));
      // Claude finished (or stopped, marked unfinished): Branch Space checks the evidence by itself, in the background.
      if (checkEvidenceAfterJobs && (job.status === 'done' || (job.status === 'failed' && job.unfinishedReason))) {
        checkFinishedJob(job).catch((err) => log.error(`branch-space: couldn't start checking the evidence of ${job.branch}: ${err.message}`));
      }
      // Work for an ended job runs once per status change: a late update of the same record must not repeat it
      // (removing a skipped branch twice, suggestions added twice).
      if (job.status !== 'running') {
        const task = tasks.jobEnded(job);
        // Other tasks Claude suggested while it worked: on the list as suggestions, waiting for the person to accept them.
        // They start from the main line; a follow-up to this work builds on this job's task (or its branch, without one).
        if (job.suggestions?.length) {
          currentDefault()
            .then((base) => tasks.addSuggestions({ key: job.id ?? job.branch, from: job.branch, base, task: task?.id ?? null, suggestions: job.suggestions }))
            .catch((err) => log.error(`branch-space: couldn't add Claude's suggested tasks: ${err.message}`));
        }
        // How the task's work held up (see modelOutcomes.js): its record is updated, and merges are looked for soon.
        outcomes.noteJob(job, task ?? outcomeTaskFor(job))
          .then(() => outcomes.soon())
          .catch((err) => log.error(`branch-space: couldn't note how the work on ${job.branch} went: ${err.message}`));
        // Claude skipped a task from the list: its branch has nothing of its own, so it goes (the list says why).
        // Work started with "New branch" keeps its branch, so its side panel can say why. A task built right on an
        // existing branch (onBase), or any work added on top of a branch, leaves that branch alone: the task didn't make it.
        if (job.status === 'skipped' && removesBranchOnSkip(task, job)) {
          removeLocal(job.branch)
            .then(() => broadcast({ type: 'graph' }))
            .catch((err) => console.error(`branch-space: could not remove the skipped branch ${job.branch}: ${err.message}`));
        }
        // Gather finished work first, so autopilot's next tasks start with it.
        gatherPending().finally(() => {
          autopilotTick();
          // A task waiting to continue this branch (asked for while Claude was working there) starts now.
          startTurns().catch(() => {});
          onBusyChange();
        });
      }
    }
    // Activity updates can be chatty; status changes always go out immediately.
    const now = Date.now();
    if (job.status !== 'running' || now - lastPush > 250) {
      lastPush = now;
      broadcast({ type: 'job', job });
    }
  });

  /**
   * The task a branch's ended work was for, when the task list no longer shows it as being built (it went back to wait
   * after a usage limit, or the work was continued from the branch): the newest task on that branch. Later work added
   * on a branch (followUp) has none unless the list shows it as being built.
   */
  function outcomeTaskFor(job) {
    const building = tasks.tasks.find((t) => t.status === 'building' && t.branch === job.branch);
    if (building) return building;
    if (job.followUp) return null;
    return tasks.tasks.findLast((t) => !t.onBase && (t.branch === job.branch || t.resumeFrom === job.branch)) ?? null;
  }

  /**
   * Claude's work on a task ended (`before`: its status until now): tell the person (Settings → Notifications), once.
   * Claude stopped by its usage limit counts as the limit being used up, for any work.
   */
  function tellJobEnded(before, job) {
    if (before !== 'running' || job.status === 'running') return;
    if (job.status === 'limit') limitHit(job.usageLimit?.resetsAt ?? limitResetsAt(job.summary), job.limitedModel ?? limitedModel(job.summary));
    else if (job.status === 'failed' && looksRateLimited(job.summary)) limitHit(limitResetsAt(job.summary), limitedModel(job.summary));
    if (job.status === 'signedout') signedOutWork();
    const outcome = jobOutcome(before, job);
    if (!outcome) return;
    const task = tasks.tasks.findLast((t) => t.branch === job.branch); // (the newest, when tasks continued the branch)
    notify({
      kind: outcome.kind,
      key: `job:${id}:${job.id}:${job.status}:${job.askedAt ?? ''}`,
      project: { id, name },
      title: task?.title ?? taskTitle(job.branch),
      what: outcome.what,
      // A question is answered in the branch's chat; a skipped task's branch is removed, so the list says why.
      open: { branch: job.branch, place: outcome.kind === 'question' ? 'chat' : job.status === 'skipped' ? 'tasks' : 'branch' },
    });
  }

  // Autopilot stopped by itself (done, stuck, out of usage, or something went wrong): tell the person, once.
  tasks.on('autopilotStopped', ({ reason }) => {
    notify({
      kind: 'autopilot',
      key: `autopilot:${id}:${Date.now()}:${reason}`,
      project: { id, name },
      what: autopilotWhat(reason),
      open: { place: 'tasks' },
    });
  });

  // Claude said its usage limit stopped it (its run may not even have ended yet): autopilot pauses at once, so it
  // starts nothing more on the used-up account (see Tasks.limitReached).
  jobs.on('usage-limit', (job) => tasks.limitReached(job.usageLimit?.resetsAt ?? limitResetsAt(job.summary)));

  // The console's steps and live output go out as they come (live output at most about once a second).
  jobs.on('console', (msg) => broadcast({ type: 'console', ...msg }));

  let lastIdeasPush = 0;
  suggestions.on('suggestions', (entry) => {
    if (entry.status !== 'thinking') onBusyChange();
    const now = Date.now();
    if (entry.status !== 'thinking' || now - lastIdeasPush > 250) {
      lastIdeasPush = now;
      broadcast({ type: 'suggestions', entry });
    }
  });

  let lastTasksStatus = tasks.plan.status;
  tasks.on('tasks', (view) => {
    if (lastTasksStatus === 'thinking' && view.plan.status !== 'thinking') onBusyChange();
    lastTasksStatus = view.plan.status;
    broadcast({ type: 'tasks', tasks: view });
  });
  // A plan is in (or failed): autopilot, which waits for it, can start building.
  tasks.on('planned', () => autopilotTick());
  // How model picks hold up: the page loads the numbers again when they change; Branch Space's check of finished work
  // adds its failures; the first time, the jobs still listed make the first records; merges and line survival are
  // looked at in the background (see ModelOutcomes.refresh), never when the page loads.
  outcomes.on('change', () => broadcast({ type: 'modelOutcomes' }));
  evidenceChecks.on('change', (check) => outcomes.noteCheck(check));
  timers.push(setTimeout(() => {
    outcomes.seed([...jobs.jobs.values()], outcomeTaskFor)
      .then(() => outcomes.refresh())
      .catch((err) => log.error(`branch-space: couldn't look at how model picks held up: ${err.message}`));
  }, 20_000));
  timers.push(setInterval(() => outcomes.refresh().catch(() => {}), 30 * 60_000));
  // Autopilot carries on after a restart (also picks up again once an app update has finished).
  timers.push(setTimeout(() => gatherPending().finally(autopilotTick), 3000));
  timers.push(setInterval(() => gatherPending().finally(() => {
    autopilotTick();
    startTurns().catch(() => {});
  }), 30000));
  // Commands set up in the chat to run once some work has finished: also when it finished in another project.
  timers.push(setInterval(() => chats.checkLater().catch(() => {}), 5000));

  let lastReviewPush = 0;
  reviews.on('review', (entry) => {
    if (entry.status !== 'thinking') onBusyChange();
    const now = Date.now();
    if (entry.status !== 'thinking' || now - lastReviewPush > 250) {
      lastReviewPush = now;
      broadcast({ type: 'review', entry });
    }
  });

  chats.on('archive', (archive) => broadcast({ type: 'chatArchive', archive }));
  // A Console tab was opened, got a new run, was renamed, closed or opened again; or went for good
  // (each with the order the open tabs are in from then on); or the person moved one.
  consoleTabs.on('tab', (tab) => broadcast({ type: 'consoleTab', tab, order: consoleTabs.order }));
  consoleTabs.on('tabGone', (tabId) => broadcast({ type: 'consoleTabGone', id: tabId, order: consoleTabs.order }));
  consoleTabs.on('order', (order) => broadcast({ type: 'consoleOrder', order }));
  // A job started, asks for a password, is stopping or ended; what it prints goes to its card as it comes.
  chatJobs.on('job', (job) => broadcast({ type: 'chatJob', job }));
  chats.on('jobSlots', (slots) => broadcast({ type: 'jobSlots', slots }));
  chats.on('queuePaused', (paused) => broadcast({ type: 'queuePaused', paused }));
  chatJobs.on('output', (out) => broadcast({ type: 'chatJobOutput', ...out }));
  chatJobs.on('gone', (jobId) => broadcast({ type: 'chatJobGone', id: jobId }));
  // The files Claude makes: a run started, what Claude is doing now, how it ended; or they were removed for good.
  made.on('made', (d) => broadcast({ type: 'made', made: d }));
  made.on('gone', (madeId) => broadcast({ type: 'madeGone', id: madeId }));
  made.on('started', () => onBusyChange());
  made.on('ended', (d, run) => {
    onBusyChange();
    if (run.limit) limitHit(run.limit.resetsAt, run.limit.model);
    const what = { done: 'Claude finished these files', failed: "Claude didn't finish these files" }[run.status];
    if (!what) return; // (stopped: the person did that themselves)
    notify({
      kind: run.status === 'done' ? 'done' : 'unfinished',
      key: `made:${id}:${d.id}:${run.n}`,
      project: { id, name },
      title: d.name,
      what,
      open: d.chat?.branch ? { branch: d.chat.branch, place: 'chat' } : null,
    });
  });
  chatJobs.on('started', () => onBusyChange());
  chatJobs.on('ended', () => onBusyChange());
  // A job asks for a password: tell the person too, in case the page isn't open in front of them.
  chatJobs.on('password', (job) => {
    notify({
      kind: 'password',
      key: `password:${id}:${job.id}:${job.passwordAsks}`,
      project: { id, name },
      what: passwordWhat(job.command),
      open: job.branch ? { branch: job.branch, place: 'chat' } : null,
    });
  });
  // A job has seemed to wait for a typed answer for a while ("continue? y/n"): tell the person, so it doesn't sit stuck.
  chatJobs.on('waiting', (job) => {
    notify({
      kind: 'answer',
      key: `answer:${id}:${job.id}:${job.waitAsks}`,
      project: { id, name },
      what: answerWhat(job.command),
      open: job.branch ? { branch: job.branch, place: 'chat' } : null,
    });
  });
  chats.on('chats', (views) => broadcast({ type: 'chats', chats: views }));

  let lastChatPush = 0;
  chats.on('chat', (branch, view) => {
    if (view.status !== 'thinking') onBusyChange();
    const now = Date.now();
    if (view.status !== 'thinking' || now - lastChatPush > 250) {
      lastChatPush = now;
      broadcast({ type: 'chat', branch, chat: view });
    }
  });

  // Chats about branches that are no longer there are deleted (also those left from before, once at the start),
  // never the main line's or one where Claude replies or a command runs (see Chats.dropGone).
  const dropGoneChats = async () => {
    const branches = await repo.branches();
    if (!branches.length) return;
    chats.dropGone(branches.map((b) => b.name), { defaultBranch: await repo.defaultBranch(branches) });
  };
  await dropGoneChats().catch((err) => log.error(`branch-space: couldn't tidy the chats of removed branches: ${err.message}`));

  // Pick up branch changes made outside the app (commits by Claude, terminal, git pull…), and, for a local project,
  // switching branches or commits in its own folder. Whether that folder has unsaved edits to tracked files, or new
  // files git doesn't track (both shown on the "Your project folder" pin), is checked less often (git has to look at
  // every file for it).
  const watchHead = !remote;
  const unsavedEvery = 4; // ticks
  let tick = 0;
  const folderCounts = async () => (await Promise.all([repo.unsavedCount(), repo.untrackedCount()])).join('/');
  let fingerprint = await repo.refsFingerprint({ head: watchHead });
  let unsaved = watchHead ? await folderCounts() : '';
  timers.push(
    setInterval(async () => {
      try {
        const next = await repo.refsFingerprint({ head: watchHead });
        let changed = next !== fingerprint;
        fingerprint = next;
        if (watchHead && ++tick % unsavedEvery === 0) {
          const now = await folderCounts();
          if (now !== unsaved) changed = true;
          unsaved = now;
        }
        if (changed) {
          await dropGoneChats().catch(() => {});
          broadcast({ type: 'graph' });
        }
      } catch {
        /* repo briefly locked; try again next tick */
      }
    }, 1500),
  );

  /**
   * A task sent here from another open project (`fromName`, data folder `fromDir`), where it was added by mistake:
   * it goes on this list, starting from the main line, with copies of its attached files. Also a task for an issue
   * just posted on this project's GitHub page from another project's "New issue" window (`issue`: linked to it).
   */
  async function receiveTask({ title, prompt, attachments, fromDir, fromName, issue = null, fromChat = false }) {
    const base = await currentDefault();
    if (!base) throw new Error(`${name} has no main line yet for the task to start from`);
    const files = fromDir ? copyAttachments(fromDir, dataDir, attachments) : [];
    const task = tasks.add({ title, prompt, base, attachments: files, sentFrom: fromName, fromChat, ...(issue ? { issue } : {}) });
    autopilotTick();
    return task;
  }

  /**
   * Add the attachment record `file` (kept in this project's data folder) to the waiting task `taskId` (`keep`), or take
   * it off, as the person ticked it on the card of a chat where the task was added. Resolves with { task }, or with
   * { locked: why } when Claude has started on the task or it is gone, so its files can't change any more.
   */
  async function setTaskAttachment({ taskId, file, keep }) {
    const task = tasks.tasks.find((t) => String(t.id) === String(taskId));
    if (!task) return { locked: 'This task is no longer on the task list' };
    if (!['waiting', 'suggested', 'draft'].includes(task.status) || task.resumeFrom) return { locked: 'Claude has started on this task, so its files can\'t change any more' };
    const had = task.attachments ?? [];
    const list = keep ? (had.some((a) => a.id === file.id) ? had : [...had, file]) : had.filter((a) => a.id !== file.id);
    tasks.edit(task.id, { attachments: list });
    autopilotTick();
    return { task };
  }

  return {
    id,
    name,
    path: repoPath,
    remoteUrl: remote?.url ?? null,
    dataDir,
    repo,
    jobs,
    suggestions,
    chats,
    made,
    prs,
    reviews,
    githubOverview,
    tasks,
    evidenceChecks,
    router,
    broadcast,
    links,
    receiveTask,
    setTaskAttachment,
    /**
     * "Use leftover Claude allowance" (see leftover.js): switch autopilot on by itself, with this project's usual
     * autopilot choices, because `chance` (an allowance about to start over with part of it unused) would otherwise go
     * to waste. Resolves with 'started', 'on' (it runs already), 'nothing' (no task it could start) or 'busy'.
     */
    async startForLeftover(chance) {
      if (closed) return 'gone';
      if (tasks.autopilot.on) return 'on';
      if (!tasks.hasWorkForAutopilot()) return 'nothing';
      try {
        refuseWhileUpdating();
      } catch {
        return 'busy';
      }
      const text = startedText(chance);
      if (!tasks.startForLeftover({ key: chance.key, name: chance.name, unused: chance.unused, resetsAt: chance.resetsAt, text })) return 'nothing';
      try {
        await tasks.ensureGatherBranch({ defaultBranch: await currentDefault(), fresh: true });
      } catch (err) {
        tasks.setAutopilot({ on: false });
        log.error(`branch-space: autopilot for leftover allowance couldn't make its branch: ${err.message}`);
        return 'error';
      }
      broadcast({ type: 'graph' });
      autopilotTick();
      notify({
        kind: 'autopilot',
        key: `autopilot-leftover:${id}:${chance.key}:${chance.resetsAt}`,
        project: { id, name },
        what: `${text} Claude works on the task list without anyone watching; Stop autopilot in the task list to stop it.`,
        open: { place: 'tasks' },
      });
      return 'started';
    },
    /** Settings → Chats and Console changed (for every project): keep only as many closed chats and Console tabs as it says, and tell the page. */
    chatSettingsChanged() {
      chats.trimClosed();
      consoleTabs.tidy();
      broadcast({ type: 'chatSettings', settings: chats.settings });
    },
    /** Call `fn` whenever the picture of this project changes (branches move, Claude starts or finishes). */
    onChange(fn) {
      changes.on('change', fn);
    },
    syncRemote,
    downloadFromGithub,
    busyCount,
    workCount,
    /**
     * The person chose another Claude account for this project. Claude work already going keeps the account it
     * started with; autopilot paused for the old account's usage limit carries on at once
     * (or waits, when `signedOut`, the new account, is known not to be signed in). Returns what the page tells
     * the person: { project, running (Claude runs still going on the old account), stopped (branches the usage limit
     * stopped, which can carry on on the new account: [{ branch, account }]) }.
     */
    accountChanged({ signedOut = null } = {}) {
      const paused = tasks.accountChanged();
      if (signedOut) tasks.accountSignedOut(signedOut); // the new one isn't signed in: it waits for that instead
      else if (paused) autopilotTick();
      const all = jobs.list();
      return {
        project: id,
        running: busyCount() - chats.commandCount,
        stopped: [...jobs.stoppedByLimit(), ...jobs.stoppedBySignIn()].map((b) => ({
          branch: b, account: all[b]?.usageLimit?.account ?? all[b]?.account ?? null, ...(all[b]?.status === 'signedout' ? { signedOut: true } : {}),
        })),
      };
    },
    /** The Claude account this project uses isn't signed in: autopilot starts nothing until it is (see accountWatch.js). */
    accountSignedOut(account) {
      tasks.accountSignedOut(account);
    },
    /** It is signed in (again): autopilot carries on; the page offers to continue the other work it stopped. */
    accountSignedIn() {
      if (tasks.accountSignedIn()) autopilotTick();
    },
    /** For tests: carry on the work due to carry on after the usage limit now (it is checked every few seconds). */
    continueDue,
    /** What the person runs in this project's Console right now: { commands } (its running jobs). */
    consolesInUse: () => ({ commands: consoleTabs.runningCount }),
    /** A browser tab showing this project connected. */
    addClient(ws) {
      clients.add(ws);
      ws.on('close', () => clients.delete(ws));
      // (The Console's strip of the computer's resources shows at once, not only at the next reading.)
      Promise.resolve(resources()).then((r) => {
        if (r && ws.readyState === 1) ws.send(JSON.stringify({ type: 'resources', resources: r }));
      }).catch(() => {});
    },
    /** How many browser tabs show this project now (the computer's resources are read only while some do). */
    clientCount: () => clients.size,
    /**
     * Short description for the project switcher and the start screen. `busy`: everything going on (closing the project
     * waits for it); `commands`: how many of those are jobs and commands running, not Claude's own work, so the page
     * says "Claude is working (1) · 4 jobs running" rather than counting jobs as Claude's work (see busyWords).
     */
    summary() {
      return { id, name, path: repoPath, remote: remote?.url ?? null, busy: busyCount(), commands: chats.commandCount };
    },
    /**
     * Stop all of Claude's work here (before the project is thrown away, see "Discard this customisation"): autopilot
     * goes off, running jobs, chat replies, commands and reviews are stopped. Ideas and planning end by themselves
     * soon; wait for busyCount() to reach 0 before closing. With `keepAutopilot` (Branch Space itself is stopped)
     * autopilot stays on, so it carries on the next time.
     */
    stopWork({ keepAutopilot = false } = {}) {
      if (tasks.autopilot.on && !keepAutopilot) tasks.setAutopilot({ on: false });
      for (const job of Object.values(jobs.list())) {
        if (job.status !== 'running') continue;
        try {
          jobs.stop(job.branch);
        } catch {
          /* it ended meanwhile */
        }
      }
      for (const chat of chats.chats.values()) if (chat.status === 'thinking') chats.stop(chat.branch);
      // (Commands waiting in the queue keep waiting for when the project is open again; none starts meanwhile.)
      chats.holdQueue();
      chatJobs.endAll();
      made.stopAll();
      for (const entry of reviews.entries.values()) if (entry.status === 'thinking') reviews.stop(entry.number);
    },
    /** Stop watching the project. Only call this when Claude isn't doing anything in it (busyCount() is 0). */
    /** Writes the picture's git answers now (the app is stopping), when there are new ones. */
    keepGitAnswers() {
      gitAnswers.save();
    },
    close() {
      closed = true;
      gitAnswers.stop();
      // Terminals open in the Console aren't work going on, so they may still be open: their shells end too, rather
      // than keep running with no page to show or stop them.
      chatJobs.endAll();
      // (Nor does Claude reply by itself in a chat any more, see Chats.replyByItself.)
      chats.cancelAutoReplies();
      changes.removeAllListeners();
      for (const t of timers) clearInterval(t);
      outcomes.cancelSoon();
      broadcast({ type: 'closed' });
      for (const ws of clients) ws.close();
      clients.clear();
    },
  };
}
