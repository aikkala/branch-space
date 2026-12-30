import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Logo } from './Logo.jsx';
import { SignedOutNotice } from './SignedOutNotice.jsx';
import { planProgress, workingText } from './planProgress.js';
import { layout, flowPath, mergePath, mainDropLine, combinedMarkTitle, combinedLinkTitle, labelOffsetY, textWidth, prLinks, prStubs, prLinkReview, openPrList, newerRemoteCopy, DX, RECENT_COMMITS, HISTORY_STEP } from './layout.js';
import { api, useLiveState, projectPage, projectIdFromPath } from './api.js';
import { loadLanes, saveLanes } from './laneMemory.js';
import { canKeepWorking } from './keepWorking.js';
import { onBaseBlockIn, taskStartBranch } from './taskStart.js';
import { commitName } from './commitName.js';
import { UnsavedChanges } from './UnsavedChanges.jsx';
import { keptWords, resolvedWords, unsavedOf } from './unsavedChanges.js';
import { Modal, NewBranchDialog, ConflictDialog, ClearMergedDialog, RemoveOldAttemptDialog, CreatePrDialog, MergeHereDialog, MergeConfirmDialog, NewTaskDialog, TaskDialog, RollbackDialog, slugify } from './Dialogs.jsx';
import { RemoveBranchDialog } from './RemoveBranch.jsx';
import { ACTION_TOAST_MS, removedNote } from './removeBranch.js';
import { TasksPanel } from './TasksPanel.jsx';
import { mergeAdvice, mergeHereOk, offersPr, setMergeHereOk } from './mergeAdvice.js';
import { newPackages } from './newPackages.js';
import { unfinishedWork, offerRemoveOld, canContinue } from './unfinished.js';
import { githubPrFor } from './prStatus.js';
import { reviewNext } from './reviewSteps.js';
import { continueMain, resetWords } from './usageStop.js';
import { openSignIn } from './signInNotice.js';
import { autopilotHolds, canEditTask, canContinueTask, sendTargets, unfinishedBranch } from './taskActions.js';
import { SidePanel } from './SidePanel.jsx';
import { WINDOW_LAYERS, bringForward } from './windowOrder.js';
import { Backdrop } from './Backdrop.jsx';
import { SetupCard } from './SetupCard.jsx';
import { SettingsDialog, useTheme, useShowForkPrs, useShowPrLines, useHiddenPrLines } from './Settings.jsx';
import { vineLeaves } from './themes.js';
import { EdgeSwitch } from './EdgeSwitch.jsx';
import { keepInSight, lostLines, pictureKeys } from './viewKeep.js';
import { codeSpaceBranch } from './edgeSwitch.js';
import { ChatPanel } from './ChatPanel.jsx';
import { builtInChatWidth, loadPlacement, savePlacement } from './chatPlacement.js';
import { GithubPanel, useGithubOverview } from './GithubPanel.jsx';
import { githubStaleNote, knownGithubPrs } from './githubKeep.js';
import { prBranchHere } from './reviewClash.js';
import { ProjectSwitcher, ProjectClosed } from './Projects.jsx';
import { youAreHereText, nearestCommit } from './youAreHere.js';
import { placeHint } from './hintPlace.js';
import { pictureHintDone, markPictureHintDone } from './pictureHint.js';
import { depMergeWarnings, madeForMergeWarnings, depChips, chipRow, CHIP_ROW_MAX, CHIP_ROW_MAX_PHONE } from './linked.js';
import { OPEN_PLACE_EVENT, placeFromSearch } from './notifications.js';
import { TOAST_EVENT } from './copyTo.js';
import { addToast, badgeToastId, fillToasts, leaveToast, removeToast, TOAST_LEAVE_MS, toastLimit, waitingCount } from './toastQueue.js';
import { placePrBadges, pictureObstacles, prBadgeText, pillWidth, badgeRow } from './prBadges.js';
import { claudeReviewSummary, prHere, prHeadFor } from './reviewedBy.js';
import { forkPrText, forkLabelWidth, forkTitleMax, shownForkPrs, prLineKey, visiblePrLinks, saveShowPrLines } from './forkPrs.js';
import { githubButtonInfo, githubCheckResult, describeSync, ago } from './githubCheck.js';
import { BranchChips, DepChipsMenu, DepLineMenu, LinkSuggestion, useShowDepChips } from './Linked.jsx';
import { LinkedProjects, OtherBranches } from './RunDeps.jsx';
import { QueueList } from './QueueList.jsx';
import { draftFromTask, prBody, prTitle } from './prDraft.js';
import { queueLabel } from './runQueue.js';
import { QueuePaused } from './Slots.jsx';
import { PrLineMenu } from './PrLineMenu.jsx';
import { EnvironmentDialog } from './Environment.jsx';
import { PutOnGithubDialog } from './PutOnGithub.jsx';
import { MyVersionButtons, MyVersionTag, TestCopyTag } from './MyVersion.jsx';
import { useTry } from './Trying.jsx';
import { DiscardButton, SuggestButtons, useSuggest } from './Suggest.jsx';
import { branchSuggestion, branchTag } from './suggestions.js';
import { labelWidth, labelSubText, labelSubWidth, commitCountText, remoteSyncText, remoteSubText, prClashOf, prClashText, unfinishedSubText, shownBranchName, CHIPS_GAP } from './branchLabel.js';
import { UsageLimits } from './Limits.jsx';
import { shareLimits } from './ModelPick.jsx';
import { limitsView } from './limits.js';
import { useTopBarFit, MoreMenu } from './TopBarFit.jsx';
import { chatBranchFor } from './chatBranch.js';
import { chatForDraft, talkItOverText } from './talkItOver.js';
import { waitShort, waitSentence, waitTitle, WAITS_FOR } from './updateWait.js';
import { runningMark, runningMergeWords, runningOn } from './consoles.js';
import { consoleRunning, consoleWork, consoleWorkLabel, consoleWorkTitle } from './consoleTabs.js';
import { madeRuns } from './made.js';
import { GithubSignIn } from './GithubSignIn.jsx';
import { needsGithubSignIn } from './githubSignInHint.js';
import { WindowOrder, showWindow, usePhone } from './Window.jsx';
import { pinchView, ZOOM, phoneFitView, phoneButtonLines, measureHeads, PHONE_MIN_FIT } from './touch.js';
import { GoToButton, GoToPanel, useGoToKeys } from './GoTo.jsx';
import { centerView, jumpArea, recentFor } from './goTo.js';
import { TouchTips, swallowNextClick } from './TouchTips.jsx';
import { joinChoice } from './joinMethod.js';
import { runsByCommit } from './commitRuns.js';
import { RunsBadge, RunsMenu } from './CommitRuns.jsx';
import { RemoveRunDialog, RemoveTabDialog } from './RemoveTab.jsx';
import { branchIssues, issueList, mergeIssueNotes } from './taskIssues.js';
import { goingInList } from './prCatchUp.js';
import { PrCatchUpNotes } from './PrCatchUpNote.jsx';

// Big views opened only sometimes load the first time they are opened, so their code isn't part of the page's first
// download (see main.jsx for when a file of theirs is gone after an update).
const lazyNamed = (load, name) => lazy(() => load().then((m) => ({ default: m[name] })));
const CodeSpace = lazyNamed(() => import('./CodeSpace.jsx'), 'CodeSpace');
const ConsoleWindow = lazyNamed(() => import('./ConsoleWindow.jsx'), 'ConsoleWindow');
const ReviewPanel = lazyNamed(() => import('./ReviewPanel.jsx'), 'ReviewPanel');
const BranchReviewDialog = lazyNamed(() => import('./ReviewView.jsx'), 'BranchReviewDialog');

// (No linked projects: the same empty list each time, so the tags' colours don't redraw for nothing.)
const NO_LINKS = [];
const NO_DEP_STATUS = {};
// (A branch without chips for other projects' branches, see chipRow in linked.js.)
const NO_CHIPS = { chips: [], width: 0 };

const STATUS_COLOR = {
  default: 'var(--c-default)',
  clean: 'var(--c-clean)',
  conflict: 'var(--c-conflict)',
  merged: 'var(--c-merged)',
  running: 'var(--c-running)',
  pending: 'var(--c-merged)',
  unknown: 'var(--c-merged)', // not compared with the main line (yet): neutral
  source: 'var(--c-source)',
  anon: 'var(--c-anon)',
  remote: 'var(--c-remote)',
};

// One leaf on a vine (the Jungle theme), growing from the line at 0,0 towards +x and up; flipped to grow down.
/** How wide the slim progress bar under a working branch's name is (px). */
const PLAN_MINI_WIDTH = 120;
const LEAF = 'M0,0 C2,-6 7,-10 13,-11 C11,-6 7,-2 0,0 Z';

/** The room the "Your project folder" pin's text takes, so the layout keeps release flags clear of it. */
function herePinSpace(state) {
  const t = youAreHereText(state.checkout, { sharedLabel: state.repo.github ? 'GitHub' : 'the shared copy', folder: state.repo.path });
  const texts = [t.label, ...t.notes.map((n) => n.text)];
  return { sha: state.checkout.sha, width: Math.max(...texts.map((x) => textWidth(x, 11.5))), rows: texts.length };
}

export default function App() {
  const { state, error, closed, resources, refresh, showUpdate, setChat, setSomeChats, setChatArchive, setTasks } = useLiveState();
  const [view, setView] = useState({ x: 0, y: 0, k: 1 }); // pan/zoom
  const userMoved = useRef(false);
  const phone = usePhone(); // phone-sized page: windows become sheets, the top bar is compact
  // Fingers on the picture (touch screens): where each is, and the pinch going on once there are two.
  const fingers = useRef({ at: new Map(), pinch: null, pinched: false });
  const viewRef = useRef(view);
  viewRef.current = view;
  // How many of the newest commits the picture shows; older history fades away to the left until clicked.
  const [recent, setRecent] = useState(RECENT_COMMITS);
  const [selected, setSelectedBranch] = useState(null);
  // The PR whose badge the pointer is over, so its dashed line lights up too.
  const [hoveredPr, setHoveredPr] = useState(null);
  const [selectedCommit, setSelectedCommit] = useState(null); // sha of the commit being looked at
  // Looking at a branch and looking at a commit share the side panel: picking one closes the other.
  // A PR from someone else's fork of the project (its number), drawn as a faint line from space: it has a side
  // panel of its own.
  const [selectedForkPr, setSelectedForkPr] = useState(null);
  const setSelected = useCallback((name) => {
    setSelectedBranch(name);
    setSelectedCommit(null);
    setSelectedForkPr(null);
  }, []);
  // The first-time hint at the bottom of the picture goes for good once the picture has been used (one flag for all projects).
  const [hintDone, setHintDone] = useState(() => pictureHintDone());
  const finishHint = useCallback(() => { markPictureHintDone(); setHintDone(true); }, []);
  useEffect(() => {
    if (!hintDone && (selected || selectedCommit)) finishHint();
  }, [hintDone, selected, selectedCommit, finishHint]);
  const selectCommit = (sha) => {
    setSelectedBranch(null);
    setSelectedCommit(sha);
    setSelectedForkPr(null);
  };
  const selectForkPr = (number) => {
    setSelectedBranch(null);
    setSelectedCommit(null);
    setSelectedForkPr(number);
  };
  // A chip for another project's branch that was clicked: { key, at: { x, y } } (its menu, see DepLineMenu).
  const [depMenu, setDepMenu] = useState(null);
  const closeDepMenu = useCallback(() => setDepMenu(null), []);
  // A dashed PR line that was clicked: { key (its branch), at: { x, y } } (its menu, see PrLineMenu).
  const [prMenu, setPrMenu] = useState(null);
  const closePrMenu = useCallback(() => setPrMenu(null), []);
  // The commands that ran on a version: the badge whose menu is open, { sha, at: { x, y } } (see RunsMenu), and a
  // Console tab being removed from that menu ({ tab, title, runs, closeFirst }).
  const [runsMenu, setRunsMenu] = useState(null);
  const closeRunsMenu = useCallback(() => setRunsMenu(null), []);
  const [removingTab, setRemovingTab] = useState(null);
  // One run picked from a version's menu in the picture to remove ({ run, total }, see RemoveRunDialog).
  const [removingRun, setRemovingRun] = useState(null);
  const [confirmMerge, setConfirmMerge] = useState(null); // { source, target, preview, warnings }: "Merge these branches?"
  const [newBranch, setNewBranch] = useState(null); // { from, label, older?, prompt?, name?, idea? }
  const [conflict, setConflict] = useState(null); // { source, target, files }
  // A pin move refused for the project folder's unsaved edits: { to, commit, info } (see moveHere and UnsavedChanges.jsx).
  const [unsavedMove, setUnsavedMove] = useState(null);
  // The project folder's unsaved edits, opened from the pin's note with nothing to move: the server's info (see openUnsaved).
  const [unsavedView, setUnsavedView] = useState(null);
  const [drag, setDrag] = useState(null); // { source, from:{x,y}, pointer:{x,y}, over, moved }
  const [mergeability, setMergeability] = useState(null); // { source, results }
  const [pinDrag, setPinDrag] = useState(null); // { pointer:{x,y}, target: node | null, moved }: moving the "Your project folder" pin
  const [toasts, setToasts] = useState([]); // on screen and waiting in line, see toastQueue.js
  const toastMax = useRef(toastLimit(phone)); // how many notices show at once: fewer on a phone
  const [chatOpen, setChatOpen] = useState(false);
  const [chatBranch, setChatBranch] = useState(null); // whose conversation the chat shows (each branch has its own)
  const [chatPing, setChatPing] = useState(0); // counts the times the chat was asked to show itself (see ChatPanel's `ping`)
  const [chatDraft, setChatDraft] = useState(null); // a message handed to the chat unsent (see ChatPanel's `draft`)
  const [chatFind, setChatFind] = useState(null); // a message the chat is asked to show (see ChatPanel's `find`)
  // Where the chat sits: its usual place on the left, moved/resized (`box`), or filling the window (`full`).
  const [chatPlace, setChatPlace] = useState(loadPlacement);
  useEffect(() => savePlacement(chatPlace), [chatPlace]);
  const chatDocked = chatOpen && !chatPlace.box && !chatPlace.full; // only then does it take room on the left
  // The shared Console, in a window of its own (ConsoleWindow.jsx), open or not whether the chat is open or not.
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false); // the queue's list (QueueList.jsx), opened from the top bar
  const [consoleLook, setConsoleLook] = useState(null); // a tab the Console is asked to show (null once it has; the Console remembers what is on show, see consoleSplit.js)
  const [consolePage, setConsolePage] = useState(null); // a web page a job made, shown in the Console: { url, title }
  const [consoleFocus, setConsoleFocus] = useState(0); // counts the times the Console was asked to show itself (unfolds it)
  // Which of the movable windows (chat, side panel, task list, Console) is in front: the last one pressed, typed in,
  // moved or opened comes to the top (windowOrder.js; each window takes its z-index from it, see useWindowLayer).
  const [windowOrder, setWindowOrder] = useState(WINDOW_LAYERS);
  const raiseWindow = useCallback((name) => setWindowOrder((o) => bringForward(o, name)), []);
  const windowStack = useMemo(() => ({ order: windowOrder, raise: raiseWindow }), [windowOrder, raiseWindow]);
  const passwordShown = useRef(new Set()); // the password questions already brought to the person's attention
  const [githubOpen, setGithubOpen] = useState(false); // the "Waiting on GitHub" view of open PRs and issues
  const githubOverview = useGithubOverview(!!state?.repo.github);
  const [reviewing, setReviewing] = useState(null); // { number, hint }: the PR shown in the review view
  const [branchReview, setBranchReview] = useState(null); // the branch whose review view is shown
  const [branchReviewAt, setBranchReviewAt] = useState(null); // the review's step it opened at ('diffs' from "Go straight to the diff")
  // The branch panel's Review (from the top) and "Go straight to the diff" in its ▾ menu (`at` 'diffs': its line-by-line step).
  const openBranchReview = (name, at = null) => {
    setBranchReviewAt(at);
    setBranchReview(name);
  };
  // { branch, open, compare, pr }: Code Space (kept once opened, so going back is instant). `compare`: show what the
  // branch changes; `pr` ({ number, title, base, branch }): a PR's code from the review view, instead of a branch.
  const [codeSpace, setCodeSpace] = useState(null);
  const [removing, setRemoving] = useState(null); // name of the branch the "Remove?" question is about
  const [clearingMerged, setClearingMerged] = useState(false); // the "Clear merged branches" dialog is open
  const [rollingBack, setRollingBack] = useState(null); // { branch, sha, subject }: the "Roll back?" question
  const [removeOld, setRemoveOld] = useState(null); // { oldBranch, newBranch } after "Continue this task"
  const [prFor, setPrFor] = useState(null); // name of the branch a PR is being written for
  const [askMerge, setAskMerge] = useState(null); // { source, target, advice }: "Create a PR instead?"
  const [newTask, setNewTask] = useState(null); // { base, prompt?, idea? }: the "New task" form
  // Each opening of the New branch / New task form is a fresh form (`seq` keys it), also when an earlier one was
  // folded away into a tab (Window.jsx); the plain "New task" button brings a folded one back instead.
  const formSeq = useRef(0);
  const openNewTask = (v) => setNewTask({ ...v, seq: ++formSeq.current });
  const openNewBranch = (v) => setNewBranch({ ...v, seq: ++formSeq.current });
  const [openTask, setOpenTask] = useState(null); // id of the task the "Build it or remove it?" question is about
  const [editTask, setEditTask] = useState(false); // that window opens straight in edit mode (the list's "Edit")
  const [envOpen, setEnvOpen] = useState(false); // the "How the code runs" dialog (from the Console's "Runs in" line)
  const [envTick, setEnvTick] = useState(0); // counts the times it closed, so the Console's line asks again
  const [puttingOnGithub, setPuttingOnGithub] = useState(false); // the project menu's "Put it on GitHub…" window
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsAt, setSettingsAt] = useState(null); // the tab Settings opens on, when opened from somewhere else
  const [setupAnswered, setSetupAnswered] = useState(null); // the project whose "Set up this project" card was answered here just now
  const theme = useTheme();
  const showForkPrs = useShowForkPrs();
  const showPrLines = useShowPrLines();
  const [hiddenPrLines, setPrLineHidden] = useHiddenPrLines();
  const [showDepChips] = useShowDepChips();
  const [tasksOpen, setTasksOpen] = useState(() => localStorage.getItem(TASKS_OPEN_KEY) === '1');
  const [, setAskSetting] = useState(0); // re-render after the "don't ask again" setting changes
  const svgRef = useRef(null);

  // `action` (optional): { label, run } shows a button in the message, e.g. Undo.
  const [signInOpen, setSignInOpen] = useState(false); // the "Sign in to GitHub" window
  const toast = useCallback((text, kind = 'info', action = null) => {
    const id = Math.random();
    // GitHub wants a sign-in: the notice offers it right there (instead of "run gh auth login in a terminal").
    if (!action && kind === 'error' && needsGithubSignIn(text)) action = { label: 'Sign in to GitHub', run: () => setSignInOpen(true) };
    setToasts((t) => addToast(t, { id, text, kind, action }, toastMax.current));
  }, []);
  // Code Space glides in from the side: put it in place off-screen first, then move it in on the next frames.
  // A branch other than the main line opens showing what it changes (compared with where it started).
  // From a review (`fromReview`: 'branch' or 'pr'), the review stays as it is, hidden, until "Back to the review";
  // `target` aims Code Space at a spot or a workflow ({ id } or { workflow }, see CodeSpace).
  const openCodeSpace = useCallback((name, { pr = null, target = null, fromReview = null } = {}) => {
    setCodeSpace((c) => ({
      branch: name, open: !!c?.open, compare: !!pr || name !== state?.defaultBranch, pr, fromReview,
      target: target ? { ...target, key: Math.random() } : null,
    }));
    requestAnimationFrame(() => requestAnimationFrame(() => setCodeSpace((c) => c && { ...c, open: true })));
  }, [state?.defaultBranch]);
  // Closing first lets the notice fade out (and the next in line show), then removes it (see toastQueue.js).
  const closeToast = useCallback((id) => setToasts((t) => leaveToast(t, id, toastMax.current)), []);
  const dropToast = useCallback((id) => setToasts((t) => removeToast(t, id, toastMax.current)), []);
  // The phone/desktop limit follows the page: room made by a wider page lets waiting notices show.
  useEffect(() => {
    toastMax.current = toastLimit(phone);
    setToasts((t) => fillToasts(t, toastMax.current));
  }, [phone]);
  const toastBadge = badgeToastId(toasts);
  // A toast asked for from deeper in the page, where `toast` isn't passed down (say, "Copied … to …", see copyTo.js).
  useEffect(() => {
    const show = (e) => e.detail?.text && toast(e.detail.text, e.detail.kind ?? 'info');
    window.addEventListener(TOAST_EVENT, show);
    return () => window.removeEventListener(TOAST_EVENT, show);
  }, [toast]);

  // Open PRs' dashed lines run on along their branch's lane, so the layout keeps that stretch of the lane for them.
  // GitHub's last good list stays while refreshes fail (see githubKeep.js); null only while it never answered.
  const githubPrList = knownGithubPrs(githubOverview.data);
  // "GitHub didn't answer at …; showing what it said at …" for hover text, '' while the list is fresh.
  const githubStale = githubStaleNote(githubOverview.data);
  // The project's open issues as last read from GitHub: fill in the title of an issue a task is linked to by number.
  const githubIssueList = githubOverview.data?.issues ?? [];
  // An issue was just made from the page ("New issue"): the list of what is open on GitHub has it at once.
  const issueCreated = (result) => {
    if (result?.overview) githubOverview.set(result.overview);
  };
  // PRs whose Accept was just pressed ([{ number, branch, base, title, settled }]): their lines start "going in" at
  // once. Once GitHub has said yes (`settled`), the server's own entry (state.prCatchUps) takes over at the next redraw.
  const [accepting, setAccepting] = useState([]);
  useEffect(() => {
    setAccepting((a) => (a.some((x) => x.settled) ? a.filter((x) => !x.settled) : a));
  }, [state]);
  // The PRs being brought into their main line right now: their dashed lines fade and pulse toward it (see prCatchUp.js).
  const goingIn = useMemo(() => goingInList({ catchUps: state?.prCatchUps, accepting }), [state?.prCatchUps, accepting]);
  const openPrs = useMemo(() => openPrList({ prs: state?.prs, githubPrs: githubPrList, goingIn }), [state?.prs, githubPrList, goingIn]);
  // Lines hidden one by one whose PR isn't open any more are forgotten (once GitHub's list is known), so a closed PR
  // doesn't stay counted as hidden in Settings.
  useEffect(() => {
    if (!githubPrList || !hiddenPrLines.size) return;
    const open = new Set([...openPrs.map(prLineKey), ...(state?.openPrs?.forks ?? []).map((pr) => `#${pr.number}`)]);
    for (const key of hiddenPrLines) if (!open.has(key)) setPrLineHidden(key, false);
  }, [openPrs, githubPrList, hiddenPrLines, setPrLineHidden, state?.openPrs?.forks]);
  // Each line keeps the row it had last time (kept for this project in the browser too, so also after a reload), so
  // small changes don't reshuffle the picture; layout tidies it up now and then (see `lanes` in layout.js).
  const laneMemory = useRef(undefined);
  if (laneMemory.current === undefined) laneMemory.current = { lanes: loadLanes(projectIdFromPath()), saved: null };
  // The chips beside each branch's name for the other projects' branches it goes together with (see depChips in
  // linked.js), laid out (folded into one when there are too many for the room), so the layout leaves room for them.
  const chipsFor = useCallback(
    (name, remote = false) => (showDepChips && state && !remote ? chipRow(depChips(name, state), { max: phone ? CHIP_ROW_MAX_PHONE : CHIP_ROW_MAX }) : NO_CHIPS),
    [state, showDepChips, phone],
  );
  // Open PRs from someone else's fork: each a row of its own below the other lines (see placeForkRows in layout.js),
  // unless those, or all PR lines, are turned off, or its line was hidden on its own.
  const forkPrs = useMemo(
    () => shownForkPrs(state?.openPrs?.forks, { showForkPrs, showPrLines, hidden: hiddenPrLines }),
    [state?.openPrs?.forks, showForkPrs, showPrLines, hiddenPrLines],
  );
  const graph = useMemo(
    () => (state ? layout({
      ...state, recent, pullRequests: openPrs, keep: state.checkout ? [state.checkout.sha] : [], pinned: state.checkout ? [herePinSpace(state)] : [],
      labelWidth: (name, { remote, nameRow }) => labelWidth(name, remote, state, { nameRow, chips: chipsFor(name, remote).width }),
      subWidth: (name, { remote }) => labelSubWidth(name, remote, state), shape: theme.shape,
      forkPrs, forkLabelWidth: (pr) => forkLabelWidth(pr, { maxTitle: forkTitleMax(phone) }),
      lanes: laneMemory.current.lanes,
    }) : null),
    [state, recent, openPrs, chipsFor, forkPrs, phone, theme.shape],
  );
  // Remember the rows as drawn now (only lines still drawn, so removed branches are forgotten). When a line did change
  // rows, the picture slides it there for a moment (`lanes-slide` in styles.css) instead of jumping.
  const [sliding, setSliding] = useState(false);
  const slideTimer = useRef(null);
  useEffect(() => {
    if (!graph) return;
    const memory = laneMemory.current;
    memory.lanes = graph.lanes;
    memory.saved = saveLanes(projectIdFromPath(), graph.lanes, memory.saved);
    if (!graph.moved.length) return;
    setSliding(true);
    clearTimeout(slideTimer.current);
    slideTimer.current = setTimeout(() => setSliding(false), 450);
  }, [graph]);
  useEffect(() => () => clearTimeout(slideTimer.current), []);

  // Showing more (or less) history moves where the picture starts. If the person has panned or zoomed, keep what
  // they were looking at in place; otherwise the picture is fitted again anyway.
  const shownFrom = useRef(null);
  useLayoutEffect(() => {
    const from = graph?.from ?? 0;
    if (shownFrom.current != null && from !== shownFrom.current && userMoved.current) {
      setView((v) => ({ ...v, x: v.x - (shownFrom.current - from) * DX * v.k }));
    }
    shownFrom.current = from;
  }, [graph]);

  // Fit the graph to the canvas (newest commits win if it's too wide). Keeps
  // re-fitting on resize until the user pans or zooms themselves.
  const fit = useCallback(() => {
    const svg = svgRef.current;
    if (!graph || !svg) return;
    const { width: W, height: H } = svg.getBoundingClientRect();
    if (!W || !H) return;
    // On a phone: readable names, the newest work in sight (see phoneFitView); the sheets cover the picture anyway.
    if (phone) {
      setView(phoneFitView({ width: W, height: H }, graph, { heads: measureHeads(svg, graph.lines), main: measureHeads(svg, graph.lines, state?.defaultBranch) }));
      return;
    }
    const panel = (selected || selectedCommit || selectedForkPr) && W > 700 ? 380 : 0;
    const chatW = chatDocked && W > 700 ? builtInChatWidth(window.innerWidth) + 20 : 0; // the chat sits on the left
    const historyW = graph.history ? 130 : 0; // room for the "earlier changes" label on the left
    let usableW = W - panel - chatW - 260 - historyW; // room for labels on the right
    const usableH = H - 160;
    const minX = graph.minX ?? 0; // the faded-away past, when older history is folded
    const span = graph.width - minX;
    const kFor = (w) => Math.max(0.4, Math.min(1.3, w / Math.max(span, 1), usableH / Math.max(graph.maxY - graph.minY, 1)));
    let k = kFor(usableW);
    // A label (with its chips for other projects' branches) reaching further right than that room: make it fit too.
    const labelsRight = Math.max(0, ...graph.lines.filter((l) => l.name && l.tip).map((l) => l.tip.x + 18 + labelWidth(l.name, l.remote, state, { chips: chipsFor(l.name, l.remote).width })));
    const over = (labelsRight - graph.width) * k - 240;
    if (over > 0) {
      usableW = Math.max(0, usableW - over);
      k = kFor(usableW);
    }
    const left = 60 + chatW + historyW;
    const x = (span * k < usableW ? left + (usableW - span * k) / 2 : left + usableW - span * k) - minX * k;
    setView({ k, x, y: H / 2 - ((graph.minY + graph.maxY) / 2) * k });
  }, [graph, selected, selectedCommit, selectedForkPr, chatDocked, phone, state, chipsFor]);

  useEffect(() => {
    if (!userMoved.current) fit();
  }, [fit]);

  // The person removed branches: once the picture has redrawn without them it is fitted again, once, like when the
  // project first opens (the lines of the picture at that time are kept in `refitAfterRemoval`). Ordinary updates
  // (new commits, jobs finishing) never do this, and a removal that changes nothing in the picture lapses.
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const refitAfterRemoval = useRef(null);
  const refitAfterRemovalSoon = () => {
    refitAfterRemoval.current = { lines: pictureKeys(graphRef.current), until: Date.now() + 20_000 };
  };
  useEffect(() => {
    const pending = refitAfterRemoval.current;
    if (!pending || !graph) return;
    if (Date.now() > pending.until) refitAfterRemoval.current = null;
    else if (lostLines(pending.lines, graph)) {
      refitAfterRemoval.current = null;
      userMoved.current = false;
      fit();
    }
  }, [graph, fit]);

  // Safety net: whenever the picture changes (less history shown, branches removed elsewhere, ...) and the view is
  // left with the picture out of sight, or only a sliver of it, slide back to its nearest edge. A view with a fair
  // part of the picture still in sight is not touched. Runs after the "show more history" shift above (both are
  // queued updates of the view, in this order), and the fit by itself covers a view the person never moved.
  useEffect(() => {
    const svg = svgRef.current;
    if (!graph || !svg || !userMoved.current) return;
    const { width, height } = svg.getBoundingClientRect();
    if (!width || !height) return;
    setView((v) => keepInSight(v, graph, { width, height }, { top: phone ? 100 : 60, bottom: phone ? 60 : 0 }));
  }, [graph, phone]);

  // ---- "Go to…" (GoTo.jsx): jump to a release, branch or commit --------------------------------------------------
  const [goToOpen, setGoToOpen] = useState(false);
  const closeGoTo = useCallback(() => setGoToOpen(false), []);
  useGoToKeys(() => setGoToOpen(true), !!state && !codeSpace?.open);
  const searchMessages = useCallback((text) => api(`/api/commits/search?q=${encodeURIComponent(text)}&limit=30`), []);
  const resolveHash = useCallback((hash) => api(`/api/commits/resolve?hash=${encodeURIComponent(hash)}`), []);
  // The commit jumped to rings for a moment so the eye finds it ({ sha, n }: `n` restarts the ring's animation).
  const [jumpFlash, setJumpFlash] = useState(null);
  const flashTimer = useRef(null);
  // The picture slides to where it jumps, so the move can be followed; the person panning or zooming stops it.
  const viewAnim = useRef(null);
  const stopViewAnim = () => {
    if (viewAnim.current) cancelAnimationFrame(viewAnim.current);
    viewAnim.current = null;
  };
  useEffect(() => () => {
    clearTimeout(flashTimer.current);
    if (viewAnim.current) cancelAnimationFrame(viewAnim.current);
  }, []);
  const slideView = useCallback((to) => {
    if (viewAnim.current) cancelAnimationFrame(viewAnim.current);
    const from = viewRef.current;
    if (typeof requestAnimationFrame !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      viewAnim.current = null;
      setView(to);
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / 320);
      const e = 1 - (1 - t) ** 3;
      setView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e });
      viewAnim.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    viewAnim.current = requestAnimationFrame(step);
  }, []);
  /**
   * Pans the picture (zooming only when names would be too small to read) so `target`, a commit's sha or a point of
   * the picture, is in the middle of what is in sight: beside the side panel and the chat, or above a phone's sheet
   * (see centerView, jumpArea). Answers whether it could (the commit is drawn).
   */
  const centerOn = useCallback((target) => {
    const svg = svgRef.current;
    const at = typeof target === 'string' ? graphRef.current?.nodes.get(target) : target;
    if (!svg || !at) return false;
    const { width, height } = svg.getBoundingClientRect();
    if (!width || !height) return false;
    const chatWidth = chatDocked && width > 700 ? builtInChatWidth(window.innerWidth) + 20 : 0;
    userMoved.current = true;
    slideView(centerView(at, viewRef.current, jumpArea({ width, height }, { phone, chatWidth }), { minK: phone ? PHONE_MIN_FIT : 0.8 }));
    return true;
  }, [chatDocked, phone, slideView]);
  // A jump waiting for its commit to be drawn: { sha, branch, label, until }. The commit may first have to come from
  // the server (older than the commits loaded, see /commits/show) or older history be unfolded (see recentFor).
  const pendingJump = useRef(null);
  const [jumpTick, setJumpTick] = useState(0);
  useEffect(() => {
    const want = pendingJump.current;
    if (!want || !state || !graph) return;
    const index = state.commits.findIndex((c) => c.sha === want.sha);
    if (!graph.nodes.has(want.sha)) {
      const more = index < 0 ? recent : recentFor(index, state.commits.length, recent);
      if (more > recent) setRecent(more);
      else if (Date.now() > want.until || index >= 0) {
        pendingJump.current = null;
        toast(`Couldn't show ${want.label} in the picture`, 'warn');
      }
      return;
    }
    pendingJump.current = null;
    const line = want.branch ? graph.lines.find((l) => l.name === want.branch && l.tip) : null;
    centerOn(line?.tip ?? want.sha);
    if (want.branch) setSelected(want.branch);
    else {
      setSelectedBranch(null);
      setSelectedForkPr(null);
      setSelectedCommit(want.sha);
    }
    clearTimeout(flashTimer.current);
    setJumpFlash((f) => ({ sha: line ? null : want.sha, at: line?.tip ?? null, n: (f?.n ?? 0) + 1 }));
    flashTimer.current = setTimeout(() => setJumpFlash(null), 1800);
  }, [state, graph, recent, jumpTick, centerOn, setSelected, toast]);

  // The model pickers mark a model whose own usage limit is used up (see useUsedUpModels in ModelPick.jsx).
  useEffect(() => shareLimits(state?.limits ?? null), [state?.limits]);

  // Opened from another project's line ("look at this branch", see DepLineMenu), or from a notification (see
  // Notifications.jsx): open what the address asks for, a branch, its chat or the task list.
  const askedPlace = useRef(typeof window === 'undefined' ? null : placeFromSearch(window.location.search));
  const openPlaceRef = useRef(null);
  useEffect(() => {
    const wanted = askedPlace.current;
    if (!wanted || !state) return;
    askedPlace.current = null;
    openPlaceRef.current?.(wanted);
    window.history.replaceState(null, '', window.location.pathname);
  }, [state]);
  // Clicking a notification about this project, while it is on screen.
  useEffect(() => {
    const open = (e) => openPlaceRef.current?.(e.detail);
    window.addEventListener(OPEN_PLACE_EVENT, open);
    return () => window.removeEventListener(OPEN_PLACE_EVENT, open);
  }, []);

  useEffect(() => {
    const ro = new ResizeObserver(() => !userMoved.current && fit());
    if (svgRef.current) ro.observe(svgRef.current);
    return () => ro.disconnect();
  }, [fit]);

  // Branches as they are on GitHub (e.g. origin/feature), drawn separately from the branches here.
  const remoteNames = useMemo(() => {
    if (!state) return new Set();
    const local = new Set(state.branches.map((b) => b.name));
    return new Set((state.remoteBranches ?? []).map((r) => r.name).filter((n) => !local.has(n)));
  }, [state]);

  // The graph's name for a PR's branch (here, or on GitHub), or null when it isn't in the picture.
  const findPrBranch = (name) => {
    if (!name || !state) return null;
    if (state.branches.some((b) => b.name === name)) return name;
    return remoteNames.has(`origin/${name}`) ? `origin/${name}` : null;
  };

  // An open PR that can no longer be accepted as it is (null when it still fits, or there is no open PR).
  // (Not for a branch here that is only behind GitHub's copy: the check is of the older version here, while the PR on
  // GitHub has newer changes, for example the clash already fixed from another copy of the project.)
  const prClash = (name) => prClashOf(name, state);

  const statusOf = (name) => {
    if (!state || !name) return 'anon';
    if (remoteNames.has(name)) return drag?.moved && name === drag.source ? 'source' : 'remote';
    if (state.jobs[name]?.status === 'running') return 'running';
    if (drag?.moved) {
      if (name === drag.source) return 'source';
      if (mergeability?.source !== drag.source) return 'pending';
      return mergeability.results[name]?.status ?? 'pending';
    }
    if (name === state.defaultBranch) return 'default';
    // An open PR that clashes with GitHub's main line (e.g. after another PR went in) shows as conflicting too.
    if (prClash(name)) return 'conflict';
    // Its work already went into another branch (e.g. an autopilot branch): grey, like one merged into the main line.
    if (state.mergedInto?.[name]?.length) return 'merged';
    // No comparison with the main line (yet): unknown, not "already merged".
    return state.vsDefault[name]?.status ?? 'unknown';
  };

  // ---- pan & zoom -------------------------------------------------------
  const toGraph = (clientX, clientY) => {
    const r = svgRef.current.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.k, y: (clientY - r.top - view.y) / view.k };
  };

  const onWheel = (e) => {
    userMoved.current = true;
    stopViewAnim();
    const r = svgRef.current.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    setView((v) => {
      const k = Math.min(ZOOM.max, Math.max(ZOOM.min, v.k * Math.exp(-e.deltaY * 0.0015)));
      return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
    });
  };

  const startPan = (e) => {
    if (e.target !== svgRef.current && !e.target.classList.contains('bg')) return;
    setSelected(null);
    userMoved.current = true;
    stopViewAnim();
    const start = { cx: e.clientX, cy: e.clientY, ...view };
    const id = e.pointerId;
    // Only this finger (or the mouse) pans; once a second finger has made it a pinch, the pinch moves the picture.
    const move = (ev) => {
      if (ev.pointerId !== id || fingers.current.pinched) return;
      setView((v) => ({ ...v, x: start.x + ev.clientX - start.cx, y: start.y + ev.clientY - start.cy }));
    };
    const up = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // Two fingers on the picture zoom it (touch screens). Every finger that touches the picture is followed from here,
  // before anything under it hears of it; a second finger starts a pinch instead of doing what it touched (such as
  // dragging a branch). The page itself never scrolls or zooms meanwhile (.graph has touch-action: none).
  const onGraphTouch = (e) => {
    if (e.pointerType !== 'touch') return;
    const f = fingers.current;
    const r = svgRef.current.getBoundingClientRect();
    const at = (ev) => ({ x: ev.clientX - r.left, y: ev.clientY - r.top });
    f.at.set(e.pointerId, at(e));
    if (f.at.size === 2) {
      e.stopPropagation();
      const [a, b] = [...f.at.values()];
      f.pinch = { view: viewRef.current, a, b };
      f.pinched = true;
      userMoved.current = true;
      setDrag(null);
    }
    if (f.at.size !== 1) return;
    const move = (ev) => {
      if (!f.at.has(ev.pointerId)) return;
      f.at.set(ev.pointerId, at(ev));
      if (!f.pinch || f.at.size < 2) return;
      const [a1, b1] = [...f.at.values()];
      setView(pinchView(f.pinch.view, f.pinch.a, f.pinch.b, a1, b1));
    };
    const up = (ev) => {
      if (!f.at.delete(ev.pointerId)) return;
      if (f.at.size < 2) f.pinch = null;
      if (f.at.size) return;
      f.pinched = false;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // ---- drag a branch head onto another branch to merge ------------------
  const startDrag = (e, line) => {
    e.stopPropagation();
    e.preventDefault();
    const source = line.name;
    const origin = { x: e.clientX, y: e.clientY };
    // `right`: where the picture ends on screen, so the main line's faint drop line can reach that far (mainDropLine).
    const right = svgRef.current?.getBoundingClientRect().width ?? 0;
    let current = { source, from: line.tip, pointer: line.tip, over: null, moved: false, right };
    setDrag(current);

    const id = e.pointerId;
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      // A second finger made it a pinch (zooming the picture): this is no longer a drag.
      if (fingers.current.pinched) { current = { ...current, moved: false, over: null }; return; }
      // A small wobble while clicking shouldn't start a drag (and so a merge).
      const moved = current.moved || Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) > 12;
      if (moved && !current.moved) {
        api(`/api/mergeability?source=${encodeURIComponent(source)}`).then(setMergeability).catch(() => {});
      }
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-branch]');
      // Only branches here can take changes; remote branches are never changed.
      const over = hit?.dataset.branch && hit.dataset.branch !== source && !hit.dataset.remote ? hit.dataset.branch : null;
      current = { ...current, moved, over, pointer: toGraph(ev.clientX, ev.clientY) };
      setDrag(current);
    };
    const up = async (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDrag(null);
      if (ev.type === 'pointercancel' || fingers.current.pinched) return;
      if (!current.moved) {
        // Clicking a branch's end-dot only selects it (and so shows its side panel). A finger's tap is followed by a
        // click, which must not press a button in the panel that opens under it.
        if (ev.pointerType === 'touch') swallowNextClick();
        setSelected(source);
        return;
      }
      if (current.over) await mergeOrAsk(source, current.over);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // ---- drag the "Your project folder" pin onto another commit to open it in the project folder ---------------------
  const startPinDrag = (e, hereNode) => {
    e.stopPropagation();
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    let current = { pointer: { x: hereNode.x, y: hereNode.y }, target: null, moved: false };
    setPinDrag(current);
    const move = (ev) => {
      const moved = current.moved || Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) > 8;
      const pointer = toGraph(ev.clientX, ev.clientY);
      current = { moved, pointer, target: moved ? nearestCommit(graph.nodes, pointer, 22 / Math.min(view.k, 1)) : null };
      setPinDrag(current);
    };
    // A drag the browser cancelled (e.g. a touch taken over by scrolling) ends without moving anything.
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setPinDrag(null);
      if (ev.type === 'pointercancel') return;
      if (!current.moved) {
        if (ev.pointerType === 'touch') swallowNextClick();
        selectCommit(hereNode.commit.sha);
        return;
      }
      const target = current.target;
      if (target && target.commit.sha !== hereNode.commit.sha) moveHere({ sha: target.commit.sha }, target.commit);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  // `to`: { sha } (a commit), { sha, detach } or { branch } (Undo). `commit` (optional) names the point in the message.
  // Refused for unsaved edits in the folder, it opens the "unsaved changes" window instead of an error; that window
  // calls this again with `unsaved` ({ how: 'keep' | 'discard', stamp }), and then errors are thrown for it to show.
  const moveHere = async (to, commit = null, unsaved = null) => {
    let moved;
    try {
      moved = await api('/api/move-here', unsaved ? { ...to, unsaved } : to);
    } catch (err) {
      const info = unsavedOf(err);
      if (info) setUnsavedMove({ to, commit, info });
      if (unsaved) throw err;
      if (!info) toast(err.message, 'error');
      return;
    }
    setUnsavedMove(null);
    const { before, after, saved } = moved;
    refresh();
    if (before.sha === after.sha && before.branch === after.branch) return;
    const where = after.branch
      ? `Your project folder is now on ${after.branch}`
      : `Your project folder now shows ${commit ? commitName(commit.sha, commit.subject, state) : 'that commit'} (detached, not on a branch)`;
    const back = before.branch ? { branch: before.branch } : { sha: before.sha, detach: true };
    toast(saved ? `${where}. ${keptWords(saved)}` : where, 'ok', { label: 'Undo', run: () => moveHere(back) });
  };
  // Clicking the pin's "uncommitted changes in N files" (or "N untracked files") note: the same window, only to
  // look at the changes and commit or discard them (nothing moves). `resolveUnsaved` is its onResolve; errors are thrown for the window to show, and a list
  // that changed meanwhile comes in as the window's new `info`.
  const openUnsaved = async () => {
    try {
      setUnsavedView(await api('/api/unsaved'));
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const resolveUnsaved = async (how, stamp) => {
    let done;
    try {
      done = await api('/api/unsaved', { how, stamp });
    } catch (err) {
      const info = unsavedOf(err);
      if (info) setUnsavedView((v) => ({ ...v, ...info }));
      throw err;
    }
    setUnsavedView(null);
    refresh();
    toast(resolvedWords(done.saved, done.here?.branch), 'ok');
  };
  // Where a refused move was going, for the "uncommitted changes" window.
  const unsavedWhere = (m) => (m.to.branch ? `to ${m.to.branch}` : m.to.sha ? `to ${commitName(m.to.sha, m.commit?.subject, state)}` : null);

  // On a project that lives on GitHub, merging into the main line here is usually a mistake: suggest a PR instead
  // (not in the customised copy of Branch Space, where merging here is how it's done).
  // Every other drop asks "Merge these branches?" first, so a slip of the mouse never merges anything.
  // Work Claude didn't finish (its job failed or was interrupted) always gets the "Merge unfinished work?" question.
  // A branch with conflicts is never offered for merging: it goes straight to "These branches clash".
  const mergeOrAsk = async (source, target, { skipAdvice = false } = {}) => {
    const advice = !skipAdvice && mergeAdvice({ source, target, state, remoteSource: remoteNames.has(source), mergeHereOk: mergeHereOk(state.repo.id) });
    if (advice) {
      // Conflicts first: there is no point suggesting "Merge here anyway" for a merge that can't happen.
      const check = await api(`/api/merge-preview?source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}`).catch(() => null);
      if (check?.status === 'conflict') {
        setConflict({ source, target, files: check.files, unresolved: !!check.unresolved, unrelated: !!check.unrelated, unfinished: unfinishedWork(state.jobs[source]) });
        return;
      }
    }
    if (advice) {
      setAskMerge({ source, target, advice, join: joinChoice({ source, target, state }), unfinished: unfinishedWork(state.jobs[source]), job: state.jobs[source] ?? null });
      return;
    }
    if (state.jobs[source]?.status === 'running' || state.jobs[target]?.status === 'running') {
      toast('Wait for Claude to finish before merging that branch.', 'warn');
      return;
    }
    let preview;
    try {
      preview = await api(`/api/merge-preview?source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}`);
    } catch (err) {
      toast(err.message, 'error');
      return;
    }
    if (preview.status === 'merged') toast(`${target} already contains everything in ${source}`);
    else if (preview.status === 'conflict') setConflict({ source, target, files: preview.files, unresolved: !!preview.unresolved, unrelated: !!preview.unrelated, unfinished: unfinishedWork(state.jobs[source]) });
    else setConfirmMerge({ source, target, preview, warnings: mergeWarnings(source, target, state), unfinished: unfinishedWork(state.jobs[source]), running: runningInto(target), join: joinChoice({ source, target, state }) });
  };

  // Something still runs on the branch merged into (a server, say, as a job in a chat or the Console): asked about before merging.
  const runningInto = (target) => {
    const running = runningOn(target, state.chatJobs ?? []);
    return running.length ? { ...runningMergeWords(target, state.defaultBranch, running), commands: running.map((r) => r.command) } : null;
  };

  const setAskBeforeMerging = (ask) => {
    setMergeHereOk(state.repo.id, !ask);
    setAskSetting((n) => n + 1);
  };

  // `unfinishedOk`: the user confirmed merging work Claude didn't finish (the server refuses it otherwise).
  // `method`: how it joins the main line just this time ('merge' or 'squash'); left out, the project's setting.
  const merge = async (source, target, { unfinishedOk = false, method = null } = {}) => {
    if (state.jobs[source]?.status === 'running' || state.jobs[target]?.status === 'running') {
      toast('Wait for Claude to finish before merging that branch.', 'warn');
      return;
    }
    try {
      if (method === 'squash') toast(`Squashing ${source} into one commit… (Claude writes its message)`);
      const res = await api('/api/merge', { source, target, unfinishedOk, ...(method ? { method } : {}) });
      if (res.status === 'clean') {
        const undo = res.before && res.after ? { label: 'Undo', run: () => undoMerge(target, res.before, res.after) } : null;
        const how = res.method === 'squash' ? `Squashed ${source} into one commit on ${target}` : `Merged ${source} → ${target}`;
        // Linked GitHub issues: closed now, or closing by themselves once the main line is sent there (see taskIssues.js).
        const { closedNote, notes } = mergeIssueNotes(res, target);
        toast(`${how}${closedNote}`, 'ok', undo);
        for (const n of notes) toast(n.text, n.kind);
      }
      else if (res.status === 'merged') toast(`${target} already contains everything in ${source}`);
      else if (res.status === 'conflict') setConflict({ source, target, files: res.files, unresolved: !!res.unresolved, unrelated: !!res.unrelated });
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // After a PR was accepted: when GitHub didn't allow the way picked for it, say how it went in instead.
  // Accept PR `info.number` with `call` (the request to the server): its line shows it going in from the press on,
  // and the server brings the main line here up to date right after (see runCatchUp in server/project.js).
  const acceptingPr = async (info, call) => {
    setAccepting((a) => [...a.filter((x) => x.number !== info.number), { ...info, settled: false }]);
    try {
      const res = await call();
      setAccepting((a) => a.map((x) => (x.number === info.number ? { ...x, settled: true } : x)));
      refresh();
      return res;
    } catch (err) {
      setAccepting((a) => a.filter((x) => x.number !== info.number));
      throw err;
    }
  };
  // The note's "Try again" (the same catch-up) and putting the note away.
  const retryCatchUp = async (entry) => {
    try {
      await api(`/api/prs/${entry.number}/catch-up`, { base: entry.base, branch: entry.branch, title: entry.title });
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const dismissCatchUp = async (entry) => {
    await api(`/api/prs/${entry.number}/catch-up/dismiss`, {}).catch(() => {});
    refresh();
  };

  const acceptedNote = (res) => {
    if (res?.wanted === 'squash' && res.how !== 'squash') {
      toast(`GitHub doesn't allow squash merging in this project, so PR #${res.number} went in keeping all its commits.`, 'warn');
    } else if (res?.wanted === 'merge' && res.how === 'squash') {
      toast(`GitHub only allows squash merging in this project, so PR #${res.number} was squashed into one commit.`, 'info');
    }
  };

  const undoMerge = async (target, before, after) => {
    try {
      const res = await api('/api/merge/undo', { target, before, after });
      toast(`Took the merge back out of ${target}${issueNote(res.reopenedIssues, 'opened again on GitHub')}`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const resolveWithClaude = async ({ source, target }) => {
    setConflict(null);
    try {
      const { job } = await api('/api/resolve', { source, target });
      toast(`Claude is sorting out the clashes on ${job.branch}`, 'ok');
      setSelected(job.branch);
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const [syncing, setSyncing] = useState(false);
  const getLatest = async () => {
    setSyncing(true);
    try {
      const { summary } = await api('/api/sync', {});
      toast(describeSync(summary), 'ok');
      refresh();
    } catch (err) {
      toast(`Couldn't get the latest version: ${err.message}`, 'error');
    } finally {
      setSyncing(false);
    }
  };

  // ---- sending main itself to GitHub -------------------------------------
  const [sendingMain, setSendingMain] = useState(false);
  const sendMain = async () => {
    setSendingMain(true);
    try {
      const res = await api('/api/send-main', {});
      toast(
        res.sent === 0
          ? `${res.branch} is already the same on ${res.label}`
          : `Sent ${res.sent ? plural(res.sent, 'commit', 'commits') + ' on ' : ''}${res.branch} to ${res.label}`,
        'ok',
      );
      refresh();
    } catch (err) {
      toast(err.message, 'error');
      refresh();
    } finally {
      setSendingMain(false);
    }
  };

  // A branch other than main, sent to GitHub without a PR (the side panel's "Send to GitHub without a PR").
  // Resolves to the branch's new comparison with its copy there, or null when it was refused.
  const sendBranch = async (branch) => {
    try {
      const res = await api('/api/send-branch', { branch });
      toast(
        res.sent === 0
          ? `${branch} is already the same on ${res.label}`
          : `Sent ${res.sent ? plural(res.sent, 'commit', 'commits') + ' on ' : ''}${branch} to ${res.label}`,
        'ok',
      );
      refresh();
      return res;
    } catch (err) {
      toast(err.message, 'error');
      refresh();
      return null;
    }
  };

  // ---- updating the app itself ------------------------------------------
  const update = state?.update;
  // After a restart the server runs a newer version: load its new page too.
  const runningVersion = useRef(null);
  useEffect(() => {
    if (!update?.running) return;
    if (runningVersion.current && runningVersion.current !== update.running) location.reload();
    runningVersion.current = update.running;
  }, [update?.running]);

  // Why the last switch or update didn't happen (for example the new version could not be built).
  const shownNote = useRef(null);
  useEffect(() => {
    if (update?.note && shownNote.current !== update.note) toast(update.note, 'warn');
    shownNote.current = update?.note ?? null;
  }, [update?.note, toast]);

  const busyCount = state
    ? Object.values(state.jobs).filter((j) => j.status === 'running').length +
      Object.values(state.suggestions ?? {}).filter((e) => e.status === 'thinking').length +
      Object.values(state.chats ?? {}).filter((c) => c.status === 'thinking').length +
      Object.values(state.reviews ?? {}).filter((r) => r.status === 'thinking').length +
      (state.tasks?.plan?.status === 'thinking' ? 1 : 0)
    : 0;
  // Updating restarts the whole app, so it waits for Claude in every open project.
  const busyAll = update?.busy ?? busyCount;

  // True while the server hasn't answered the update request yet (the buttons show it and can't be clicked again).
  // Its answer has the update's state ("restarting", or waiting for Claude), which the page shows at once: the server
  // may stop answering a moment later to restart, so a reload can't be waited for.
  const [updating, setUpdating] = useState(false);
  const startUpdate = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      const res = await api('/api/update', {});
      if (!res.update.restarting) {
        toast(`The app will restart with the latest version ${waitSentence(res.update, busyAll)}.`, 'warn');
      }
      showUpdate(res); // the button says "Restarting…" / "Waiting for Claude…" as it unlocks
    } catch (err) {
      toast(`Couldn't update the app: ${err.message}`, 'error');
    } finally {
      setUpdating(false);
    }
  };

  // "Try this branch" (or a PR): run the app itself from it, to try out what was built there (see Trying.jsx).
  const trying = useTry({
    toast,
    showUpdate,
    busyAll,
    onReview: (number) => setReviewing({ number, hint: {} }),
  });
  const tryIt = trying.tryIt;
  // "Suggest this to Branch Space" for a branch of the customised copy (or all of it), and how each suggestion stands.
  const suggest = useSuggest({ customisation: state?.customisation, branches: state?.branches, mainSha: state?.branches?.find((b) => b.name === state.defaultBranch)?.sha, myVersion: state?.myVersion, testCopy: state?.testCopy, busyAll, toast, refresh });
  // A PR can be tried from its details and its review when the app runs from its own project (npm run self-host).
  const tryPr = update?.canTryRefs ? (pr) => tryIt({ pr: pr.number }, `PR #${pr.number}`) : null;
  const triedPr = update?.tried?.kind === 'pr' ? update.tried.number : null;

  // Ask GitHub for a newer version straight away, instead of waiting for the next regular check.
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const checkForUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const res = await api('/api/update/check', {});
      if (res.update.available) toast(res.update.restartOnly ? 'A new version is installed: restart to use it.' : 'A newer version of the app is available.');
      else if (!res.reached) toast("Couldn't reach GitHub to check for a newer version. Try again later.", 'warn');
      else toast('You have the latest version.');
      showUpdate(res); // the button turns into "Update now" (when there is one) as it unlocks
    } catch (err) {
      toast(`Couldn't check for updates: ${err.message}`, 'error');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const cancelUpdate = async () => {
    try {
      const res = await api('/api/update/cancel', {});
      toast(update?.target || update?.action ? 'Switch cancelled' : 'Update cancelled');
      showUpdate(res);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const createBranch = async ({ from, name, prompt, deps, model, runDeps }) => {
    const { job } = await api('/api/branches', { from, name, prompt, idea: newBranch?.idea, deps, fixes: newBranch?.fixes, model, runDeps });
    setNewBranch(null);
    finishHint();
    setSelected(job.branch);
    toast(`Claude started on ${job.branch}`, 'ok');
    refresh();
  };

  // "Continue work on this branch": the new-branch window, but Claude adds the work to the branch itself.
  const keepWorking = async ({ branch, prompt, deps, model, runDeps }) => {
    const { job } = await api('/api/branches/work-on', { branch, prompt, idea: newBranch?.idea, deps, model, runDeps });
    setNewBranch(null);
    setSelected(job.branch);
    toast(`Claude is working on ${job.branch} again`, 'ok');
    refresh();
  };

  // ---- the task list ----------------------------------------------------
  const showTasks = (open) => {
    setTasksOpen(open);
    if (open) raiseWindow('tasks'); // (also when it was open already, e.g. from the chat: to the top)
    localStorage.setItem(TASKS_OPEN_KEY, open ? '1' : '0');
  };

  // Calls a task-list action on the server; its reply holds the new list. Errors become a message.
  const taskApi = async (url, body, { rethrow = false } = {}) => {
    try {
      const res = await api(url, body);
      if (res.tasks) setTasks(res.tasks);
      return res;
    } catch (err) {
      if (rethrow) throw err;
      toast(err.message, 'error');
      return null;
    }
  };

  // `buildNow`: also build it at once; `plan` with it: "Plan and build", Claude picks the model first.
  const addTask = async ({ prompt, base, onBase, buildNow, plan, draft, deps, runDeps, focus, useMap, attachments, model }) => {
    const res = await taskApi('/api/tasks', { prompt, base, onBase: onBase || undefined, idea: newTask?.idea, title: newTask?.title, issue: newTask?.issue, deps, runDeps, focus, useMap, attachments, model, draft: draft || undefined }, { rethrow: true });
    setNewTask(null);
    showTasks(true);
    if (draft) toast('Saved as a draft. It stays out of “Plan tasks” and autopilot until you add it to the list.', 'ok');
    else if (buildNow) await startTask(res.task.id, { plan });
    else toast('Added to the task list', 'ok');
  };


  // `plan`: "Plan and build": Claude first picks the model and reasoning level the task needs (the reply comes once
  // the task has started, after a short wait; the task list shows "Picking a model…" meanwhile).
  // "Carry on now" (autopilot paused for Claude's usage limit): autopilot carries on at once instead of waiting. The
  // task list's paused note, and a branch whose task autopilot holds (see autopilotHolds), offer it.
  const carryOnNow = () => taskApi('/api/tasks/autopilot/resume', {});

  const startTask = async (id, { rethrow = false, plan = false } = {}) => {
    const res = await taskApi('/api/tasks/start', plan ? { id, plan: true } : { id }, { rethrow });
    if (!res) return;
    setOpenTask(null);
    if (res.autopilot) {
      // Autopilot holds this task after the usage limit and carried it on (as with "Carry on now").
      toast(res.task?.branch ? `Autopilot carries on the task on ${res.task.branch}` : 'Autopilot carries on the task as soon as it has room', 'ok');
      if (res.task?.branch) setSelected(res.task.branch);
      refresh();
      return;
    }
    if (res.task?.status === 'waiting') {
      // A task continuing a branch Claude (or a chat, or a command) is busy with: it waits its turn and starts by itself.
      toast(res.task.note || `The task waits for ${res.task.base} to be free`, 'info');
      refresh();
      return;
    }
    setSelected(res.task.branch);
    toast(`Claude started on ${res.task.branch}`, 'ok');
    if (plan && res.task.modelAsk?.status === 'failed') toast('Claude couldn\'t pick a model just now, so it builds with the one in Settings', 'warn');
    refresh();
  };

  // `details`: show the task's own window, even for a question (which is otherwise answered in the branch's chat).
  const clickTask = (task, { edit = false, details = false } = {}) => {
    setEditTask(edit && canEditTask(task));
    const hasBranch = task.branch && state.branches.some((b) => b.name === task.branch);
    if (task.status === 'question' && hasBranch && !details) openChat(task.branch);
    else if ((task.status === 'building' || task.status === 'done') && hasBranch) setSelected(task.branch);
    else if (task.status === 'done') toast(`The branch ${task.branch} isn't there any more`);
    else setOpenTask(task.id);
  };

  const planTasks = () => taskApi('/api/tasks/plan', {});
  const setAutopilot = (opts) => taskApi('/api/tasks/autopilot', opts);

  // Say so when autopilot stops by itself.
  const autopilotNote = state?.tasks?.autopilot?.note;
  const shownAutopilotNote = useRef(undefined);
  useEffect(() => {
    if (shownAutopilotNote.current !== undefined && autopilotNote && autopilotNote !== shownAutopilotNote.current) {
      toast(`Autopilot: ${autopilotNote}`, /done/.test(autopilotNote) ? 'ok' : 'warn');
    }
    if (state) shownAutopilotNote.current = autopilotNote ?? null;
  }, [autopilotNote, toast, state]);

  // ---- removing a branch -------------------------------------------------
  // `also`: what else the person ticked in its window (its Console tabs, files its commands made; see RemoveBranch.jsx).
  // While Claude still builds it, the person was told in that window that Claude stops: `stopClaude` asks the server to.
  const removeBranch = async (branch, also = {}) => {
    refitAfterRemovalSoon(); // note the picture as it is now, before the page can hear of the change
    const stopClaude = state.jobs?.[branch]?.status === 'running';
    const res = await api('/api/branches/remove', { branch, ...also, ...(stopClaude ? { stopClaude: true } : {}) });
    setRemoving(null);
    if (selected === branch) setSelected(null);
    const note = removedNote(branch, res);
    toast(note.text, 'ok', { label: 'Undo', run: () => restoreBranch(branch) });
    if (note.warn) toast(note.warn, 'warn');
    refresh();
  };

  // ---- clearing away branches whose work is all in the main line ----------
  const failedNote = (failed) => failed.map((f) => f.error).join(' ');
  const clearMerged = async ({ local, remote }) => {
    refitAfterRemovalSoon();
    const res = await api('/api/branches/clear-merged', { local, remote });
    setClearingMerged(false);
    if ([...res.local, ...res.remote].includes(selected)) setSelected(null);
    const done = res.local.length + res.remote.length;
    if (done) {
      toast(`Removed ${plural(done, 'merged branch', 'merged branches')}`, 'ok', {
        label: 'Undo',
        run: () => undoClearMerged({ local: res.local, remote: res.remote }),
      });
    }
    if (res.failed.length) toast(`${done ? 'Some were left alone. ' : ''}${failedNote(res.failed)}`, done ? 'warn' : 'error');
    refresh();
  };

  const undoClearMerged = async (which) => {
    try {
      const res = await api('/api/branches/clear-merged/undo', which);
      const back = res.local.length + res.remote.length;
      if (back) toast(`Brought back ${plural(back, 'branch', 'branches')}`, 'ok');
      if (res.failed.length) toast(failedNote(res.failed), 'error');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // ---- rolling a branch back to an earlier commit -------------------------
  const rollBack = async ({ branch, sha }, { mode, expectHead }) => {
    const res = await api('/api/rollback', { branch, sha, mode, expectHead });
    setRollingBack(null);
    setSelected(branch);
    toast(
      mode === 'restore' ? `Added a commit to ${branch} that puts it back to ${sha.slice(0, 7)}` : `Rolled ${branch} back to ${sha.slice(0, 7)}`,
      'ok',
      { label: 'Undo', run: () => undoRollBack(branch, res.before, res.after) },
    );
    refresh();
  };

  const undoRollBack = async (branch, before, after) => {
    try {
      await api('/api/rollback/undo', { branch, before, after });
      toast(`${branch} is back where it was`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const restoreBranch = async (branch) => {
    try {
      await api('/api/branches/restore', { branch });
      toast(`Brought back ${branch}`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // ---- proposing a branch on GitHub (a PR) -------------------------------
  const createPr = async ({ title, body, runApp }) => {
    const branch = prFor;
    const res = await api('/api/prs', { branch, title, body, runApp });
    setPrFor(null);
    toast(`PR #${res.pr.number} created for ${branch}`, 'ok', { label: 'Open on GitHub', run: () => window.open(res.pr.url, '_blank', 'noreferrer') });
    if (res.note) toast(res.note, 'warn');
    else if (runApp && res.update?.pending && !res.update.restarting) {
      toast(`The app will switch to ${branch} ${waitSentence(res.update, busyAll)}.`, 'warn');
    }
    showUpdate(res);
  };

  const updatePr = async (branch) => {
    try {
      const { pr } = await api('/api/prs/update', { branch });
      toast(`Sent the newest changes to PR #${pr.number}`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // An open PR clashes with newer changes on GitHub: Claude fixes it on the PR's own branch.
  // "Continue this task": Claude's job on `branch` stopped part-way; it carries on on the same branch.
  // `model` ("Continue with another model…"): { model, effort } to carry on with, kept as the task's own choice.
  const continueTask = async (branch, { rethrow = false, model = null } = {}) => {
    try {
      const { job, autopilot } = await api('/api/branches/continue', model ? { branch, model } : { branch });
      if (autopilot) {
        // Autopilot holds this task after the usage limit: it carries it on there (as with "Carry on now").
        toast(`Autopilot carries on the task on ${branch}`, 'ok');
        refresh();
        return;
      }
      toast(model ? `Claude is continuing the task on ${job.branch} with the model you picked` : `Claude is continuing the task on ${job.branch}`, 'ok');
      refresh();
      setSelected(job.branch);
      // (Older versions went on on a new branch: then offer to tidy the old one away.)
      if (offerRemoveOld(branch, job.branch, state?.defaultBranch)) setRemoveOld({ oldBranch: branch, newBranch: job.branch });
    } catch (err) {
      if (rethrow) throw err;
      toast(err.message, 'error');
    }
  };

  // Work Claude's usage limit stopped: carry it on by itself at `at` (when the account's limit resets), or not (null).
  const continueLater = async (branch, at) => {
    try {
      await api('/api/branches/continue-later', { branch, at });
      toast(at ? `Claude carries on on ${branch} by itself at ${resetWords(at)}` : `Claude won't carry on on ${branch} by itself`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // A merge window for work Claude didn't finish offers to let Claude finish it first (the safest choice): the way to
  // carry on that fits (at the reset time while the account's usage limit is used up, else now), closing the window
  // (`close`). Null when the work can't be carried on from here (autopilot holds it, or it is a question to answer).
  const finishAction = (source, close) => {
    const job = state?.jobs?.[source];
    if (!canContinue(job) || autopilotHolds(state.tasks, source)) return null;
    const main = continueMain(job, state.account);
    return {
      label: main.label,
      title: main.title,
      run: async () => {
        close();
        if (main.kind === 'signin') openSignIn(state.account);
        else if (main.kind === 'later') await continueLater(source, main.at);
        else await continueTask(source);
      },
    };
  };

  // "Stop": Claude ends its work on `branch` now; the work so far is kept (it can be continued or started over).
  const stopTask = async (branch, andAutopilot = false) => {
    try {
      const res = await api('/api/branches/stop', { branch, ...(andAutopilot ? { andAutopilot: true } : {}) });
      if (res.tasks) setTasks(res.tasks);
      toast(`Stopping Claude${andAutopilot ? ' and autopilot' : ''} on ${branch}. The work so far is kept.`, 'ok');
    } catch (err) {
      toast(err.message, 'error');
      throw err;
    }
  };

  // "Start over from another branch": the unfinished work on `branch` goes, and the same task starts again from `from`.
  const restartTask = async (branch, from) => {
    try {
      const res = await api('/api/branches/restart', { branch, from });
      if (res.tasks) setTasks(res.tasks);
      toast(`Claude is starting the task on ${branch} again, from ${from}`, 'ok');
      refresh();
      setSelected(branch);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Claude stopped on `branch` to ask something: send the answer (or let it decide); it carries on there.
  const answerQuestion = async (branch, answer, { decide = false } = {}) => {
    const res = await api('/api/branches/answer', { branch, answer, decide });
    if (res.tasks) setTasks(res.tasks);
    toast(decide ? `Claude decides for itself and carries on with ${branch}` : `Claude got your answer and carries on with ${branch}`, 'ok');
    refresh();
  };

  // "Get the newest version from GitHub": a branch here that is only behind its copy there takes that copy's newest
  // changes (never a merge), so the picture shows one line again. The panel then shows the branch here.
  const getNewest = async (branch) => {
    try {
      await api('/api/branches/get-newest', { branch });
      toast(`${branch} now has the newest version from ${state.repo.github ? 'GitHub' : 'the shared copy'}`, 'ok');
      setSelected(branch);
    } catch (err) {
      toast(err.message, 'error');
    }
    refresh();
  };

  // "Bring in GitHub's changes": `branch` here and its copy there have both changed. The server downloads that copy,
  // checks whether the two fit together and only then merges it in (see /branches/bring-in-remote); a clash changes
  // nothing and opens "These branches clash", as dragging the copy's end-dot onto the branch does. Sending the result
  // to GitHub is offered afterwards (on the notice, and in the branch's panel until it is sent), never done by itself.
  const [broughtIn, setBroughtIn] = useState(null); // the server's answer after it went in: { branch, after, message, … }
  const bringInRemote = async (branch) => {
    try {
      const res = await api('/api/branches/bring-in-remote', { branch });
      if (res.result === 'clash') {
        setConflict({ source: res.source, target: res.target, files: res.files ?? [], unresolved: !!res.unresolved, unrelated: !!res.unrelated });
      } else if (res.result === 'merged') {
        setBroughtIn(res);
        const send = res.isDefault ? sendMain : () => sendBranch(branch);
        toast(res.message, 'ok', { label: `Send ${branch} to ${res.label}`, run: send });
        setSelected(branch);
      } else {
        toast(res.message, 'ok');
        setSelected(branch);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
    refresh();
  };

  const catchUpPr = async (branch) => {
    try {
      await api('/api/prs/catch-up', { branch });
      toast(`Claude is fixing the clash on ${branch}`, 'ok');
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Claude sorts out PR `number`'s clash: on its branch here when it has one (the same fix as above), otherwise on a
  // branch made here from the PR's work on GitHub (see /prs/:number/fix-clash). Resolves to the branch it works on.
  const fixPrClash = async ({ number, branch }) => {
    const here = branch ?? prBranchHere(state.prs, state.branches, number);
    if (here) {
      await api('/api/prs/catch-up', { branch: here });
      toast(`Claude is fixing the clash on ${here}`, 'ok');
      refresh();
      return here;
    }
    const res = await api(`/api/prs/${number}/fix-clash`, {});
    toast(
      res.fromFork
        ? `Claude is fixing the clash on ${res.branch}. This PR is from someone else's fork, so ${offersPr(state) ? 'afterwards make a new PR from that branch' : "the fix can't be sent to it from here"}.`
        : `Claude is fixing the clash on ${res.branch}, made from PR #${number}`,
      'ok',
    );
    refresh();
    return res.branch;
  };

  // Claude fixes the findings ticked in its review of PR `number` (`findings`: their positions in the review's list),
  // on the PR's branch here, or on one made here from the PR's work on GitHub (see /prs/:number/fix-review). Nothing is
  // sent to GitHub until "Send the newest changes". Resolves to the branch it works on.
  const fixReviewFindings = async ({ number, findings }) => {
    const res = await api(`/api/prs/${number}/fix-review`, { findings });
    toast(
      res.fromFork
        ? `Claude is fixing the findings on ${res.branch}. This PR is from someone else's fork, so ${offersPr(state) ? 'afterwards make a new PR from that branch' : "the fixes can't be sent to it from here"}.`
        : `Claude is fixing the findings on ${res.branch}${res.made ? `, made from PR #${number}` : ''}`,
      'ok',
    );
    refresh();
    return res.branch;
  };

  const checkPrs = async () => {
    try {
      const { changed } = await api('/api/prs/check', {});
      if (!changed.length) toast('No news from GitHub yet');
      refresh();
    } catch (err) {
      toast(`Couldn't ask GitHub: ${err.message}`, 'error');
    }
  };

  // "Check GitHub now": download GitHub's branches, ask about PRs and refresh the open PRs together. For a project
  // opened from a URL the server's download is also "Get latest" (see /github/check), so this one click does both.
  // A failed part shows on the button (error style, and its tooltip says which part and why) and in the toast.
  const [checkingGithub, setCheckingGithub] = useState(false);
  const [githubPrsError, setGithubPrsError] = useState(null);
  const checkGithub = async () => {
    setCheckingGithub(true);
    try {
      const answer = await api('/api/github/check', {});
      setGithubPrsError(answer.prsError ?? null);
      const result = githubCheckResult(answer);
      toast(result.text, result.failed ? 'error' : answer.download?.changed || answer.download?.summary ? 'ok' : undefined);
      refresh();
      if (state?.repo.github) githubOverview.refresh(); // and GitHub's list of open PRs (what it says about each)
    } catch (err) {
      toast(`Couldn't ask GitHub: ${err.message}`, 'error');
    } finally {
      setCheckingGithub(false);
    }
  };

  const followPr = async (branch, runApp) => {
    try {
      await api('/api/prs/run-app', { branch, runApp });
      refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Say so when a PR is accepted or closed (also when it happened while the page was closed: not on first load).
  const prStates = useRef(null);
  useEffect(() => {
    if (!state?.prs) return;
    const prev = prStates.current;
    if (prev) {
      for (const [branch, pr] of Object.entries(state.prs)) {
        if (prev[branch] !== 'open' || pr.state === 'open') continue;
        if (pr.state === 'merged') toast(`PR #${pr.number} (${branch}) was accepted into ${pr.base}`, 'ok');
        if (pr.state === 'closed') toast(`PR #${pr.number} (${branch}) was closed without being accepted`, 'warn');
      }
    }
    prStates.current = Object.fromEntries(Object.entries(state.prs).map(([b, pr]) => [b, pr.state]));
  }, [state?.prs, toast]);

  // Say so when an open PR starts clashing with GitHub's main line (typically right after another PR went in).
  const prClashes = useRef(null);
  useEffect(() => {
    if (!state?.prVsBase) return;
    const now = new Set(Object.entries(state.prVsBase).filter(([b, c]) => c.status === 'conflict' && !newerRemoteCopy(b, state.remoteVsLocal)).map(([b]) => b));
    if (prClashes.current) {
      for (const branch of now) {
        if (prClashes.current.has(branch)) continue;
        const c = state.prVsBase[branch];
        toast(`PR #${c.number} (${branch}) now clashes with ${c.against} and can't be accepted as it is.`, 'warn', {
          label: 'Show',
          run: () => setSelected(branch),
        });
      }
    }
    prClashes.current = now;
  }, [state?.prVsBase, state?.remoteVsLocal, toast, setSelected]);

  // ---- chatting with Claude (nothing gets built) ---------------------------
  const openChat = (branch) => {
    setChatBranch(branch);
    setChatOpen(true);
    setChatPing((n) => n + 1); // unfold it, and show the question Claude waits on there, if any
  };

  // "Talk it over first" in the New task form: the task written so far goes, unsent, into the chat about the branch
  // it would start from, so the person can discuss it with Claude first. A chat holding an earlier conversation is
  // closed first, as its own "New chat" does (kept under Earlier chats), unless Claude is still replying there; then
  // the draft goes under that conversation. Errors are thrown back to the form, which stays open with its text.
  const talkItOver = async ({ prompt, base, focus, attachments }) => {
    const how = chatForDraft(state.chats?.[base]);
    if (how === 'new') setChat(base, (await api('/api/chat/clear', { branch: base })).chat);
    setChatDraft((d) => ({ branch: base, text: talkItOverText(prompt, focus), attachments, n: (d?.n ?? 0) + 1 }));
    openChat(base);
    setNewTask(null);
    if (how === 'busy') toast('Claude is still replying in that chat, so no new chat was started: your draft is in its message box, under that conversation. Send it once Claude has finished.', 'warn');
  };

  // A place asked for by the address or a notification: { branch, place: 'chat' | 'branch' | 'tasks' }.
  openPlaceRef.current = ({ branch, place }) => {
    if (place === 'tasks') return showTasks(true);
    if (!branch || !state?.branches?.some((b) => b.name === branch)) {
      if (branch) toast(`There is no branch called ${branch} here any more.`);
      return showTasks(true);
    }
    if (place === 'chat') openChat(branch);
    else setSelected(branch);
  };
  // The chat stays on its branch: selecting a branch in the picture doesn't switch it. Only the chat's own branch
  // choice or a branch's "Chat with Claude about this work" does.
  const chatTarget = state ? chatBranchFor(chatBranch, state.branches, state.defaultBranch) : null;
  const chatsReplying = Object.values(state?.chats ?? {}).filter((c) => c.status === 'thinking').length;
  // (`runs`: the job ids of the Console runs the message asks about, its chips from "Ask Claude", see askClaude.js.)
  const sendChat = async (text, branch, attachments = [], runs = []) => {
    const { chat } = await api('/api/chat', { text, branch, attachments, ...(runs.length ? { runs } : {}) });
    setChat(branch, chat);
  };
  const resendChat = async (branch) => {
    const { chat } = await api('/api/chat/resend', { branch });
    setChat(branch, chat);
  };
  const stopChat = (branch) => api('/api/chat/stop', { branch }).catch((err) => toast(err.message, 'error'));
  // A command Claude asked to run in the chat: 'approve' ({ id, always }), 'switch' ({ id }: move the project folder to the
  // chat's branch first, see Chats.switchFolderAndRun), 'edit' ({ id, command }: the person changed it), 'skip' ({ id }),
  // 'restore' ({ id }: "Run it after all", see Chats.restoreRun),
  // 'stop', 'force' (after Stop: end it at once), or 'forget' ({ command }: ask again next time). Claude's request to stop a
  // job, close or remove a Console tab or take a command off the queue: 'action-approve', 'action-skip' or 'action-restore' ({ id }). One set up to run by
  // itself later: 'later-approve', 'later-edit' ({ id, command }), 'later-cancel', 'later-stop' or 'later-force' ({ id }). Errors are shown in the chat.
  const chatRun = async (branch, action, body = {}) => {
    // (An approved command runs as a job, shown in its card in the chat, see JobCard.jsx.)
    const res = await api(`/api/chat/run/${action}`, { branch, ...body });
    if (res.chat) setChat(branch, res.chat);
  };

  // ---- the shared Console, in its own window (see ConsoleWindow.jsx and Console.jsx) ------------------------
  // Show the Console window (on tab `tab`, when given): it opens, or unfolds and comes back to the tab if already open.
  // The chat stays as it is.
  // (`run`: one run of the tab to show, rather than its latest; see Console's `look`.)
  const showConsoleTab = (tab, run = null) => {
    setConsoleOpen(true);
    if (tab) setConsoleLook(run ? { tab, run } : tab);
    setConsoleFocus((n) => n + 1);
  };
  // A web page a job made (from its card in a chat or its tab): shown in the Console window.
  const showConsolePage = (page) => {
    setConsolePage(page ?? null);
    if (page) showConsoleTab(null);
  };
  // A Console run's link back to the chat its command came from (`at`, see runChat in consoleTabs.js): the chat opens
  // at the message holding the command, which lights up for a moment (or at the bottom when the message isn't there
  // any more). A chat closed with "New chat" is opened again first, as from Earlier chats. On a phone or a narrow page
  // the Console filled the screen, so it steps aside (what runs there goes on).
  const showRunChat = async (at) => {
    if (!at || at.where === 'gone') return;
    let branch = at.branch;
    if (at.where === 'closed') {
      try {
        branch = (await reopenChat(at.chatId)) ?? branch;
      } catch (err) {
        toast(err.message, 'error');
        return;
      }
    } else setChatBranch(branch);
    setChatOpen(true);
    setChatFind((f) => ({ branch, id: at.messageId, n: (f?.n ?? 0) + 1 }));
    if (phone || window.matchMedia?.('(max-width: 760px)').matches) setConsoleOpen(false);
  };
  // "Ask Claude" on a Console job's tab: the current chat on `branch` (see askChatBranch) opens with the run's chip
  // (`chip`, see askChip) in its message box, beside anything typed there already, for the person to write their
  // question and send. On a phone or a narrow page the Console steps aside, as for a run's link back to its chat.
  const askAboutRun = (branch, chip) => {
    setChatDraft((d) => ({ branch, text: '', attachments: [], runs: [chip], n: (d?.n ?? 0) + 1 }));
    openChat(branch);
    if (phone || window.matchMedia?.('(max-width: 760px)').matches) setConsoleOpen(false);
  };
  const consoleRunningNow = consoleRunning(state?.consoleTabs ?? [], [...(state?.chatJobs ?? []), ...madeRuns(state?.made)]);
  // On a phone the Console button also tells how the work stands (the queue is out of sight in "More").
  const consoleStand = consoleWork(state?.consoleTabs ?? [], [...(state?.chatJobs ?? []), ...madeRuns(state?.made)]);
  const standTitle = consoleWorkTitle(consoleStand);
  // A job asks for a password: its card in the chat, or its tab in the Console, opens to show the box for it.
  useEffect(() => {
    for (const j of state?.chatJobs ?? []) {
      const ask = j.status === 'running' && j.password ? `job:${j.id}:${j.passwordAsks}` : null;
      if (!ask || passwordShown.current.has(ask)) continue;
      passwordShown.current.add(ask);
      if (j.tab) {
        showConsoleTab(j.tab);
        toast('A job in the Console is asking for a password. Type it into the box in its tab.', 'warn');
        continue;
      }
      if (j.branch && state.chats?.[j.branch]?.id === j.chat?.id) openChat(j.branch);
      toast('A command in the chat is asking for a password. Type it into the box on its card.', 'warn');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.chatJobs, toast]);
  const clearChat = async (branch) => {
    try {
      setChat(branch, (await api('/api/chat/clear', { branch })).chat);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  // The quiet "open its chat" line under a task in a chat: the chat on the task's branch opens, starting (when it is
  // still empty) with a short note about the task and what was talked about (see Chats.handoff).
  const openTaskChat = async (branch, { from, taskId }) => {
    try {
      const res = await api('/api/chat/handoff', { branch, from, taskId });
      setChat(res.branch, res.chat);
    } catch (err) {
      toast(err.message, 'error');
    }
    setChatBranch(branch);
  };
  // Go back to a chat closed with "New chat" (errors are shown in the chat). Returns its branch.
  const reopenChat = async (id) => {
    const res = await api('/api/chat/reopen', { id });
    setChat(res.branch, res.chat);
    setChatArchive(res.archive);
    setChatBranch(res.branch);
    return res.branch;
  };
  // Close for good (delete) the chats about other branches not used for a day (or as Settings → Chats and Console says), in one go
  // (errors are shown in the chat).
  // (`stop`: jobs still running from them are stopped; the chat asked first.)
  // (`only`: just these branches' chats, those the "Branches" group of "Earlier chats" counted.)
  const closeOldChats = async (except, { stop = false, only = null } = {}) => {
    const res = await api('/api/chat/close-old', { except, stop, ...(only ? { only } : {}) });
    setSomeChats(res.chats);
    setChatArchive(res.archive);
  };
  // The × by one chat about another branch in "Earlier chats": that chat is deleted (errors are shown in the chat).
  const closeOtherChat = async (branch, { stop = false } = {}) => {
    const res = await api('/api/chat/close', { branch, stop });
    setChat(res.branch, res.chat);
  };
  // Delete for good, in one go, the set-aside chats whose last message is older than Settings → Chats and Console says (errors
  // shown in the chat). (`ids`: just these, those one group of "Earlier chats" counted.)
  const forgetOldClosedChats = async ({ stop = false, ids = null } = {}) => {
    setChatArchive((await api('/api/chat/forget-closed-old', { stop, ...(ids ? { ids } : {}) })).archive);
  };
  // (Errors are shown in the chat.)
  const forgetClosedChat = async (id, { stop = false } = {}) => {
    setChatArchive((await api('/api/chat/forget-closed', { id, stop })).archive);
  };
  // Tell the browser tabs of different projects apart.
  const repoName = state?.repo.name;
  useEffect(() => {
    if (repoName) document.title = `${repoName} · Branch Space`;
  }, [repoName]);

  const [closingProject, setClosingProject] = useState(false);
  const closeProject = async () => {
    try {
      setClosingProject(true);
      await api('/api/close', {});
      window.location.assign(projectPage(null));
    } catch (err) {
      setClosingProject(false);
      toast(err.message, 'error');
    }
  };

  // Which top-bar buttons may fold into "More" when the bar runs out of room (see TopBarFit.jsx). Buttons that need
  // the person's attention stay in sight: a failed GitHub check or "Get latest", a clash with an official update,
  // and usage limits that stop Claude. (Sending the main line and updates never fold; on a phone the chat and Console never fold either.
  // "Go to…" and Settings are not listed: they are always in "More", at every width, see ALWAYS_FOLDED in topbarFit.js.)
  const { className: topbarClass, style: topbarStyle, folded: topbarFolded, barRef: topbarRef } = useTopBarFit({
    suggest: true,
    discard: true,
    clear: true,
    latest: !state?.repo?.remote?.lastSync?.error,
    github: !githubButtonInfo(state?.githubCheck, { remote: state?.repo?.remote, prsError: githubPrsError }).failed,
    myversion: !(state?.myVersion?.running && state.myVersion.clash),
    usage: limitsView(state?.limits)?.level !== 'blocked',
    prs: phone, // only on a phone (see phoneFolded in touch.js)
    queue: phone, // only on a phone (see phoneFolded in touch.js)
    codespace: phone, // only on a phone, where the edge button can't be reached (see phoneFolded in touch.js)
  }, { phone });

  // -----------------------------------------------------------------------
  if (closingProject) return <div className="splash">Closing {state?.repo.name}…</div>;
  if (closed) return <ProjectClosed name={state?.repo.name} error={error} />;
  if (error && !state) return <div className="splash">Can't reach the server: {error}</div>;
  if (!graph) return <div className="splash">Loading branches…</div>;

  const { lines, merges, gaps = [], nodes, remoteMarks, releaseMarks, combinedMarks = [], combinedLinks = [], history } = graph;
  // Remote projects come without `checkout` (their copy isn't the user's own folder), so they get no pin.
  const hereNode = state.checkout ? nodes.get(state.checkout.sha) ?? null : null;
  const named = lines.filter((l) => l.name);
  const dropLine = (() => {
    const at = drag?.moved ? mainDropLine({ lines, defaultBranch: state.defaultBranch, source: drag.source, view, right: drag.right }) : null;
    return at && { ...at, d: `M${at.x1},${at.y} L${at.x2},${at.y}` };
  })();
  // Open PRs from someone else's fork of the project: a row each, like a branch's, out of the commit where the PR's
  // work started (see placeForkRows in layout.js), with the words for its label (see forkPrs.js).
  const forkRows = (graph.forkLines ?? []).map((f) => ({ ...f, text: forkPrText(f.pr, { defaultBranch: state.defaultBranch, maxTitle: forkTitleMax(phone) }) }));
  // The commands that ran on each version drawn (only the runs in a Console tab): a badge on its dot (see
  // CommitRuns.jsx).
  const runsBy = runsByCommit(state.chatJobs ?? [], state.consoleTabs ?? []);
  const runsShown = [...runsBy].filter(([sha]) => nodes.has(sha));
  const selectedFork = selectedForkPr != null ? state.openPrs?.forks?.find((p) => p.number === selectedForkPr) ?? null : null;
  // Open PRs: a dashed line from the branch to where it is proposed to go in.
  // Red when it clashes with where it would go in (GitHub's answer, the app's own check, or the check against main).
  const proposedAll = prLinks({
    lines,
    forkLines: graph.forkLines,
    prs: state.prs,
    githubPrs: githubPrList ?? [],
    goingIn,
    prVsBase: state.prVsBase,
    vsDefault: state.vsDefault,
    remoteVsDefault: state.remoteVsDefault,
    remoteVsLocal: state.remoteVsLocal,
    mergedInto: state.mergedInto,
    defaultBranch: state.defaultBranch,
    labelWidth: (name, { remote, nameRow }) => labelWidth(name, remote, state, { nameRow, chips: chipsFor(name, remote).width }),
    subWidth: (name, { remote }) => labelSubWidth(name, remote, state),
    shape: theme.shape,
  });
  // (All of them can be turned off in Settings, and single ones hidden by clicking the line, then "Hide this line".)
  const proposed = showPrLines ? visiblePrLinks(proposedAll, hiddenPrLines) : [];
  const prStubList = prStubs(proposed, lines);
  // What Claude's review of each open PR says, for the small mark beside its badge and in the open-PRs list (see
  // reviewedBy.js): null for a PR Claude hasn't reviewed.
  const claudeMarkFor = (number, branch) => (number == null || !state.reviews?.[number] ? null : claudeReviewSummary({
    entry: state.reviews[number],
    prHead: prHeadFor(number, { githubPrs: githubPrList ?? [], record: state.prs?.[branch] }),
    here: prHere(state, number),
  }));
  const prMarks = new Map(proposed.map((p) => [p, claudeMarkFor(p.number, p.branch)]));
  // The badges go on a clear spot of their line, away from branch names and the rest (see prBadges.js).
  const prPlaces = placePrBadges(proposed, proposed.length ? pictureObstacles({
    lines, nodes, remoteMarks: [...remoteMarks, ...combinedMarks], releaseMarks, links: proposed, forkLines: graph.forkLines,
    pin: hereNode ? { ...herePinSpace(state), node: hereNode } : null,
    nameWidth: (l) => labelWidth(l.name, l.remote, state, { nameRow: true, chips: chipsFor(l.name, l.remote).width }),
    subText: (l) => labelSubText(l.name, l.remote, state),
  }) : [], { mark: (p) => prMarks.get(p) });
  const hidePrLine = (p) => {
    setPrLineHidden(p, true);
    toast(p.fork
      ? `PR #${p.number} from ${p.owner ? `${p.owner}'s` : "someone's"} fork is hidden from the picture. Settings can show it again.`
      : `The line for ${p.number != null ? `PR #${p.number}` : `the PR of ${p.branch}`} is hidden. Its branch's panel, or Settings, can show it again.`,
      'info', { label: 'Undo', run: () => setPrLineHidden(p, false) });
  };
  // When GitHub last really answered (an earlier time when the latest refresh failed).
  const githubCheckedAt = githubOverview.data?.goodAt ?? githubOverview.data?.fetchedAt ?? null;
  // The branch here the reviewed PR is followed on, for the review view's clash box.
  const reviewHere = reviewing ? prHere(state, reviewing.number) : null;
  const hasRemote = remoteNames.size > 0;
  const mergedCount = (state.merged?.local.length ?? 0) + (state.merged?.remote.length ?? 0);
  const remoteLabel = state.repo.github ? 'GitHub' : 'the shared copy';
  // Which branch the side button opens Code Space on.
  const edgeBranch = codeSpaceBranch({
    selected,
    checkout: state.checkout,
    last: codeSpace && !codeSpace.pr ? codeSpace.branch : null,
    branches: [...state.branches.map((b) => b.name), ...remoteNames],
    defaultBranch: state.defaultBranch,
  });
  const leaveCodeSpace = () => {
    const pr = codeSpace?.pr;
    const fromReview = codeSpace?.fromReview;
    setCodeSpace((c) => c && { ...c, open: false });
    // Came from a review: it was only hidden, so it shows again just as it was. From elsewhere with a PR: its review.
    if (pr && !fromReview) setReviewing({ number: pr.number, hint: { title: pr.title, branch: pr.branch, base: pr.base } });
  };

  // PRs & issues, with its count once known, and the queue's count (it opens QueueList, see below).
  const prsButton = state.repo.github && (
            <button
              className={`fit github-toggle${githubOpen ? ' active' : ''}`}
              onClick={() => (githubOpen ? showWindow('github') : setGithubOpen(true))}
              title={`See the open PRs and issues waiting on GitHub${githubStale ? `. ${githubStale}` : ''}`}
            >
              {githubPrList
                ? `GitHub: ${plural(githubOverview.data.prs.length, 'PR', 'PRs')} · ${plural(githubOverview.data.issues.length, 'issue', 'issues')}`
                : 'GitHub: PRs & issues'}
            </button>
  );
  // (While the person paused the queue, it shows even when empty, so they can see that and resume it.)
  const queuePaused = !!state?.queuePaused;
  const queueText = queueLabel(state?.chatJobs ?? [], queuePaused);
  const queueButton = (
    <button className={`fit queue-toggle${queueOpen ? ' active' : ''}${queuePaused ? ' paused' : ''}`} onClick={() => setQueueOpen((o) => !o)} aria-expanded={queueOpen}
            title={queuePaused
              ? 'The job queue is paused: nothing new starts from it until you resume it. Click to see what waits and to resume it.'
              : 'The job queue: heavy commands that run in slots, one after another. "queued" counts the jobs waiting there (the Console\'s "queued" is the same count; the task list\'s "waiting" counts tasks). Click to see what waits, in order, to reorder it, or to pause it.'}>
      {queueText}
    </button>
  );
  // "Go to…" picked a result: its commit is fetched first when the picture doesn't have it, then jumped to (see pendingJump).
  const jumpTo = async (r) => {
    setGoToOpen(false);
    pendingJump.current = { sha: r.sha, branch: r.kind === 'branch' ? r.branch : null, label: r.label, until: Date.now() + 15_000 };
    if (!state.commits.some((c) => c.sha === r.sha)) {
      try {
        await api('/api/commits/show', { sha: r.sha });
      } catch (err) {
        pendingJump.current = null;
        toast(err.message, 'error');
        return;
      }
      refresh();
    }
    setJumpTick((n) => n + 1);
  };
  // The top bar's buttons that may fold into "More ▾": each is drawn once, in the bar or in the menu.
  const topbarNodes = {
    goto: <GoToButton onOpen={() => setGoToOpen((o) => !o)} phone={phone} active={goToOpen} />,
    clear: mergedCount > 0 && (
      <button
        className="fit clear-merged"
        onClick={() => setClearingMerged(true)}
        title={`Remove branches whose work is all in ${state.defaultBranch} already (here, and if you like on ${remoteLabel}). You pick which ones first.`}
      >
        Clear merged ({mergedCount})
      </button>
    ),
    github: state.repo.github && (
      <GithubCheckButton check={state.githubCheck} remote={state.repo.remote} prsError={githubPrsError}
                         onCheck={checkGithub} checking={checkingGithub} />
    ),
    latest: state.repo.remote && !state.repo.github && (
      <button
        className={`fit${state.repo.remote.lastSync?.error ? ' sync-error' : ''}`}
        onClick={getLatest}
        disabled={syncing}
        title={syncTitle(state.repo.remote)}
      >
        {syncing ? 'Getting latest…' : 'Get latest'}
      </button>
    ),
    myversion: <MyVersionButtons myVersion={state.myVersion} update={update} busyAll={busyAll} toast={toast} showUpdate={showUpdate} />,
    suggest: <SuggestButtons customisation={state.customisation} myVersion={state.myVersion} update={update} suggest={suggest} />,
    discard: <DiscardButton customisation={state.customisation} myVersion={state.myVersion} update={update} suggest={suggest} />,
    usage: <UsageLimits limits={state.limits} account={state.account} />,
    // On a phone, PRs & issues and the queue open from "More" (on a wider screen they stand in the middle of the bar).
    prs: phone && prsButton,
    queue: phone && queueText && queueButton,
    // On a phone, Code Space opens from "More": the button sliding in at the right edge needs a mouse near it.
    codespace: phone && (
      <button className="fit codespace-button" onClick={() => openCodeSpace(edgeBranch)} title={`See the code of "${edgeBranch}" in Code Space: its parts, files, classes and functions, and how they connect`}>
        <span className="tb-label"><span><span aria-hidden="true">✦</span> Code Space</span>
          <span className="tb-hint">Explore the code: parts, files and how they connect</span></span>
      </button>
    ),
    settings: (
      <button className="fit settings-toggle" onClick={() => { setSettingsAt(null); setSettingsOpen(true); showWindow('settings'); }} title="How Branch Space looks, which branch is the main line, checking for a newer version of the app, and reporting a problem or idea">
        <span aria-hidden="true">⚙</span> Settings
      </button>
    ),
  };
  // The project chooser: in the top bar, and on a phone also in the chat's header, as the chat covers the top bar there.
  const projectSwitcher = (
    <ProjectSwitcher current={state.repo} projects={state.projects ?? []} busyHere={busyCount} onClose={closeProject}
                     onPutOnGithub={() => setPuttingOnGithub(true)} />
  );
  const barItem = (key) => !topbarFolded.includes(key) && tbItem(key, topbarNodes[key]);

  // (A run's "used bike-fit · feature/x" tags take each linked project's colour from this list, and say from
  // depStatus when that branch is merged there now or removed, see UsedTags.)
  const linkedList = state.links ?? NO_LINKS;
  return (
    <WindowOrder.Provider value={windowStack}>
    <LinkedProjects.Provider value={linkedList}>
    <OtherBranches.Provider value={state.depStatus ?? NO_DEP_STATUS}>
    <QueuePaused.Provider value={queuePaused}>
    <div className={`app${phone ? ' phone' : ''}`}>
      <TouchTips />
      <div className={`branch-world${codeSpace?.open ? ' away' : ''}`} aria-hidden={codeSpace?.open || undefined}>
      {/* One line that never wraps whenever it fits, in three columns: the project and its clean-up on the left, PRs &
          issues and the chat in the true middle, the rest on the right. Buttons that don't fit fold into "More ▾" at
          the right end (see TopBarFit.jsx), at any window width. When the buttons that never fold still need more room,
          the title keeps only its logo (logo-only), then the middle pair drops to a second line at the left edge, under
          the logo ('two', with the full title again if it fits), and last each part gets a line of its own, all at the
          left ('stacked'); the layouts are .branch-topbar's classes in styles.css, and phones have their own ('phone').
          The key to the line colours is not up here: it floats in the picture's bottom-left corner. */}
      <header className={`topbar branch-topbar ${topbarClass}`} style={topbarStyle} ref={topbarRef}>
        <div className="topbar-start">
          <div className="title" data-tb="title">
            <Logo /><span className="title-name"> Branch Space</span>
            {/* While a branch or a PR is being tried, the "Trying … ▾" chip with the ways back (part of the title: it never folds). */}
            <MyVersionTag myVersion={state.myVersion} update={update} customisation={state.customisation} defaultBranch={state.defaultBranch}
                          prs={state.prs} busyAll={busyAll} toast={toast} showUpdate={showUpdate} suggest={suggest} onTry={tryIt} />
            <TestCopyTag testCopy={state.testCopy} />
            {projectSwitcher}
          </div>
          {/* Next to the project chooser, on the left: clearing merged branches. */}
          <div className="tb-group topbar-left">
            {barItem('clear')}
          </div>
        </div>
        {/* In the middle, side by side: what is waiting on GitHub, chatting with Claude, the Console and the queue. On a wider screen they never fold; on a phone PRs & issues and the queue are in "More". */}
        <div className="tb-group topbar-middle">
          {!phone && prsButton}
          <button
            className={`fit chat-toggle${chatOpen ? ' active' : ''}`}
            aria-label={phone ? 'Chat with Claude' : undefined}
            onClick={() => (chatOpen ? setChatOpen(false) : openChat(state.defaultBranch))}
            title={`Talk with Claude about ${state.defaultBranch} without changing anything. Each branch has its own chat: pick another one inside the chat, or use "Chat with Claude about this work" in a branch's panel.`}
          >
            {phone ? <PhoneLines text={chatsReplying && !chatOpen ? 'Chat · replying…' : 'Chat'} />
              : chatsReplying && !chatOpen ? 'Chat · Claude is replying…' : 'Chat with Claude'}
          </button>
          {/* The shared Console's own window, opened and closed here; it says when jobs run there. */}
          <button
            className={`fit consoles-toggle${consoleOpen ? ' active' : ''}${consoleRunningNow ? ' busy' : ''}`}
            onClick={() => (consoleOpen ? setConsoleOpen(false) : showConsoleTab(null))}
            aria-pressed={consoleOpen}
            title={consoleOpen
              ? `Close the Console (what runs there goes on)${phone && standTitle ? `. ${standTitle}` : ''}`
              : `Show the Console: jobs from every branch and chat, to run again or start your own${phone && standTitle ? ` (${standTitle})` : !phone && consoleRunningNow ? ` (${consoleRunningNow === 1 ? 'a job runs' : `${consoleRunningNow} jobs run`} there now${consoleStand.outside > 0 && consoleStand.outside < consoleRunningNow ? `, ${consoleStand.outside} of them outside the queue` : ''})` : ''}`}
          >
            {phone ? <PhoneLines text={consoleWorkLabel(consoleStand)} /> : consoleRunningNow ? `Console · ${runningMark(consoleRunningNow)}` : 'Console'}
          </button>
          {/* The project's queue: how many commands run and wait there; opens the list, where they can be reordered. */}
          {!phone && queueText && (
            <span className="queue-wrap">
              {queueButton}
              {queueOpen && <QueueList jobs={state?.chatJobs ?? []} slots={state?.jobSlots ?? 1} tabs={state?.consoleTabs ?? []} onShowTab={showConsoleTab} toast={toast} onClose={() => setQueueOpen(false)} />}
            </span>
          )}
          {/* On a phone the queue's button is in "More"; its list opens under the bar. */}
          {phone && queueOpen && queueText && (
            <span className="queue-wrap phone-queue">
              <QueueList jobs={state?.chatJobs ?? []} slots={state?.jobSlots ?? 1} tabs={state?.consoleTabs ?? []} onShowTab={showConsoleTab} toast={toast} onClose={() => setQueueOpen(false)} />
            </span>
          )}
        </div>
        {/* On the right, buttons in three groups: keeping branches up to date, the app itself (only while something is
            going on), and the always-there tools (usage, Settings and, when needed, "More"). Empty groups are hidden
            (see .tb-group in styles.css). */}
        <div className="topbar-actions">
          <div className="tb-group">
            {/* On GitHub, "Check GitHub now" also gets the latest branches, so "Get latest" is only for other shared copies. */}
            {barItem('github')}
            {barItem('latest')}
            {tbItem('send', state.defaultVsShared?.ahead > 0 && !state.customisation?.isCustomisation && (
              <button
                className="fit send-main"
                onClick={sendMain}
                disabled={sendingMain}
                title={sendMainTitle(state.defaultBranch, state.defaultVsShared)}
              >
                {sendingMain ? `Sending ${state.defaultBranch}…` : `Send ${state.defaultBranch} to ${state.defaultVsShared.label} (${state.defaultVsShared.ahead} new)`}
              </button>
            ))}
          </div>
          <div className="tb-group">
            {barItem('myversion')}
            {barItem('suggest')}
            {barItem('discard')}
            {tbItem('update', (
              <>{update?.restarting ? (
                <button className="fit update" disabled>
                  <span className="spinner" />
                  {update.action === 'mine' ? 'Switching to your version…'
                    : update.action === 'official' ? 'Going back to the official version…'
                    : update.target ? `Switching the app to ${update.targetLabel ?? update.target}…`
                    : update.restartOnly ? 'Restarting with the new version…'
                    : update.from === 'github' ? 'Installing the latest version and restarting…'
                    : 'Restarting with the latest version…'}
                </button>
              ) : update?.pending ? (
                <button className="fit update" onClick={cancelUpdate} title={waitTitle(update)}>
                  {update.action === 'mine' ? 'Switching to your version'
                    : update.action === 'official' ? 'Going back to the official version'
                    : update.target ? `Switching to ${update.targetLabel ?? update.target}` : update.restartOnly ? 'Restarting' : 'Updating'} {waitShort(update, busyCount)} · Cancel
                </button>
              ) : update?.available && update.restartOnly && !update.trying ? (
                <button
                  className="fit update"
                  onClick={startUpdate}
                  disabled={updating}
                  title={'A newer version of Branch Space is installed already, but the app is still running the version it started with. ' +
                    `Restarts the app with the same projects open, without downloading anything again; ${WAITS_FOR}.`}
                >
                  {updating && <span className="spinner" />}{updating ? 'Restarting…' : 'Restart to use the new version'}
                </button>
              ) : update?.available && update.trying ? (
                <button
                  className="fit check-update"
                  onClick={() => toast('A newer Branch Space is available. Go back to your version (or the official version) first, then update.', 'warn')}
                  title="A newer Branch Space is available, but the app is trying a branch right now. Go back to your version (or the official version) first, then update."
                >
                  Update after going back
                </button>
              ) : update?.available && state.myVersion?.clash ? null : update?.available ? (
                <button
                  className="fit update"
                  onClick={startUpdate}
                  disabled={updating}
                  title={update.customised
                    ? `A newer official version of Branch Space is on GitHub (${plural(update.behind, 'commit', 'commits')} that your version doesn't have yet). ` +
                      `Brings them in and keeps your customisation, then restarts the app with the same projects open; ${WAITS_FOR}. ` +
                      'If they clash with your changes, or the result can\'t be installed, the app keeps the version it has and tells you.'
                    : update.from === 'github'
                    ? `A newer version of Branch Space is on GitHub (${plural(update.behind, 'commit', 'commits')} since the running version). ` +
                      `Downloads and installs it, then restarts the app with the same projects open; ${WAITS_FOR}. ` +
                      'If the new version can\'t be installed, the app keeps the version it has.'
                    : `A newer version of this app is on ${update.branch} (${plural(update.behind, 'commit', 'commits')} since the running version). ` +
                      `Restarts the app; ${WAITS_FOR}.`}
                >
                  {updating && <span className="spinner" />}{updating ? 'Updating…' : 'Update app'}
                </button>
              ) : null}</>
            ))}
          </div>
          <div className="tb-group">
            {barItem('usage')}
            <MoreMenu count={topbarFolded.length}>
              {TOPBAR_MENU_ORDER.map((group) => {
                const keys = group.keys.filter((key) => topbarFolded.includes(key));
                return keys.length > 0 && (
                  <div className="tb-menu-group" key={group.keys[0]}>
                    {group.heading && <div className="tb-menu-heading">{group.heading}</div>}
                    {keys.map((key) => tbItem(key, topbarNodes[key]))}
                  </div>
                );
              })}
            </MoreMenu>
          </div>
        </div>
      </header>
      {goToOpen && <GoToPanel state={state} phone={phone} onPick={jumpTo} onClose={closeGoTo} resolveHash={resolveHash} searchMessages={searchMessages} />}

      <div className="stage">
        <Backdrop kind={theme.backdrop} view={view} />
        <svg ref={svgRef} className="graph" onWheel={onWheel} onPointerDown={startPan} onPointerDownCapture={onGraphTouch}>
          <defs>
            <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="4" result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`} className={sliding || graph?.moved?.length ? 'lanes-slide' : undefined}>
            {/* older history folded away: lines fade out to the left, into space */}
            {history && (
              <mask id="history-fade" maskUnits="userSpaceOnUse" x={-1e6} y={-1e6} width={2e6} height={2e6}>
                <linearGradient id="history-fade-grad" gradientUnits="userSpaceOnUse" x1={history.start.x} y1={0} x2={-DX * 0.15} y2={0}>
                  <stop offset="0" stopColor="#fff" stopOpacity={0} />
                  <stop offset="1" stopColor="#fff" stopOpacity={1} />
                </linearGradient>
                <rect x={-1e6} y={-1e6} width={2e6} height={2e6} fill="url(#history-fade-grad)" />
              </mask>
            )}
            {/* While a branch is dragged, the main line reaches on faintly to the right edge, so a branch far ahead of it
                can be dropped there. Drawn under everything else: another branch's line or dot it passes still takes
                the drop. Dropping on it is dropping on the main line (data-branch). */}
            {dropLine && (
              <g className={`main-reach ${drag.over === state.defaultBranch ? 'over' : ''}`} data-branch={state.defaultBranch}
                 style={{ '--c': STATUS_COLOR[statusOf(state.defaultBranch)] }}>
                {/* the spot that takes the drop: about 9 screen pixels either side, however far the picture is zoomed */}
                <path className="hit" d={dropLine.d} style={{ strokeWidth: 18 / view.k }} />
                <path className="glow" d={dropLine.d} filter="url(#glow)" />
                <path className="core" d={dropLine.d} />
                <title>{`Drop here to merge into ${state.defaultBranch}`}</title>
              </g>
            )}
            <g mask={history ? 'url(#history-fade)' : undefined}>
            {/* merge strands */}
            {merges.map((m, i) => (
              <path key={i} className="merge-strand" d={mergePath(m.from, m.to, theme.shape)} style={{ stroke: STATUS_COLOR[statusOf(m.branch)] }} />
            ))}

            {/* an old commit from outside the commits loaded (a release, or one jumped to): a dashed gap to where its
                line's loaded part starts, as the commits in between aren't drawn (see placeDetached in layout.js) */}
            {gaps.map((g) => (
              <path key={`gap-${g.sha}`} className="history-gap" d={`M${g.from.x},${g.from.y} L${g.to.x},${g.to.y}`}
                    style={{ '--c': STATUS_COLOR[statusOf(g.branch)] }}>
                <title>Older commits between these two aren't drawn</title>
              </path>
            ))}

            {/* a branch combined into one step: a dotted line from where the branch was then to that step. Under the branch
                lines and dots, so those keep their clicks and drags, and out of the way altogether while a branch is dragged. */}
            {combinedLinks.map((l) => {
              const d = mergePath(l.from, l.to, theme.shape);
              return (
                <g key={`combined-link-${l.sha}`} className={`combined-link ${selectedCommit === l.sha ? 'selected' : ''} ${drag?.moved ? 'passive' : ''}`}
                   onClick={(e) => { e.stopPropagation(); selectCommit(l.sha); }}>
                  <path className="hit" d={d} />
                  <path className="dots" d={d} />
                  {l.carriesOn && <circle className="from" cx={l.from.x} cy={l.from.y} r={10} />}
                  <title>{combinedLinkTitle(l)}</title>
                </g>
              );
            })}

            {/* branch lines */}
            {lines.map((l) => {
              const status = statusOf(l.name);
              const color = STATUS_COLOR[status];
              const d = flowPath(l.points, theme.shape);
              const isOver = drag?.over === l.name;
              const cls = `line ${status} ${l.remote ? 'remote' : ''} ${selected === l.name ? 'selected' : ''} ${isOver ? 'over' : ''}`;
              return (
                <g key={l.id} className={cls} data-branch={l.name ?? undefined} data-remote={l.remote || undefined} style={{ '--c': color }}
                   onClick={(e) => { e.stopPropagation(); l.name && setSelected(l.name); }}>
                  <path className="hit" d={d} />
                  <path className="glow" d={d} filter="url(#glow)" />
                  <path className="core" d={d} />
                  {l.name && !l.remote && <path className="flow" d={d} />}
                  {theme.leaves && !l.remote && vineLeaves(l.points, { dx: DX }).map((f, i) => (
                    <path key={i} className="leaf" d={LEAF} style={{ transform: `translate(${f.x}px,${f.y}px) scale(1,${f.side})` }} />
                  ))}
                </g>
              );
            })}

            {/* PRs from someone else's fork: a row each, coming in faint from space where it leaves the main line and
                turning solid toward its end (their end-dots and labels are drawn with the branches' further down) */}
            {forkRows.map((f) => {
              const d = flowPath(f.points, theme.shape);
              const gid = `fork-fade-${f.number}`;
              return (
                <g key={`fork-${f.number}`} className={`fork-row ${selectedForkPr === f.number ? 'selected' : ''}`}
                   onClick={(e) => { e.stopPropagation(); selectForkPr(f.number); }}>
                  <linearGradient id={gid} gradientUnits="userSpaceOnUse" x1={f.start.x} y1={0} x2={f.tip.x} y2={0}>
                    <stop offset="0" className="fade-out" />
                    <stop offset="0.75" className="fade-in" />
                  </linearGradient>
                  <path className="hit" d={d} />
                  <path className="core" d={d} style={{ stroke: `url(#${gid})` }} />
                  <title>{f.text.title}</title>
                </g>
              );
            })}
            </g>

            {/* the way back into older history: click the faded start of the main line to see more of it */}
            {history && (
              <g className="history-tail" onClick={(e) => { e.stopPropagation(); setRecent((r) => Math.max(r, (graph.nodes.size || 0)) + HISTORY_STEP); }}>
                <rect className="hit" x={history.start.x - 12} y={-22} width={-history.start.x + 4} height={44} rx={10} />
                {/* kept readable however far the picture is zoomed out */}
                <g transform={`translate(${history.start.x - 10},0) scale(${1 / Math.min(view.k, 1)})`}>
                  <text className="more" y={0} textAnchor="end">
                    {history.hidden} earlier {history.hidden === 1 ? 'change' : 'changes'}
                  </text>
                  <text className="hint" y={14} textAnchor="end">click to show more</text>
                </g>
                <title>{`Older history is folded away to keep the picture tidy. Click to show up to ${HISTORY_STEP} earlier changes.`}</title>
              </g>
            )}
            {recent > RECENT_COMMITS && (history || nodes.size > RECENT_COMMITS + 3) && (
              <g className="history-tail fold" onClick={(e) => { e.stopPropagation(); setRecent(RECENT_COMMITS); }}>
                <g transform={`translate(${history ? history.start.x - 10 : -16},0) scale(${1 / Math.min(view.k, 1)})`}>
                  <text className="hint" y={history ? 28 : 4} textAnchor="end">fold away older history</text>
                </g>
                <title>Hide the older changes again, so the picture shows only recent work.</title>
              </g>
            )}

            {/* where the shown PRs would land: a short plain stub on from the target branch's latest commit to the
                ring(s), in that branch's own colour, so the ring doesn't float in empty space */}
            {prStubList.map((s) => (
              <g key={`pr-stub-${s.key}`} className="pr-stub" data-branch={s.line} style={{ '--c': STATUS_COLOR[statusOf(s.line)] }}>
                <path d={s.d} />
              </g>
            ))}

            {/* proposed merges (open PRs); their badges are drawn further down, on top of everything */}
            {proposed.map((p) => (
              <g key={`pr-${p.key}`} className={`pr-link ${p.conflict && !p.goingIn ? 'conflict' : ''} ${p.goingIn ? 'going-in' : ''} ${(p.fork ? selectedForkPr === p.number : selected === p.line) ? 'selected' : ''} ${hoveredPr === p.key ? 'hover' : ''}`}
                 onClick={(e) => { e.stopPropagation(); setPrMenu({ key: p.key, at: { x: e.clientX, y: e.clientY } }); }}>
                <path className="hit" d={p.d} />
                <path className="dash" d={p.d} />
                {p.landing && <circle className="landing" cx={p.landing.x} cy={p.landing.y} r={5} />}
                <title>{prLinkTitle(p, githubCheckedAt, githubStale)}</title>
              </g>
            ))}

            {/* commits */}
            {[...nodes.values()].map((n) => (
              <circle key={n.commit.sha} className={`commit ${selectedCommit === n.commit.sha ? 'selected' : ''}`} cx={n.x} cy={n.y} r={5}
                      style={{ '--c': STATUS_COLOR[statusOf(n.branch)] }}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectCommit(n.commit.sha);
                      }}>
                <title>{`${n.commit.sha.slice(0, 7)} ${n.commit.subject}\n${n.commit.author} · click to look at this commit`}</title>
              </circle>
            ))}

            {/* the commit or branch end just jumped to with "Go to…": a ring that fades out */}
            {jumpFlash && (() => {
              const at = jumpFlash.at ?? nodes.get(jumpFlash.sha);
              return at && <circle key={`jump-${jumpFlash.n}`} className="jump-flash" cx={at.x} cy={at.y} r={16} />;
            })()}

            {/* the commands that ran on a version: "▶ 3", hollow when one had changes not saved yet; click for the list */}
            {runsShown.map(([sha, runs]) => (
              <RunsBadge key={`runs-${sha}`} node={nodes.get(sha)} runs={runs} open={runsMenu?.sha === sha}
                         onOpen={(at) => setRunsMenu((m) => (m?.sha === sha ? null : { sha, at }))} />
            ))}

            {/* remote branches that point at a commit already drawn on a line here */}
            {remoteMarks.map((m) => (
              <g key={m.sha} className={`remote-mark ${selected && m.names.includes(selected) ? 'selected' : ''}`}
                 style={{ transform: `translate(${m.node.x}px,${m.node.y}px)` }}
                 onClick={(e) => { e.stopPropagation(); setSelected(m.names[0]); }}>
                <circle className="ring" r={10} />
                <text className="name" y={m.labelY} textAnchor="middle">{m.names.join(', ')}</text>
                <title>{`${m.names.join(', ')}: ${m.names.length === 1 ? 'this branch is' : 'these branches are'} at this point on GitHub. Click for details.`}</title>
              </g>
            ))}

            {/* a whole branch combined into one step: a ring in the colour of finished work and the branch's name under it
                (or just how many steps it holds, when the dotted line above leads to the branch); click to look at the step, and from there at the branch's original steps */}
            {combinedMarks.map((m) => (
              <g key={`combined-${m.sha}`} className={`combined-mark ${selectedCommit === m.sha ? 'selected' : ''}`}
                 style={{ transform: `translate(${m.node.x}px,${m.node.y}px)` }}
                 onClick={(e) => { e.stopPropagation(); selectCommit(m.sha); }}>
                <circle className="ring" r={9} />
                <line className="stem" x1={0} y1={9} x2={0} y2={m.labelY - 11} />
                <text className="name" y={m.labelY} textAnchor="middle">{m.names[0]}</text>
                <title>{combinedMarkTitle(m)}</title>
              </g>
            ))}

            {/* releases ("v1.4"): a flag above the commit; click to look at that commit and its release notes */}
            {releaseMarks.map((m) => (
              <g key={`release-${m.sha}`} className={`release-mark ${selectedCommit === m.sha ? 'selected' : ''}`}
                 style={{ transform: `translate(${m.node.x}px,${m.node.y}px)` }}
                 onClick={(e) => { e.stopPropagation(); selectCommit(m.sha); }}>
                {!m.dx && <line className="pole" x1={0} y1={-6} x2={0} y2={m.labelY + 3} />}
                <path className="flag" d={`M ${m.dx - 6} ${m.labelY - 11} H ${m.dx + m.width - 6} l -5 7 l 5 7 H ${m.dx - 6} Z`} />
                <text className="name" x={m.dx + 2} y={m.labelY}>{m.names.join(', ')}</text>
                <title>{`Release ${m.names.join(', ')}. Click to see its release notes.`}</title>
              </g>
            ))}

            {/* The "Your project folder" pin: the commit the project's own folder has open */}
            {hereNode && (() => {
              const t = youAreHereText(state.checkout, { sharedLabel: state.repo.github ? 'GitHub' : 'the shared copy', folder: state.repo.path });
              const dragging = pinDrag?.moved;
              // While dragging, the pin snaps onto the commit it would go to, or follows the pointer.
              const at = dragging ? (pinDrag.target ?? pinDrag.pointer) : hereNode;
              const label = dragging
                ? pinDrag.target && pinDrag.target.commit.sha !== hereNode.commit.sha
                  ? `Open “${pinDrag.target.commit.subject.slice(0, 48)}” in your project folder`
                  : 'Drop on a commit to open it in your project folder'
                : t.label;
              const notes = dragging ? [] : t.notes;
              return (
                <>
                  {dragging && <circle className="here-origin" cx={hereNode.x} cy={hereNode.y} r={9} />}
                  <g className={`here-pin ${notes.some((n) => n.warn) ? 'warn' : ''} ${dragging ? 'dragging' : ''} ${dragging && !pinDrag.target ? 'loose' : ''}`}
                     transform={`translate(${at.x},${at.y})`}
                     onPointerDown={(e) => startPinDrag(e, hereNode)}
                     onClick={(e) => e.stopPropagation()}>
                    <circle className="ring" r={9} />
                    <path className="pin" d="M0,-8 L-5,-19 A6,6 0 1,1 5,-19 Z" />
                    {/* a small folder in the pin's head: the pin is about the project folder */}
                    <path className="pin-folder" d="M-3.5,-24.6 h2.6 l1,1.1 h3.4 v4.6 h-7 Z" />
                    <text className="name" x={-12} y={-22 - 13 * notes.length} textAnchor="end">{label}</text>
                    {notes.map((n, i) => {
                      const y = -22 - 13 * (notes.length - 1 - i);
                      const text = <text className={`note ${n.warn ? 'warn' : ''}`} x={-12} y={y} textAnchor="end">{n.text}</text>;
                      if (!n.unsaved && !n.untracked) return <g key={i}>{text}</g>;
                      // The "uncommitted changes" (or "untracked files") note opens them: its own click target, so it never starts a drag of the pin.
                      const w = textWidth(n.text, 10.5) + 8;
                      const see = n.unsaved ? 'See the uncommitted changes' : 'See the untracked files';
                      return (
                        <g key={i} className="note-link" role="button" tabIndex={0} aria-label={see}
                           onPointerDown={(e) => e.stopPropagation()}
                           onClick={(e) => { e.stopPropagation(); openUnsaved(); }}
                           onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openUnsaved(); } }}>
                          <rect className="note-hit" x={-12 - w + 4} y={y - 10} width={w} height={13} rx={3} />
                          {text}
                          <title>{see}</title>
                        </g>
                      );
                    })}
                    {!dragging && <title>{`${t.title}\nClick to look at this point · drag onto another commit to open that one in your project folder instead.`}</title>}
                  </g>
                </>
              );
            })()}

            {/* drag ghost */}
            {drag?.moved && (
              <path className={`drag-ghost ${drag.over ? statusOf(drag.over) : ''}`} d={mergePath(drag.from, drag.pointer, theme.shape)} />
            )}

            {/* heads + labels */}
            {named.map((l) => {
              const status = statusOf(l.name);
              const job = state.jobs[l.name];
              const unfinished = l.remote ? null : unfinishedWork(job);
              const h = l.tip;
              const count = l.remote ? null : state.commitCounts?.[l.name];
              const sync = l.remote ? null : remoteSyncText(l.name, state);
              // Long names are drawn shortened ("…"); the tooltip then starts with the whole name.
              const shownName = shownBranchName(l.name, state);
              const fullName = shownName !== l.name ? l.name : null;
              return (
                <g key={l.id} className={`head ${status} ${l.remote ? 'remote' : ''} ${unfinished ? 'unfinished' : ''} ${unfinished?.waits ? 'out-of-usage' : ''}`} data-branch={l.name} data-remote={l.remote || undefined}
                   style={{ '--c': STATUS_COLOR[status], transform: `translate(${h.x}px,${h.y}px)` }}>
                  {unfinished && <circle className="unfinished-ring" r={16} />}
                  {/* A bigger, unseen spot to touch (touch screens only, see styles.css). */}
                  <circle className="touch-hit" r={22} onPointerDown={(e) => startDrag(e, l)} />
                  <circle className="handle" r={l.remote ? 9 : 11} onPointerDown={(e) => startDrag(e, l)}>
                    <title>
                      {l.remote
                        ? 'This branch is on GitHub. Drag onto a branch here to bring its changes in · click for details'
                        : 'Drag onto another branch to merge into it · click to see what is on it'}
                    </title>
                  </circle>
                  <g className="label" transform={`translate(18,${labelOffsetY(l.lane)})`} onClick={(e) => { e.stopPropagation(); setSelected(l.name); }}>
                    <text className="name">
                      {shownName}
                      {count != null && (
                        <tspan className="count" dx={8}>{commitCountText(count, l.name === state.defaultBranch)}</tspan>
                      )}
                      {sync && <tspan className="sync" dx={8}>{sync.text}</tspan>}
                      {!l.remote && state.customisation?.isCustomisation && branchTag(branchSuggestion(state.customisation, l.name)) && (
                        <tspan className={`suggestion-tag suggestion-${branchSuggestion(state.customisation, l.name).state}`} dx={8}>
                          {branchTag(branchSuggestion(state.customisation, l.name))}
                        </tspan>
                      )}
                      <title>{[...new Set([fullName, ...(l.remote ? [remoteTitle(l.name)] : [commitCountTitle(count, l.name, state.defaultBranch), sync?.title])].filter(Boolean))].join('\n')}</title>
                    </text>
                    {/* other projects' branches it goes together with: a chip for each (click for its menu) */}
                    {!l.remote && (
                      <BranchChips row={chipsFor(l.name)} x={labelWidth(l.name, false, state, { nameRow: true }) + CHIPS_GAP} selected={depMenu?.key ?? null}
                                   onOpen={(chip, at) => setDepMenu((m) => (m?.key === chip.key ? null : { key: chip.key, at }))} />
                    )}
                    {l.remote && <text className="sub" y={16}>{remoteSubText(l.name, state)}</text>}
                    {job?.status === 'running' && <text className="sub" y={16}>{workingText(job)}</text>}
                    {job?.status === 'running' && planProgress(job) && (
                      <g className="plan-mini" transform="translate(0,22)">
                        <rect className="plan-mini-track" width={PLAN_MINI_WIDTH} height={3} rx={1.5} />
                        <rect className="plan-mini-fill" width={PLAN_MINI_WIDTH * planProgress(job).fraction} height={3} rx={1.5} />
                        <title>{`${planProgress(job).label} (Claude's plan; surprises can add steps)\n${planProgress(job).title}`}</title>
                      </g>
                    )}
                    {unfinished && <text className={`sub ${unfinished.waits ? 'out-of-usage' : 'fail'}`} y={16}>{unfinishedSubText(unfinished)}<title>{unfinished.long}</title></text>}
                    {job?.status !== 'running' && !unfinished && prClash(l.name) && (
                      <text className="sub fail" y={16}>{prClashText(prClash(l.name))}</text>
                    )}
                    {job?.status !== 'running' && !unfinished && !prClash(l.name) && state.suggestions?.[l.name]?.status === 'thinking' && (
                      <text className="sub" y={16}>Claude is thinking of ideas…</text>
                    )}
                  </g>
                </g>
              );
            })}

            {/* the ends of the rows of PRs from someone else's fork: a hollow dot, the label (the title shortened, all of it
                in the hover text) */}
            {forkRows.map((f) => (
              <g key={`fork-head-${f.number}`} className={`fork-head ${selectedForkPr === f.number ? 'selected' : ''}`}
                 style={{ transform: `translate(${f.tip.x}px,${f.tip.y}px)` }}
                 onClick={(e) => { e.stopPropagation(); selectForkPr(f.number); }}>
                <circle className="touch-hit" r={22} />
                <circle className="handle" r={9} />
                <g className="label" transform={`translate(18,${labelOffsetY(f.lane)})`}>
                  <text className="name">{f.text.label}</text>
                </g>
                <title>{f.text.title}</title>
              </g>
            ))}

            {/* PR badges, drawn last so nothing covers them even where the picture has no clear spot */}
            {proposed.map((p) => {
              const badge = prBadgeText(p);
              const at = prPlaces.get(p);
              const mark = prMarks.get(p);
              const row = badge ? badgeRow(badge, mark?.short ?? null, !!mark?.busy) : null;
              return (
                <g key={`pr-badge-${p.key}`} className={`pr-link ${p.conflict && !p.goingIn ? 'conflict' : ''} ${p.goingIn ? 'going-in' : ''}`}
                   onMouseEnter={() => setHoveredPr(p.key)} onMouseLeave={() => setHoveredPr(null)}
                   onClick={(e) => { e.stopPropagation(); setPrMenu({ key: p.key, at: { x: e.clientX, y: e.clientY } }); }}>
                  {badge && (
                    <g className="badge" style={{ transform: `translate(${at.badge.x}px,${at.badge.y}px)` }}
                       onClick={(e) => { e.stopPropagation(); setReviewing(prLinkReview(p)); }}>
                      <rect x={row.badgeX - pillWidth(badge) / 2} y={-9} width={pillWidth(badge)} height={18} rx={9} />
                      <text textAnchor="middle" x={row.badgeX} y={3.5}>{badge}</text>
                      <title>{`Open PR #${p.number} (${p.fork ? `from ${p.owner ? `${p.owner}'s` : "someone's"} fork` : p.branch} into ${p.base}): what it changes, its comments, and where you can review or accept it.${githubStale ? ` ${githubStale}` : ''}`}</title>
                    </g>
                  )}
                  {badge && mark && (
                    // Claude's own review of the PR: a private check, drawn apart from the PR's badge (faded when it
                    // was of an older version, with the pulsing dot while Claude reviews or fixes).
                    <g className={`claude-mark${mark.outdated ? ' outdated' : ''}`} style={{ transform: `translate(${at.badge.x + row.markX}px,${at.badge.y}px)` }}
                       onClick={(e) => { e.stopPropagation(); setReviewing({ ...prLinkReview(p), tab: 'review' }); }}>
                      <rect x={-row.markWidth / 2} y={-8} width={row.markWidth} height={16} rx={8} />
                      {mark.busy && <circle className="claude-mark-dot" cx={-row.markWidth / 2 + 8} cy={0} r={2.6} />}
                      <text textAnchor="middle" x={mark.busy ? 4.5 : 0} y={3.5}>{mark.short}</text>
                      <title>{mark.tooltip}</title>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
        {/* This project's Claude account is signed out, or soon will be (see SignedOutNotice.jsx). */}
        <SignedOutNotice state={state} toast={toast} onChanged={refresh} />
        {/* "This project seems to use bike-fit … Add it to the projects it uses?" (see server/linkSuggest.js). */}
        <LinkSuggestion project={state.repo.name} linkedKey={(state.links ?? []).map((l) => l.path).join('\n')} onLinked={refresh} />
        {/* "Bringing PR #25 into your main line…", and what to do when it can't simply catch up (see prCatchUp.js). */}
        <PrCatchUpNotes entries={[...goingIn.map((g) => ({ ...g, state: 'going' })), ...(state.prCatchUps ?? []).filter((c) => c.state !== 'going')]}
                        defaultBranch={state.defaultBranch}
                        onRetry={retryCatchUp} onDismiss={dismissCatchUp}
                        onBringIn={(entry) => mergeOrAsk(`origin/${entry.base}`, entry.base)}
                        onShow={(entry) => setSelected(entry.base)} />
        {/* "Set up this project": the first time a project is opened, until answered (see SetupCard.jsx). */}
        {state.setupCard && setupAnswered !== state.repo.id && (
          <SetupCard autopilot={state.tasks?.autopilot} onAutopilot={setAutopilot}
                     onDone={() => { setSetupAnswered(state.repo.id); refresh(); }}
                     onOpenSettings={() => { setSettingsAt('models'); setSettingsOpen(true); showWindow('settings'); }} />
        )}
        {!hintDone && named.filter((l) => !l.remote).length === 1 && (
          <PictureHint onClose={finishHint}>Click a commit dot or a branch to look at it. New branches start from the side panel.</PictureHint>
        )}
      </div>
      {/* The key to the line colours, floating in the bottom-left corner above the task list's button (and beside the
          chat when it takes room on the left, like that button). */}
      <Legend dragging={drag?.moved ? drag.source : null} defaultBranch={state.defaultBranch} hasRemote={hasRemote} hasProposed={proposed.length > 0}
              hasClashingPr={proposed.some((p) => p.conflict)} hasForkPrs={forkRows.length > 0} hasCombined={combinedLinks.length > 0} besideChat={chatDocked} />

      <SidePanel
        open={!!(selected || selectedCommit || selectedFork)}
        knownIssues={githubIssueList}
        branch={selected}
        commit={selectedCommit}
        forkPr={selectedFork}
        state={state}
        status={selected ? statusOf(selected) : null}
        prLink={selected ? proposedAll.find((p) => p.line === selected) ?? null : null}
        githubPr={selected ? githubPrFor(state.prs?.[selected], githubPrList) : null}
        prLine={showPrLines ? {
          hidden: (link) => hiddenPrLines.has(prLineKey(link)),
          onHide: hidePrLine,
          onShow: (link) => setPrLineHidden(link, false),
          onHideAll: () => saveShowPrLines(false),
        } : null}
        onClose={() => setSelected(null)}
        onMerge={(source, target) => mergeOrAsk(source, target)}
        consoles={{ onShowRunning: () => showConsoleTab(null) }}
        onNewBranch={(from) => openNewBranch({ from, label: `branch ${from}` })}
        onKeepWorking={(branch) => openNewBranch({ from: branch, label: `branch ${branch}`, here: true })}
        onNewBranchFromCommit={({ sha, subject, newer }) =>
          openNewBranch({ from: sha, label: `commit ${sha.slice(0, 7)} — “${subject}”`, older: newer ?? null })}
        onFixRelease={({ name, sha }) => {
          const existing = new Set(state.branches.map((b) => b.name));
          let branch = `fix/${name}`;
          for (let i = 2; existing.has(branch); i++) branch = `fix/${name}-${i}`;
          openNewBranch({ from: sha, label: `release ${name}`, fixes: name, name: branch });
        }}
        onRollback={setRollingBack}
        onSelectBranch={setSelected}
        onCatchUp={catchUpPr}
        onGetNewest={getNewest}
        onBringIn={bringInRemote}
        broughtIn={broughtIn}
        onContinue={continueTask}
        onContinueLater={continueLater}
        onCarryOn={carryOnNow}
        onOpenSettings={() => { setSettingsAt('account'); setSettingsOpen(true); showWindow('settings'); }}
        onStop={stopTask}
        onRestart={restartTask}
        onResolve={(source, target) => resolveWithClaude({ source, target })}
        onRemove={setRemoving}
        onChat={openChat}
        onTry={tryIt}
        suggest={suggest}
        onCreatePr={setPrFor}
        onUpdatePr={updatePr}
        onCheckPrs={checkPrs}
        onFollowPr={followPr}
        askBeforeMerging={!mergeHereOk(state.repo.id)}
        onAskBeforeMerging={setAskBeforeMerging}
        onSendMain={sendMain}
        sendingMain={sendingMain}
        onSendBranch={sendBranch}
        onReviewBranch={openBranchReview}
        onReviewPr={(pr) => setReviewing({ number: pr.number, hint: { title: pr.title, branch: pr.branch, base: pr.base } })}
        onFixPrClash={async (pr) => {
          try {
            setSelected(await fixPrClash(pr));
          } catch (err) {
            toast(err.message, 'error');
          }
        }}
        onCodeSpace={openCodeSpace}
      />
      {/* The tall button on the right: over to Code Space, showing the branch that's picked (or the one the project
          folder is on, else the main line). */}
      <EdgeSwitch side="right" active={!codeSpace?.open} label={`Code Space · ${edgeBranch}`}
                  title={`See the code of "${edgeBranch}" in Code Space`} onGo={() => openCodeSpace(edgeBranch)} />
      </div>

      {codeSpace && (
        <div className={`code-world${codeSpace.open ? ' here' : ''}`} aria-hidden={!codeSpace.open || undefined}>
          <Suspense fallback={null}>
            <CodeSpace
              active={codeSpace.open}
              branch={codeSpace.branch}
              pr={codeSpace.pr}
              sha={codeSpace.pr ? null : state.branches.find((b) => b.name === codeSpace.branch)?.sha
                ?? state.remoteBranches?.find((r) => r.name === codeSpace.branch)?.sha ?? null}
              branches={[...state.branches.map((b) => b.name), ...remoteNames]}
              onBranch={(name) => setCodeSpace((c) => ({ branch: name, open: true, compare: name !== state.defaultBranch, pr: null, fromReview: c?.fromReview ?? null, target: null }))}
              compare={!!codeSpace.compare}
              canCompare={!!codeSpace.pr || codeSpace.branch !== state.defaultBranch}
              onCompare={(on) => setCodeSpace((c) => ({ ...c, compare: on }))}
              // "Review step by step": the review view of what is being compared (the PR's review window for a PR).
              target={codeSpace.target}
              onReview={() => (codeSpace.fromReview ? leaveCodeSpace() : codeSpace.pr
                ? setReviewing({ number: codeSpace.pr.number, hint: { title: codeSpace.pr.title, branch: codeSpace.pr.branch, base: codeSpace.pr.base } })
                : openBranchReview(codeSpace.branch))}
              // "New task here": the task starts from the branch on show, since the piece of code was picked there
              // (the main line for a PR or a remote branch).
              onNewTask={(focus) => openNewTask({
                base: taskStartBranch({
                  picked: codeSpace.pr ? null : codeSpace.branch,
                  branches: state.branches.map((b) => b.name),
                  defaultBranch: state.defaultBranch,
                }),
                focus,
              })}
              onDescribing={(job) => {
                toast(`Claude started describing the project on ${job.branch}`, 'ok');
                refresh();
              }}
              backLabel={codeSpace.fromReview ? '← Back to the review' : codeSpace.pr ? '← Review' : '← Branch Space'}
              onBack={leaveCodeSpace}
            />
          </Suspense>
          <EdgeSwitch side="left" active={codeSpace.open} label={codeSpace.pr || codeSpace.fromReview ? 'Back to the review' : 'Branch Space'}
                      title={codeSpace.fromReview ? 'Back to the review, where you left it' : codeSpace.pr ? 'Back to the review of this PR' : 'Back to the branches'} onGo={leaveCodeSpace} />
        </div>
      )}

      {githubOpen && (
        <GithubPanel
          overview={githubOverview}
          onClose={() => setGithubOpen(false)}
          findBranch={findPrBranch}
          onShowBranch={(name) => {
            setGithubOpen(false);
            setSelected(name);
          }}
          tasks={state.tasks?.tasks ?? []}
          onTaskFromIssue={async (number) => {
            // Read the whole issue (text and comments) so Claude gets all of it, then let the person check it.
            const issue = await api(`/api/github/issues/${number}`);
            setGithubOpen(false);
            openNewTask({
              base: state.defaultBranch,
              prompt: issue.prompt,
              title: issue.taskTitle,
              issue: { number: issue.number, url: issue.url, title: issue.title },
            });
          }}
          onShowTask={(task) => {
            setGithubOpen(false);
            showTasks(true);
            clickTask(task);
          }}
          onReview={(pr, tab) => setReviewing({ number: pr.number, hint: { title: pr.title, branch: pr.branch, base: pr.base }, tab })}
          claudeMark={(pr) => claudeMarkFor(pr.number, pr.branch)}
          joinFor={(pr) => joinChoice({ source: pr.branch, target: pr.base, state })}
          onAccept={async (pr, { method } = {}) => {
            const res = await acceptingPr({ number: pr.number, branch: pr.branch ?? null, base: pr.base ?? null, title: pr.title ?? null },
              () => api(`/api/prs/${pr.number}/accept`, method ? { method } : {}));
            acceptedNote(res);
            githubOverview.refresh();
          }}
          onTry={tryPr}
          triedPr={triedPr}
          onIssueCreated={issueCreated}
        />
      )}

      {reviewing && (
        <Suspense fallback={null}>
          <ReviewPanel
            key={reviewing.number}
            number={reviewing.number}
            hint={reviewing.hint}
            initialTab={reviewing.tab}
            liveReview={state.reviews?.[reviewing.number] ?? null}
            onClose={() => setReviewing(null)}
            findBranch={findPrBranch}
            onCodeSpace={(pr, target) => {
              setGithubOpen(false);
              openCodeSpace(pr.branch ?? state.defaultBranch, { pr, target, fromReview: 'pr' });
            }}
            parked={!!codeSpace?.open && codeSpace.fromReview === 'pr'}
            onShowBranch={(name) => {
              setReviewing(null);
              setGithubOpen(false);
              setSelected(name);
            }}
            onAccepting={acceptingPr}
            onPosted={(res) => {
              acceptedNote(res);
              githubOverview.refresh();
            }}
            joinFor={(pr) => joinChoice({ source: pr.branch, target: pr.base, state })}
            onTry={tryPr}
            triedPr={triedPr}
            here={reviewHere}
            lineClash={proposedAll.some((p) => p.number === reviewing.number && p.conflict)}
            onFixClash={fixPrClash}
            onFixReview={fixReviewFindings}
            onSend={updatePr}
            canMakePr={offersPr(state)}
          />
        </Suspense>
      )}
      {trying.dialog}
      {suggest.dialog}

      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} opensAt={settingsAt} update={update} testCopy={state?.testCopy ?? null} checkingUpdate={checkingUpdate} updating={updating} onCheckUpdate={checkForUpdates} onUpdate={startUpdate} updateBlocked={!!state?.myVersion?.clash} branch={selected}
                                        project={state} onChanged={refresh} onUpdateChanged={showUpdate} autopilot={state?.tasks?.autopilot} onAutopilot={setAutopilot}
                                        onSelectBranch={(b) => { setSettingsOpen(false); refresh(); setSelected(b); toast(`Made ${b}: merge it to remove Code Space`, 'ok'); }} />}
      {puttingOnGithub && (
        <PutOnGithubDialog project={state.repo.name} mainLine={state.defaultBranch} onClose={() => setPuttingOnGithub(false)} onDone={refresh} />
      )}
      {envOpen && <EnvironmentDialog project={state.repo.name} onClose={() => { setEnvOpen(false); setEnvTick((n) => n + 1); }} />}
      {prMenu && (() => {
        const p = proposed.find((o) => o.key === prMenu.key);
        return p ? (
          <PrLineMenu key={p.key} at={prMenu.at} hasNumber={p.number != null} onClose={closePrMenu} fork={!!p.fork}
            title={p.number != null ? `PR #${p.number}: ${p.fork ? `${p.owner ? `${p.owner}'s` : "someone's"} fork` : p.branch} into ${p.base}` : `The PR of ${p.branch}`}
            onOpen={() => setReviewing(prLinkReview(p))} onBranch={() => (p.fork ? selectForkPr(p.number) : setSelected(p.line))} onHide={() => hidePrLine(p)} />
        ) : null;
      })()}
      {runsMenu && runsBy.has(runsMenu.sha) && (
        <RunsMenu key={runsMenu.sha} sha={runsMenu.sha} commit={nodes.get(runsMenu.sha)?.commit} runs={runsBy.get(runsMenu.sha)} at={runsMenu.at} jobs={state.chatJobs ?? []}
                  onClose={closeRunsMenu} onShowTab={showConsoleTab}
                  onRemove={(job) => setRemovingTab({ tab: job.tab, title: job.name, runs: job.total, here: job.here, closeFirst: !job.tab.closed, command: true })}
                  onRemoveRun={setRemovingRun} />
      )}
      {removingTab && <RemoveTabDialog key={removingTab.tab.id} {...removingTab} onClose={() => setRemovingTab(null)} />}
      {removingRun && <RemoveRunDialog key={removingRun.run.job.id} {...removingRun} onClose={() => setRemovingRun(null)} />}
      {depMenu && (() => {
        // (A folded chip's menu lists its chips; picking one opens that chip's own menu in the same place.)
        const shown = named.filter((l) => !l.remote).flatMap((l) => chipsFor(l.name).chips);
        const c = shown.find((o) => o.key === depMenu.key) ?? shown.flatMap((o) => o.chips ?? []).find((o) => o.key === depMenu.key);
        if (!c) return null;
        if (c.collapsed) return <DepChipsMenu key={c.key} chip={c} at={depMenu.at} onPick={(one) => setDepMenu({ key: one.key, at: depMenu.at })} onClose={closeDepMenu} />;
        return <DepLineMenu key={c.key} dep={c.dep} branch={c.branch} openId={c.openId} note={c.note} warn={c.warn} at={depMenu.at} onClose={closeDepMenu} onChanged={refresh} />;
      })()}

      {branchReview && (
        <Suspense fallback={null}>
          <BranchReviewDialog
            branch={branchReview}
            at={branchReviewAt}
            onClose={() => setBranchReview(null)}
            onReviewPr={state.prs?.[branchReview]?.state === 'open'
              ? () => {
                  const pr = state.prs[branchReview];
                  setBranchReview(null);
                  setReviewing({ number: pr.number, hint: { title: pr.title, branch: branchReview, base: pr.base } });
                }
              : null}
            onCodeSpace={(target) => openCodeSpace(branchReview, { target, fromReview: 'branch' })}
            parked={!!codeSpace?.open && codeSpace.fromReview === 'branch'}
            // What to do once it is read: merge it, make or accept its PR, or sort out a clash (see reviewNext).
            next={reviewNext({ job: state.jobs[branchReview], vs: state.vsDefault?.[branchReview], pr: state.prs?.[branchReview],
                               viaPr: !!state.repo.github && offersPr(state) })}
            defaultBranch={state.defaultBranch}
            onMerge={() => { const b = branchReview; setBranchReview(null); mergeOrAsk(b, state.defaultBranch); }}
            onCreatePr={() => { const b = branchReview; setBranchReview(null); setPrFor(b); }}
            onResolve={() => { const b = branchReview; setBranchReview(null); resolveWithClaude({ source: b, target: state.defaultBranch }); }}
          />
        </Suspense>
      )}

      <ChatPanel
        open={chatOpen}
        branch={chatTarget}
        chats={state.chats}
        archive={state.chatArchive}
        chatSettings={state.chatSettings}
        jobs={state.jobs}
        tasks={state.tasks?.tasks}
        branches={state.branches}
        defaultBranch={state.defaultBranch}
        checkout={state.checkout}
        onChangeBranch={setChatBranch}
        placement={chatPlace}
        onPlacement={setChatPlace}
        onClose={() => setChatOpen(false)}
        onSend={sendChat}
        onStop={stopChat}
        onResend={resendChat}
        onRun={chatRun}
        chatJobs={state.chatJobs ?? []}
        jobSlots={state.jobSlots ?? 1}
        resources={resources}
        made={state.made ?? []}
        consoleTabs={state.consoleTabs ?? []}
        consoleLast={state.consoleLast}
        consoleGone={state.consoleGone}
        onShowConsole={showConsoleTab}
        onPage={showConsolePage}
        onClear={clearChat}
        onReopen={reopenChat}
        onForgetClosed={forgetClosedChat}
        onForgetOldClosed={forgetOldClosedChats}
        onCloseOld={closeOldChats}
        onCloseChat={closeOtherChat}
        onShowTasks={() => showTasks(true)}
        onStartTask={(id) => startTask(id, { rethrow: true })}
        autopilot={state.tasks?.autopilot}
        onAutopilotTask={(id, on) => taskApi('/api/tasks/autopilot/task', { id, on })}
        onShowBranch={(b) => {
          if (!state.branches.some((x) => x.name === b)) return toast(`The branch ${b} isn't there any more`);
          setSelected(b);
          raiseWindow('panel'); // (also when its panel was open already, under the chat)
        }}
        onOpenTaskChat={openTaskChat}
        onAnswer={answerQuestion}
        github={state.repo.github ?? null}
        onIssueCreated={issueCreated}
        ping={chatPing}
        draft={chatDraft}
        find={chatFind}
        projectSwitcher={phone ? projectSwitcher : null}
      />

      {consoleOpen && (
        <Suspense fallback={null}>
          <ConsoleWindow
            tabs={state.consoleTabs ?? []}
            order={state.consoleOrder}
            jobs={state.chatJobs ?? []}
            made={state.made ?? []}
            branches={state.branches}
            defaultBranch={state.defaultBranch}
            toast={toast}
            chatOpen={chatOpen}
            chatBranch={chatTarget}
            chatPlace={chatPlace}
            look={consoleLook}
            onLook={setConsoleLook}
            page={consolePage}
            onPage={(p) => setConsolePage(p ?? null)}
            focus={consoleFocus}
            onClose={() => setConsoleOpen(false)}
            chats={state.chats ?? {}}
            archive={state.chatArchive ?? []}
            onShowChat={showRunChat}
            onAsk={askAboutRun}
            resources={resources}
            slots={state.jobSlots ?? 1}
            onChangeEnv={() => setEnvOpen(true)}
            envTick={envTick}
            onAllSlots={queueText ? () => setQueueOpen(true) : null}
          />
        </Suspense>
      )}

      <TasksPanel
        tasks={state.tasks}
        open={tasksOpen}
        onOpen={() => showTasks(true)}
        onMinimize={() => showTasks(false)}
        chatOpen={chatDocked}
        // Always the main line: a branch is often selected only to look at it, and its unmerged work shouldn't
        // quietly come along. "New task here" in Code Space starts from the branch on show there instead.
        onNew={() => (newTask ? showWindow('new-task') : openNewTask({ base: state.defaultBranch }))}
        onClickTask={clickTask}
        onPlan={planTasks}
        onAutopilot={setAutopilot}
        onResume={carryOnNow}
        onHideNote={() => taskApi('/api/tasks/autopilot/hide-note', {})}
        onAutopilotTask={(id, on) => taskApi('/api/tasks/autopilot/task', { id, on })}
        onMove={(id, delta) => taskApi('/api/tasks/move', { id, delta })}
        onClearFinished={() => taskApi('/api/tasks/clear-finished', {})}
        onDismissPlan={() => taskApi('/api/tasks/plan/dismiss', {})}
        onMerge={(key, accept) => taskApi('/api/tasks/plan/merge', { key, accept })}
        onAcceptSuggestion={(id) => taskApi('/api/tasks/accept', { id })}
        onDeclineSuggestion={(id) => taskApi('/api/tasks/remove', { id })}
        onRetryTask={(id) => taskApi('/api/tasks/retry', { id })}
        onRemoveTask={(id) => taskApi('/api/tasks/remove', { id })}
        branches={state.branches.map((b) => b.name)}
        defaultBranch={state.defaultBranch}
        onShowBranch={(name) => state.branches.some((b) => b.name === name) ? setSelected(name) : toast(`The branch ${name} isn't there any more`)}
        knownIssues={githubIssueList}
        jobs={state.jobs}
      />

      {newTask && (
        <NewTaskDialog
          key={newTask.seq}
          branches={state.branches.map((b) => b.name)}
          defaultBranch={state.defaultBranch}
          initialBase={newTask.base}
          initialPrompt={newTask.prompt}
          issue={newTask.issue}
          focus={newTask.focus ?? null}
          usesOthers={(state.links?.length ?? 0) > 0}
          onBaseBlock={(b) => onBaseBlockIn(state, b)}
          onCancel={() => setNewTask(null)}
          onSubmit={addTask}
          onTalk={talkItOver}
        />
      )}
      {openTask && (() => {
        const task = state.tasks?.tasks.find((t) => t.id === openTask);
        if (!task || !['waiting', 'failed', 'skipped', 'question', 'suggested', 'draft'].includes(task.status)) return null;
        return (
          <TaskDialog
            key={task.id}
            task={task}
            dependsOn={task.dependsOn ? state.tasks.tasks.find((t) => t.id === task.dependsOn) : null}
            hasBranch={!!(task.branch ?? task.resumeFrom) && state.branches.some((b) => b.name === (task.branch ?? task.resumeFrom))}
            branches={state.branches.map((b) => b.name)}
            defaultBranch={state.defaultBranch}
            editing={editTask}
            knownIssues={githubIssueList}
            sendTargets={sendTargets(state.projects ?? [], state.repo.id)}
            onBaseBlock={(b) => onBaseBlockIn(state, b)}
            onSend={async (to) => {
              const res = await taskApi('/api/tasks/send', { id: task.id, to }, { rethrow: true });
              setOpenTask(null);
              const there = res?.sent?.to;
              if (there) toast(`Sent “${task.title}” to ${there.name}.`, 'info', { label: `Open ${there.name}`, run: () => window.location.assign(projectPage(there.id)) });
            }}
            onCancel={() => setOpenTask(null)}
            onEdit={({ prompt, title, base, onBase, issues, attachments }) => taskApi('/api/tasks/edit', { id: task.id, prompt, title, base, onBase, issues, attachments }, { rethrow: true })}
            onModel={(model) => taskApi('/api/tasks/model', { id: task.id, model }, { rethrow: true })}
            onBuild={() => startTask(task.id, { rethrow: true })}
            onPlanBuild={() => startTask(task.id, { rethrow: true, plan: true })}
            onAccept={async () => {
              await taskApi('/api/tasks/accept', { id: task.id }, { rethrow: true });
              setOpenTask(null);
            }}
            onContinue={canContinueTask(task, { branches: state.branches.map((b) => b.name), jobs: state.jobs, canContinueJob: canContinue })
              ? async (model) => {
                  await continueTask(unfinishedBranch(task), { rethrow: true, model: model ?? null });
                  setOpenTask(null);
                }
              : null}
            onContinueLater={async (branch, at) => {
              await continueLater(branch, at);
              setOpenTask(null);
            }}
            job={state.jobs?.[unfinishedBranch(task) ?? task.branch] ?? null}
            account={state.account}
            limitedModel={state.jobs?.[unfinishedBranch(task) ?? task.branch]?.limitedModel ?? null}
            heldBy={task.resumeFrom && autopilotHolds(state.tasks, task.resumeFrom)?.id === task.id ? state.tasks.autopilot : null}
            onRemove={async () => {
              await taskApi('/api/tasks/remove', { id: task.id }, { rethrow: true });
              setOpenTask(null);
            }}
            onRetry={async (prompt, { carryOn = false } = {}) => {
              await taskApi('/api/tasks/retry', { id: task.id, prompt, ...(carryOn ? { carryOn: true } : {}) }, { rethrow: true });
              setOpenTask(null);
            }}
            onShowBranch={() => {
              setOpenTask(null);
              setSelected(task.branch ?? task.resumeFrom);
            }}
            onOpenChat={() => {
              setOpenTask(null);
              openChat(task.branch);
            }}
          />
        );
      })()}
      {newBranch && (
        <NewBranchDialog
          key={newBranch.seq}
          from={newBranch.from}
          label={newBranch.label}
          older={newBranch.older}
          initialPrompt={newBranch.prompt}
          initialName={newBranch.name}
          existing={new Set(state.branches.map((b) => b.name))}
          usesOthers={(state.links?.length ?? 0) > 0}
          onCancel={() => setNewBranch(null)}
          onSubmit={createBranch}
          onKeepWorking={newBranch.here && canKeepWorking(newBranch.from, state) ? keepWorking : null}
          fixes={newBranch.fixes ?? null}
        />
      )}
      {rollingBack && (
        <RollbackDialog
          {...rollingBack}
          defaultBranch={state.defaultBranch}
          sharedLabel={state.repo.github ? 'GitHub' : 'the shared copy'}
          onCancel={() => setRollingBack(null)}
          onRollback={(opts) => rollBack(rollingBack, opts)}
        />
      )}

      {removing && (
        <RemoveBranchDialog
          branch={removing}
          defaultBranch={state.defaultBranch}
          unmergedCount={state.vsDefault[removing]?.status === 'merged' ? 0 : state.commitCounts?.[removing] ?? 0}
          claudeWorking={state.jobs?.[removing]?.status === 'running'}
          onCancel={() => setRemoving(null)}
          onRemove={(also) => removeBranch(removing, also)}
        />
      )}
      {clearingMerged && state.merged && (
        <ClearMergedDialog
          merged={state.merged}
          remoteLabel={remoteLabel}
          remoteRefills={!!state.repo.remote}
          onCancel={() => setClearingMerged(false)}
          onClear={clearMerged}
        />
      )}
      {removeOld && (
        <RemoveOldAttemptDialog
          {...removeOld}
          onKeep={() => setRemoveOld(null)}
          onRemove={async () => {
            await removeBranch(removeOld.oldBranch);
            setRemoveOld(null);
            setSelected(removeOld.newBranch);
          }}
        />
      )}
      {prFor && (
        <CreatePrDialog
          branch={prFor}
          defaultBranch={state.defaultBranch}
          initialTitle={prTitle(prFor, state.jobs[prFor])}
          initialBody={prBody(state.jobs[prFor], issuesFor(prFor, state.tasks?.tasks))}
          fromTask={draftFromTask(state.jobs[prFor])}
          canRunApp={!!update?.canSwitch}
          runningFrom={update?.branch}
          onCancel={() => setPrFor(null)}
          onSubmit={createPr}
          onWrite={() => api('/api/prs/draft', { branch: prFor })}
        />
      )}
      {askMerge && (
        <MergeHereDialog
          {...askMerge}
          finish={askMerge.unfinished ? finishAction(askMerge.source, () => setAskMerge(null)) : null}
          onCancel={() => setAskMerge(null)}
          onCreatePr={() => {
            setAskMerge(null);
            setPrFor(askMerge.source);
          }}
          onMergeHere={async ({ dontAsk, method }) => {
            if (dontAsk) setAskBeforeMerging(false);
            setAskMerge(null);
            // The unfinished-work window already warned plainly, so "Merge here anyway" there is the confirmation:
            // no second "Merge unfinished work?" window. (Merging while something still runs on the branch merged
            // into is a different question and is still asked.)
            if (runningInto(askMerge.target)) await mergeOrAsk(askMerge.source, askMerge.target, { skipAdvice: true });
            else await merge(askMerge.source, askMerge.target, { method, unfinishedOk: !!unfinishedWork(state.jobs[askMerge.source]) });
          }}
        />
      )}
      {confirmMerge && (
        <MergeConfirmDialog
          {...confirmMerge}
          finish={confirmMerge.unfinished ? finishAction(confirmMerge.source, () => setConfirmMerge(null)) : null}
          onCancel={() => setConfirmMerge(null)}
          onMerge={async ({ method } = {}) => {
            setConfirmMerge(null);
            await merge(confirmMerge.source, confirmMerge.target, { unfinishedOk: !!confirmMerge.unfinished, method });
          }}
        />
      )}
      {unsavedMove && (
        <UnsavedChanges info={unsavedMove.info} where={unsavedWhere(unsavedMove)} onCancel={() => setUnsavedMove(null)}
                        onResolve={(how, stamp) => moveHere(unsavedMove.to, unsavedMove.commit, { how, stamp })} />
      )}
      {unsavedView && (
        <UnsavedChanges info={unsavedView} purpose="view" onCancel={() => setUnsavedView(null)} onResolve={resolveUnsaved} />
      )}
      {conflict && <ConflictDialog {...conflict} onCancel={() => setConflict(null)} onResolve={() => resolveWithClaude(conflict)} />}

      {signInOpen && (
        <Modal onCancel={() => setSignInOpen(false)} className="sign-in-github">
          <h2>Sign in to GitHub</h2>
          <GithubSignIn problem="signed-out" lead="GitHub doesn’t know who you are yet on this computer."
            onCheck={() => { setSignInOpen(false); toast('Signed in to GitHub. Try again.', 'ok'); }} />
        </Modal>
      )}

      <div className="toasts">
        {toasts.filter((t) => t.shown).map((t) => (
          <Toast key={t.id} toast={t} onClose={closeToast} onGone={dropToast}
            waiting={t.id === toastBadge ? waitingCount(toasts) : 0} />
        ))}
      </div>
    </div>
    </QueuePaused.Provider>
    </OtherBranches.Provider>
    </LinkedProjects.Provider>
    </WindowOrder.Provider>
  );
}

/**
 * One notice at the bottom. It closes by itself (its own timer, started once it is on screen and paused while the mouse
 * is over it), except an error, which stays so its text can be selected and has a close button. A click closes an
 * ordinary notice; on a phone any kind can be swiped away. Closing fades it out (a swiped one carries on the way it was
 * swiped) while its place folds away, and only then is it removed (`onGone`). `waiting` (shown on the newest notice)
 * counts those waiting in line: its "+N" closes this one so the next shows.
 */
function Toast({ toast: t, onClose, onGone, waiting = 0 }) {
  const [dx, setDx] = useState(0);
  const start = useRef(null);
  const isError = t.kind === 'error';
  const full = t.action ? ACTION_TOAST_MS : 5000;
  const left = useRef(full); // time still to go before it closes by itself
  const timer = useRef(null);
  const since = useRef(0);
  const hovered = useRef(false);
  const closing = useRef(false); // set at the first close, so a second click, the timer or the action can't run again
  const stop = () => { clearTimeout(timer.current); timer.current = null; };
  const pause = () => {
    hovered.current = true;
    if (timer.current == null) return;
    stop();
    left.current = Math.max(1000, left.current - (Date.now() - since.current));
  };
  const resume = () => {
    if (isError || closing.current || timer.current != null) return;
    since.current = Date.now();
    timer.current = setTimeout(() => close(), left.current);
  };
  const close = () => {
    if (closing.current || t.leaving) return false;
    closing.current = true;
    stop();
    onClose(t.id);
    return true;
  };
  useEffect(() => {
    resume();
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The same notice asked for again: its timer starts over.
  useEffect(() => {
    if (!t.bump || closing.current) return;
    stop();
    left.current = full;
    if (!hovered.current) resume();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.bump]);
  // Leaving (closed here, or pushed off screen to make room): removed once the fade is over.
  useEffect(() => {
    if (!t.leaving) return undefined;
    closing.current = true;
    stop();
    const gone = setTimeout(() => onGone(t.id), TOAST_LEAVE_MS + 20);
    return () => clearTimeout(gone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.leaving]);
  const onTouchStart = (e) => { if (!t.leaving) start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, h: false }; };
  const onTouchMove = (e) => {
    const s = start.current;
    if (!s) return;
    const x = e.touches[0].clientX - s.x;
    if (!s.h && Math.abs(x) > 10 && Math.abs(x) > Math.abs(e.touches[0].clientY - s.y)) s.h = true;
    if (s.h) setDx(x);
  };
  const onTouchEnd = () => {
    const s = start.current;
    start.current = null;
    if (s?.h && Math.abs(dx) > 70) { if (!close()) setDx(0); } else setDx(0);
  };
  const fade = Math.max(0.2, 1 - Math.abs(dx) / 200);
  // While dragged it follows the finger; once swiped away it fades on from there (the .swiped animation in styles.css).
  const swiped = t.leaving && dx !== 0;
  const style = swiped
    ? { '--swipe-x': `${dx}px`, '--swipe-to': `${dx + Math.sign(dx) * 120}px`, '--swipe-o': fade }
    : dx ? { transform: `translateX(${dx}px)`, opacity: fade, transition: 'none' } : undefined;
  return (
    <div className={`toast-slot${t.leaving ? ' leaving' : ''}`}>
      <div className="toast-clip">
        <div
          className={`toast ${t.kind}${isError ? '' : ' closable'}${swiped ? ' swiped' : ''}`}
          style={style}
          onClick={isError ? undefined : close}
          onMouseEnter={pause}
          onMouseLeave={() => { hovered.current = false; resume(); }}
          onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}
        >
          {t.text}
          {t.count > 1 && <span className="toast-count" title={`Said ${t.count} times`}>×{t.count}</span>}
          {t.action && (
            <button className="toast-action" onClick={(e) => { e.stopPropagation(); if (close()) t.action.run(); }}>{t.action.label}</button>
          )}
          {waiting > 0 && (
            <button className="toast-more" title={`${waiting} more waiting: close this one to see the next`}
              aria-label={`Close this notice: ${waiting} more waiting`}
              onClick={(e) => { e.stopPropagation(); close(); }} onTouchStart={(e) => e.stopPropagation()}>+{waiting}</button>
          )}
          {isError && (
            <button className="toast-close" title="Close" aria-label="Close" onClick={close}>✕</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** The hover text of a PR's dashed line: where it goes, whether it clashes, and how fresh GitHub's answer is. */
function prLinkTitle(p, checkedAt, stale = '') {
  const pr = p.number != null ? ` (PR #${p.number}${p.title ? `: ${p.title}` : ''})` : '';
  const who = p.fork ? `The change from ${p.owner ? `${p.owner}'s` : "someone's"} fork` : p.branch;
  const parts = [`${who} is proposed to go into ${p.base}${pr}; the dashes run towards where it would go in. It goes in once the PR is accepted on GitHub.`];
  if (p.behindHere) parts.push(`Drawn from ${p.line}, the newer version on GitHub: ${p.branch} here doesn't have its newest changes yet.`);
  if (p.conflict) parts.push(`Its changes clash with ${p.base}, so they need sorting out before it can be accepted.`);
  const when = checkedAt ? ` (checked ${ago(checkedAt)})` : '';
  if (p.githubSays === 'conflict') parts.push(`GitHub says it clashes${when}.`);
  else if (p.githubSays === 'clean') parts.push(`GitHub found no clashes${when}.`);
  else if (p.githubStale) parts.push(`GitHub's answer${when} is from before the latest changes, so it isn't counted.`);
  if (stale) parts.push(stale);
  parts.push('Click for details, or to hide just this line.');
  return parts.join(' ');
}

/** A top-bar button (or a few that go together), marked with its key so the bar can measure and fold it. */
const tbItem = (key, node) => <span className="tb-item" data-tb={key} key={key}>{node}</span>;

/**
 * The "More ▾" menu's groups, in order, each with a small heading where it helps; a thin line parts them, and a group
 * with nothing folded into it (or whose buttons have nothing to show) is left out, with its heading and line:
 * getting around ("Go to…", and on a phone PRs & issues, the queue and Code Space), the suggestions to Branch Space,
 * the person's own version of the app, the project's upkeep (Clear merged, the GitHub check or "Get latest", Claude's
 * usage), "Discard this customisation" on its own, and Settings last, under its own line (it is always in the menu,
 * see ALWAYS_FOLDED in topbarFit.js).
 */
const TOPBAR_MENU_ORDER = [
  { keys: ['goto', 'prs', 'queue', 'codespace'] },
  { heading: 'Suggestions', keys: ['suggest'] },
  { heading: 'Your version', keys: ['myversion'] },
  { heading: 'Project', keys: ['clear', 'github', 'latest', 'usage'] },
  { keys: ['discard'] },
  { keys: ['settings'] },
];

/** What the bottom-middle hint keeps clear of: the colour key, the task list's buttons and the task list itself. */
const HINT_OBSTACLES = '.legend-key, .tasks-dock, .tasks.win';

/**
 * The "Click a commit dot…" hint at the bottom middle of the picture. Where the window is narrow enough that it would
 * meet the colour key or the task list's buttons (a tablet, about 820px wide), it moves up above them, or hides when
 * that would take it too far up (see hintPlace.js). Measured after every render, on resizing and after the boxes
 * slide (their `left` is animated).
 */
function PictureHint({ children, onClose }) {
  const ref = useRef(null);
  const [place, setPlace] = useState({ lift: 0 });
  const placed = useRef({ lift: 0 }); // the place last given to setPlace
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // A raised hint is measured where it would sit unraised; a hidden one keeps its box (visibility), so it can come back.
    const lift = Number(el.dataset.lift) || 0;
    const r = el.getBoundingClientRect();
    const hint = { left: r.left, right: r.right, top: r.top + lift, bottom: r.bottom + lift };
    const app = el.closest('.app') ?? document;
    const obstacles = [...app.querySelectorAll(HINT_OBSTACLES)].map((o) => o.getBoundingClientRect());
    const stage = el.offsetParent?.getBoundingClientRect() ?? null;
    const next = placeHint(hint, obstacles, stage);
    // Compared here, not inside setPlace, so an unchanged place queues no update at all.
    const last = placed.current;
    if (last.lift === next.lift && last.hidden === next.hidden) return;
    placed.current = next;
    setPlace(next);
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    const app = ref.current?.closest('.app') ?? document;
    if (ro) for (const o of app.querySelectorAll(HINT_OBSTACLES)) ro.observe(o);
    window.addEventListener('resize', measure);
    document.addEventListener('transitionend', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); document.removeEventListener('transitionend', measure); };
  }, [measure]);
  const style = place.hidden ? { visibility: 'hidden' } : place.lift ? { '--hint-lift': `${place.lift}px` } : undefined;
  return (
    <div ref={ref} className="hint" style={style} data-lift={place.hidden ? 0 : place.lift || 0} data-hidden={place.hidden ? '1' : undefined}
         aria-hidden={place.hidden ? true : undefined}>
      {children}
      <button type="button" className="hint-close" title="Hide this tip" aria-label="Hide this tip" onClick={onClose}>×</button>
    </div>
  );
}

/**
 * The key to the line colours: a small box floating in the bottom-left corner of the picture, apart from the top bar.
 * While a branch is dragged it says what dropping it onto each colour does. Hidden on very narrow screens.
 */
function Legend({ dragging, defaultBranch, hasRemote, hasProposed, hasClashingPr, hasForkPrs, hasCombined, besideChat }) {
  return (
    <div className={`legend legend-key${besideChat ? ' beside-chat' : ''}`}>
      {dragging ? (
        <span className="legend-caption">Drop <b>{dragging}</b> onto:</span>
      ) : (
        <span className="legend-caption">Compared with <b>{defaultBranch}</b>:</span>
      )}
      <span><i style={{ background: 'var(--c-clean)' }} />merges cleanly</span>
      <span><i style={{ background: 'var(--c-conflict)' }} />clashes</span>
      <span><i style={{ background: 'var(--c-merged)' }} />{dragging ? 'already contains it' : 'already merged (into any branch)'}</span>
      <span><i className="pulse" style={{ background: 'var(--c-running)' }} />Claude working</span>
      {hasRemote && (
        <span title="Dashed lines and rings show branches as they are on GitHub (the shared copy, e.g. on GitHub). They are never changed from here.">
          <i className="remote-swatch" />on GitHub
        </span>
      )}
      {hasCombined && (
        <span title="A dotted line leads from a branch to the one commit its changes were squashed into. Click it to look at that commit.">
          <i className="combined-swatch" />squashed
        </span>
      )}
      {hasProposed && (
        <span title="A dashed line from a branch, with its PR's number and where it goes (PR #6 → main), curves into the branch it is proposed to go into on GitHub: into its end, or, when the PR's newest commit is newer, onto a small ring just past that end, joined to it by a short plain stub in the branch's own colour (where its next commit would be). Where curving off its newest commit would take it behind another branch's name or notes, it runs on past its own name first. It goes in once someone accepts the PR there. A red line means its changes clash with that branch, so they need sorting out before the PR can be accepted. Click the PR number on the line to open the PR, or click the line for a menu (open the PR, look at the branch, or hide just that line).">
          <i className="pr-swatch" />proposed (PR waiting)
        </span>
      )}
      {hasProposed && hasClashingPr && (
        <span title="This PR's changes clash with the branch it should go into: some of the same lines were changed differently there. Click the line to see which files, and to have Claude sort it out.">
          <i className="pr-swatch conflict" />PR clashes with where it goes in
        </span>
      )}
      {hasForkPrs && (
        <span title="Rows that come in faint from space and end in a hollow dot are changes other people suggested from their own fork of the project (open PRs on GitHub). Each starts where its work started on the main line. Click one to look at it. They can be hidden in Settings.">
          <i className="fork-swatch" />PR from a fork
        </span>
      )}
    </div>
  );
}

const TASKS_OPEN_KEY = 'branch-space:tasks-open';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Plain-language notes shown in "Merge these branches?" about things that are easy to overlook. */
function mergeWarnings(source, target, state) {
  const out = [
    ...depMergeWarnings(source, target, { depStatus: state.depStatus, defaultBranch: state.defaultBranch }),
    ...madeForMergeWarnings(source, target, { madeFor: state.madeFor, defaultBranch: state.defaultBranch }),
  ];
  const job = state.jobs?.[source];
  if (job && job.status === 'done' && job.activity === 'Finished without committing anything') out.push(`Claude didn't change anything on ${source}.`);
  const pkgs = job && target === state.defaultBranch ? newPackages(job.summary) : null;
  if (pkgs) out.push(`${source} needs new packages: ${pkgs}. Install them where you run the project after merging (your own environment, node_modules, …).`);
  const targetPr = state.prs?.[target];
  if (targetPr?.state === 'open') out.push(`${target} is waiting on GitHub as PR #${targetPr.number}. This adds ${source}'s changes to it (once you send the newest changes).`);
  return out;
}

function commitCountTitle(count, name, defaultBranch) {
  if (count == null) return name;
  if (name === defaultBranch) return `${name} has ${plural(count, 'commit', 'commits')} in total`;
  return `${name} has ${plural(count, 'commit', 'commits')} that ${count === 1 ? 'is' : 'are'} not in ${defaultBranch} yet`;
}

/**
 * "Check GitHub now", with when GitHub was last reached (kept current as time passes) or that it couldn't be. It also
 * gets the latest branches from the shared copy (`remote`); a failed part gives it the error style (`.needs-attention`
 * on the wrapper, so a folded top bar can keep it in sight) and is explained in its tooltip.
 */
function GithubCheckButton({ check, remote, prsError, onCheck, checking }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const info = githubButtonInfo(check, { remote, prsError }, now);
  const busy = checking || check?.checking;
  return (
    <span className={`github-check${info.failed ? ' needs-attention' : ''}`}>
      <button className={`fit${info.failed ? ' sync-error' : ''}`} onClick={onCheck} disabled={busy} title={info.title}>
        {busy ? 'Checking GitHub…' : 'Check GitHub now'}
      </button>
      {info.text && !busy && <span className={`github-check-status${info.failed ? ' failed' : ''}`} title={info.title}>{info.text}</span>}
    </span>
  );
}

function sendMainTitle(branch, cmp) {
  const where = cmp.label;
  let text = `${branch} here has ${plural(cmp.ahead, 'commit', 'commits')} that ${where} doesn't have yet (for example from merges made here). ` +
    `Click to send them to ${where}. Nothing there is overwritten.`;
  if (cmp.behind > 0) text += ` Note: ${where} also has ${plural(cmp.behind, 'commit', 'commits')} that aren't here; bring those in first by dragging ${cmp.remote}/${branch} onto ${branch}.`;
  return text;
}

function syncTitle(remote) {
  const last = remote.lastSync;
  const where = `Download the latest branches from ${remote.url}`;
  if (!last) return where;
  const when = new Date(last.at).toLocaleTimeString();
  return last.error ? `${where}\nLast try at ${when} failed: ${last.error}` : `${where}\nLast checked at ${when}`;
}

function remoteTitle(name) {
  return `${name} is a branch on GitHub. It is shown as it was last downloaded and is never changed from here.`;
}

// The end of a merge message about issues that changed on GitHub because of it: "; issue #3 closed on GitHub".
function issueNote(numbers, what) {
  return numbers?.length ? `; ${issueList(numbers)} ${what}` : '';
}

// The GitHub issue numbers behind a branch: from the task built on it and the tasks it was built on top of (as on the server).
function issuesFor(branch, tasks = []) {
  return branchIssues(branch, tasks).map((i) => i.number);
}

/** A phone top-bar button's label: its name, and how it stands on a small second line (see phoneButtonLines). */
function PhoneLines({ text }) {
  const [name, sub] = phoneButtonLines(text);
  return (
    <>
      <span className="tb-name">{name}</span>
      {/* each part of how it stands on a line of its own ("4 running", "1 queued"): a third of the bar is narrow */}
      {sub && sub.split(' · ').map((part) => <span key={part} className="tb-sub">{part}</span>)}
    </>
  );
}
