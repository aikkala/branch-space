import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FixesIssues } from './FixesIssues.jsx';
import { api } from './api.js';
import { RUNNING_QUESTION, chatRunning, runningManyQuestion, runningMark } from './consoles.js';
import { createPortal } from 'react-dom';
import { Markdown } from './Markdown.jsx';
import { chatFrame, moveBox, resizeBox, tellChatMoving } from './chatPlacement.js';
import { UsualPlaceButton } from './UsualPlace.jsx';
import { ICON_DOCK, ICON_FULL, ICON_MIN, ICON_SMALL, WinIcon as Icon, WindowTab, usePhone, useWindowLayer } from './Window.jsx';
import { taskSwitch, switchTitle } from './autopilotScope.js';
import { chatHistory, historyGroups, filterGroups, branchChatName, titleList, FILTER_FROM, oldChats, oldClosedChats, oldChatMs, olderThanText, chatTaskLabel, chatTaskState, duringBuildStart, taskChatLink, whenAgo } from './chatHistory.js';
import { projectPage } from './api.js';
import { AttachButton, AttachedFiles, AttachmentList, useAttachments } from './Attachments.jsx';
import { QuestionMessage } from './Question.jsx';
import { openQuestionIndex } from './chatQuestion.js';
import { addToTyped } from './talkItOver.js';
import { AskChips, AskedRuns } from './AskClaude.jsx';
import { withAsk } from './askClaude.js';
import { chatTitle } from './chatBranch.js';
import { SendKeyHint, useSendKeys } from './SendKeyHint.jsx';
import { ReportIssueDialog } from './ReportIssue.jsx';
import { NewIssueDialog } from './NewIssue.jsx';
import { LaterMessage, RunMessage } from './ChatRun.jsx';
import { JobActionMessage } from './JobAction.jsx';
import { FilesMessage } from './MadeCard.jsx';
import { RepairedNote } from './RepairedNote.jsx';
import { UnreadableBlock } from './UnreadableBlock.jsx';
import { TaskRemoveMessage } from './TaskRemove.jsx';
import { ReadFolderMessage } from './ReadFolder.jsx';
import { OpenSiteMessage } from './OpenSite.jsx';
import { TaskFiles } from './TaskFiles.jsx';
import { tabState } from './consoleTabs.js';
import { cardMessage, makingIn } from './made.js';
import { autoReplyWhy, autoReplyWords, chatRunsWhere, commandNumbers } from './chatRun.js';
import ThinkingWords from './ThinkingWords.jsx';
import { useModelOptions } from './ModelPick.jsx';
import { chatTaskModel } from './taskModel.js';
import { TASKS_HINT, chatIntroLine } from './chatIntro.js';
import { taskWhereWords } from './taskStart.js';
import { contextView, detailRows } from './chatStats.js';

const STARTERS = [
  'What would you improve first in this project?',
  'I have an idea: … What do you think?',
  'Explain in simple terms how this app works.',
  'Add a task to the list: …',
];
// For a branch Claude built: Claude remembers the work, so ask about it.
const BUILD_STARTERS = [
  'What did you build here, in simple terms?',
  'Is anything unfinished or risky on this branch?',
  'How can I try this out?',
];

// While Claude is still working on the branch: ask about the work in progress.
const LIVE_STARTERS = [
  'What has Claude done so far, in simple terms?',
  'How far along is the work?',
  'Does anything look like it is going wrong?',
];

const RESIZE_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** The size of the area the panel is placed in (the page under the top bar's level: the whole app), kept up to date. */
function useArea(ref, open) {
  const [area, setArea] = useState(null);
  // (Measured before the page is painted, so a chat opening into its saved box is drawn there from the start.)
  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const parent = ref.current?.offsetParent;
      setArea(parent ? { W: parent.clientWidth, H: parent.clientHeight } : { W: window.innerWidth, H: window.innerHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref, open]);
  return area;
}

/** How far down the page the top bar reaches (it wraps to two or three rows on a narrow page), kept up to date, or null. */
function useTopBarBottom() {
  const [below, setBelow] = useState(null);
  useEffect(() => {
    const bar = document.querySelector('.branch-topbar');
    const app = bar?.parentElement;
    if (!bar || !app) return undefined;
    const measure = () => setBelow(Math.round(bar.getBoundingClientRect().bottom - app.getBoundingClientRect().top));
    measure();
    window.addEventListener('resize', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(bar);
    return () => { window.removeEventListener('resize', measure); ro?.disconnect(); };
  }, []);
  return below;
}

// The window buttons' pictures are shared with every other window (Window.jsx), so they all look the same.

/**
 * A conversation with Claude about one branch, without building anything. Each branch has its own; for a branch
 * Claude built, it continues the Claude session that built it, so Claude remembers the work.
 * The panel can be dragged by its title, resized from its edges and made to fill the window (`placement`, kept by
 * the page so it can make room for it). Claude's replies are shown as formatted text (Markdown).
 * `chats` is the server's conversations by branch and `archive` the ones set aside with "New chat" ("closed" in the
 * code; "Earlier chats" lists both, to go back to: a "New chat" button for the main line and the chat on show, then
 * one group per branch (the main line's too; the branch on show first) with its chat now and its set-aside ones (under a "Set aside" heading when the branch has a chat now), then a "Tidy up" card and the end of the list;
 * each by its short topic title, or the first thing asked until it has one, with the last thing said fainter under it,
 * see chatHistory.js; `onCloseChat(branch)` and `onCloseOld` delete branches' chats for good, `onForgetClosed(id)` and
 * `onForgetOldClosed({ ids })` set-aside ones). While the list is shown the message box is hidden. `onSend(text, branch, attachments)` etc. talk to the server. Under a task Claude added, `onStartTask(id)` starts it
 * straight away and `onShowTasks` opens the task list; `tasks` is the task list, to say where each task is now.
 * A question Claude stopped its work to ask is a message here, with its own answer box: `onAnswer(branch, answer,
 * { decide })` carries on the work. Meanwhile the person can chat about the question; that never counts as the answer.
 * A command Claude asks to run is a card with the exact command; it runs only once the person approves it
 * (`onRun(branch, action, body)`), and then runs as a job: the card shows its live output right in the chat, how it
 * stands and a line to type to it while it runs (see JobCard.jsx); `chatJobs` are every job. A job's card can be moved
 * to the shared Console (one for the whole project, in a window of its own: see ConsoleWindow.jsx), where the person
 * also runs jobs of their own and runs jobs again: `onShowConsole(tab)` brings that window up on the job's tab (after
 * "Keep as a job", or when the line it leaves in the chat is clicked), and `onPage(page)` shows a web page a job made
 * there. Claude is told the chat's jobs and the Console's, with the end of their output, with each message (the server
 * does that, whether or not the Console window is open). "Earlier chats" marks the chats where a program still runs, and removing one asks first. One Claude set up to run by itself once some
 * work has finished is a card the person approves once; Branch Space then runs it at the time, without Claude.
 * Files Claude offers to make for the person (a deck, a report) are a card too: nothing starts before Start, and the card
 * then follows the work and shows the result (`made`: them as the page has them; see MadeCard.jsx).
 * An issue Claude drafted for the project's own code is a card whose button opens the "New issue" window filled in
 * (when the project is on GitHub: `github` is its "owner/name"; or with the other open project the person said it is
 * for already chosen there); `onIssueCreated(result)` hears about one sent.
 * `ping` changes when the page asks for the chat to be shown (e.g. a question was clicked): it unfolds and shows the
 * question Claude waits on.
 * `draft` ({ branch, text, attachments, n }, a new `n` each time) is a message handed over to this chat unsent, such as
 * the New task form's "Talk it over first": it goes into the message box (after anything already typed there) with
 * its files attached, for the person to add to and send. Its `runs` (chips from "Ask Claude" on a Console job's tab, see
 * askClaude.js) go beside the attached files, each removable; on send the server gives Claude a note about each run, and
 * the sent message shows their chips, each opening that run in the Console.
 * `find` ({ branch, id, n }, a new `n` each time) asks the chat to show message `id` on `branch` (a Console run's link
 * back to the command it came from): it is scrolled into view and lights up for a moment; without `id`, or when the
 * message isn't in the chat any more, the chat shows its newest messages.
 * On a phone the chat covers the whole screen, top bar included: `projectSwitcher` (the project chooser) then sits in
 * its header, and the explanation at the top is folded behind "About this chat" (and, with the branch picker, hidden
 * while typing, when the phone's keyboard leaves little room for the earlier messages).
 */
// How long the closed chat keeps its last contents while it fades out (the .chat transition in styles.css is 0.25 s).
const FADE_MS = 300;

/**
 * The chat, which keeps showing its last contents while it fades out after closing (instead of an empty frame),
 * then lets them go.
 */
export function ChatPanel(props) {
  const shown = !!(props.open && props.branch);
  const last = useRef(props);
  if (shown) last.current = props;
  const [fading, setFading] = useState(false);
  useLayoutEffect(() => {
    if (shown) {
      setFading(false);
      return undefined;
    }
    if (!last.current.open) return undefined; // never was open: nothing to fade
    setFading(true);
    const t = setTimeout(() => setFading(false), FADE_MS);
    return () => clearTimeout(t);
  }, [shown]);
  if (!shown && fading) return <ChatPanelBody {...last.current} {...{ open: false, placement: props.placement }} />;
  return <ChatPanelBody {...props} />;
}

function ChatPanelBody({ open, branch, chats, archive = [], chatSettings = null, jobs, tasks = [], branches, defaultBranch, onChangeBranch, placement = { box: null, full: false }, onPlacement, onClose, onSend, onStop, onResend, onRun, chatJobs = [], jobSlots = 1, resources = null, made = [], consoleTabs = [], consoleLast = null, consoleGone = [], onShowConsole, onPage, onClear, onReopen, onForgetClosed, onForgetOldClosed, onCloseOld, onCloseChat, onShowTasks, onStartTask, onShowBranch, onOpenTaskChat, onAnswer, autopilot = null, onAutopilotTask, github = null, onIssueCreated, ping = 0, draft = null, find = null, projectSwitcher = null, checkout = null }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [reporting, setReporting] = useState(null); // the issue Claude wrote that the "Report an issue" window shows
  const [sentIssues, setSentIssues] = useState({}); // issue cards already sent from here: message number -> { url, number }
  const [drafting, setDrafting] = useState(null); // the issue for the project Claude drafted, in the "New issue" window
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const [dragging, setDragging] = useState(null); // 'move' or the edge being resized, while the pointer is down
  const [liveBox, setLiveBox] = useState(null); // where the panel is while being dragged; the page hears on release
  const [minimised, setMinimised] = useState(false); // folded into a tab at the bottom of the screen
  const [showHistory, setShowHistory] = useState(false); // the list of earlier chats instead of this conversation
  const [historyFilter, setHistoryFilter] = useState(''); // what was typed in the list's filter box
  const [starting, setStarting] = useState(null); // the task being started from the chat
  const [closingOld, setClosingOld] = useState(false); // the chats older than a day are being closed
  const [deletingOld, setDeletingOld] = useState(false); // the set-aside chats older than a day (of one group) are being deleted
  const [closingOne, setClosingOne] = useState(null); // the other branch whose chat its × is closing
  const attach = useAttachments(); // pictures and files going with the next message
  const [asks, setAsks] = useState([]); // the Console runs the next message asks about ("Ask Claude"), as chips
  const area = useArea(panelRef, open);
  // On a phone the chat fills the screen: it isn't moved or resized, and its typing box isn't focused by itself (that
  // would bring up the keyboard over the conversation).
  const phone = usePhone();
  const { box, full } = placement;

  const chat = chats?.[branch];
  const job = jobs?.[branch];
  const messages = chat?.messages ?? [];
  const thinking = chat?.status === 'thinking';
  const building = job?.status === 'running';
  // (A command Claude asked to run runs as a job of its own: the chat stays open meanwhile, see JobCard.jsx.)
  const runStep = messages.filter((m) => m.role === 'run' || m.role === 'later' || m.role === 'files' || m.role === 'job-action' || m.role === 'task-remove' || m.role === 'read-folder' || m.role === 'open-site').map((m) => m.status).join(',');
  // (Files Claude makes for this chat: their card grows when a run ends.)
  const filesStep = made.filter((d) => d.chat?.id === chat?.id).map((d) => `${d.runs.length}${d.runs.at(-1).status}`).join(',');
  // Claude stopped its work here to ask something: the question is in the chat, and the chat stays open meanwhile.
  const asking = job?.status === 'question';
  const openQuestion = openQuestionIndex(messages, job);
  const current = branch;
  const runsWhere = chatRunsWhere(current, defaultBranch, checkout);
  const runningHere = chatRunning(chat?.id, chatJobs) + makingIn(chat?.id, made);

  useEffect(() => {
    if (open && !phone) inputRef.current?.focus();
  }, [open, branch, phone]);

  useEffect(() => setError(null), [branch]);
  const clearAttached = attach.clear;
  useEffect(() => clearAttached(), [branch, clearAttached]);
  useEffect(() => setAsks([]), [branch]);
  useEffect(() => setMinimised(false), [branch, open]);
  useEffect(() => setShowHistory(false), [branch, open]);

  // A message handed over unsent (the New task form's "Talk it over first"): into the message box, once, when the
  // chat is on its branch. (After the effect above, so the files aren't cleared again on the branch change.)
  const draftTaken = useRef(0);
  const putAttached = attach.put;
  useEffect(() => {
    if (!draft?.n || draft.n === draftTaken.current || draft.branch !== branch) return;
    draftTaken.current = draft.n;
    if (draft.text) setText((t) => addToTyped(t, draft.text));
    putAttached(draft.attachments);
    if (draft.runs?.length) setAsks((list) => draft.runs.reduce(withAsk, list));
    setError(null);
    setShowHistory(false);
    setMinimised(false);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el || phone) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [draft, branch, putAttached, phone]);

  // Asked to show the chat (a question was clicked): unfold it and bring the question Claude waits on into view.
  useEffect(() => {
    if (!ping) return undefined;
    setMinimised(false);
    setShowHistory(false);
    const t = setTimeout(() => document.getElementById('chat-open-question')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
    return () => clearTimeout(t);
  }, [ping]);

  // Escape leaves full screen (unless a window such as the new-task form is open on top of it).
  useEffect(() => {
    if (!open || !full || minimised) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.backdrop:not(.minimised)')) onPlacement?.({ box, full: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, full, minimised, box, onPlacement]);

  // Keep the newest message in view (but a question Claude waits on, when it is the newest, from its start).
  useEffect(() => {
    const el = listRef.current;
    if (!el || showHistory) return; // (the list of earlier chats starts at its top, see below, and stays where it is)
    if (openQuestion >= 0 && openQuestion === messages.length - 1 && !thinking) {
      document.getElementById('chat-open-question')?.scrollIntoView({ block: 'start' });
    } else el.scrollTop = el.scrollHeight;
    // (A card with finished files is taller than the chat: from its start, where the files are.)
    const last = messages.at(-1);
    if (last?.role === 'files' && !thinking && made.some((d) => d.id === last.made && !d.tab && d.runs.at(-1).status === 'done')) {
      [...el.querySelectorAll('[data-msg]')].find((x) => x.dataset.msg === last.id)?.scrollIntoView({ block: 'start' });
    }
  }, [messages.length, thinking, chat?.activity, open, branch, showHistory, openQuestion, runStep, filesStep]);

  // The list of earlier chats opens at its top (the newest chats), every time it is shown.
  useEffect(() => {
    if (showHistory && listRef.current) listRef.current.scrollTop = 0;
  }, [showHistory, open, branch]);

  // Asked to show a message (a Console run's link to its command): unfold, bring it into view and light it up for a
  // moment; when it isn't here (any more), the newest messages show. (After the effect above, which keeps the newest
  // in view, so this one has the last word.)
  const findTaken = useRef(0);
  useEffect(() => {
    if (!open || !find?.n || find.n === findTaken.current || find.branch !== branch) return undefined;
    findTaken.current = find.n;
    setMinimised(false);
    setShowHistory(false);
    const t = setTimeout(() => {
      const list = listRef.current;
      if (!list) return;
      const el = find.id ? [...list.querySelectorAll('[data-msg]')].find((x) => x.dataset.msg === find.id) : null;
      if (!el) {
        list.scrollTop = list.scrollHeight;
        return;
      }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('msg-found');
      void el.offsetWidth; // (so a second click lights it up again)
      el.classList.add('msg-found');
      setTimeout(() => el.classList.remove('msg-found'), 2600);
    }, 80);
    return () => clearTimeout(t);
  }, [find, branch, open]);

  // In its usual place the chat starts under the top bar's real height, so a wrapped bar keeps its buttons in sight.
  // (Measured before the closed chat returns early: a hook must run on every render.)
  const belowBar = useTopBarBottom();

  // Its place among the page's windows (windowOrder.js): pressed, typed in, moved or resized, it comes to the top of
  // them, and so it does when it opens, unfolds or is asked to show something (`ping`, `find`, `draft`). (Before the closed chat
  // returns early, too.)
  const stack = useWindowLayer('chat', panelRef);
  const raise = stack.raise;
  useEffect(() => {
    if (open && !minimised) raise();
  }, [open, minimised, ping, find, draft, raise]);

  // The message box's keys (Shift+Enter sends, Enter starts a new line, see SendKeyHint.jsx), sending with `send` below.
  // (A hook, so before the closed chat returns early.)
  const sendNow = useRef(null);
  const keys = useSendKeys((e) => sendNow.current?.(e));

  // Where it is drawn (its placement's classes and box), the same open or closed: closed, it fades out where it was
  // (a moved or full-screen chat only fades; in its built-in place it also slides left, see styles.css), and it opens
  // there again rather than sliding in from the built-in place.
  const frame = chatFrame({ box, full, liveBox, phone, area, belowBar });
  const frameStyle = stack.style ? { ...frame.style, ...stack.style } : frame.style;

  if (!branch) return <aside className={`chat${frame.className} closed`} ref={panelRef} style={frameStyle} aria-hidden="true" inert="" />;

  // (An approved command runs on its card here; its number, "Command 2", as Claude is told it.)
  const numbers = commandNumbers(messages);
  const runAction = onRun ? (action, body) => onRun(current, action, body) : null;
  // A tab of the Console, in its own window (a job's line in the chat was clicked, or it was just moved there).
  const showTab = (id) => onShowConsole?.(id ?? null);
  // Whether the tab a card's job went to is open, closed or removed (its line in the chat says so).
  const stateOfTab = (m) => (m.movedTo ? tabState({ id: m.movedTo, n: m.tabN }, consoleTabs, { last: consoleLast, gone: consoleGone }) : 'open');
  // "Keep as a job" on a finished command's card: it becomes a job in the Console, which then shows.
  const keepAsJob = async (id) => {
    const res = await api('/api/console/keep', { branch: current, id });
    showTab(res.tab?.id);
  };
  // A web page a job made: it opens in the Console window.
  const openPage = (p) => onPage?.(p ?? null);

  // Drag the title to move the panel, or an edge/corner (`edge`) to resize it. From its usual place, the panel
  // starts from where it is drawn now.
  const startDrag = (e, edge) => {
    if (e.button !== 0 || full || phone || !onPlacement) return;
    if (!edge && e.target.closest('button, select, input, textarea, a')) return;
    const el = panelRef.current;
    const parent = el?.offsetParent;
    if (!parent) return;
    e.preventDefault();
    const pr = parent.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const W = parent.clientWidth;
    const H = parent.clientHeight;
    const start = { x: r.left - pr.left, y: r.top - pr.top, w: r.width, h: r.height };
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = !!edge;
    let last = null;
    setDragging(edge || 'move');
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 4) return; // a click on the title isn't a move
      moved = true;
      last = edge ? resizeBox(start, edge, dx, dy, W, H) : moveBox(start, dx, dy, W, H);
      setLiveBox(last);
      tellChatMoving({ box: last, W, H }); // the Console window beside the chat moves along at once
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragging(null);
      setLiveBox(null);
      if (last) tellChatMoving(null);
      if (last) onPlacement({ box: last, full: false });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const toggleFull = () => onPlacement?.({ box, full: !full });
  const { shown } = frame;

  const send = async (e) => {
    e?.preventDefault();
    const files = attach.ready;
    if ((!text.trim() && !files.length && !asks.length) || attach.busy || thinking || sending) return;
    setSending(true);
    setError(null);
    setShowHistory(false);
    try {
      await onSend(text.trim(), current, files, asks.map((c) => c.job));
      setText('');
      attach.clear();
      setAsks([]);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  sendNow.current = send;

  const intro = building
    ? 'Claude is still working on this branch. You can ask about it here; this won\'t interrupt or change the work. A separate Claude answers, looking at the work as it is so far. It can\'t pass anything on to the Claude doing the work, so you can\'t steer the work from here: wait for it to finish (then this chat carries on with the Claude that did the work), or stop it.'
    : asking
      ? 'Claude stopped its work on this branch to ask you something (see its question below). Talk it over here if you like; the work carries on once you answer. Claude won\'t change anything in this chat.'
      : chat?.fromBuild
      ? 'This continues the conversation in which Claude built this branch, so Claude remembers the work. Claude can look at the branch but won\'t change anything here.'
      : job && !messages.length
        ? 'Claude built this branch. Your first message continues that conversation, so Claude remembers what it did. Claude can look at the branch but won\'t change anything here.'
        : 'Talk about this branch or share ideas. Claude can look at it but won\'t change anything here.';
  const tasksHint = building ? ' You can still ask Claude to add a task to the task list, or to run a command by itself once the work is finished.' : asking ? '' : TASKS_HINT;
  const starters = building ? LIVE_STARTERS : job ? BUILD_STARTERS : STARTERS;
  const history = chatHistory({ chats, archive, branches, current, defaultBranch });
  // (How many jobs still run from each earlier chat: marked in the list, and asked about before removing.)
  const runningIn = (id) => chatRunning(id, chatJobs) + makingIn(id, made);
  // How long unused makes a chat old comes from Settings → Chats and Console ("older than a day", "older than 3 days").
  const olderThan = oldChatMs(chatSettings);
  const ageText = olderThanText(chatSettings);
  // Each group of the list has its own "older than" buttons, acting on that group's chats only.
  const oldMain = oldClosedChats(history.mainLine.earlier, { olderThan });
  const oldBranchChats = oldChats(history.branchGroups.map((g) => g.chat).filter(Boolean), { jobs, olderThan });
  const oldBranchEarlier = oldClosedChats(history.branchGroups.flatMap((g) => g.earlier), { olderThan });
  const earlierCount = history.open.length + history.closed.length;
  // (The chats those buttons act on are marked in the list, as they sit further down, under newer ones.)
  const oldIds = new Set([...oldMain, ...oldBranchEarlier].map((c) => c.id));
  const oldBranches = new Set(oldBranchChats.map((c) => c.branch));
  const oldMark = (title) => <span className="chat-history-old" title={title}>older than {ageText}</span>;
  // The groups as the list shows them (the branch on show first), narrowed by the filter box when it has something.
  const groups = historyGroups(history, { current, defaultBranch });
  const filtering = historyFilter.trim() !== '';
  const shownGroups = filterGroups(groups, historyFilter);
  const showFilter = earlierCount >= FILTER_FROM || filtering;
  // What "Set aside" means, said wherever the list marks a set-aside chat.
  const SET_ASIDE = 'Set aside: you pressed “New chat”, so this conversation was put away here instead of being deleted. Open it to carry on where you left off.';
  // The list's "New chat": a fresh chat on the main line, as the footer's "New chat" does there (the main line's chat,
  // when it has anything, is set aside first), and the list makes way for it.
  const mainChat = defaultBranch ? chats?.[defaultBranch] : null;
  const mainThinking = mainChat?.status === 'thinking';

  const startTask = async (id) => {
    setStarting(id);
    setError(null);
    try {
      await onStartTask(id);
    } catch (err) {
      setError(err.message);
    } finally {
      setStarting(null);
    }
  };
  const closeOld = async () => {
    const n = oldBranchChats.length;
    const busy = runningManyQuestion(oldBranchChats.filter((c) => runningIn(c.id)).length);
    if (!window.confirm(`Delete ${n} branch chat${n === 1 ? '' : 's'} for good? ${n === 1 ? 'It is' : 'They are'} not set aside as earlier chats, and this can't be undone.\n\n${titleList(oldBranchChats, 8)}${busy ? '\n' : ''}${busy ? `\n\n${busy}` : ''}`)) return;
    setError(null);
    setClosingOld(true);
    try {
      await onCloseOld(current, { stop: !!busy, only: oldBranchChats.map((c) => c.branch) });
    } catch (err) {
      setError(err.message);
    } finally {
      setClosingOld(false);
    }
  };
  // The × by a branch's chat: that chat is deleted for good (asked first while a program runs there).
  const closeOne = async (name) => {
    const busy = runningIn(chats?.[name]?.id) > 0;
    if (busy && !window.confirm(RUNNING_QUESTION)) return;
    setError(null);
    setClosingOne(name);
    try {
      await onCloseChat(name, { stop: busy });
    } catch (err) {
      setError(err.message);
    } finally {
      setClosingOne(null);
    }
  };
  // "Delete N earlier chats older than …" in one group: those set-aside chats (`list`) are deleted for good.
  const deleteOldEarlier = async (list) => {
    const n = list.length;
    const busy = runningManyQuestion(list.filter((c) => runningIn(c.id)).length);
    if (!window.confirm(`Delete ${n} earlier chat${n === 1 ? '' : 's'} for good? You can't get ${n === 1 ? 'it' : 'them'} back.\n\n${titleList(list, 8)}${busy ? '\n' : ''}${busy ? `\n\n${busy}` : ''}`)) return;
    setError(null);
    setDeletingOld(true);
    try {
      await onForgetOldClosed({ stop: !!busy, ids: list.map((c) => c.id) });
    } catch (err) {
      setError(err.message);
    } finally {
      setDeletingOld(false);
    }
  };
  // The × by a set-aside chat: deleted for good (asked first while a program runs there).
  const forgetClosed = async (id) => {
    const busy = runningIn(id) > 0;
    if (busy && !window.confirm(RUNNING_QUESTION)) return;
    setError(null);
    try {
      await onForgetClosed(id, { stop: busy });
    } catch (err) {
      setError(err.message);
    }
  };
  const startMainChat = async () => {
    setError(null);
    const used = mainChat?.messages?.length || chatRunning(mainChat?.id, chatJobs) + makingIn(mainChat?.id, made) > 0;
    if (used) await onClear(defaultBranch);
    setShowHistory(false);
    if (current !== defaultBranch) onChangeBranch(defaultBranch);
  };
  const reopen = async (id) => {
    setError(null);
    try {
      await onReopen(id);
      setShowHistory(false);
    } catch (err) {
      setError(err.message);
    }
  };
  // A set-aside chat in "Earlier chats" (no mark of its own: the list says it): picking it reopens it as its branch's chat; its × deletes it.
  const earlierCard = (c) => (
    <div key={c.id} className="chat-history-item has-close chat-history-earlier">
      <button className="chat-history-open" onClick={() => reopen(c.id)} title="Go back to this set-aside chat and carry on where you left off (it becomes this branch's chat again)">
        <span className="chat-history-meta">
          <span className="muted">
            last message {whenAgo(c.lastAt)} · {c.count} message{c.count === 1 ? '' : 's'}
            {c.tasks ? ` · ${c.tasks} task${c.tasks === 1 ? '' : 's'} added` : ''}
          </span>
          {oldIds.has(c.id) && oldMark(`“Delete … older than ${ageText}” at the end of the list deletes this chat`)}
          {runningIn(c.id) > 0 && <span className="chat-history-running" title="A job of this chat still runs">{runningMark(runningIn(c.id))}</span>}
        </span>
        <span className="chat-history-title" title={c.title}>{c.title}</span>
        {c.preview && <span className="chat-history-preview" title={c.preview}>{c.preview}</span>}
      </button>
      <button className="close chat-history-forget" onClick={() => forgetClosed(c.id)} title={runningIn(c.id) ? 'Delete this chat for good: it is not set aside or kept anywhere (it asks first, as a program still runs there)' : 'Delete this chat for good: it is not set aside or kept anywhere'} aria-label="Delete this chat">×</button>
    </div>
  );
  // A branch's chat now (or the main line's, while another branch's chat is on show): picking it switches to it; its ×
  // deletes it.
  const branchChatCard = (c) => (
    <div key={c.branch} className="chat-history-item has-close">
      <button className="chat-history-open" onClick={() => onChangeBranch(c.branch)} title={c.branch === defaultBranch ? 'Switch to the main line\'s chat' : `Switch to the chat about ${c.branch}`}>
        <span className="chat-history-meta">
          <span className="muted">{c.replying ? 'Claude is replying…' : `last message ${whenAgo(c.at)}`}</span>
          {oldBranches.has(c.branch) && c.branch !== defaultBranch && oldMark(`“Delete … branch chats not used for ${ageText}” at the end of the list deletes this chat`)}
          {runningIn(c.id) > 0 && <span className="chat-history-running" title="A job of this chat still runs">{runningMark(runningIn(c.id))}</span>}
        </span>
        <span className="chat-history-title" title={c.title}>{c.title}</span>
        {c.preview && <span className="chat-history-preview" title={c.preview}>{c.preview}</span>}
      </button>
      {onCloseChat && (
        <button
          className="close chat-history-forget"
          disabled={c.replying || closingOne === c.branch}
          onClick={() => closeOne(c.branch)}
          title={c.replying ? 'Claude is replying in this chat' : 'Delete this chat for good: it is not set aside, so it will not appear under Earlier chats again'}
          aria-label="Delete this chat"
        >×</button>
      )}
    </div>
  );

  return (
    <aside className={`chat${frame.className}${open ? '' : ' closed'}${minimised ? ' minimised' : ''}${dragging ? ' dragging' : ''}`} ref={panelRef} style={frameStyle} aria-hidden={open ? undefined : 'true'} inert={open ? undefined : ''} {...stack.handlers}>
      <div
        className="chat-head"
        onPointerDown={(e) => startDrag(e)}
        onDoubleClick={(e) => { if (!phone && !e.target.closest('button, select')) toggleFull(); }}
        title={full ? 'Double-click to make the chat smaller again' : 'Drag to move the chat; double-click to fill the window'}
      >
        <span className="win-grip chat-grip" aria-hidden="true" />
        {phone && projectSwitcher && <span className="chat-project">{projectSwitcher}</span>}
        <h2>{chatTitle(branch, defaultBranch)}</h2>
        <div className="chat-head-buttons">
          <button className="chat-icon" onClick={() => setMinimised(true)} title="Fold the chat away for now; it stays open as a tab at the bottom of the screen" aria-label="Make smaller">
            <Icon d={ICON_MIN} />
          </button>
          {box && !full && !phone && (
            <UsualPlaceButton id="chat" className="chat-icon" icon={<Icon d={ICON_DOCK} />} label="Put the chat back in its usual place" what="the chat"
                              onPlace={(b) => onPlacement?.({ box: b, full: false })} current={() => shown} area={() => area} />
          )}
          {!phone && (
            <button className="chat-icon" onClick={toggleFull} title={full ? 'Make the chat smaller again (Esc)' : 'Fill the window with the chat'} aria-label={full ? 'Leave full screen' : 'Full screen'}>
              <Icon d={full ? ICON_SMALL : ICON_FULL} />
            </button>
          )}
          <button className="close" onClick={onClose} aria-label="Close" title="Close">×</button>
        </div>
      </div>
      <div className="chat-body">
      {/* (One short line that opens to the whole intro; once a message is sent, only "About this chat", so the
          conversation is not pushed down. A phone always shows that.) */}
      {!showHistory && (
        <details className="muted small chat-intro-fold">
          <summary>{chatIntroLine({ building, asking, built: !!(chat?.fromBuild || job), sent: phone || messages.length > 0 })}</summary>
          <p className="chat-intro">{intro}{tasksHint}</p>
        </details>
      )}
      {runsWhere && !showHistory && <p className="chat-runs-where small" title="Where the commands Claude runs for you in this chat happen">{runsWhere}</p>}
      {current !== defaultBranch && !showHistory && (
        <p className="chat-about small muted">
          About <b>{current}</b> · <button className="link" onClick={() => onChangeBranch(defaultBranch)} title="Switch this chat to the main line">Back to main line</button>
        </p>
      )}

      <div className="chat-messages" ref={listRef}>
        {showHistory ? (
          <div className="chat-history">
            <div className="chat-history-top">
              <button
                type="button"
                className="primary chat-history-new"
                disabled={!defaultBranch || mainThinking}
                onClick={startMainChat}
                title={mainThinking ? 'Claude is replying in the main line\'s chat; wait for it to finish first' : 'Start a fresh chat on the main line; the chat it had is kept here (its jobs keep running)'}
              >
                New chat
              </button>
            </div>
            {error && <p className="error small">{error}</p>}
            {history.here && (
              <>
                <p className="chat-history-group muted small">Current chat</p>
                <div className="chat-history-item has-close chat-history-here">
                  <button className="chat-history-open" onClick={() => setShowHistory(false)} title="Go back to this chat">
                    <span className="chat-history-meta">
                      <b title={current === defaultBranch ? `The main branch, ${defaultBranch} (the main line)` : current}>{branchChatName(current, defaultBranch)}</b>
                      <span className="muted">
                        {history.here.replying ? 'Claude is replying…' : history.here.empty ? 'no messages yet' : `last message ${whenAgo(history.here.at)}`}
                      </span>
                      {runningHere > 0 && <span className="chat-history-running" title="A job of this chat still runs">{runningMark(runningHere)}</span>}
                    </span>
                    <span className="chat-history-title">{history.here.empty ? 'A new chat' : history.here.title}</span>
                    {!history.here.empty && history.here.preview && <span className="chat-history-preview">{history.here.preview}</span>}
                  </button>
                </div>
              </>
            )}
            {earlierCount === 0 && (
              <p className="muted small">No earlier chats yet. When you start a new chat, the old one is set aside here so you can come back to it.</p>
            )}
            {showFilter && (
              <input
                type="search"
                className="chat-history-filter"
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
                placeholder="Filter chats by title, text or branch"
                aria-label="Filter the list of chats"
              />
            )}
            {filtering && !shownGroups.length && <p className="muted small">No chat matches “{historyFilter.trim()}”.</p>}
            {shownGroups.map((g) => (
              <section key={g.branch} className="chat-history-section chat-history-group-block">
                <p
                  className="chat-history-group muted small"
                  title={g.isMain ? `Chats about the main branch, ${g.branch}: the project's main line` : `Chats about the branch ${g.branch}`}
                >
                  <span>Chats about {branchChatName(g.branch, defaultBranch)}</span>
                  {g.isCurrent && <span className="chat-history-group-note"> · current chat above</span>}
                </p>
                {g.chat && branchChatCard(g.chat)}
                {g.earlier.length > 0 && (
                  <>
                    {g.chat && (
                      <p className="chat-history-aside-head muted small" title={SET_ASIDE}>
                        Set aside with “New chat”
                      </p>
                    )}
                    <div className={`chat-history-aside${g.chat ? ' under-chat' : ''}`}>
                      {g.earlier.map((c) => earlierCard(c))}
                    </div>
                  </>
                )}
              </section>
            ))}
            {!filtering && (oldMain.length > 0 || oldBranchEarlier.length > 0 || oldBranchChats.length > 0) && (
              <section className="chat-history-section chat-history-tidy">
                <p className="chat-history-group muted small" title="Deletes old chats for good, after asking (it can't be undone). The chats each button deletes are marked “older than …” in the list above.">Tidy up</p>
                <div className="chat-history-tidy-buttons">
                  {oldMain.length > 0 && onForgetOldClosed && (
                    <button
                      className="link"
                      data-tour-wrap-ok
                      disabled={deletingOld}
                      onClick={() => deleteOldEarlier(oldMain)}
                      title={`Deletes these earlier chats (set aside with “New chat”) about ${defaultBranch} (the main line), whose last message is more than ${ageText} old: ${titleList(oldMain)}. They are marked “older than ${ageText}” in the list.`}
                    >
                      Delete {oldMain.length} earlier chat{oldMain.length === 1 ? '' : 's'} about {defaultBranch} older than {ageText}
                    </button>
                  )}
                  {oldBranchEarlier.length > 0 && onForgetOldClosed && (
                    <button
                      className="link"
                      data-tour-wrap-ok
                      disabled={deletingOld}
                      onClick={() => deleteOldEarlier(oldBranchEarlier)}
                      title={`Deletes these earlier chats (set aside with “New chat”) about other branches, whose last message is more than ${ageText} old: ${titleList(oldBranchEarlier)}. They are marked “older than ${ageText}” in the list.`}
                    >
                      Delete {oldBranchEarlier.length} earlier chat{oldBranchEarlier.length === 1 ? '' : 's'} about other branches older than {ageText}
                    </button>
                  )}
                  {oldBranchChats.length > 0 && onCloseOld && (
                    <button
                      className="link"
                      data-tour-wrap-ok
                      disabled={closingOld}
                      onClick={closeOld}
                      title={`Deletes the chats now open about these branches, not used for ${ageText}: ${titleList(oldBranchChats)}. They are marked “older than ${ageText}” in the list. Chats about the branch on show and the main line are not touched.`}
                    >
                      Delete {oldBranchChats.length} branch chat{oldBranchChats.length === 1 ? '' : 's'} not used for {ageText}
                    </button>
                  )}
                </div>
              </section>
            )}
            <p className="chat-history-end muted small">{filtering ? 'End of the matching chats' : 'End of the list'}</p>
          </div>
        ) : (
          <>
            {messages.length === 0 && !thinking && !asking && (
              <div className="chat-empty">
                <p className="muted">Not sure where to start? Try:</p>
                {starters.map((s) => (
                  <button key={s} className="starter" onClick={() => { setText(s); inputRef.current?.focus(); }}>{s}</button>
                ))}
              </div>
            )}
            {messages.map((m, i) =>
              m.role === 'run' ? (
                <RunMessage key={m.id ?? i} m={m} n={numbers.get(m.id) ?? null} job={m.jobId ? chatJobs.find((j) => j.id === m.jobId) ?? null : null} jobs={chatJobs} slots={jobSlots} resources={resources} tabs={consoleTabs} branch={current} defaultBranch={defaultBranch} branches={branches} onRun={runAction}
                            onKeep={keepAsJob} tabState={stateOfTab(m)} onShowTab={showTab} onPage={openPage} />
              ) : m.role === 'later' ? (
                <LaterMessage key={m.id ?? i} m={m} job={m.jobId ? chatJobs.find((j) => j.id === m.jobId) ?? null : null} branch={current} defaultBranch={defaultBranch} onRun={runAction}
                              onKeep={keepAsJob} tabState={stateOfTab(m)} onShowTab={showTab} onPage={openPage} />
              ) : m.role === 'job-action' ? (
                <JobActionMessage key={m.id ?? i} m={m} branch={current} onRun={runAction} />
              ) : m.role === 'files' ? (
                <FilesMessage key={m.id ?? i} m={m} made={made.find((d) => d.id === (m.made ?? m.change?.id)) ?? null} here={cardMessage(messages, m.made) === m.id} branch={current}
                              tab={consoleTabs.find((t) => t.made && t.made === m.made) ?? null} onShowTab={showTab} />
              ) : m.role === 'made' ? (
                // (From before the Console: pictures a command typed into a chat's old console made.)
                <div key={m.id ?? i} className="msg made">
                  <span className="msg-run-label">You ran <code>{m.command}</code> in {m.consoleName ?? 'a console'}{m.pictures?.length ? `, and it made ${m.pictures.map((p) => p.path).join(', ')}` : ''}.</span>
                </div>
              ) : m.role === 'question' ? (
                <QuestionMessage
                  key={i}
                  id={i === openQuestion ? 'chat-open-question' : undefined}
                  m={m}
                  job={job}
                  branch={current}
                  onAnswer={i === openQuestion && onAnswer ? (answer, opts) => onAnswer(current, answer, opts) : null}
                  blocked={thinking ? 'Wait for Claude to finish replying in the chat first.' : null}
                />
              ) : m.role === 'issue' ? (
                <div key={i} className="msg task issue">
                  <span className="msg-task-label">An issue for Branch Space, ready to check</span>
                  <b>{m.title || 'Issue'}</b>
                  <RepairedNote m={m} />
                  <details>
                    <summary>What it says</summary>
                    <div className="msg-task-prompt"><Markdown text={m.body} /></div>
                  </details>
                  <div className="msg-task-buttons">
                    {sentIssues[i] ? (
                      <span className="muted small">✓ Sent{sentIssues[i].number ? ` as number ${sentIssues[i].number}` : ''}. {sentIssues[i].url && <a href={sentIssues[i].url} target="_blank" rel="noopener noreferrer">See it on GitHub</a>}</span>
                    ) : <button className="primary" onClick={() => setReporting({ title: m.title, body: m.body, at: i })}
                            title="Open “Report an issue” with this filled in, to check it and send it to Branch Space’s GitHub page">
                      Check and send…
                    </button>}
                  </div>
                </div>
              ) : m.role === 'project-issue' ? (
                <div key={i} className="msg task issue">
                  <span className="msg-task-label">An issue for {m.project?.name ?? m.wanted ?? 'this project'}, ready to check</span>
                  <b>{m.title || 'Issue'}</b>
                  <RepairedNote m={m} />
                  <details>
                    <summary>What it says</summary>
                    <div className="msg-task-prompt"><Markdown text={m.body} /></div>
                  </details>
                  <div className="msg-task-buttons">
                    {sentIssues[i] ? (
                      <span className="muted small">✓ Sent{sentIssues[i].number ? ` as number ${sentIssues[i].number}` : ''}. {sentIssues[i].url && <a href={sentIssues[i].url} target="_blank" rel="noopener noreferrer">See it on GitHub</a>}</span>
                    ) : github || m.project || m.wanted ? (
                      <button className="primary" onClick={() => setDrafting({ at: i, title: m.title, body: m.body, project: m.project ?? null, wanted: m.wanted ?? null })}
                              title={`Open “New issue” with this filled in, to check it and post it on ${m.project ? `${m.project.name}’s` : 'the project’s'} GitHub page yourself`}>
                        Check and send…
                      </button>
                    ) : (
                      <span className="muted small">This project isn’t on GitHub, so the issue can’t be sent from here.</span>
                    )}
                  </div>
                </div>
              ) : m.role === 'task-remove' ? (
                <TaskRemoveMessage key={m.id ?? i} m={m} branch={current} />
              ) : m.role === 'read-folder' ? (
                <ReadFolderMessage key={m.id ?? i} m={m} branch={current} />
              ) : m.role === 'open-site' ? (
                <OpenSiteMessage key={m.id ?? i} m={m} branch={current} />
              ) : m.role === 'unreadable' ? (
                <UnreadableBlock key={i} m={m} />
              ) : m.role === 'handoff' ? (
                <HandoffMessage key={m.id ?? i} m={m} />
              ) : m.role === 'task' ? (
                <Fragment key={i}>
                <div className={`msg task${m.error ? ' failed' : ''}`}>
                  {m.error ? (
                    m.edited ? (
                    <>Couldn't change the task <b>{m.title || 'Task'}</b>: {m.error}</>
                  ) : (
                    <>Couldn't add the task <b>{m.title || 'Task'}</b>{m.project ? <> to {m.project.name}'s task list</> : null}: {m.error}</>
                  )
                  ) : (
                    <>
                      <span className="msg-task-label">{chatTaskLabel(m)}</span>
                      <b>{m.title}</b>
                      {/* Where it is built: right on the chat's branch ("Branch: this"), or on a new branch from it. */}
                      {!m.project && !m.edited && (m.base || m.branch) && (
                        <span className="msg-task-where" title={m.onBase ? 'Built right on this branch, committing there: no new branch' : 'Claude makes a new branch for it from this one'}>
                          {taskWhereWords({ base: m.base ?? m.branch, onBase: !!m.onBase })}
                        </span>
                      )}
                      {m.onBaseIgnored && <span className="msg-task-where ignored">Claude asked to build it right on this branch, but {m.onBaseIgnored}, so it gets a new branch.</span>}
                      {/* Linked to the project's GitHub issues by an "Issue:" line in Claude's task block. */}
                      <FixesIssues issues={m.issues ?? []} />
                      <RepairedNote m={m} />
                      <details>
                        <summary>What Claude will be asked to do</summary>
                        <div className="msg-task-prompt"><Markdown text={m.prompt} /></div>
                      </details>
                      {/* The chat's files that went along with it, each with a tick to leave it out while the task waits. */}
                      <TaskFiles m={m} branch={current} waiting={m.project ? true : chatTaskState(m.taskId, tasks).canStart} />
                      {m.project ? (
                        <div className="msg-task-buttons">
                          <button onClick={() => window.location.assign(projectPage(m.project.id))}
                                  title={`Go to ${m.project.name}, where this task waits on its task list`}>
                            Open {m.project.name}
                          </button>
                        </div>
                      ) : (
                        <ChatTaskButtons
                          state={chatTaskState(m.taskId, tasks)}
                          task={m.taskId ? tasks?.find((t) => t.id === m.taskId) ?? null : null}
                          suggested={m.model ?? null}
                          starting={starting === m.taskId}
                          onStart={onStartTask && m.taskId ? () => startTask(m.taskId) : null}
                          autoSwitch={onAutopilotTask ? taskSwitch(tasks, autopilot, m.taskId) : null}
                          onAutopilot={onAutopilotTask ? (on) => onAutopilotTask(m.taskId, on) : null}
                          onShowTasks={onShowTasks}
                          onShowBranch={onShowBranch}
                        />
                      )}
                    </>
                  )}
                </div>
                <TaskChatLink link={onOpenTaskChat ? taskChatLink(m, tasks, { branches, current }) : null}
                              onOpen={(to) => onOpenTaskChat(to, { from: current, taskId: m.taskId })} />
                </Fragment>
              ) : (
                <div key={i} className={`msg ${m.role}${m.duringBuild ? ' during-build' : ''}`}>
                  {duringBuildStart(messages, i) && (
                    <span className="msg-during-build">Asked while Claude was still working; a separate Claude answered</span>
                  )}
                  {m.autoReply && (
                    <span className="msg-auto-reply" title={autoReplyWhy(m.autoReply)}>
                      {autoReplyWords(m.autoReply)}
                    </span>
                  )}
                  {m.role === 'claude' ? <Markdown text={m.text} /> : m.text}
                  {m.role === 'claude' && m.stats && chatSettings?.showReplyDetails === true && <ReplyDetails stats={m.stats} />}
                  <AttachedFiles attachments={m.attachments} className="msg-attached" />
                  <AskedRuns runs={m.runs} onShow={onShowConsole ? (tab, job) => onShowConsole(tab, job) : null} />
                </div>
              ),
            )}
            {thinking && (
              <div className="msg claude pending">
                <p className="activity"><span className="spinner" />{chat.activity || <ThinkingWords />}</p>
                <button className="msg-build" onClick={() => onStop(current)}>Stop</button>
              </div>
            )}
            {chat?.error && !thinking && <p className="error small">{chat.error}</p>}
            {chat?.error && !thinking && onResend && messages[messages.length - 1]?.role === 'user' && chat.error !== 'Stopped.' && (
              <button
                type="button"
                className="msg-build"
                disabled={sending}
                title="Send your last message to Claude again, for when its reply didn't come (for example the usage limit was used up)"
                onClick={async () => {
                  setSending(true);
                  setError(null);
                  try {
                    await onResend(current);
                  } catch (err) {
                    setError(err.message);
                  } finally {
                    setSending(false);
                  }
                }}
              >Send again</button>
            )}
            {/* (The server puts the question in the chat; until it has, it is shown from the job.) */}
            {asking && openQuestion < 0 && job.question && (
              <QuestionMessage
                id="chat-open-question"
                m={{ role: 'question', text: job.question, pictures: job.questionPictures, askedAt: job.askedAt ?? job.endedAt }}
                job={job}
                branch={current}
                onAnswer={onAnswer ? (answer, opts) => onAnswer(current, answer, opts) : null}
                blocked={thinking ? 'Wait for Claude to finish replying in the chat first.' : null}
              />
            )}
          </>
        )}
      </div>

      {/* (While "Earlier chats" is shown, no message box: the chat it would go to isn't in sight.) */}
      {!showHistory && (
      <form className="chat-input" onSubmit={send}>
        <textarea
          ref={inputRef}
          rows={3}
          value={text}
          placeholder={thinking ? 'Claude is replying…' : building ? 'Ask about the work in progress (this won\'t interrupt or change it)' : asking ? 'Ask Claude about its question (this is not your answer; use the answer box above to carry on)' : asks.length ? 'What would you like to know about this run?' : 'Ask about this branch or share an idea'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={keys.onKeyDown}
          onPaste={attach.onPaste}
          onDrop={attach.onDrop}
          onDragOver={attach.onDragOver}
        />
        <AttachmentList attach={attach} />
        <AskChips chips={asks} onRemove={(job) => setAsks((list) => list.filter((c) => c.job !== job))} />
        {error && <div className="error small">{error}</div>}
        {asking && (
          <button type="button" className="link small question-jump" onClick={() => document.getElementById('chat-open-question')?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
            Claude's work is paused until you answer its question: go to the question
          </button>
        )}
        <div className="chat-actions">
          <span className="chat-actions-left">
            <button type="button" onClick={() => onClear(current)} disabled={thinking || (!messages.length && !runningHere)} title="Set this conversation aside and start a new one; the old one is kept under Earlier chats (its jobs keep running)">
              New chat
            </button>
            <button type="button" onClick={() => setShowHistory(true)} title="See the chats you set aside and the chats about branches, and go back to one">
              Earlier<span className="wide-only"> chats</span>{earlierCount ? ` (${earlierCount})` : ''}
            </button>
            <AttachButton onFiles={attach.add} />
          </span>
          {/* (The context size and the send keys share one quiet spot: beside the buttons, or a small row above them.) */}
          <span className="chat-input-meta">
            <ContextSize context={chat?.context} disabled={thinking} onNewChat={() => onClear(current)} />
            <SendKeyHint />
          </span>
          <button type="submit" className="primary chat-send" disabled={thinking || sending || attach.busy || (!text.trim() && !attach.ready.length && !asks.length)} title="Send the message to Claude (Shift+Enter)">
            {sending ? 'Sending…' : attach.busy ? 'Attaching…' : 'Send'}
          </button>
        </div>
      </form>
      )}
      </div>
      {!full && !phone && RESIZE_EDGES.map((edge) => (
        <div key={edge} className={`chat-resize ${edge}`} onPointerDown={(e) => startDrag(e, edge)} aria-hidden="true" />
      ))}
      {minimised && <WindowTab title={chatTitle(branch, defaultBranch)} onShow={() => setMinimised(false)} onClose={onClose} />}
      {/* (Shown over the whole page, not inside the chat panel.) */}
      {reporting && createPortal(<ReportIssueDialog branch={current} draft={reporting} onClose={() => setReporting(null)} onSent={(issue) => setSentIssues((x) => ({ ...x, [reporting.at]: issue }))} />, document.body)}
      {drafting && createPortal(
        <NewIssueDialog github={github} draft={drafting} base={current} onClose={() => setDrafting(null)} onCreated={(result) => { setSentIssues((x) => ({ ...x, [drafting.at]: result.issue })); onIssueCreated?.(result); }} />,
        document.body,
      )}
    </aside>
  );
}

/**
 * The quiet line under a task Claude added, once its branch exists ("Built on its own branch — open its chat"):
 * this chat can't see that branch's code, but the branch's own chat can. Rarely used, so it stays small.
 */
function TaskChatLink({ link, onOpen }) {
  if (!link) return null;
  return (
    <p className="msg-task-handoff">
      {link.lead}{' '}
      <button type="button" className="link" onClick={() => onOpen(link.branch)}
              title="Carry on in the chat about the task's branch, where Claude can see and try out what was built">
        {link.link}
      </button>
    </p>
  );
}

/**
 * The note a branch's chat starts with when the person opened it from the chat where its task was added: what the
 * task is and what was talked about there (not the conversation itself), which Claude in this chat is told too.
 */
function HandoffMessage({ m }) {
  return (
    <div className="msg handoff">
      <span className="msg-handoff-label">{m.fromName ? `From ${m.fromName}` : 'From another chat'}, where this task was added</span>
      <b>{m.title || 'Task'}</b>
      {m.discussed && <span className="msg-handoff-discussed">{m.discussed}</span>}
      {m.prompt && (
        <details>
          <summary>What Claude was asked to do</summary>
          <div className="msg-task-prompt"><Markdown text={m.prompt} /></div>
        </details>
      )}
    </div>
  );
}

/**
 * Under a task Claude added: start it now and see the task list, or, once started, where it is. While autopilot runs
 * and the task waits (`autoSwitch`: { on, neededBy } from taskSwitch, the task list's own switch), "Let autopilot
 * build it" comes first, and once autopilot builds it, "Leave it out".
 */
function ChatTaskButtons({ state, task = null, suggested = null, starting, onStart, autoSwitch = null, onAutopilot, onShowTasks, onShowBranch }) {
  const options = useModelOptions();
  // The model the task is built with when it has one of its own (usually Claude's suggestion from this chat).
  const model = state.canStart ? chatTaskModel(task, suggested, options) : null;
  const startTitle = model
    ? `Claude starts building this task now with ${model.text} (${model.title.charAt(0).toLowerCase()}${model.title.slice(1)}), without waiting for its turn on the list`
    : 'Claude starts building this task now, without waiting for its turn on the list';
  // (With autopilot's button there are three, which can't share a narrow card's line without cutting the words short:
  // the third goes under them, which the phone tour allows with data-tour-stack.)
  const auto = state.canStart && onAutopilot ? autoSwitch : null;
  return (
    <>
      {state.note && <span className="msg-task-note muted small">{state.note}</span>}
      {auto?.on && <span className="msg-task-note muted small">Autopilot will build it</span>}
      {model && <span className="msg-task-model muted small" title={model.title}>{model.text}</span>}
      <div className="msg-task-buttons" data-tour-stack={auto ? true : undefined}>
        {auto && (
          auto.on ? (
            <button className="msg-build primary" onClick={() => onAutopilot(false)} disabled={!!auto.neededBy}
                    title={auto.neededBy ? switchTitle(auto) : 'Autopilot leaves this task alone (it keeps going with the others)'}>
              Leave it out
            </button>
          ) : (
            <button className="msg-build primary" onClick={() => onAutopilot(true)}
                    title="Autopilot builds this task when its turn comes, along with the others it's building">
              Let autopilot build it
            </button>
          )
        )}
        {state.canStart && onStart && (
          <button className={`msg-build${auto ? '' : ' primary'}`} onClick={onStart} disabled={starting} title={startTitle}>
            {starting ? <><span className="spinner" />Starting…</> : 'Start work on this now'}
          </button>
        )}
        {state.branch && onShowBranch && (
          <button className="msg-build" onClick={() => onShowBranch(state.branch)}>Show its branch</button>
        )}
        {onShowTasks && <button className="msg-build" onClick={onShowTasks}>Show the task list</button>}
      </div>
    </>
  );
}

/**
 * A reply's numbers, folded away by default (see detailRows in chatStats.js): how long it took from the message and
 * how many tokens it used. Each row explains itself in its hover text.
 */
function ReplyDetails({ stats }) {
  const rows = detailRows(stats);
  if (!rows.length) return null;
  return (
    <details className="msg-details">
      <summary title="How long this reply took and how many tokens it used">Details</summary>
      <dl>
        {rows.map((r) => (
          <Fragment key={r.label}>
            <dt title={r.title}>{r.label}</dt>
            <dd title={r.title}>{r.value}</dd>
          </Fragment>
        ))}
      </dl>
    </details>
  );
}

/**
 * The chat's context size after its latest reply ("Context 84k / 1M", see contextView), hidden until the first reply
 * has finished. Past CONTEXT_WARN_AT of the limit it turns to the warning colour and offers a new chat, which does what
 * the "New chat" button does.
 */
function ContextSize({ context, disabled = false, onNewChat }) {
  const view = contextView(context);
  if (!view) return null;
  return (
    <span className={`chat-context${view.warn ? ' warn' : ''}`}>
      <span title={view.title}>{view.text}</span>
      {view.warn && (
        <>
          {' · '}
          <button type="button" className="link" disabled={disabled} onClick={onNewChat}
                  title="Set this conversation aside and start a new one, so Claude starts with a short context again; the old one is kept under Earlier chats (its jobs keep running)">
            Start a new chat
          </button>
        </>
      )}
    </span>
  );
}
