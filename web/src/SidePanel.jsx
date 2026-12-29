import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { builtWith } from './taskModel.js';
import { ContinueWithModel } from './ModelPick.jsx';
import { BranchOutcome } from './ModelOutcomes.jsx';
import { SplitButton } from './SplitButton.jsx';
import { FixBranchSection, MainLineReleases, ReleaseSection } from './Releases.jsx';
import { api } from './api.js';
import { unfinishedWork, canContinue, canRestart, unfinishedChip, unfinishedLine } from './unfinished.js';
import { accountWords, anotherModelHint, anotherModelNote, continueChoice, continueMain, limitMessageOnly, resetWords, stoppedByLimit, usageStopText } from './usageStop.js';
import { newPackages } from './newPackages.js';
import { EarlierQuestions } from './Question.jsx';
import { Markdown } from './Markdown.jsx';
import { firstLinePlain } from './markdown.js';
import { AttachedFiles } from './Attachments.jsx';
import { questionPictureFiles } from './chatQuestion.js';
import { depText, depColour, madeForText } from './linked.js';
import { openOtherProject } from './Linked.jsx';
import { BranchRunDeps, RunDepsLine } from './RunDeps.jsx';
import { canKeepWorking } from './keepWorking.js';
import { TryButton } from './Trying.jsx';
import { SuggestBranch } from './Suggest.jsx';
import { Window } from './Window.jsx';
import { StopAsk } from './StopAsk.jsx';
import { autopilotBuilds as buildsThis, stopClaudeArgs, stopClaudeAsk } from './stopAsk.js';
import { forkName, saveShowForkPrs } from './forkPrs.js';
import { cantSendTo } from './reviewClash.js';
import { offersPr } from './mergeAdvice.js';
import { BuildSteps } from './BuildSteps.jsx';
import { SinceThen } from './SinceThen.jsx';
import { KeptOutputs } from './KeptOutputs.jsx';
import { BranchPackages } from './BranchPackages.jsx';
import { bothChangedRemote, newerRemoteCopy } from './layout.js';
import { prOffersClashFix } from './branchLabel.js';
import { planProgress } from './planProgress.js';
import { branchIssues } from './taskIssues.js';
import { FixesIssues } from './FixesIssues.jsx';
import { autopilotHolds, resetText } from './taskActions.js';
import { openSignIn, signedOutText, stoppedBySignIn } from './signInNotice.js';
import { alreadyInMain, anchoredScroll, branchPanelOrder, claudeLogPart, foldCommits, isWorking, TASK_TEXT_LINES } from './branchPanelOrder.js';
import { BranchTime } from './TimeBreakdown.jsx';
import { WaitGroup } from './WaitGroup.jsx';
import { prStatus } from './prStatus.js';
import { commitBranchList, notOnBranchText } from './commitBranches.js';

// Why a button is greyed out while Claude works on the branch.
const REVIEW_WAIT = 'Available once Claude finishes: the work is still changing.';
const NEW_BRANCH_WAIT = 'Wait for Claude to finish: a new branch now would start from half-done work.';
// What tells the ways of building more apart: on hover over each button in the branch panel's "Build more" card.
const NEW_BRANCH_TITLE = 'Give Claude something new to build on a separate branch that starts with everything on this one; this branch stays as it is.';
const MORE_WORK_TITLE = 'Give Claude a new task on this same branch: it works on top of what is already here, with no new branch.';
// The same, for a branch whose task Claude didn't finish: it says this isn't how to finish that task.
const MORE_WORK_UNFINISHED_TITLE = `${MORE_WORK_TITLE} This starts new work; to let Claude finish the task it stopped, use the Continue button in "Claude's task" above.`;
const CODE_SPACE_TITLE = "See this branch's code as a space: the parts of the project, their files, classes and functions, what each is for and what uses what";

const STATUS_TEXT = {
  default: 'Main line',
  clean: 'Merges cleanly',
  conflict: 'Has clashes',
  merged: 'Already merged',
  running: 'Claude is working',
  remote: 'On GitHub',
  unknown: 'Not checked yet',
};

/**
 * The branch's status under its name, said as being about the branch itself compared with the main line here
 * ("Merges cleanly into main"), so it isn't read as being about its PR on GitHub.
 */
export function statusText(status, defaultBranch) {
  const into = defaultBranch || 'main';
  if (status === 'clean') return `Merges cleanly into ${into}`;
  if (status === 'conflict') return `Clashes with ${into}`;
  if (status === 'merged') return `Already merged`;
  return STATUS_TEXT[status] ?? status;
}

/** What the status chip means, on hover. */
const STATUS_HINT = {
  clean: 'This branch, compared with the main line here: merging it would go through without clashes',
  conflict: 'This branch, compared with the main line here: both changed the same lines',
  merged: 'Everything on this branch is already in another branch here: the main line, or the one "Into main" below names',
  running: 'Claude is building this branch now',
};

/**
 * The top of a panel, kept in view while the panel scrolls (see .panel-head in styles.css): the name and a short
 * status, so it stays clear which branch (or commit, or PR) the panel is about and whether Claude is working on it.
 * On phones it is one compact line.
 */
function PanelHead({ title, fullTitle = null, className = 'branch-name', chip }) {
  return (
    <div className="panel-head">
      <h2 className={className} title={fullTitle ?? (typeof title === 'string' ? title : undefined)}>{title}</h2>
      {chip}
    </div>
  );
}

function duration(job) {
  const ms = (job.endedAt ?? Date.now()) - job.startedAt;
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return m ? `${m} min ${s} s` : `${s} s`;
}

const CONSOLE_OPEN_KEY = 'branch-space.console-open';
// What the "running now" line counts, apart from the ▶ badge on a commit in the picture (see runsBadge in commitRuns.js).
export const RUNNING_NOW_TITLE = 'Counts only what is running on this branch right now, from a chat or the Console. '
  + 'The ▶ badge on a commit in the picture counts something else: every run kept in the Console on that commit, finished ones too.';

/** Claude's activity line while it works (its newest step), always two lines high so what is below never shifts. */
const activityLine = (text) => (
  <p className="activity panel-activity" title={text || undefined}><span className="spinner" /><span className="panel-activity-text">{text}</span></p>
);

const LOG_TITLE = "Claude's log: the commands it ran while building this branch, and the files it read and changed";

/**
 * Claude's log while building the branch (see BuildSteps.jsx), when Claude worked on it. While Claude works
 * (`activity`: its newest step, as one line) that activity line is the log's toggle, with the log right under it; the
 * log starts folded, and opening or folding it is remembered for later visits. Once Claude has finished (`folded`) it
 * starts folded under "Claude's log" under its summary, and unfolding it there is only for this time. What is run from
 * a chat or the Console shows there instead: a line under the log says how many jobs run on the branch, with a way to
 * the Console (`consoles.onShowRunning()`).
 */
function ConsoleSection({ branch, state, job, consoles, folded = false, activity = null }) {
  const [open, setOpen] = useState(() => !folded && localStorage.getItem(CONSOLE_OPEN_KEY) === '1');
  const running = (state.chatJobs ?? []).filter((r) => r.branch === branch && r.status === 'running').length;
  const toggle = () => setOpen((o) => {
    if (!folded) localStorage.setItem(CONSOLE_OPEN_KEY, o ? '0' : '1');
    return !o;
  });
  const working = activity != null;
  if (!working && !job?.log && !running) return null;
  const arrow = <span className="console-arrow">{open ? '▾' : '▸'}</span>;
  return (
    <section className={`side-consoles${working ? ' side-consoles-working' : ''}`}>
      {/* While Claude works, its activity line is the newest entry of the log, so it opens and folds the log under it. */}
      {working && (job?.log ? (
        <button type="button" className="activity panel-activity panel-activity-toggle" aria-expanded={open} onClick={toggle}
                title={`${activity ? `${activity}\n\n` : ''}${open ? 'Fold' : 'Show'} ${LOG_TITLE}`}>
          {arrow}<span className="spinner" /><span className="panel-activity-text">{activity}</span>
        </button>
      ) : (
        activityLine(activity)
      ))}
      {!working && job?.log && (
        <h3>
          <button type="button" className="console-toggle" aria-expanded={open} onClick={toggle} title={LOG_TITLE}>
            {arrow} Claude's log
          </button>
        </h3>
      )}
      {open && job?.log && <BuildSteps branch={branch} job={job} />}
      {running > 0 && (
        <p className="muted small side-consoles-running" title={RUNNING_NOW_TITLE}>
          {running === 1 ? 'A command or job is running' : `${running} commands or jobs are running`} on this branch now, from a chat or the Console.{' '}
          {consoles?.onShowRunning && <button type="button" className="link small" onClick={() => consoles.onShowRunning()}>Show the Console</button>}
        </p>
      )}
    </section>
  );
}

/** The nearest element above `el` that scrolls (the panel's body, or the whole panel on a phone). */
function scrollerOf(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll') return p;
  }
  return null;
}

/**
 * Keeps the branch's header and what is happening now (`nowRef`, the `now` part) in place when the panel switches
 * between its working and full layouts, as when Claude finishes: see anchoredScroll() in branchPanelOrder.js.
 */
function usePanelAnchor(nowRef, branch, working) {
  const anchor = useRef({ branch: null, working: false, nowBefore: null, scrollTop: 0 });
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = nowRef.current;
    const scroller = scrollerOf(el);
    if (el && scroller && a.branch === branch && a.working !== working && a.nowBefore != null) {
      const nowAt = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const head = scroller.querySelector('.panel-head');
      scroller.scrollTop = anchoredScroll({ scrollTop: a.scrollTop, nowBefore: a.nowBefore, nowAt, headHeight: head?.offsetHeight ?? 0 });
    }
    a.branch = branch;
    a.working = working;
    if (!el || !scroller) {
      a.nowBefore = null;
      return undefined;
    }
    const record = () => {
      a.nowBefore = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      a.scrollTop = scroller.scrollTop;
    };
    record();
    scroller.addEventListener('scroll', record, { passive: true });
    return () => scroller.removeEventListener('scroll', record);
  });
}

export function SidePanel({ open, branch, commit, forkPr, state, status, prLink, prLine = null, onClose, onMerge, onNewBranch, onKeepWorking, onNewBranchFromCommit, onFixRelease, onRollback, onSelectBranch, onCatchUp, onGetNewest, onBringIn, broughtIn = null, onResolve, onContinue, onContinueLater, onCarryOn, onOpenSettings, onStop, onRestart, onRemove, onChat, onTry, suggest, onCreatePr, onUpdatePr, onCheckPrs, onFollowPr, askBeforeMerging, onAskBeforeMerging, onSendMain, sendingMain, onSendBranch, onReviewBranch, onReviewPr, onFixPrClash, onCodeSpace, consoles = null, knownIssues = [], githubPr = null }) {
  const [details, setDetails] = useState(null);
  const local = state.branches.find((b) => b.name === branch);
  const remote = local ? null : (state.remoteBranches ?? []).find((r) => r.name === branch);
  const head = (local ?? remote)?.sha;
  // Where the branch's copy on GitHub is (as last downloaded): the details' comparison with it changes with it.
  const sharedHead = (state.remoteBranches ?? []).find((r) => r.name === `origin/${branch}`)?.sha;
  const job = branch ? state.jobs[branch] : null;
  // Autopilot carries on the task Claude's usage limit stopped here: it is the only one to do so (see HeldByAutopilot).
  const held = autopilotHolds(state.tasks, branch);
  // The task last built here continued this existing branch (onBase) rather than making it.
  const continuedHere = !!state.tasks?.tasks?.findLast((t) => t.branch === branch && t.status !== 'waiting')?.onBase;
  // While Claude works on the branch the panel has its working layout (see branchPanelOrder.js).
  const working = isWorking(job);
  const nowRef = useRef(null);
  usePanelAnchor(nowRef, branch, working);

  useEffect(() => {
    if (!branch) return;
    let stale = false;
    api(`/api/details?branch=${encodeURIComponent(branch)}`)
      .then((d) => !stale && setDetails(d))
      .catch(() => !stale && setDetails(null));
    return () => {
      stale = true;
    };
  }, [branch, head, job?.status, sharedHead]);

  if (open && commit) {
    return <CommitPanel sha={commit} state={state} onClose={onClose} onNewBranch={onNewBranchFromCommit} onSelectBranch={onSelectBranch} onRollback={onRollback} onFixRelease={onFixRelease} />;
  }
  if (open && forkPr) return <ForkPrPanel pr={forkPr} state={state} onClose={onClose} onReview={onReviewPr} />;
  if (!open || !branch) return <aside className="panel closed" />;
  if (remote) {
    return <RemotePanel remote={remote} state={state} prLink={prLink} prLine={prLine} details={details} onClose={onClose} onNewBranch={onNewBranch} onReviewBranch={onReviewBranch}
                        onCodeSpace={onCodeSpace} onTry={onTry} onReviewPr={onReviewPr} onFixPrClash={onFixPrClash} onGetNewest={onGetNewest} onBringIn={onBringIn} />;
  }
  const vs = state.vsDefault[branch];
  const isDefault = branch === state.defaultBranch;
  const onGitHub = !!state.repo.github; // changes usually go in on GitHub, as PRs
  const canCreatePr = offersPr(state);
  const pr = state.prs?.[branch];
  // This branch goes in through a PR: one can be made here, or one made earlier is open or was accepted.
  const viaPr = onGitHub && (canCreatePr || pr?.state === 'open' || pr?.state === 'merged');
  // Only behind its copy on GitHub (newer changes were made in another copy): what is known about the older
  // version here (a clash, changes not sent yet) says nothing about the PR as it stands there.
  const newer = newerRemoteCopy(branch, state.remoteVsLocal);
  // Changed here and on GitHub: "Bring in GitHub's changes"; just after that went in (and until it is sent), what to do next.
  const bothChanged = bothChangedRemote(branch, state.remoteVsLocal);
  const shared = state.remoteVsLocal?.[`origin/${branch}`];
  const justBrought = broughtIn?.branch === branch && broughtIn.after === head && shared?.local === branch && !shared.ahead && shared.behind > 0 ? broughtIn : null;
  const running = working;
  const unfinished = !!unfinishedWork(job) || job?.status === 'failed';
  const unfinishedTag = unfinishedChip(job, status, state.defaultBranch);
  // The task last built on this branch (not one waiting to be built), for the model it chose.
  const lastTask = state.tasks?.tasks?.findLast((t) => t.branch === branch && t.status !== 'waiting');
  // An open PR is how this branch stands on GitHub: its card moves up, right under what needs the person now, with
  // merging here (without the PR) as its quieter second way in.
  const openPr = !isDefault && pr?.state === 'open';
  // Everything on the branch is in the main line already (compared with main itself): no "Into main" card then.
  const inMain = !isDefault && alreadyInMain({ vs, openPr });
  const mergeHere = !running && vs?.status === 'clean' && onMerge
    ? <MergeHereButton branch={branch} into={state.defaultBranch} viaPr={viaPr} primary={!viaPr} onMerge={onMerge} />
    : null;
  const askAgain = !askBeforeMerging && viaPr && mergeHere && <AskAgain onAskBeforeMerging={onAskBeforeMerging} />;
  const prCard = openPr && (
    <PullRequest
      branch={branch}
      pr={pr}
      githubPr={githubPr}
      canCreate={canCreatePr}
      head={head}
      defaultBranch={state.defaultBranch}
      update={state.update}
      busy={job?.status === 'running'}
      clash={newer ? null : state.prVsBase?.[branch]}
      cleanHere={status === 'clean' && !unfinishedTag}
      behindRemote={!!newer}
      mergeHere={mergeHere}
      askAgain={askAgain}
      onCatchUp={() => onCatchUp(branch)}
      onCreate={() => onCreatePr(branch)}
      onSend={() => onUpdatePr(branch)}
      onCheck={onCheckPrs}
      onFollow={(follow) => onFollowPr(branch, follow)}
      onReview={() => onReviewPr({ ...state.prs[branch], branch })}
    />
  );
  const taskId = state.tasks?.tasks?.find((t) => t.branch === branch)?.id;
  // Where "Claude's log" goes: under the activity line that opens it while Claude works, under its summary (folded) once
  // it is done.
  const logIn = claudeLogPart(job);
  const log = local && consoles && (
    <ConsoleSection key={`log-${logIn}-${job?.id ?? ''}`} branch={branch} state={state} job={job} consoles={consoles}
                    folded={logIn === 'task'} activity={logIn === 'now' ? (job.activity ?? '') : null} />
  );
  // (While Claude works it is greyed out, with the reason beside it in the same box, see WaitGroup.jsx.)
  const newBranchButton = (primary) => (
    <WaitGroup reason={running ? NEW_BRANCH_WAIT : null} className="new-branch-unavailable">
      <button className={primary ? 'primary wide' : 'wide'} onClick={() => onNewBranch(branch)} disabled={running}
              title={running ? NEW_BRANCH_WAIT : NEW_BRANCH_TITLE}>
        ＋ New branch from here
      </button>
    </WaitGroup>
  );

  // The chat about the work: beside Stop while Claude works (a separate read-only Claude answers, the build goes on),
  // with Try it once it is done (on a branch, in the row with Code Space).
  const chatButton = (
    <button
      onClick={() => onChat(branch)}
      title={running
        ? 'Ask about the work in progress: a separate Claude answers without changing anything, and the build carries on undisturbed'
        : 'Continue the conversation about this branch: ask Claude about the work. Nothing on the branch changes; to have Claude add more work here, use “New task on this branch”.'}
    >
      {state.chats?.[branch]?.messages?.length ? 'Continue the chat' : 'Chat about this work'}
    </button>
  );

  // Claude's task: its heading (with its number on the task list) and its text. After an answer, `prompt` is the task
  // plus the questions so far: the task is shown as asked.
  const taskHeading = job && (
    <>
      {job.earlier?.length ? "Claude's latest task" : "Claude's task"}{job.attempts?.length ? ` · attempt ${job.attempts.length + 1}` : ''}
      {taskId != null && <> <span className="task-id" title="The task's number on the task list">#{taskId}</span></>}
    </>
  );
  const taskText = job ? ((job.questions?.length ? job.originalPrompt ?? job.prompt : job.prompt) ?? '') : '';
  // The task's details: where it started, how long it took, the model, and so on, as one small muted line; in the card
  // Claude works on while it runs (under its progress), at the end of Claude's task once it is done.
  const taskMeta = job && (
    <p className="muted small task-facts">
      from {job.base} · {duration(job)}
      {job.costUsd != null && ` · ≈$${job.costUsd.toFixed(2)} at API prices`}
      {builtWith(job) && ` · ${builtWith(job)}`}
      {job.authSource && job.authSource !== 'none' && ` · billed via ${job.authSource}`}
    </p>
  );
  // The GitHub issues this work fixes: merging it says "Fixes #N", so GitHub closes them once that is sent there.
  const taskIssues = job && (
    <FixesIssues issues={branchIssues(branch, state.tasks?.tasks, knownIssues)} className="branch-issues"
                 note={!state.repo?.github ? null : vs?.status === 'merged'
                   ? `Closes on GitHub by itself once ${state.defaultBranch ?? 'the main line'} is sent there, if it hasn't already.`
                   : `Closes on GitHub by itself once this work is merged into ${state.defaultBranch ?? 'the main line'} and sent there.`} />
  );
  // Which branch of each other project installed in the environment Claude's commands used (see server/runDeps.js).
  const taskRunDeps = job && (
    <>
      <RunDepsLine deps={job.runDeps} what="task" ran={!running} />
      {job.runDepWarning && <p className="msg-run-warning small">{job.runDepWarning}</p>}
    </>
  );

  // Looking at the branch's code: in "Check the work" (on the main line, with its recent commits). It only views code.
  const codeSpaceButton = onCodeSpace && (
    <button className="codespace-button" onClick={() => onCodeSpace(branch)} title={CODE_SPACE_TITLE}>
      ✦ View in Code Space
    </button>
  );
  // The chat, once Claude is done: beside Try it on the main line, beside Code Space on a branch (see "Check the work").
  const chatDone = job && !running && chatButton;
  const codeSpaceRow = codeSpaceButton && <div className="card-row">{codeSpaceButton}</div>;

  // The panel's parts, in the order branchPanelOrder() puts them (see branchPanelOrder.js).
  const parts = {
    header: (
      <>
        {/* Unfinished work says so here, rather than "Merges cleanly into main", which made it look finished. */}
        <PanelHead title={branch} chip={unfinishedTag ? (
          <div className={`chip ${unfinishedTag.className}`} title={unfinishedTag.title}>{unfinishedTag.text}</div>
        ) : (
          <div className={`chip ${status}`} title={STATUS_HINT[status]}>
            {status === 'running' && <span className="spinner chip-spinner" aria-hidden="true" />}
            {statusText(status, state.defaultBranch)}
          </div>
        )} />
      </>
    ),

    // GitHub's copy of the branch moved on: take its newest version, or bring its changes in.
    remoteCopy: (
      <>
        {newer && onGetNewest && (
          <NewerOnRemote branch={branch} remoteName={newer} ahead={state.remoteVsLocal[newer].ahead} github={onGitHub}
                         busy={running} onGetNewest={onGetNewest} />
        )}
        {bothChanged && onBringIn && (
          <BringInRemote branch={branch} remoteName={bothChanged} theirs={shared.ahead} ours={shared.behind} github={onGitHub}
                         busy={running} onBringIn={onBringIn} />
        )}
        {justBrought && (
          <BringInRemote branch={branch} remoteName={`origin/${branch}`} github={onGitHub} busy={running} done={justBrought}
                         onSend={isDefault ? onSendMain : onSendBranch && (() => onSendBranch(branch))} />
        )}
      </>
    ),

    // What needs the person, or is happening, now. While Claude works: one card headed by Claude's task, then its plan's
    // progress, its activity line (which opens Claude's log under it), the task's details, and last the chat about the
    // work beside Stop.
    now: job && (
      <div className={`side-group side-now${running ? ' side-card working-card' : ''}`} ref={nowRef}>
        {/* The question is answered in the branch's chat, where it can be talked over first. */}
        {job.status === 'question' && (
          <div className="question-box">
            <div className="question-text"><Markdown text={job.question || 'Claude stopped to ask you something.'} /></div>
            <AttachedFiles attachments={questionPictureFiles(branch, job.questionPictures)} className="question-pictures" />
            <p className="muted small">
              What Claude did so far is kept. Answer in this branch's chat, where you can also ask Claude about the
              question first. Once you answer, it carries on from where it stopped.
            </p>
            <button className="primary wide" onClick={() => onChat(branch)} title="Open this branch's chat at Claude's question">
              Answer in the chat
            </button>
          </div>
        )}
        {/* (The header's chip says Claude works on it: the card is headed by what it works on, the task as one line.) */}
        {running && <h3>{taskHeading}</h3>}
        {running && <TaskLine key={`task-line-${job.id}`} text={taskText} />}
        {running && <PlanProgress job={job} />}
        {/* Its activity line, the newest entry of its log, opens the log right under it. (Without the Console, as on another
            computer, just the activity line.) */}
        {logIn === 'now' && (log || activityLine(job.activity))}
        {/* The task's details, quietly under the activity: no card of their own while Claude works. */}
        {running && taskMeta}
        {running && taskIssues}
        {running && taskRunDeps}
        {running && job.attempts?.length > 0 && job.resumeSession && job.resumed !== false && (
          <p className="muted small">{job.resumed ? 'Claude picked up its earlier conversation, so it remembers what it was doing.' : 'Claude is picking up its earlier conversation…'}</p>
        )}
        {running && (
          <div className="card-row" data-tour-stack>
            {chatButton}
            <StopTask key={job.id} branch={branch} onStop={onStop} autopilotBuilds={buildsThis(state.tasks?.autopilot, state.tasks?.tasks, branch)} />
          </div>
        )}
        {/* (Work the usage limit stopped says so once, in its box in Claude's task, next to the ways to carry on.) */}
        {unfinishedWork(job) && !stoppedByLimit(job) && <p className="unfinished-note">{unfinishedWork(job).long}</p>}
      </div>
    ),

    // What was asked and what Claude did.
    // (Not in the working layout: while Claude works, the task and its details are in the `now` card.)
    task: job && (
      <section className="side-task side-card">
        <h3>{taskHeading} <span className={`job-status ${job.status}`}>{job.status === 'question' ? 'waiting for your answer' : job.status === 'limit' ? 'out of usage' : job.status === 'signedout' ? 'signed out' : unfinishedWork(job)?.reason === 'flagged' ? 'unfinished' : unfinishedWork(job) ? `unfinished · ${job.status}` : job.status}</span></h3>
        {taskIssues}
        <TaskText key={`task-text-${job.id}`} text={taskText} />
        {job.status === 'skipped' && (
          <p className="skip-note">Claude skipped this and changed nothing: {job.skipReason}</p>
        )}
        {/* What Claude did and how it checked it, right under the task (the branch's own packages are in the details).
            Claude's stop message at the usage limit ("You've hit your 5-hour limit") is the box's hover text instead. */}
        {job.summary && !(stoppedByLimit(job) && limitMessageOnly(job.summary)) && <div className="summary md-box"><Markdown text={job.summary} /></div>}
        {newPackages(job.summary) && (
          <p className="packages-note" title="Claude added these while building this branch. After merging, install them where you run the project (your own environment, node_modules, …); Claude's summary says how.">
            <b>New packages this branch needs:</b> {newPackages(job.summary)}
          </p>
        )}
        {/* Once Claude has finished (or stopped, or waits for an answer), its log, folded, right under its summary. */}
        {logIn === 'task' && log}
        {/* The main line's chat isn't about a branch: only a branch's own chat shows here. */}
        {!isDefault && <SinceThen chat={state.chats?.[branch]} job={job} />}
        {canContinue(job) && held && <HeldByAutopilot autopilot={state.tasks.autopilot} onCarryOn={onCarryOn} />}
        {/* "Start over from scratch…" is not offered for a task that continued an existing branch: that would throw
            away the branch's earlier work. */}
        {(stoppedByLimit(job) || canContinue(job)) && !held && (
          <ContinueStopped key={`continue-${job.id}`} job={job} branch={branch} branches={state.branches} defaultBranch={state.defaultBranch}
                           account={state.account} canPick={canContinue(job) && continueMain(job, state.account).kind !== 'signin'} canStartOver={canRestart(job) && !continuedHere}
                           current={lastTask?.model ?? job.model ?? null}
                           onContinue={(model) => onContinue(branch, model ? { model } : undefined)}
                           onContinueLater={(at) => onContinueLater(branch, at)} onRestart={onRestart}
                           onOpenSettings={onOpenSettings} onSelectBranch={onSelectBranch} />
        )}
        <EarlierQuestions questions={job.questions} branch={branch} />
        {job.attempts?.length > 0 && job.resumeSession && job.resumed !== false && (
          <p className="muted small">
            {job.resumed ? 'Claude picked up its earlier conversation, so it remembers what it was doing.' : 'Claude is picking up its earlier conversation…'}
          </p>
        )}
        {job.attempts?.length > 0 && (!job.resumeSession || job.resumed === false) && (
          <p className="muted small">Claude's earlier conversation couldn't be picked up, so it was given the task again and asked to finish what's already here.</p>
        )}
        {job.attempts?.length > 0 && <EarlierAttempts attempts={job.attempts} />}
        {job.earlier?.length > 0 && <EarlierTasks tasks={job.earlier} />}
        {job.continuedFrom && (
          <p className="muted small">
            Continues an earlier attempt on{' '}
            {state.branches?.some((b) => b.name === job.continuedFrom) ? (
              <button type="button" className="link" onClick={() => onSelectBranch(job.continuedFrom)}>{job.continuedFrom}</button>
            ) : (
              <>{job.continuedFrom} (since removed)</>
            )}
          </p>
        )}
        {taskRunDeps}
        {/* How this branch's work held up so far (follow-up fixes, lines kept…), for the model's calibration table,
            just above the details line (which "Where the time went" stays right under). */}
        <BranchOutcome branch={branch} />
        {taskMeta}
        {/* Right under the line with how long it took: where that time went, folded (see buildTime.js). */}
        <BranchTime key={job.id} job={job} />
      </section>
    ),

    // Only on the main line: its recent commits, and Code Space (its "Try it" card is only about trying it).
    // (A card with nothing in it is hidden: see .hide-empty in styles.css.)
    changes: isDefault && (
      <section className="side-card side-main-changes hide-empty">
        <h3>{details?.branch === branch && details.comparedTo ? `Changes since ${details.comparedTo}` : 'Recent changes'}</h3>
        {details?.branch === branch && <ChangesList details={details} />}
        {codeSpaceRow}
      </section>
    ),

    // Checking the work: what changed (the commits since the main line), then trying it, then "Review this work" (a
    // split button: from the top, or straight to the diff), then Code Space and the chat about it.
    // (A card with nothing in it, as on the main line when it can't be tried here, is hidden: see .hide-empty in styles.css.)
    check: (
      <section className="side-card side-check hide-empty">
        <h3>{isDefault ? 'Try it' : 'Check the work'}</h3>
        {!isDefault && details?.branch === branch && (
          <ChangesList key={`changes-${branch}`} details={details} fold heading />
        )}
        <div className="card-row" data-tour-stack>
          <TryButton branch={branch} state={state} running={running} onTry={onTry} />
          {isDefault && chatDone}
        </div>
        {!isDefault && (
          <div className="card-row" data-tour-stack>
            <ReviewButton branch={branch} details={details} running={running} onReviewBranch={onReviewBranch} />
          </div>
        )}
        {!isDefault && (codeSpaceButton || chatDone) && (
          <div className="card-row" data-tour-stack>
            {codeSpaceButton}
            {chatDone}
          </div>
        )}
      </section>
    ),

    // The main line's own pieces, and a fix branch's steps to get the fix out.
    mainLine: (
      <>
        {isDefault && state.defaultVsShared && !state.customisation?.isCustomisation && (
          <SharedCopy branch={branch} cmp={state.defaultVsShared} sending={sendingMain} onSend={onSendMain} />
        )}
        {isDefault && <MainLineReleases branch={branch} state={state} />}
        {state.fixes?.[branch] && <FixBranchSection branch={branch} release={state.fixes[branch]} state={state} busy={running} />}
      </>
    ),

    // An open PR: how it stands on GitHub, high up (see branchPanelOrder.js), with merging here as its second way in.
    pr: prCard,

    // Sending the work in: one "Into main" card with the PR and merging here side by side, what stands in the way
    // (clashes) or says it is in already, and sending the branch to GitHub as a small extra.
    // (Left out by branchPanelOrder once everything on the branch is in the main line already, see alreadyInMain.)
    sendIn: !isDefault && !running && (
      <IntoMain branch={branch} state={state} vs={vs} pr={pr} viaPr={viaPr} canCreate={canCreatePr} openPr={openPr}
                unfinished={unfinished} unfinishedText={unfinishedLine(job)} mergeHere={openPr ? null : mergeHere} askAgain={openPr ? null : askAgain}
                onCreatePr={() => onCreatePr(branch)} onResolve={onResolve}
                copy={local && onSendBranch && (
                  <BranchCopy branch={branch} cmp={details?.branch === branch ? details.shared : null} state={state}
                              onSend={async () => {
                                const res = await onSendBranch(branch);
                                if (res) setDetails((d) => (d?.branch === branch ? { ...d, shared: res } : d));
                                return res;
                              }} />
                )} />
    ),

    // Building more from here: a new branch and more work on this one side by side, suggesting it.
    buildMore: (
      <section className="side-card side-build hide-empty">
        <h3>Build more</h3>
        {/* The two ways of building more, always side by side: two equal halves, each label on two lines if need be. */}
        <div className="card-row two-up" data-tour-wrap-ok>
          {/* The same place on every kind of branch; the main button only on the main line, where it is the main thing to do. */}
          {newBranchButton(isDefault)}
          {canKeepWorking(branch, state) && (
            <button onClick={() => onKeepWorking(branch)} title={canContinue(job) ? MORE_WORK_UNFINISHED_TITLE : MORE_WORK_TITLE}>
              New task on this branch
            </button>
          )}
        </div>
        <SuggestBranch branch={branch} state={state} running={running} suggest={suggest} />
      </section>
    ),

    details: (
      <>
        {/* Without a task of Claude's, only what runs on the branch from a chat or the Console (see ConsoleSection). */}
        {logIn === 'details' && log}

        {/* The branch's own packages, with a conda environment or venv (see BranchPackages): out of the way of Claude's
            summary, which says which ones it added. */}
        {!isDefault && state.branchEnvs?.[branch] && <BranchPackages branch={branch} info={state.branchEnvs[branch]} running={running} />}

        {!isDefault && local && (state.outputs?.[branch] || job?.keptOutputs) && (
          <KeptOutputs branch={branch} remote={!!state.repo?.remote} running={running} marker={`${!!state.outputs?.[branch]}-${job?.endedAt ?? ''}`} />
        )}

        {state.madeFor?.[branch] && <MadeForSection branch={branch} mark={state.madeFor[branch]} state={state} />}

        {(state.depStatus?.[branch] ?? []).length > 0 && (
          <section className="side-deps">
            <h3>Uses</h3>
            {state.depStatus[branch].map((dep) => {
              const t = depText(dep, { branch, project: state.repo?.name });
              return (
                <p key={dep.path} className={`dep-row ${t.done ? 'done' : ''}`} title={t.title}>
                  <span className="dep-name" style={{ '--dep-text': `var(--c-dep-${depColour(dep.path, state.links, Object.values(state.depStatus).flat().map((d) => d.path))}-text)` }}>{t.label}</span>
                  {t.note && <span className={t.warn ? 'dep-warn' : 'muted'}> · {t.note}</span>}
                  <span className="muted small"><br />{t.title.split('\n').slice(0, 1).join('')}</span>
                  {t.notice && <span className="dep-unsaved small"><br />{t.notice}</span>}
                </p>
              );
            })}
          </section>
        )}

        {/* For every command on this branch: which branch of each other project installed in the environment it uses. */}
        {local && <BranchRunDeps branch={branch} />}

      </>
    ),

    // How the picture draws its PR: a matter of the view, kept apart from what can be done with the branch.
    picture: prLink && prLine && (
      <section className="side-card side-picture">
        <h3>In the picture</h3>
        <PrLineChoice link={prLink} prLine={prLine} inCard />
      </section>
    ),

    // While Claude works it can still be removed: its window says that Claude stops and its work in progress is lost.
    remove: !isDefault && (
      <section className="remove-branch">
        <button
          className="danger wide"
          onClick={() => onRemove(branch)}
          title={running ? 'Stops Claude first, then removes this branch with the work Claude has in progress (asks first)'
            : vs?.status === 'merged' ? `Everything on this branch is already in ${state.defaultBranch}, so removing it loses nothing (asks first; it can be undone for a short while)`
              : 'Remove this branch (asks first; it can be undone for a short while)'}
        >
          {running ? 'Stop Claude and remove branch…' : 'Remove branch…'}
        </button>
      </section>
    ),
  };

  return (
    <Window as="aside" className="panel" id="side-panel" layer="panel" restoreKey={branch} onClose={onClose}>
      {branchPanelOrder({ task: !!job, openPr, working, inMain, main: isDefault }).map((part) => <Fragment key={part}>{parts[part]}</Fragment>)}
    </Window>
  );
}

/**
 * The text of Claude's task, folded to about TASK_TEXT_LINES lines when it is longer, with "Show all" to unfold it
 * (and "Show less" to fold it again). Whether it is longer is measured, so the panel's width counts.
 */
function TaskText({ text }) {
  const ref = useRef(null);
  const [all, setAll] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || all) return undefined;
    const check = () => setLong(el.scrollHeight > el.clientHeight + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, all]);
  return (
    <>
      <blockquote ref={ref} className={`md-box task-text${all ? '' : ' folded'}${long && !all ? ' cut' : ''}`}
                  style={{ '--task-lines': TASK_TEXT_LINES }}>
        <Markdown text={text} />
      </blockquote>
      {long && (
        <button type="button" className="link small task-text-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </>
  );
}

/**
 * Claude's task as one line while Claude works on it, in the card with its progress: the first line of the task, cut
 * short with "…" when it is longer, and "Show all" (only when there is more) to unfold the whole task there.
 */
function TaskLine({ text }) {
  const ref = useRef(null);
  const [all, setAll] = useState(false);
  const [cut, setCut] = useState(false);
  const first = firstLinePlain(text);
  const more = first !== String(text ?? '').trim();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || all) return undefined;
    const check = () => setCut(el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, all]);
  if (!first) return null;
  if (all) {
    return (
      <>
        <blockquote className="md-box task-text"><Markdown text={text} /></blockquote>
        <button type="button" className="link small task-text-more" aria-expanded onClick={() => setAll(false)}>Show less</button>
      </>
    );
  }
  return (
    <p className="task-line">
      <span ref={ref} className="task-line-text">{first}</span>
      {(cut || more) && (
        <button type="button" className="link small" aria-expanded={false} onClick={() => setAll(true)} title="Show the whole task">Show all</button>
      )}
    </p>
  );
}

/** Details of a branch as it is on GitHub. Read-only: nothing here changes the remote. */
/** The earlier, unfinished attempts at this branch's task (the work went on on the same branch), newest first. */
function EarlierAttempts({ attempts }) {
  return (
    <div className="attempts">
      <h4>Earlier attempts</h4>
      {[...attempts].reverse().map((a) => (
        <details key={a.n} className="attempt">
          <summary>
            Attempt {a.n} · <span className={`job-status ${a.status}`}>{a.status === 'interrupted' ? 'interrupted' : a.status === 'stopped' ? 'stopped' : a.status === 'limit' ? 'out of usage' : a.status === 'signedout' ? 'signed out' : "didn't finish"}</span>
            <span className="muted"> · {duration(a)}{a.costUsd != null && ` · ≈$${a.costUsd.toFixed(2)}`}</span>
          </summary>
          {a.summary ? <div className="summary md-box"><Markdown text={a.summary} /></div> : <p className="muted small">Claude didn't say anything at the end of this attempt.</p>}
          {a.log && <p className="muted small">Full record of this attempt: <code>{a.log}</code></p>}
        </details>
      ))}
    </div>
  );
}

const EARLIER_STATUS = { done: 'done', skipped: 'skipped', failed: "didn't finish", interrupted: 'interrupted', stopped: 'stopped', limit: 'out of usage' };

/** The tasks Claude did on this branch before the latest one ("Keep working on this branch"), newest first. */
function EarlierTasks({ tasks }) {
  return (
    <div className="attempts">
      <h4>{tasks.length === 1 ? 'Earlier task on this branch' : 'Earlier tasks on this branch'}</h4>
      {[...tasks].reverse().map((t, i) => (
        <details key={t.id ?? i} className="attempt">
          <summary>
            {t.kind === 'catch-up' ? 'Brought up to date' : (firstLinePlain(t.prompt) || 'A task').slice(0, 80)}
            {' · '}<span className={`job-status ${t.status}`}>{EARLIER_STATUS[t.status] ?? t.status}</span>
            <span className="muted"> · {duration(t)}{t.costUsd != null && ` · ≈$${t.costUsd.toFixed(2)}`}</span>
          </summary>
          {t.prompt && t.kind !== 'catch-up' && <blockquote className="md-box"><Markdown text={t.prompt} /></blockquote>}
          {t.status === 'skipped' && t.skipReason && <p className="skip-note">Claude skipped this: {t.skipReason}</p>}
          {t.summary ? <div className="summary md-box"><Markdown text={t.summary} /></div> : <p className="muted small">Claude didn't say anything at the end of this task.</p>}
          {t.log && <p className="muted small">Full record of this task: <code>{t.log}</code></p>}
        </details>
      ))}
    </div>
  );
}

/**
 * The progress bar of Claude's work while it runs: how many of the steps it planned are done, if all goes as it
 * expects (it may add steps when something unexpected comes up). Unfolds to the whole list of steps.
 */
function PlanProgress({ job }) {
  const p = planProgress(job);
  if (!p) return <p className="muted small plan-none">Claude hasn't written down its plan yet, so there is no progress bar for now.</p>;
  return (
    <details className="plan-progress">
      <summary title="Claude's plan: the steps it expects to take. Bugs and surprises can add steps, so this is a guide, not a promise. Click to see them all.">
        <span className="plan-bar" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label={p.label}>
          <span className="plan-fill" style={{ width: `${Math.round(p.fraction * 100)}%` }} />
        </span>
        <span className="plan-label">
          {/* The current step is said once: by the activity line under this one (and marked ▸ in the list below). */}
          {p.label}
        </span>
      </summary>
      <ol className="plan-steps">
        {p.steps.map((s, i) => (
          <li key={i} className={s.done ? 'done' : s.text === p.current ? 'now' : ''}>
            <span className="plan-mark">{s.done ? '✓' : s.text === p.current ? '▸' : '○'}</span>
            {s.text}
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * "Stop": end Claude's work on this branch now; what it did so far is kept, and it can be continued or started over.
 * Beside the chat in the card Claude works on (with its task and progress), as the quieter of the two.
 */
function StopTask({ branch, onStop, autopilotBuilds = false }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const ask = stopClaudeAsk(autopilotBuilds);
  const stop = async (choice = 'only') => {
    setBusy(true);
    try {
      await onStop(...stopClaudeArgs(branch, choice));
    } catch {
      setBusy(false); // (stopTask in App.jsx has told the person why)
    }
  };
  return (
    <>
      <button
        className="stop-task"
        disabled={busy}
        onClick={() => (ask.ask ? setAsking(true) : stop())}
        title={`Claude stops now. The work done so far is kept, and you can then let it carry on, or start the task over from another branch${ask.ask ? '. Autopilot is building this task, so you choose whether it stops too' : ''}`}
      >
        {busy ? 'Stopping…' : '■ Stop Claude'}
      </button>
      {asking && ask.ask && (
        <StopAsk ask={ask} onCancel={() => setAsking(false)}
                 onChoose={async (choice) => { setAsking(false); await stop(choice); }} />
      )}
    </>
  );
}

/**
 * In place of "Continue this task" while autopilot holds the task Claude's usage limit stopped on this branch: autopilot
 * carries it on here by itself when the limit resets, and "Carry on now" does what the same button in the task list's
 * paused note does (so the task is never started twice, see autopilotHolds).
 */
function HeldByAutopilot({ autopilot, onCarryOn }) {
  const [busy, setBusy] = useState(false);
  const until = autopilot?.pausedUntil ? new Date(autopilot.pausedUntil) : null;
  const carryOn = async () => {
    setBusy(true);
    try {
      await onCarryOn();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="continue-task held-by-autopilot">
      {until ? (
        <p className="small">
          Autopilot carries on here by itself at <b>{resetText(until)}</b>, when Claude's usage limit resets.{' · '}
          <button type="button" className="link" disabled={busy} onClick={carryOn} title="Carry on now instead of waiting (if the limit hasn't reset yet, autopilot pauses again)">
            {busy ? 'Carrying on…' : 'Carry on now'}
          </button>
        </p>
      ) : autopilot?.signedOut ? (
        <p className="small">
          Autopilot carries on here by itself once Claude is signed in again.{' · '}
          <button type="button" className="link" onClick={() => openSignIn(autopilot.signedOut)}>Sign in</button>
        </p>
      ) : (
        <p className="small">Autopilot carries on here by itself as soon as it has room for this task.</p>
      )}
      <p className="muted small">
        {until && <>Switched to another Claude account? Click Carry on now. If the limit is still used up, autopilot just pauses again. </>}
        To carry on by hand instead, stop autopilot first.
      </p>
    </div>
  );
}

/**
 * The ways to carry on work Claude didn't finish, in Claude's task card: one split button, [main way | ▾], whose main
 * part is the way that fits (see continueMain in usageStop.js), the others in its menu, each with a hint. For work
 * Claude's usage limit stopped it is a box that says once, first, on which account and when the limit resets: while
 * that account is still used up the main way is "Continue at 20:24 by itself" (another model shares the limit, so it
 * is only in the menu, said so), and another account is a link to Settings; when only one model's own limit ran out,
 * "Continue with another model…" leads. "With another model…" opens the model picker under the button, "Start over
 * from scratch…" (`canStartOver`) a small box that says what is thrown away and from which branch it starts again.
 */
function ContinueStopped({ job, branch, branches, defaultBranch, account, current, canPick, canStartOver, onContinue, onContinueLater, onRestart, onOpenSettings, onSelectBranch }) {
  const [open, setOpen] = useState(null); // null, 'model' or 'restart'
  const [busy, setBusy] = useState(false);
  const limit = stoppedByLimit(job);
  const signIn = stoppedBySignIn(job);
  const choice = limit ? continueChoice(job, account) : null;
  const main = continueMain(job, account);
  const doing = (fn) => async () => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const continueNow = doing(() => onContinue());
  const continueAtReset = doing(() => onContinueLater(main.at));
  const later = limit && job.continueAt ? resetWords(job.continueAt) : null;
  const on = account?.name ? ` on ${accountWords(account)}` : '';
  const continuedOn = !limit && job.continuedOn && (!branches || branches.some((b) => b.name === job.continuedOn)) ? job.continuedOn : null;
  // Only one model's own limit ran out (Claude's stop message named it): another model can carry on now, so it leads.
  const modelLeads = main.kind === 'later' && !!job.limitedModel && canPick;
  const pickModel = () => setOpen('model');
  const items = [];
  if (modelLeads) {
    items.push({ key: 'later', label: main.label, hint: 'Claude picks up the same conversation then, with the same model.', title: main.title, onClick: continueAtReset });
  }
  if (main.kind === 'later') {
    items.push({ key: 'now', label: '↻ Continue now', hint: 'Only if you raised your limit just now; otherwise Claude stops again at once.', onClick: continueNow });
  }
  if (canPick && !modelLeads) items.push({ key: 'model', label: 'With another model…', hint: anotherModelHint(job, choice), onClick: pickModel });
  if (canStartOver) {
    items.push({ key: 'restart', label: '⟲ Start over from scratch…', hint: 'Throws away the work on this branch so far and gives Claude the same task again, from a branch you pick.', onClick: () => setOpen('restart') });
  }
  const lead = main.kind === 'signin'
    ? { label: main.label, title: main.title, onClick: () => openSignIn(account) }
    : modelLeads
    ? { label: '↻ Continue with another model…', title: anotherModelHint(job, choice), onClick: pickModel }
    : main.kind === 'later'
      ? { label: main.label, title: main.title, onClick: continueAtReset }
      : { label: continuedOn ? '↻ Continue this task again' : main.label, title: main.title, onClick: continueNow };
  // Claude's own stop message ("You've hit your 5-hour limit") is said on hover rather than once more in the card.
  const said = limit && job.summary ? `Claude's message: ${job.summary}` : undefined;
  // (The model picker and the start-over box open under the box, at the card's full width.)
  return (
    <>
      <div className={`continue-task${limit || signIn ? ' out-of-usage-box' : ''}`} data-tour-stack>
        {limit && <p className="out-of-usage-text" title={said}><b>{usageStopText(job)}</b></p>}
        {signIn && <p className="out-of-usage-text"><b>{signedOutText(job)}</b></p>}
        {later && (
          <p className="small">
            Claude carries on here by itself at <b>{later}</b>{on}.{' · '}
            <button type="button" className="link" disabled={busy} onClick={doing(() => onContinueLater(null))}>Don't</button>
          </p>
        )}
        {main.kind === 'later' && (
          <p className="small">
            {modelLeads ? anotherModelNote(job, choice) : 'Other models share this limit.'}
            {onOpenSettings && <>{' '}To carry on now, <button type="button" className="link" onClick={onOpenSettings}>use another account (Settings)</button>.</>}
          </p>
        )}
        {continuedOn && (
          <p className="small">
            Already continued on{' '}
            <button type="button" className="link" onClick={() => onSelectBranch(continuedOn)}>{continuedOn}</button>
          </p>
        )}
        <SplitButton wide primary={!open} disabled={busy} label={busy ? 'Starting…' : lead.label} title={lead.title} onClick={lead.onClick}
                     items={items} menuLabel="Other ways to carry on" />
        {job.continueError && <p className="problem small">It couldn't carry on by itself: {job.continueError}</p>}
      </div>
        {open === 'model' && (
          <ContinueWithModel key={job.id} current={current} limited={job.limitedModel ?? null} disabled={busy}
                             warning={main.kind === 'later' && !job.limitedModel ? anotherModelHint(job, choice) : null}
                             onClose={() => setOpen(null)}
                             onContinue={async (m) => { setBusy(true); try { await onContinue(m); } finally { setBusy(false); } }} />
        )}
        {open === 'restart' && (
          <StartOver job={job} branch={branch} branches={branches} defaultBranch={defaultBranch} onRestart={onRestart} onClose={() => setOpen(null)} />
        )}
    </>
  );
}

/**
 * "Start over from scratch…" from the Continue menu: throw away this unfinished work and give Claude the same task
 * again on this branch, starting from the branch picked (the main line to begin with), e.g. when it was started from
 * the wrong branch by mistake. Says plainly what goes before the button that does it.
 */
function StartOver({ job, branch, branches, defaultBranch, onRestart, onClose }) {
  const choices = [...new Set([defaultBranch, ...(branches ?? []).map((b) => b.name)].filter((n) => n && n !== branch))];
  const [from, setFrom] = useState(choices.includes(defaultBranch) ? defaultBranch : choices[0]);
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await onRestart(branch, from);
    } finally {
      setBusy(false);
    }
  };
  if (!choices.length) return null;
  return (
    <div className="continue-model start-over">
      <p className="small">
        The work on <b>{branch}</b> so far is thrown away, and Claude gets the same task again from scratch, starting from:
      </p>
      <div className="restart-row">
        <select value={from} onChange={(e) => setFrom(e.target.value)} disabled={busy} aria-label="Branch to start the task from">
          {choices.map((n) => <option key={n} value={n}>{n}{n === job.base ? ' (where it started)' : ''}</option>)}
        </select>
      </div>
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose} disabled={busy}>Keep this work</button>
        <button type="button" className="danger" onClick={start} disabled={busy || !from}
                title={`Throws away the commits Claude made on ${branch} and starts the task again from ${from}`}>
          {busy ? 'Starting…' : `⟲ Start over from ${from}`}
        </button>
      </div>
    </div>
  );
}

// What a PR from someone else's fork is, in its panel's hover text (it used to be a note under the header).
const FORK_PR_HINT = "It isn't one of your branches, so you can't build on it or merge it here. You can look at it, have Claude review it, and accept it on GitHub if you like it.";

/**
 * A PR from someone else's fork of the project (drawn as a faint line from space): what it is, who sent it, a link
 * to GitHub and Claude's review. It isn't one of the person's branches, so nothing here builds on it or merges it.
 */
function ForkPrPanel({ pr, state, onClose, onReview }) {
  const who = pr.author ?? pr.owner ?? 'Someone';
  return (
    <Window as="aside" className="panel" id="side-panel" layer="panel" restoreKey={`fork-pr-${pr.number}`} onClose={onClose}>
      <PanelHead title={`PR #${pr.number}: ${pr.title || 'untitled'}`}
                 chip={<div className="chip fork-pr" title={FORK_PR_HINT}>From {forkName(pr)}</div>} />
      <p className="muted small">
        <b>{who}</b> suggested this change from their own fork of the project on GitHub
        {pr.base ? <>, to go into <b>{pr.base}</b></> : null}. Its work started from the point on{' '}
        <b>{state.defaultBranch}</b> where its row leaves that line.
      </p>
      <section className="side-card">
        <h3>Look at it</h3>
        <div className="card-row" data-tour-stack>
          <button className="primary" onClick={() => onReview({ number: pr.number, title: pr.title, branch: pr.branch, base: pr.base })}
                  title={`Claude reads the change and says how it fits the project and what looks risky. Nothing is changed or posted. ${FORK_PR_HINT}`}>
            Review with Claude
          </button>
          {pr.url && (
            <a className="button-like fork-pr-link" href={pr.url} target="_blank" rel="noreferrer"
               title="Look at it on GitHub, where it can be accepted">
              Open PR #{pr.number} on GitHub ↗
            </a>
          )}
        </div>
      </section>
      <section className="side-card side-picture">
        <h3>In the picture</h3>
        <div className="card-row" data-tour-stack>
          <button onClick={() => { saveShowForkPrs(false); onClose(); }}
                  title="Stops drawing the rows for PRs from other people's forks. You can turn them back on in Settings, under Look.">
            Hide these rows
          </button>
        </div>
      </section>
      <section className="side-card">
        <h3>Details</h3>
        <p className="small">
          From: {forkName(pr)}{pr.branch ? <> (their branch <b>{pr.branch}</b>)</> : null}
          {pr.sha ? <><br />Newest change: <code>{pr.sha.slice(0, 7)}</code></> : null}
        </p>
      </section>
    </Window>
  );
}

/**
 * "Review this work ▾": a full-width split button (see SplitButton.jsx). The main part opens the review from the top;
 * the menu's "Go straight to the diff" opens it at its last step, every changed file with its changed lines. (The
 * review view loads in one piece, so the diff does not show sooner than the rest: that is why it is a menu entry and
 * not a plain shortcut.) The whole button is greyed out, with the reason beside it, when the branch is already in the
 * main line but no merge shows what it brought in (`details.unreviewable`, from GET /api/details), so the view would be
 * empty; or while Claude works on the branch (`running`), as the work is still changing.
 */
function ReviewButton({ branch, details, running = false, onReviewBranch }) {
  const why = (details?.branch === branch ? details.unreviewable : null) || (running ? REVIEW_WAIT : null);
  const since = (details?.branch === branch && details.comparedTo) || 'the main line';
  return (
    <WaitGroup reason={why} className="review-unavailable">
      <SplitButton wide primary={false} disabled={!!why} label="◇ Review this work" onClick={() => onReviewBranch(branch)}
                   title={why || "Go through this branch's work step by step: what was asked, which parts of the project it changes, where to look closely, and the changed lines"}
                   menuLabel="Other ways to review"
                   items={[{ key: 'diffs', label: 'Go straight to the diff', title: `Every file this branch changed since ${since}, each opening its changed lines`,
                             onClick: () => onReviewBranch(branch, 'diffs') }]} />
    </WaitGroup>
  );
}

/**
 * What changed: the branch's commits since the main line (on the main line itself, its recent ones); the changed files
 * are in the review view (the "Review this work" button's "Go straight to the diff"), not listed here. With `fold`,
 * only the first few show (see foldCommits) and "Show N more" unfolds the rest; `heading`: a small heading of its own,
 * as inside "Check the work".
 */
export function ChangesList({ details, fold = false, heading = false }) {
  const [all, setAll] = useState(false);
  const { first, rest } = fold ? foldCommits(details.commits) : { first: details.commits, rest: [] };
  const shown = all ? details.commits : first;
  return (
    <div className="side-changes">
      {heading && <h4>{details.comparedTo ? `Changes since ${details.comparedTo}` : 'Recent changes'}</h4>}
      {details.commits.length === 0 && <p className="muted small">No changes yet.</p>}
      <ul className="commits">
        {shown.map((c) => (
          <li key={c.sha} title={`Commit ${c.sha}`}>{c.subject} <span className="muted">· {c.when}</span></li>
        ))}
      </ul>
      {rest.length > 0 && (
        <button type="button" className="link small commits-more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? 'Show fewer' : `Show ${rest.length} more commits`}
        </button>
      )}
    </div>
  );
}

function RemotePanel({ remote, state, prLink, prLine, details, onClose, onNewBranch, onReviewBranch, onCodeSpace, onTry, onReviewPr, onFixPrClash, onGetNewest, onBringIn }) {
  const [fixing, setFixing] = useState(false);
  const vs = state.remoteVsDefault?.[remote.name];
  const cmp = state.remoteVsLocal?.[remote.name];
  // The branch of the same name here is only behind this copy: it can simply take it.
  const behindHere = cmp?.local && newerRemoteCopy(cmp.local, state.remoteVsLocal, remote.remote) === remote.name ? cmp.local : null;
  const def = state.defaultBranch;
  // Claude can fix the PR's clash in a branch of its own (not when the branch here must first take GitHub's newest version).
  const canFixClash = !!(prLink?.conflict && onFixPrClash && !behindHere && !(vs?.status === 'conflict' && vs.unrelated && prLink.base === def));
  return (
    <Window as="aside" className="panel" id="side-panel" layer="panel" restoreKey={remote.name} onClose={onClose}>
      <PanelHead title={remote.name} chip={<div className="chip remote" title="Nothing you do here changes the remote.">On GitHub ({remote.remote})</div>} />
      <p className="muted small">
        This is the branch <b>{remote.branch}</b> as it was on GitHub when it was last downloaded.
      </p>

      {behindHere && onGetNewest && (
        <NewerOnRemote branch={behindHere} remoteName={remote.name} ahead={cmp.ahead} github={!!state.repo.github}
                       busy={state.jobs?.[behindHere]?.status === 'running'} onGetNewest={onGetNewest} fromRemote />
      )}
      <section className="side-card">
        <h3>Work with it</h3>
        <div className="card-row" data-tour-stack>
          <button className={behindHere && onGetNewest ? '' : 'primary'} onClick={() => onNewBranch(remote.name)}
                  title="Start a new branch here from this branch as it is on GitHub">
            ＋ New branch from here
          </button>
          {onCodeSpace && (
            <button className="codespace-button" onClick={() => onCodeSpace(remote.name)} title={CODE_SPACE_TITLE}>
              ✦ View in Code Space
            </button>
          )}
        </div>
        {remote.name !== `origin/${state.defaultBranch}` && (
          <div className="card-row" data-tour-stack>
            <ReviewButton branch={remote.name} details={details} onReviewBranch={onReviewBranch} />
          </div>
        )}
        {remote.name !== `origin/${state.defaultBranch}` && (
          <div className="card-row" data-tour-stack>
            <TryButton branch={remote.name} state={state} remote onTry={onTry} />
          </div>
        )}
      </section>

      <section className="side-card">
        <h3>Compared with your branches here</h3>
        {!cmp?.local && <p>There is no branch called <b>{remote.branch}</b> here; it exists only on GitHub.</p>}
        {cmp?.local && !cmp.ahead && !cmp.behind && <p>Exactly the same as <b>{cmp.local}</b> here.</p>}
        {cmp?.local && cmp.ahead > 0 && !cmp.behind && (
          <p>
            Has {plural(cmp.ahead, 'commit', 'commits')} that <b>{cmp.local}</b> here doesn't have yet.
            {behindHere && onGetNewest ? <> <b>{cmp.local}</b> here can simply take them (see above).</> : <> Drag its end-dot onto <b>{cmp.local}</b> to bring them in.</>}
          </p>
        )}
        {cmp?.local && !cmp.ahead && cmp.behind > 0 && (
          <p><b>{cmp.local}</b> here has {plural(cmp.behind, 'commit', 'commits')} that are not on GitHub yet.</p>
        )}
        {cmp?.local && cmp.ahead > 0 && cmp.behind > 0 && (
          <>
            <p>Both have changed: {plural(cmp.ahead, 'commit', 'commits')} only on GitHub, {plural(cmp.behind, 'commit', 'commits')} only in <b>{cmp.local}</b> here.</p>
            {onBringIn && remote.remote === 'origin' && cmp.local === remote.branch && (
              <BringInRemote branch={cmp.local} remoteName={remote.name} github={!!state.repo.github} compact
                             busy={state.jobs?.[cmp.local]?.status === 'running'} onBringIn={onBringIn} />
            )}
          </>
        )}
        {vs?.status === 'merged' && <p>Everything in it is already in <b>{def}</b>.</p>}
        {vs?.status === 'clean' && !(onBringIn && remote.remote === 'origin' && cmp?.local === def && cmp.ahead > 0 && cmp.behind > 0) && (
          <p>Can be brought into <b>{def}</b> cleanly: drag its end-dot onto <b>{def}</b>.</p>
        )}
        {vs?.status === 'conflict' && vs.unrelated && <p>Can't be brought into <b>{def}</b>: the two have no history in common.</p>}
        {vs?.status === 'conflict' && !vs.unrelated && (
          <>
            <p>{vs.unresolved ? <>Has clashes that were never fully sorted out in:</> : <>Would clash with <b>{def}</b> in:</>}</p>
            <ul className="files">{vs.files.map((f) => <li key={f}>{f}</li>)}</ul>
          </>
        )}
      </section>

      {prLink && (
        <section className="side-card">
          <h3>PR #{prLink.number} into {prLink.base}</h3>
          {prLink.conflict ? (
            <p className="error">
              {vs?.status === 'conflict' && prLink.base === def
                ? <>Clashes with <b>{prLink.base}</b> (see above), so it can't be accepted as it is.</>
                : <>GitHub says it clashes with <b>{prLink.base}</b>, so it can't be accepted as it is.</>}
            </p>
          ) : prLink.githubSays === 'clean' || (prLink.base === def && vs && vs.status !== 'conflict') ? (
            <p>Can go in without clashes once it is accepted on GitHub.</p>
          ) : (
            <p className="muted">Not known yet whether it clashes with <b>{prLink.base}</b>; GitHub is asked again shortly.</p>
          )}
          {prLink.conflict && behindHere && (
            <p className="muted small">
              Get the newest version into <b>{behindHere}</b> first (above); Claude can then sort out the clash there.
            </p>
          )}
          {(canFixClash || onReviewPr) && (
            <div className="card-row" data-tour-stack>
              {canFixClash && (
                <button disabled={fixing}
                        title={`Claude makes a branch here from this PR's work, brings the newest ${prLink.base} into it and sorts out the clash. You then check the result and press "Send the newest changes"; nothing is sent by itself.`}
                        onClick={async () => {
                          setFixing(true);
                          try {
                            await onFixPrClash({ number: prLink.number, branch: null });
                          } finally {
                            setFixing(false);
                          }
                        }}>
                  {fixing ? 'Starting…' : 'Fix the clash with Claude'}
                </button>
              )}
              {onReviewPr && (
                <button onClick={() => onReviewPr({ number: prLink.number, title: prLink.title, branch: prLink.branch, base: prLink.base })}
                        title="See what the PR changes, have Claude review how it fits the project, read and write comments">
                  Review
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {details && (
        <section className="side-card">
          <h3>{details.comparedTo ? `Changes not in ${details.comparedTo}` : 'Recent changes'}</h3>
          {details.commits.length === 0 && <p className="muted">None.</p>}
          <ul className="commits">
            {details.commits.map((c) => (
              <li key={c.sha} title={`Commit ${c.sha}`}>{c.subject} <span className="muted">· {c.when}</span></li>
            ))}
          </ul>
        </section>
      )}

      {prLink && prLine && (
        <section className="side-card side-picture">
          <h3>In the picture</h3>
          <PrLineChoice link={prLink} prLine={prLine} inCard />
        </section>
      )}
    </Window>
  );
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The dashed line of a branch's open PR in the picture: hide just this one (or show it again once hidden), or stop
 * drawing all PR lines. In the branch panel it is the "In the picture" card near the end (`inCard`); in a GitHub
 * copy's panel, the last line. `prLine`: { hidden(link), onHide(link), onShow(link), onHideAll() }, or null while PR lines
 * are turned off in Settings (then there is nothing here).
 */
function PrLineChoice({ link, prLine, inCard = false }) {
  if (!link || !prLine) return null;
  const hidden = prLine.hidden(link);
  // (In the branch panel's "In the picture" card the heading already says where the line is.)
  const where = inCard ? '' : ' in the picture';
  return (
    <p className="muted small pr-line-choice">
      {hidden ? `PR #${link.number}'s dashed line is hidden${inCard ? '' : ' from the picture'}. ` : `PR #${link.number}'s dashed line${where}: `}
      {hidden ? (
        <button className="link" onClick={() => prLine.onShow(link)} title="Draw this PR's dashed line again">Show it again</button>
      ) : (
        <button className="link" onClick={() => prLine.onHide(link)}
                title="Stop drawing this PR's dashed line. The PR itself stays as it is; you can show the line again here or in Settings.">
          Hide this line
        </button>
      )}
      {' · '}
      <button className="link" onClick={prLine.onHideAll}
              title="Stops drawing the dashed lines for all open PRs. You can turn them back on in Settings, under Look.">
        Hide all PR lines
      </button>
    </p>
  );
}

/** One row of the "On these branches" card: the branch (opens its panel) and how far it has moved on since. */
function CommitBranchRow({ b, onSelectBranch }) {
  return (
    <li>
      <button className="link" onClick={() => onSelectBranch(b.name)}>{b.name}</button>
      <span className="muted"> · {b.newer ? `${plural(b.newer, 'newer commit', 'newer commits')} after this` : 'this is its newest commit'}</span>
    </li>
  );
}

/**
 * The branches that contain a commit: the main line first, then unmerged branches (at most 5); branches already merged
 * into the main line and the rest fold behind "Show all N".
 */
function CommitBranchList({ branches, main, onSelectBranch }) {
  const [all, setAll] = useState(false);
  const { mainRow, shown, hidden, total, title } = commitBranchList(branches, main);
  return (
    <>
      <ul className="commit-branches">
        {mainRow && <CommitBranchRow b={mainRow} onSelectBranch={onSelectBranch} />}
        {shown.map((b) => <CommitBranchRow key={b.name} b={b} onSelectBranch={onSelectBranch} />)}
        {all && hidden.map((b) => <CommitBranchRow key={b.name} b={b} onSelectBranch={onSelectBranch} />)}
      </ul>
      {hidden.length > 0 && (
        <button type="button" className="link small commit-branches-more" onClick={() => setAll((v) => !v)} title={all ? undefined : title} aria-expanded={all}>
          {all ? 'Show fewer' : `Show all ${total}`}
        </button>
      )}
    </>
  );
}

/**
 * Looking at one commit (what clicking a commit dot shows). Making a branch from it is a deliberate second step,
 * with a note when the commit is an older point and newer work exists on top of it.
 */
function CommitPanel({ sha, state, onClose, onNewBranch, onSelectBranch, onRollback, onFixRelease }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let stale = false;
    setInfo(null);
    setError(null);
    api(`/api/commit?sha=${encodeURIComponent(sha)}`)
      .then((d) => !stale && setInfo(d))
      .catch((err) => !stale && setError(err.message));
    return () => {
      stale = true;
    };
  }, [sha]);

  const fallback = state.commits?.find((c) => c.sha === sha);
  const releasesHere = (state.releases ?? []).filter((r) => r.sha === sha);
  const subject = info?.subject ?? fallback?.subject ?? '';
  const tipOf = info?.branches.filter((b) => b.newer === 0) ?? [];
  const nearest = info?.branches.find((b) => b.newer > 0 && b.name === state.defaultBranch) ?? info?.branches.find((b) => b.newer > 0);
  // Branches this commit is an older point of, which can be rolled back to it (the main line first).
  const rollable = (info?.branches ?? [])
    .filter((b) => b.newer > 0)
    .sort((a, b) => (b.name === state.defaultBranch) - (a.name === state.defaultBranch));
  return (
    <Window as="aside" className="panel" id="side-panel" layer="panel" restoreKey={sha} onClose={onClose}>
      <PanelHead title={subject || sha.slice(0, 7)} className="branch-name commit-title" chip={<div className="chip commit-chip">Commit {sha.slice(0, 7)}</div>} />
      {error && <p className="error small">Couldn't load this commit: {error}</p>}
      {info && (
        <>
          <p className="muted small">
            by {info.author} · {info.when} · {new Date(info.time * 1000).toLocaleString()}
            {info.parents.length > 1 && ' · joins two lines of work (a merge)'}
          </p>
          {info.body && <pre className="commit-body">{info.body}</pre>}

          {state.combined?.some((c) => c.commit === sha) && <CombinedStep sha={sha} state={state} onSelectBranch={onSelectBranch} />}

          <section className="side-card">
            <h3>On these branches</h3>
            {info.branches.length === 0 && (
              <>
                <p className="muted">{notOnBranchText(info.remoteBranches, state.repo?.github ? 'GitHub' : info.remote || 'the remote')}</p>
                {info.remoteBranches?.length > 0 && (
                  <ul className="commit-branches">
                    {info.remoteBranches.map((name) => <li key={name}>{name}</li>)}
                  </ul>
                )}
              </>
            )}
            {info.branches.length > 0 && <CommitBranchList key={info.sha} branches={info.branches} main={info.main ?? state.defaultBranch} onSelectBranch={onSelectBranch} />}
          </section>

          {info.diffstat && (
            <section className="side-card">
              <h3>What it changed</h3>
              <pre className="diffstat">{info.diffstat}</pre>
            </section>
          )}

          <section className="side-card from-commit">
            <h3>Build on it</h3>
            {tipOf.length === 0 && nearest && !releasesHere.length && (
              <p className="muted small">
                This is an older point: <b>{nearest.name}</b> has {plural(nearest.newer, 'newer commit', 'newer commits')}. A new
                branch from here starts from the code as it was back then. Usually you want to start from{' '}
                <button className="link" onClick={() => onSelectBranch(nearest.name)}>{nearest.name}</button> instead.
              </p>
            )}
            <div className="card-row" data-tour-stack>
              {onFixRelease && releasesHere.map((r) => (
                <button key={r.name} className="primary" onClick={() => onFixRelease({ name: r.name, sha: info.sha })}
                        title={`Start a branch from ${r.name} as it was released, to fix it without the work that came after it`}>
                  🔧 Fix {r.name}…
                </button>
              ))}
              <button onClick={() => onNewBranch({ sha: info.sha, subject: info.subject, newer: tipOf.length ? null : nearest })}
                      title={releasesHere.length
                        ? `Start an ordinary branch from the code as it was at this commit. To make a fix to ${releasesHere.length === 1 ? `release ${releasesHere[0].name}` : 'a release'}, use "Fix …" instead.`
                        : 'Start a new branch from the code as it was at this commit'}>
                ＋ New branch from this commit…
              </button>
            </div>
          </section>

          <ReleaseSection sha={info.sha} subject={info.subject} state={state}
                          onMainLine={info.branches.some((b) => b.name === state.defaultBranch)} />

          {rollable.length > 0 && (
            <section className="side-card rollback">
              <h3>Go back to this point</h3>
              <div className="card-row" data-tour-stack>
                {rollable.map((b) => (
                  <button key={b.name} onClick={() => onRollback({ branch: b.name, sha: info.sha, subject: info.subject })}
                          title={`Puts ${b.name} back the way it was at this commit, undoing the work that came after it. You'll see exactly what would be undone before anything changes.`}>
                    ↶ Roll {b.name} back to here…
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {!info && !error && <p className="muted">Loading…</p>}
    </Window>
  );
}

/**
 * A step that holds a whole branch combined into one (see joinMethod.js): which branch it came from, and that
 * branch's original steps, while git still has them (the branch itself can be opened when it is still there).
 */
function CombinedStep({ sha, state, onSelectBranch }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let stale = false;
    api(`/api/combined?sha=${encodeURIComponent(sha)}`).then((d) => !stale && setData(d)).catch(() => !stale && setData(null));
    return () => {
      stale = true;
    };
  }, [sha]);
  const mark = state.combined.find((c) => c.commit === sha);
  const r = data?.record ?? mark;
  const steps = data?.steps ?? null;
  // A PR from someone else's fork of the project is remembered as "owner:branch": no branch here goes by that name.
  const elsewhere = r.branch.includes(':');
  return (
    <section className="side-card combined-step">
      <h3>Squashed from a branch</h3>
      <p>
        This commit holds the work of <b>{r.branch}</b>
        {r.steps > 1 ? `, squashed from its ${r.steps} commits` : ''}
        {r.pr ? ` (accepted on GitHub as PR #${r.pr})` : ''}.
      </p>
      {data?.branchHere === 'same' && (
        <div className="card-row" data-tour-stack>
          <button onClick={() => onSelectBranch(r.branch)} title="Open the branch, with its own commits, as they were before they were squashed">
            Show {r.branch} and its commits
          </button>
        </div>
      )}
      {data?.branchHere === 'moved' && (
        <p className="muted small">
          <button className="link" onClick={() => onSelectBranch(r.branch)}>{r.branch}</button> has new work since it was squashed.
        </p>
      )}
      {steps?.length > 0 && (
        <>
          <p className="muted small combined-steps">Its original commits{data?.branchHere ? '' : elsewhere ? ' (the branch is in someone else\'s fork of the project)' : ' (the branch itself has been removed)'}:</p>
          <ul className="commits">
            {steps.map((c) => (
              <li key={c.sha} title={`Commit ${c.sha}`}>{c.subject} <span className="muted">· {c.when}</span></li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// How the main line compares with its shared copy (GitHub), with a button to send it there.
function SharedCopy({ branch, cmp, sending, onSend }) {
  const where = cmp.label;
  const remoteName = `${cmp.remote}/${branch}`;
  const canSend = cmp.missing || cmp.ahead > 0;
  return (
    <section className="side-card shared-copy">
      <h3>On {where}</h3>
      {cmp.missing && <p>{where} doesn't have a copy of <b>{branch}</b> yet (or it hasn't been downloaded here).</p>}
      {!cmp.missing && !cmp.ahead && !cmp.behind && <p className="muted">Same as on {where}. Nothing to send.</p>}
      {cmp.ahead > 0 && <p>Has {plural(cmp.ahead, 'commit', 'commits')} that {where} doesn't have yet.</p>}
      {cmp.behind > 0 && (
        <p>
          {where} has {plural(cmp.behind, 'commit', 'commits')} that aren't here. Bring them in first with{' '}
          <b>{cmp.ahead > 0 ? bringInWords(where === 'GitHub') : `Get the newest version from ${where}`}</b> at the top of
          this panel (or drag the end-dot of <b>{remoteName}</b> onto <b>{branch}</b>).
        </p>
      )}
      {canSend && (
        <div className="card-row" data-tour-stack>
          <button className={cmp.behind > 0 ? '' : 'primary'} onClick={onSend} disabled={sending}
                  title={`Send ${branch} to ${where} so its copy there matches this one. Nothing there is overwritten.`}>
            {sending ? `Sending to ${where}…` : `⇪ Send ${branch} to ${where}`}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * A branch's own copy on GitHub (or another shared copy), sent without a PR: to keep it there, carry on from another
 * computer or show it to someone, without proposing it for the main line. A small extra at the end of the "Into main"
 * card: one state line at most and a small button, its explanation (and who will see it) on hover. Nothing to offer when an open PR already carries the branch ("Send the newest
 * changes"), when its work is in the main line already, or when only the copy there is newer (the panel's top offers to
 * take that). `cmp` (from the branch's details) is as of the last download from GitHub, so the part asks GitHub what it
 * has of the branch now (and who can see the project there) before offering to send it.
 */
export function BranchCopy({ branch, cmp, state, onSend }) {
  const [sending, setSending] = useState(false);
  // What GitHub has of the branch now: { branch, key, shared, visibility }, null until asked.
  const [checked, setChecked] = useState(null);
  const key = cmp ? `${cmp.missing}/${cmp.ahead}/${cmp.behind}` : null;
  const skip = !cmp || state.customisation?.isCustomisation;
  useEffect(() => {
    if (skip) return undefined;
    let stale = false;
    api('/api/branch-copy', { branch })
      .then((res) => !stale && setChecked({ branch, key, shared: res.shared?.checked ? res.shared : null, visibility: res.visibility ?? null }))
      .catch(() => !stale && setChecked({ branch, key, shared: null, visibility: null }));
    return () => {
      stale = true;
    };
  }, [branch, key, skip]);
  if (skip) return null;
  if (state.prs?.[branch]?.state === 'open') return null;
  if (state.vsDefault?.[branch]?.status === 'merged') return null;
  const asked = checked?.branch === branch ? checked : null;
  // GitHub's answer, unless the branch changed here (or was sent) since: then the details are newer.
  const fresh = asked?.key === key && asked.shared ? asked.shared : cmp;
  const where = fresh.label;
  if (!fresh.missing && fresh.ahead === 0) {
    // Only behind: "Newer version on GitHub" at the top covers that.
    return fresh.behind > 0 ? null : <p className="muted small branch-copy">{where} has the same copy of this branch.</p>;
  }
  if (fresh.behind > 0) {
    return (
      <p className="muted small branch-copy"
         title={`This branch and its copy on ${where} each have changes the other doesn't, so it can't be sent as it is. You can also drag the end-dot of ${fresh.remote}/${branch} onto ${branch}.`}>
        Changed here and on {where}: press <b>{bringInWords(where === 'GitHub')}</b> at the top before sending it.
      </p>
    );
  }
  const send = async () => {
    setSending(true);
    try {
      const res = await onSend();
      if (res) setChecked((c) => (c?.branch === branch ? { ...c, key: `${res.missing}/${res.ahead}/${res.behind}`, shared: res } : c));
    } finally {
      setSending(false);
    }
  };
  const what = fresh.missing
    ? `${where} doesn't have this branch yet. Sending it keeps a copy there, to carry on from another computer or to show someone`
    : `Send the ${plural(fresh.ahead, 'commit', 'commits')} ${where}'s copy of this branch doesn't have yet; nothing there is overwritten`;
  return (
    <div className="branch-copy">
      <button className="small branch-copy-send" onClick={send} disabled={sending || !asked}
              title={`${what}. Unlike "Create a PR…", no PR is opened: nobody is asked to review it and it doesn't go into ${state.defaultBranch}. ${whoSeesText(asked?.visibility, where)}`}>
        {sending
          ? `Sending to ${where}…`
          : !asked
            ? `Checking ${where}…`
            : fresh.missing ? `⇪ Send to ${where} without a PR` : `⇪ Send ${plural(fresh.ahead, 'new commit', 'new commits')} to ${where}`}
      </button>
    </div>
  );
}

/** Who will see a branch sent to `where`, in a sentence, for the send button's hover text. */
function whoSeesText(visibility, where) {
  if (visibility === 'public') return `This project is public on ${where}: once sent, anyone on the internet can see this branch there.`;
  return visibility === 'private'
    ? `This project is private on ${where}: only people who can see the project there will see this branch.`
    : `Once sent, everyone who can see the project on ${where} can see this branch there.`;
}

const PR_STATE_TEXT = { open: 'waiting to be accepted', merged: 'accepted', closed: 'closed without being accepted' };

/**
 * A branch here that is only behind its copy on GitHub (newer changes were sent there from another copy of the
 * project): says so and offers to take that newest version. Nothing here is lost, since the branch here has no changes
 * of its own that the copy lacks; the server refuses if that changed meanwhile or the branch's folder has unsaved edits.
 */
function NewerOnRemote({ branch, remoteName, ahead, github, busy, fromRemote = false, onGetNewest }) {
  const [working, setWorking] = useState(false);
  const where = github ? 'GitHub' : 'the shared copy';
  const get = async () => {
    setWorking(true);
    try {
      await onGetNewest(branch);
    } finally {
      setWorking(false);
    }
  };
  return (
    <section className="side-card newer-on-remote">
      <h3>Newer version on {where}</h3>
      <p>
        {fromRemote ? <>This is newer than <b>{branch}</b> here: it</> : <>{github ? 'GitHub' : 'The shared copy'}'s <b>{remoteName}</b></>}{' '}
        has {plural(ahead, 'commit', 'commits')} that <b>{branch}</b> here doesn't have yet (made in another copy of the
        project), and <b>{branch}</b> here has nothing of its own that is missing there.
      </p>
      <div className="card-row" data-tour-stack>
        <button className="primary" onClick={get} disabled={working || busy}
                title={busy
                  ? 'Wait for Claude to finish this branch first'
                  : `Bring ${branch} here up to date with ${where}. It only adds those changes; nothing here is lost, and afterwards the picture shows one line for it again.`}>
          {working ? 'Getting it…' : `⤓ Get the newest version from ${where}`}
        </button>
      </div>
    </section>
  );
}

/** The button's words (keep in step with bringInWords in server/publish.js, which the sending advice names). */
const bringInWords = (github) => (github ? "Bring in GitHub's changes" : "Bring in the shared copy's changes");

/**
 * A branch here and its copy on GitHub have both changed (`theirs`: changes only there, `ours`: only here). One button
 * downloads GitHub's newest version, checks whether the two fit together, and only then adds GitHub's changes to the
 * branch here (POST /branches/bring-in-remote); when they would clash nothing changes and "These branches clash" opens.
 * `compact`: inside the GitHub copy's own panel, under its comparison (no heading or counts of its own).
 * `done` (the server's answer after it went in, while the result isn't on GitHub yet): says so, and offers sending it
 * there, which always stays a separate press.
 */
function BringInRemote({ branch, remoteName, theirs, ours, github, busy, compact = false, done = null, onBringIn, onSend }) {
  const [working, setWorking] = useState(false);
  const where = github ? 'GitHub' : 'the shared copy';
  const press = (fn) => async () => {
    setWorking(true);
    try {
      await fn();
    } finally {
      setWorking(false);
    }
  };
  const waitTitle = busy ? 'Wait for Claude to finish this branch first' : undefined;
  const Where = where === 'GitHub' ? 'GitHub' : 'The shared copy';
  if (done) {
    return (
      <section className="side-card bring-in-remote done">
        <h3>{Where}'s changes are in</h3>
        <p>{done.message} <b>{branch}</b> here now has your changes and {where}'s; {where} doesn't have them together yet.</p>
        {onSend && (
          <div className="card-row" data-tour-stack>
            <button className="primary" onClick={press(onSend)} disabled={working || busy} title={waitTitle ?? `Send ${branch} to ${where}; nothing there is overwritten`}>
              {working ? 'Sending…' : `⤒ Send ${branch} to ${where}`}
            </button>
          </div>
        )}
      </section>
    );
  }
  const how = `Gets ${where}'s newest version and first checks whether it fits together with ${branch} here. If it does, ${where}'s changes are added to ${branch}; nothing of yours is lost or redone. If they clash, nothing is changed and Claude can sort it out. Nothing is sent to ${where} until you press Send.`;
  const button = (
    <button className={compact ? 'bring-in-button' : 'primary bring-in-button'} onClick={press(() => onBringIn(branch))} disabled={working || busy}
            title={waitTitle ?? `${how} (Adds ${where}'s newest changes to ${branch} here, if the two fit together.)`}>
      {working ? 'Bringing them in…' : `⇣ ${bringInWords(github)}`}
    </button>
  );
  if (compact) return <div className="bring-in-remote compact"><div className="card-row" data-tour-stack>{button}</div></div>;
  return (
    <section className="side-card bring-in-remote">
      <h3>Changed here and on {where}</h3>
      <p>
        <b>{branch}</b> here and {where}'s copy (<b>{remoteName}</b>) have both changed: {plural(theirs, 'commit', 'commits')}{' '}
        only on {where}, {plural(ours, 'commit', 'commits')} only here.
      </p>
      <div className="card-row" data-tour-stack>{button}</div>
    </section>
  );
}

/**
 * The branch's open PR (`pr`), high up in the panel: how it stands here and on GitHub, its clash if it can't be accepted
 * any more, and its buttons in one row: sending the newest changes, asking GitHub now, its review, and merging here
 * without the PR (`mergeHere`, a quieter second way in, with `askAgain` under it). While Claude works (`busy`) nothing
 * that would clash with the run is offered.
 */
function PullRequest({ branch, pr, githubPr = null, canCreate = true, head, defaultBranch, update, busy, clash, cleanHere = false, behindRemote = false, mergeHere = null, askAgain = null, onCatchUp, onCreate, onSend, onCheck, onFollow, onReview }) {
  const [working, setWorking] = useState(false);
  const run = (fn) => async () => {
    setWorking(true);
    try {
      await fn();
    } finally {
      setWorking(false);
    }
  };
  // (A branch here that is only behind GitHub's copy has nothing newer to send: GitHub has more than it.)
  const newer = !behindRemote && head && pr.headSha && head !== pr.headSha;
  const runningHere = update?.branch === branch;
  // What GitHub's list says about it (review, checks, clashes), as the GitHub window shows it, each said once: "no
  // clashes" is left out when the header's chip already says the branch merges cleanly (`cleanHere`), and the PR's own
  // state ("waiting to be accepted") only shows while GitHub's list hasn't said more.
  const onGithub = prStatus(githubPr, pr.base ?? defaultBranch, { cleanHere });
  const fixWords = `Claude brings the newest ${clash?.against ?? defaultBranch} into this branch and sorts out the clash. You then check the result`
    + (!(pr.fromFork || !pr.remote) ? ' and press "Send the newest changes"' : canCreate ? ' and make a new PR from this branch' : '')
    + '; nothing is sent by itself.';
  return (
    <section className="side-card pr">
      <h3>Proposed change</h3>
      <p>
        <a href={pr.url} target="_blank" rel="noreferrer">PR #{pr.number}</a>
        {pr.title && <> · {pr.title}</>}
        {!onGithub && <><br /><span className={`pr-state ${pr.state}`}>{PR_STATE_TEXT[pr.state]}</span></>}
      </p>
      {onGithub && (
        <p className="pr-github-status" title="How the PR stands on GitHub, as GitHub's list of PRs shows it">
          <span className="pr-github-where">On GitHub:</span>{' '}
          <i className={`gh-dot stage-pr-${onGithub.stage}`} aria-hidden="true" /> <b>{onGithub.label}</b>
          {onGithub.parts.map((part) => <span key={part.key} className={`pr-github-part ${part.tone}`}> · {part.text}</span>)}
        </p>
      )}
      {pr.runApp && (
        <p className="run-from-here">
          {runningHere ? 'You are trying this branch' : 'The app will try this branch'} until the PR is accepted, then goes
          back to {pr.base} by itself.{' '}
          <button className="link" onClick={run(() => onFollow(false))} disabled={working}>Stop that</button>
        </p>
      )}
      {!pr.runApp && runningHere && update?.canSwitch && (
        <p className="muted small">
          You are trying this branch.{' '}
          <button className="link" onClick={run(() => onFollow(true))} disabled={working}>Go back to {pr.base} once it's accepted</button>
        </p>
      )}
      {clash?.status === 'conflict' && (
        <div className="pr-clash">
          <p title={`${clash.against} changed since the PR was sent (for example another PR was accepted), and both changed the same lines.`}>
            <b>Can't be accepted as it is:</b> it clashes with {clash.against}{clash.files.length ? ' in:' : '.'}
          </p>
          {clash.files.length > 0 && <ul className="files">{clash.files.map((f) => <li key={f}>{f}</li>)}</ul>}
          {!busy && (
            <button className="wide" onClick={run(onCatchUp)} disabled={working} title={fixWords}>
              Fix the clash with Claude
            </button>
          )}
        </div>
      )}
      {cantSendTo(pr) && (
        <div className="pr-cant-send">
          <p className="small">
            {pr.fromFork || !pr.remote
              ? <>This PR comes from someone else's fork of the project, so changes made here can't be sent to it.</>
              : <>GitHub didn't let the newest changes be sent to this PR ({pr.sendError}).</>}
          </p>
          {canCreate && !busy && (
            <button className="wide" onClick={onCreate} title="Make a new PR from this branch; the old one stays as it is on GitHub">
              ⇪ Make a new PR from this branch…
            </button>
          )}
        </div>
      )}
      {newer && <p className="muted small">This branch has changes made after the PR was sent.</p>}
      {pr.checkError && <p className="error small">Couldn't ask GitHub how it is going: {pr.checkError}</p>}
      <div className="card-row" data-tour-stack>
        {newer && !busy && !(pr.fromFork || !pr.remote) && (
          <button className="primary" onClick={run(onSend)} disabled={working}>
            Send the newest changes
          </button>
        )}
        <button onClick={run(onCheck)} disabled={working} title="Ask GitHub now for this PR's state (open, merged or closed), its review and its checks, and show it here. Changes nothing on GitHub; this also happens by itself every few minutes.">
          {working ? 'Asking GitHub…' : 'Check PR status'}
        </button>
        <button onClick={onReview} title="See what the PR changes, have Claude review how it fits the project, read and write comments, approve or accept it">
          Review the PR
        </button>
        {!busy && mergeHere}
      </div>
      {!busy && askAgain}
    </section>
  );
}

/**
 * "Merge into main locally…": merging the branch here, on this computer (the merge window asks first). In a project
 * that takes changes in through PRs on GitHub (`viaPr`) it is the quieter way in, beside the PR; otherwise the main one
 * (`primary`). Dragging the branch's end-dot onto the main line does the same, said on hover.
 */
function MergeHereButton({ branch, into, viaPr, primary, onMerge }) {
  const how = viaPr ? `on this computer instead of through a PR on GitHub` : 'here, on this computer';
  return (
    <button className={primary ? 'primary' : ''} onClick={() => onMerge(branch, into)}
            title={`Merge this branch into ${into} ${how} (asks first). You can also drag its end-dot onto ${into} in the picture.`}>
      Merge into {into} locally…
    </button>
  );
}

/** Under the merge button, once the person chose not to be asked before merging here: a way to be asked again. */
function AskAgain({ onAskBeforeMerging }) {
  return (
    <p className="muted small">
      You chose not to be asked before merging here.{' '}
      <button className="link" onClick={() => onAskBeforeMerging(true)}>Ask me again</button>
    </p>
  );
}

/**
 * The branch panel's "Into main" card: how the branch stands against the main line (already in it, combined into one
 * step, clashing, a PR closed or accepted), then its two ways in side by side: "⇪ Create a PR…" and "Merge into main
 * locally…" (`mergeHere`). The PR is the main button when the project takes changes in on GitHub (`viaPr`), unless
 * Claude didn't finish the branch (`unfinished`); otherwise merging here is. With an open PR (`openPr`) both ways are in
 * the PR's own card and this one keeps only what there is to say. Clashes come with "Resolve with Claude" (or, when the
 * open PR offers it, a pointer there), and sending the branch to GitHub (`copy`, see BranchCopy) is a small extra at
 * the end. Nothing when there is nothing to say or do.
 */
export function IntoMain({ branch, state, vs, pr, viaPr, canCreate, openPr, unfinished, unfinishedText = null, mergeHere, askAgain, onCreatePr, onResolve, copy }) {
  const def = state.defaultBranch;
  const mergedInto = state.mergedInto?.[branch] ?? [];
  const offerPr = canCreate && !openPr && pr?.state !== 'merged' && vs?.status !== 'merged';
  const clash = vs?.status === 'conflict' && !vs.unrelated;
  const resolve = clash && !prOffersClashFix(branch, state) && (
    <button onClick={() => onResolve(branch, def)} title={`Claude merges ${def} into a new branch and sorts the clashes out; nothing changes here until you merge that`}>
      Resolve with Claude
    </button>
  );
  const notes = [
    mergedInto.length > 0 && (
      <p key="in">
        Everything here is already in{' '}
        {mergedInto.map((n, i) => <span key={n}>{i > 0 && ', '}<b>{n}</b></span>)}
        {vs?.status !== 'merged' && <>, but not yet in <b>{def}</b></>}.
      </p>
    ),
    vs?.status === 'merged' && !vs.combined && <p key="merged">Everything here is already in <b>{def}</b>.</p>,
    vs?.status === 'merged' && vs.combined && (
      <p key="combined" title="Marked with this branch's name. Its own commits below stay as they were.">
        Already in <b>{def}</b> as one squash commit (<code>{vs.combined.slice(0, 7)}</code>).
      </p>
    ),
    vs?.status === 'conflict' && vs.unrelated && <p key="unrelated">Can't be merged into <b>{def}</b>: the two have no history in common.</p>,
    clash && (
      <Fragment key="clash">
        <p>{vs.unresolved ? <>Can't be merged yet: earlier clashes were never fully sorted out in:</> : <>Clashes with <b>{def}</b> in:</>}</p>
        <ul className="files">{vs.files.map((f) => <li key={f}>{f}</li>)}</ul>
        {prOffersClashFix(branch, state) && <p className="muted small">Fix it through the PR above, so the PR can be accepted.</p>}
      </Fragment>
    ),
    pr?.state === 'closed' && (
      <p key="closed" className="small">
        <a href={pr.url} target="_blank" rel="noreferrer">PR #{pr.number}</a> was <span className="pr-state closed">closed without being accepted</span>.
      </p>
    ),
    pr?.state === 'merged' && (
      <p key="accepted" className="small">
        <a href={pr.url} target="_blank" rel="noreferrer">PR #{pr.number}</a> was <span className="pr-state merged">accepted into {pr.base ?? def}</span>.
      </p>
    ),
    viaPr && offerPr && (
      <p key="via-pr" className="muted small">This project takes changes in through PRs on GitHub.</p>
    ),
    unfinished && (offerPr || mergeHere) && (
      <p key="unfinished" className="unfinished-into small"
         title={`Finishing it first is safer: use the Continue button in "Claude's task" above.${offerPr ? ` To only keep a copy on GitHub, without asking for it to go into ${def}, send the branch without a PR instead.` : ''}`}>
        <b>Unfinished.</b> {unfinishedText ?? "Claude didn't finish this branch."} A PR or a merge takes it into <b>{def}</b> as it is.
      </p>
    ),
  ].filter(Boolean);
  const create = offerPr && (
    <button className={viaPr && !unfinished ? 'primary' : ''} onClick={onCreatePr}
            title={`Sends this branch to GitHub and opens a PR there asking for it to be merged into ${def}: the project's people see it and can review and accept it${state.update?.canSwitch ? '. You can try it in the app until it is accepted' : ''}. To only keep a copy of the branch on GitHub, without asking for anything, use "Send to GitHub without a PR".`}>
      ⇪ Create a PR…
    </button>
  );
  if (!notes.length && !create && !mergeHere && !resolve && !copy) return null;
  return (
    <section className="side-card into-main hide-empty">
      <h3>Into {def}</h3>
      {notes}
      {(create || mergeHere || resolve) && (
        <div className="card-row" data-tour-stack>
          {create}
          {mergeHere}
          {resolve}
        </div>
      )}
      {askAgain}
      {copy}
    </section>
  );
}

/**
 * "Made for bike-fit · fix-saddle-height": a branch here that Claude made while working on a task in another project
 * (see madeForText() in linked.js), with that task, how that branch is doing and a way to look at it there.
 */
function MadeForSection({ branch, mark, state }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const merged = state.vsDefault?.[branch]?.status === 'merged';
  const t = madeForText(mark, { branch, project: state.repo?.name, merged });
  const look = async () => {
    setError(null);
    setBusy(true);
    try {
      await openOtherProject({ path: mark.path, openId: mark.openId, branch: mark.state === 'ok' ? mark.branch : null });
    } catch (err) {
      setError(`Couldn't open ${mark.name}: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="side-made-for">
      <h3>Made for</h3>
      <p className="dep-row" title={t.title}>
        <span className="dep-name">{t.label}</span>
        {t.note && <span className={t.warn ? 'dep-warn' : 'muted'}> · {t.note}</span>}
        {mark.task && <span className="muted small"><br />{mark.task}</span>}
        <span className="muted small"><br />{t.title.split('\n').slice(1).join(' ')}</span>
      </p>
      {mark.state !== 'missing' && mark.state !== 'unknown' && (
        <button type="button" className="small" disabled={busy} onClick={look}>
          {mark.state === 'ok' ? `Look at ${mark.branch} in ${mark.name}` : `Open ${mark.name}`}
        </button>
      )}
      {error && <p className="problem small">{error}</p>}
    </section>
  );
}
