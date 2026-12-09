import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Console } from './Console.jsx';
import { TypeIcon } from './ConsoleType.jsx';
import { RUNNING_QUESTION, chatRunning, runningManyQuestion, runningMark } from './consoles.js';
import { consoleRunning } from './consoleTabs.js';
import { createPortal } from 'react-dom';
import { Markdown } from './Markdown.jsx';
import { CONSOLE_GAP, CONSOLE_MIN_CHAT, CONSOLE_W, clampBox, loadConsolesWidth, moveBox, resizeBox, saveConsolesWidth, withConsolesBox } from './chatPlacement.js';
import { ConsolesDivider } from './ConsolesDivider.jsx';
import { ICON_DOCK, ICON_FULL, ICON_MIN, ICON_SMALL, WinIcon as Icon, WindowTab, usePhone } from './Window.jsx';
import { chatHistory, oldChats, oldClosedChats, oldChatMs, olderThanText, chatTaskLabel, chatTaskState, duringBuildStart, whenAgo } from './chatHistory.js';
import { projectPage } from './api.js';
import { AttachButton, AttachedFiles, AttachmentList, useAttachments } from './Attachments.jsx';
import { QuestionMessage } from './Question.jsx';
import { openQuestionIndex } from './chatQuestion.js';
import { addToTyped } from './talkItOver.js';
import { chatTitle } from './chatBranch.js';
import { isSendKey } from './sendKey.js';
import { ReportIssueDialog } from './ReportIssue.jsx';
import { NewIssueDialog } from './NewIssue.jsx';
import { LaterMessage, RunMessage } from './ChatRun.jsx';
import { autoReplyWords, sawRunningWords } from './chatRun.js';
import ThinkingWords from './ThinkingWords.jsx';
import { useModelOptions } from './ModelPick.jsx';
import { chatTaskModel } from './taskModel.js';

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
  useEffect(() => {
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

// The window buttons' pictures are shared with every other window (Window.jsx), so they all look the same.

/**
 * A conversation with Claude about one branch, without building anything. Each branch has its own; for a branch
 * Claude built, it continues the Claude session that built it, so Claude remembers the work.
 * The panel can be dragged by its title, resized from its edges and made to fill the window (`placement`, kept by
 * the page so it can make room for it). Claude's replies are shown as formatted text (Markdown).
 * `chats` is the server's conversations by branch and `archive` the closed ones ("Earlier chats" lists both, to go
 * back to: the closed ones first; `onCloseChat(branch)` and `onCloseOld` delete other branches' chats for good); `onSend(text, branch, attachments)` etc. talk to the server. Under a task Claude added, `onStartTask(id)` starts it
 * straight away and `onShowTasks` opens the task list; `tasks` is the task list, to say where each task is now.
 * A question Claude stopped its work to ask is a message here, with its own answer box: `onAnswer(branch, answer,
 * { decide })` carries on the work. Meanwhile the person can chat about the question; that never counts as the answer.
 * A command Claude asks to run is a card with the exact command; it runs only once the person approves it
 * (`onRun(branch, action, body)`), and then runs as a job: the card shows its live output right in the chat, how it
 * stands and a line to type to it while it runs (see JobCard.jsx); `chatJobs` are every job. A job's card can be moved
 * to the shared Console (one for the whole project, `consoleTabs`, see Console.jsx), shown as a panel on the right of
 * the chat (folded away until the person opens it; on a phone it covers the chat instead), where the person also runs
 * jobs of their own and runs jobs again. The line between the chat and the Console can be dragged to give either one
 * more room. `consoleFocus` ({ tab, n }) asks to show the Console (on tab `tab`, when given); `onConsolesShown(on)`
 * says when the panel opens or folds. Claude is told the chat's jobs and the Console's, with the end of their output,
 * with each message. "Earlier chats" marks the chats where a program still runs, and removing one asks first. One Claude set up to run by itself once some
 * work has finished is a card the person approves once; Branch Space then runs it at the time, without Claude.
 * An issue Claude drafted for the project's own code is a card whose button opens the "New issue" window filled in
 * (when the project is on GitHub: `github` is its "owner/name"; or with the other open project the person said it is
 * for already chosen there); `onIssueCreated(result)` hears about one sent.
 * `ping` changes when the page asks for the chat to be shown (e.g. a question was clicked): it unfolds and shows the
 * question Claude waits on.
 * `draft` ({ branch, text, attachments, n }, a new `n` each time) is a message handed over to this chat unsent, such as
 * the New task form's "Talk it over first": it goes into the message box (after anything already typed there) with
 * its files attached, for the person to add to and send.
 */
export function ChatPanel({ open, branch, chats, archive = [], chatSettings = null, jobs, tasks = [], branches, defaultBranch, onChangeBranch, placement = { box: null, full: false }, onPlacement, onClose, onSend, onStop, onResend, onRun, chatJobs = [], consoleTabs = [], consoleFocus = null, onConsolesShown, toast, onClear, onReopen, onForgetClosed, onForgetOldClosed, onCloseOld, onCloseChat, onShowTasks, onStartTask, onShowBranch, onAnswer, github = null, onIssueCreated, ping = 0, draft = null }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [reporting, setReporting] = useState(null); // the issue Claude wrote that the "Report an issue" window shows
  const [drafting, setDrafting] = useState(null); // the issue for the project Claude drafted, in the "New issue" window
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const [dragging, setDragging] = useState(null); // 'move' or the edge being resized, while the pointer is down
  const [liveBox, setLiveBox] = useState(null); // where the panel is while being dragged; the page hears on release
  const [minimised, setMinimised] = useState(false); // folded into a tab at the bottom of the screen
  const [showHistory, setShowHistory] = useState(false); // the list of earlier chats instead of this conversation
  const [starting, setStarting] = useState(null); // the task being started from the chat
  const [closingOld, setClosingOld] = useState(false); // the chats older than a day are being closed
  const [deletingOld, setDeletingOld] = useState(false); // the closed chats older than a day are being deleted
  const [closingOne, setClosingOne] = useState(null); // the other branch whose chat its × is closing
  const [consoleOpen, setConsoleOpen] = useState(false); // the Console's panel beside the chat (folded away by default)
  const [page, setPage] = useState(null); // a web page shown beside the Console: { url, title }
  const [look, setLook] = useState(null); // the Console's tab on show
  const [consolesWidth, setConsolesWidth] = useState(loadConsolesWidth); // the width chosen for the Console (null: usual)
  const [splitting, setSplitting] = useState(false); // the line between the chat and the Console is being dragged
  const attach = useAttachments(); // pictures and files going with the next message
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
  const runStep = messages.filter((m) => m.role === 'run' || m.role === 'later').map((m) => m.status).join(',');
  // Claude stopped its work here to ask something: the question is in the chat, and the chat stays open meanwhile.
  const asking = job?.status === 'question';
  const openQuestion = openQuestionIndex(messages, job);
  const names = branches.map((b) => b.name);
  const current = branch;
  // The shared Console: one for the whole project, the same beside every chat.
  const consolesShown = open && consoleOpen;
  const runningHere = chatRunning(chat?.id, chatJobs);
  const runningInConsole = consoleRunning(consoleTabs, chatJobs);
  // (The page makes room for the wider chat while the Console is shown.)
  useEffect(() => {
    onConsolesShown?.(consolesShown);
  }, [consolesShown, onConsolesShown]);
  // Asked to show the Console (on a tab: a job there asks for a password, or its line in the chat was clicked).
  useEffect(() => {
    if (!consoleFocus?.n) return;
    setConsoleOpen(true);
    if (consoleFocus.tab) setLook(consoleFocus.tab);
    setMinimised(false);
    setShowHistory(false);
  }, [consoleFocus?.n]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open && !phone) inputRef.current?.focus();
  }, [open, branch, phone]);

  useEffect(() => setError(null), [branch]);
  const clearAttached = attach.clear;
  useEffect(() => clearAttached(), [branch, clearAttached]);
  useEffect(() => setMinimised(false), [branch, open]);
  useEffect(() => setShowHistory(false), [branch, open]);

  // A message handed over unsent (the New task form's "Talk it over first"): into the message box, once, when the
  // chat is on its branch. (After the effect above, so the files aren't cleared again on the branch change.)
  const draftTaken = useRef(0);
  const putAttached = attach.put;
  useEffect(() => {
    if (!draft?.n || draft.n === draftTaken.current || draft.branch !== branch) return;
    draftTaken.current = draft.n;
    setText((t) => addToTyped(t, draft.text));
    putAttached(draft.attachments);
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
    if (!el) return;
    if (openQuestion >= 0 && openQuestion === messages.length - 1 && !thinking) {
      document.getElementById('chat-open-question')?.scrollIntoView({ block: 'start' });
    } else el.scrollTop = el.scrollHeight;
  }, [messages.length, thinking, chat?.activity, open, branch, showHistory, openQuestion, runStep]);

  if (!open || !branch) return <aside className="chat closed" ref={panelRef} />;

  // (An approved command runs as a job, shown in its card here.)
  const runAction = onRun ? (action, body) => onRun(current, action, body) : null;
  // A tab of the Console (a job's line in the chat was clicked, or it was just moved there).
  const showTab = (id) => {
    setConsoleOpen(true);
    if (id) setLook(id);
  };
  // "Move to Console" on a job's card: it gets a tab of its own there, which then shows.
  const moveToConsole = async (id) => {
    const res = await api('/api/console/move', { branch: current, id });
    showTab(res.tab?.id);
  };
  const toggleConsoles = () => setConsoleOpen((o) => !o);
  // A web page a job made: it opens beside the Console.
  const openPage = (p) => {
    setConsoleOpen(true);
    setPage(p ?? null);
  };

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
    // (With its consoles open the chat is drawn wider; the place kept is the chat's own, without them. How the two
    // share that width, set by the line between them, doesn't change it.)
    const extra = !consolesShown ? 0 : drawn ? drawn.w - shown.w : CONSOLE_W + CONSOLE_GAP;
    const start = { x: r.left - pr.left, y: r.top - pr.top, w: Math.max(CONSOLE_MIN_CHAT, r.width - extra), h: r.height };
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
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setDragging(null);
      setLiveBox(null);
      if (last) onPlacement({ box: last, full: false });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const toggleFull = () => onPlacement?.({ box, full: !full });
  const shown = phone ? null : liveBox ?? (box && !full && area ? clampBox(box, area.W, area.H) : null);
  // A chat moved or resized by the person grows to the right by its console panel while that is open (kept on screen).
  const drawn = shown && consolesShown && area ? withConsolesBox(shown, area.W) : shown;
  const style = drawn ? { left: drawn.x, top: drawn.y, width: drawn.w, height: drawn.h, bottom: 'auto' } : undefined;
  const where = (phone ? ' phone' : full ? ' full' : box || liveBox ? ' floating' : '') + (minimised ? ' minimised' : '') + (consolesShown ? ' with-consoles' : '');

  const send = async (e) => {
    e?.preventDefault();
    const files = attach.ready;
    if ((!text.trim() && !files.length) || attach.busy || thinking || sending) return;
    setSending(true);
    setError(null);
    setShowHistory(false);
    try {
      await onSend(text.trim(), current, files);
      setText('');
      attach.clear();
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  const intro = building
    ? 'Claude is still working on this branch. You can ask about it here; this won\'t interrupt or change the work. A separate Claude answers, looking at the work as it is so far. It can\'t pass anything on to the Claude doing the work, so you can\'t steer the work from here: wait for it to finish (then this chat carries on with the Claude that did the work), or stop it.'
    : asking
      ? 'Claude stopped its work on this branch to ask you something (see its question below). Talk it over here if you like; the work carries on once you answer. Claude won\'t change anything in this chat.'
      : chat?.fromBuild
      ? 'This continues the conversation in which Claude built this branch, so Claude remembers the work. Claude can look at the branch but won\'t change anything here.'
      : job && !messages.length
        ? 'Claude built this branch. Your first message continues that conversation, so Claude remembers what it did. Claude can look at the branch but won\'t change anything here.'
        : 'Talk about this branch or share ideas. Claude can look at it but won\'t change anything here.';
  const tasksHint = building ? ' You can still ask Claude to add a task to the task list, or to run a command by itself once the work is finished.' : asking ? '' : ' Ask Claude to add a task and it goes on the task list, or to run one of the project\'s scripts (it asks you first), now or by itself once some work has finished.';
  const starters = building ? LIVE_STARTERS : job ? BUILD_STARTERS : STARTERS;
  const history = chatHistory({ chats, archive, branches, current });
  // (How many jobs still run from each earlier chat: marked in the list, and asked about before removing.)
  const runningIn = (id) => chatRunning(id, chatJobs);
  // How long unused makes a chat old comes from Settings → Chats ("older than a day", "older than 3 days").
  const olderThan = oldChatMs(chatSettings);
  const ageText = olderThanText(chatSettings);
  const old = oldChats(history.open, { jobs, olderThan });
  const oldClosed = oldClosedChats(history.closed, { olderThan });
  const earlierCount = history.open.length + history.closed.length;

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
    const n = old.length;
    const busy = runningManyQuestion(old.filter((c) => runningIn(c.id)).length);
    if (!window.confirm(`Close ${n} chat${n === 1 ? '' : 's'} about other branches for good? ${n === 1 ? 'It is' : 'They are'} deleted, not kept under Closed chats.${busy ? `\n\n${busy}` : ''}`)) return;
    setError(null);
    setClosingOld(true);
    try {
      await onCloseOld(current, { stop: !!busy });
    } catch (err) {
      setError(err.message);
    } finally {
      setClosingOld(false);
    }
  };
  // The × by a chat about another branch: that chat is deleted for good (asked first while a program runs there).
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
  const deleteOldClosed = async () => {
    const n = oldClosed.length;
    const busy = runningManyQuestion(oldClosed.filter((c) => runningIn(c.id)).length);
    if (!window.confirm(`Delete ${n} closed chat${n === 1 ? '' : 's'} for good? You can't get ${n === 1 ? 'it' : 'them'} back.${busy ? `\n\n${busy}` : ''}`)) return;
    setError(null);
    setDeletingOld(true);
    try {
      await onForgetOldClosed({ stop: !!busy });
    } catch (err) {
      setError(err.message);
    } finally {
      setDeletingOld(false);
    }
  };
  // The × by a closed chat: deleted for good (asked first while a program runs there).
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
  const reopen = async (id) => {
    setError(null);
    try {
      await onReopen(id);
      setShowHistory(false);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <aside className={`chat${where}${dragging ? ' dragging' : ''}${splitting ? ' splitting' : ''}`} ref={panelRef} style={style}>
      <div
        className="chat-head"
        onPointerDown={(e) => startDrag(e)}
        onDoubleClick={(e) => { if (!phone && !e.target.closest('button, select')) toggleFull(); }}
        title={full ? 'Double-click to make the chat smaller again' : 'Drag to move the chat; double-click to fill the window'}
      >
        <span className="win-grip chat-grip" aria-hidden="true" />
        <h2>{chatTitle(branch, defaultBranch)}</h2>
        <div className="chat-head-buttons">
          <button className="chat-icon" onClick={() => setMinimised(true)} title="Fold the chat away for now; it stays open as a tab at the bottom of the screen" aria-label="Make smaller">
            <Icon d={ICON_MIN} />
          </button>
          {box && !full && !phone && (
            <button className="chat-icon" onClick={() => onPlacement?.({ box: null, full: false })} title="Put the chat back in its usual place on the left" aria-label="Put the chat back in its usual place">
              <Icon d={ICON_DOCK} />
            </button>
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
      <div className="chat-main">
      <p className="muted small chat-intro">{intro}{tasksHint}</p>
      <label className="chat-branch small muted">
        Branch
        <select value={current} onChange={(e) => onChangeBranch(e.target.value)}>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}{n === defaultBranch ? ' (main line)' : ''}{chats?.[n]?.status === 'thinking' ? ' · replying…' : chats?.[n]?.messages?.length ? ' · has a chat' : ''}
            </option>
          ))}
        </select>
      </label>

      <div className="chat-messages" ref={listRef}>
        {showHistory ? (
          <div className="chat-history">
            <div className="chat-history-head">
              <b>Earlier chats</b>
              <span className="chat-history-actions">
                <button className="link" onClick={() => setShowHistory(false)}>Back to this chat</button>
              </span>
            </div>
            {!history.open.length && !history.closed.length && (
              <p className="muted small">No earlier chats yet. When you start a new chat, the old one is kept here so you can come back to it.</p>
            )}
            {history.closed.length > 0 && (
              <p className="chat-history-group chat-history-group-row muted small">
                <span>Closed chats</span>
                {oldClosed.length > 0 && onForgetOldClosed && (
                  <button
                    className="link"
                    disabled={deletingOld}
                    onClick={deleteOldClosed}
                    title={`Delete for good the chats you closed more than ${ageText} ago`}
                  >
                    Delete {oldClosed.length} closed chat{oldClosed.length === 1 ? '' : 's'} older than {ageText}
                  </button>
                )}
              </p>
            )}
            {history.closed.map((c) => (
              <div key={c.id} className="chat-history-item has-close">
                <button
                  className="chat-history-open"
                  onClick={() => reopen(c.id)}
                  title="Go back to this chat and carry on where you left off"
                >
                  <span className="chat-history-meta">
                    <b>{c.branch}</b>
                    <span className="muted">
                      last message {whenAgo(c.lastAt)} · {c.count} message{c.count === 1 ? '' : 's'}
                      {c.tasks ? ` · ${c.tasks} task${c.tasks === 1 ? '' : 's'} added` : ''}
                    </span>
                    {runningIn(c.id) > 0 && <span className="chat-history-running" title="A job of this chat still runs">{runningMark(runningIn(c.id))}</span>}
                  </span>
                  <span className="chat-history-preview">{c.preview}</span>
                </button>
                <button className="close chat-history-forget" onClick={() => forgetClosed(c.id)} title={runningIn(c.id) ? 'Delete this chat for good (it asks first, as a program still runs there)' : 'Delete this chat for good'} aria-label="Delete this chat">×</button>
              </div>
            ))}
            {history.open.length > 0 && (
              <p className="chat-history-group chat-history-group-row muted small">
                <span>Chats about other branches</span>
                {old.length > 0 && onCloseOld && (
                  <button
                    className="link"
                    disabled={closingOld}
                    onClick={closeOld}
                    title={`Close for good the chats about other branches you haven't used for ${ageText}`}
                  >
                    Close {old.length} chat{old.length === 1 ? '' : 's'} older than {ageText}
                  </button>
                )}
              </p>
            )}
            {history.open.map((c) => (
              <div key={c.branch} className="chat-history-item has-close">
                <button className="chat-history-open" onClick={() => onChangeBranch(c.branch)} title={`Switch to the chat about ${c.branch}`}>
                  <span className="chat-history-meta">
                    <b>{c.branch}</b>
                    <span className="muted">{c.replying ? 'Claude is replying…' : `last message ${whenAgo(c.at)}`}</span>
                    {runningIn(c.id) > 0 && <span className="chat-history-running" title="A job of this chat still runs">{runningMark(runningIn(c.id))}</span>}
                  </span>
                  <span className="chat-history-preview">{c.preview}</span>
                </button>
                {onCloseChat && (
                  <button
                    className="close chat-history-forget"
                    disabled={c.replying || closingOne === c.branch}
                    onClick={() => closeOne(c.branch)}
                    title={c.replying ? 'Claude is replying in this chat' : 'Close this chat for good (it is deleted, not kept under Closed chats)'}
                    aria-label="Close this chat"
                  >×</button>
                )}
              </div>
            ))}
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
                <RunMessage key={m.id ?? i} m={m} job={m.jobId ? chatJobs.find((j) => j.id === m.jobId) ?? null : null} branch={current} defaultBranch={defaultBranch} onRun={runAction}
                            onMove={moveToConsole} onShowTab={showTab} onPage={openPage} />
              ) : m.role === 'later' ? (
                <LaterMessage key={m.id ?? i} m={m} job={m.jobId ? chatJobs.find((j) => j.id === m.jobId) ?? null : null} branch={current} defaultBranch={defaultBranch} onRun={runAction}
                              onMove={moveToConsole} onShowTab={showTab} onPage={openPage} />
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
                  <details>
                    <summary>What it says</summary>
                    <div className="msg-task-prompt"><Markdown text={m.body} /></div>
                  </details>
                  <div className="msg-task-buttons">
                    <button className="primary" onClick={() => setReporting({ title: m.title, body: m.body })}
                            title="Open “Report an issue” with this filled in, to check it and send it to Branch Space’s GitHub page">
                      Check and send…
                    </button>
                  </div>
                </div>
              ) : m.role === 'project-issue' ? (
                <div key={i} className="msg task issue">
                  <span className="msg-task-label">An issue for {m.project?.name ?? m.wanted ?? 'this project'}, ready to check</span>
                  <b>{m.title || 'Issue'}</b>
                  <details>
                    <summary>What it says</summary>
                    <div className="msg-task-prompt"><Markdown text={m.body} /></div>
                  </details>
                  <div className="msg-task-buttons">
                    {github || m.project || m.wanted ? (
                      <button className="primary" onClick={() => setDrafting({ title: m.title, body: m.body, project: m.project ?? null, wanted: m.wanted ?? null })}
                              title={`Open “New issue” with this filled in, to check it and post it on ${m.project ? `${m.project.name}’s` : 'the project’s'} GitHub page yourself`}>
                        Check and send…
                      </button>
                    ) : (
                      <span className="muted small">This project isn’t on GitHub, so the issue can’t be sent from here.</span>
                    )}
                  </div>
                </div>
              ) : m.role === 'task' ? (
                <div key={i} className={`msg task${m.error ? ' failed' : ''}`}>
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
                      <details>
                        <summary>What Claude will be asked to do</summary>
                        <div className="msg-task-prompt">{m.prompt}</div>
                      </details>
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
                          onShowTasks={onShowTasks}
                          onShowBranch={onShowBranch}
                        />
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div key={i} className={`msg ${m.role}${m.duringBuild ? ' during-build' : ''}`}>
                  {duringBuildStart(messages, i) && (
                    <span className="msg-during-build">Asked while Claude was still working; a separate Claude answered</span>
                  )}
                  {m.autoReply && (
                    <span className="msg-auto-reply" title="Claude wrote this by itself, without a message from you, because a command you let run in this chat finished within a minute">
                      {autoReplyWords(m.autoReply)}
                    </span>
                  )}
                  {m.role === 'claude' ? <Markdown text={m.text} /> : m.text}
                  <AttachedFiles attachments={m.attachments} className="msg-attached" />
                  {m.sawRunning?.length > 0 && (
                    <span className="msg-saw-running" title="Claude saw the latest output of the commands still running from this chat, as it was when you sent this message">
                      {sawRunningWords(m.sawRunning)}
                    </span>
                  )}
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

      <form className="chat-input" onSubmit={send}>
        <textarea
          ref={inputRef}
          rows={3}
          value={text}
          placeholder={thinking ? 'Claude is replying…' : building ? 'Ask about the work in progress (this won\'t interrupt or change it)' : asking ? 'Ask Claude about its question (this is not your answer; use the answer box above to carry on)' : 'Ask about this branch or share an idea (Shift+Enter to send, Enter for a new line)'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (isSendKey(e)) send(e);
          }}
          onPaste={attach.onPaste}
          onDrop={attach.onDrop}
          onDragOver={attach.onDragOver}
        />
        <AttachmentList attach={attach} />
        {error && <div className="error small">{error}</div>}
        {asking && (
          <button type="button" className="link small question-jump" onClick={() => document.getElementById('chat-open-question')?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
            Claude's work is paused until you answer its question: go to the question
          </button>
        )}
        <div className="chat-actions">
          <span className="chat-actions-left">
            <button type="button" onClick={() => onClear(current)} disabled={thinking || (!messages.length && !runningHere)} title="Close this conversation and start a new one; the old one is kept under Earlier chats (its jobs keep running)">
              New chat
            </button>
            <button type="button" className={showHistory ? 'active' : ''} onClick={() => setShowHistory((v) => !v)} title="See your other and closed chats, and go back to one">
              Earlier chats{earlierCount ? ` (${earlierCount})` : ''}
            </button>
            <AttachButton onFiles={attach.add} />
          </span>
          <button type="submit" className="primary" disabled={thinking || sending || attach.busy || (!text.trim() && !attach.ready.length)}>
            {sending ? 'Sending…' : attach.busy ? 'Attaching…' : 'Send'}
          </button>
        </div>
      </form>
      </div>
      {consolesShown && (
        <div className={`chat-consoles${consolesWidth ? ' sized' : ''}`} aria-label="The Console"
             style={consolesWidth ? { '--chat-consoles-w': `${consolesWidth}px` } : undefined}>
          {!phone && (
            <ConsolesDivider
              onWidth={setConsolesWidth}
              onDone={saveConsolesWidth}
              onDragging={setSplitting}
            />
          )}
          <div className="chat-consoles-head">
            <b>Console</b>
            <span className="muted small">Jobs from every branch and chat. Run them again here, also on another branch, or start your own.</span>
          </div>
          <Console tabs={consoleTabs} jobs={chatJobs} branches={branches} defaultBranch={defaultBranch} branch={current} look={look} onLook={setLook} toast={toast}
                   page={page} onPage={(p) => setPage(p ?? null)} />
        </div>
      )}
      </div>
      {/* The tall button along the right side: the Console, opened and folded away. */}
      <button type="button" className={`chat-consoles-edge${consolesShown ? ' active' : ''}${runningInConsole ? ' busy' : ''}`}
              onClick={toggleConsoles} aria-expanded={consolesShown}
              title={consolesShown ? 'Fold the Console away (what runs there goes on)' : 'Show the Console: jobs from every branch and chat, to run again or start your own'}>
        <span className="chat-consoles-edge-arrow" aria-hidden="true">{consolesShown ? '‹' : '›'}</span>
        <TypeIcon type="terminal" />
        <span className="chat-consoles-edge-label">
          {phone && consolesShown ? 'Back to chat' : `Console${runningInConsole ? ` · ${runningMark(runningInConsole)}` : ''}`}
        </span>
      </button>
      {!full && !phone && RESIZE_EDGES.map((edge) => (
        <div key={edge} className={`chat-resize ${edge}`} onPointerDown={(e) => startDrag(e, edge)} aria-hidden="true" />
      ))}
      {minimised && <WindowTab title={chatTitle(branch, defaultBranch)} onShow={() => setMinimised(false)} onClose={onClose} />}
      {/* (Shown over the whole page, not inside the chat panel.) */}
      {reporting && createPortal(<ReportIssueDialog branch={current} draft={reporting} onClose={() => setReporting(null)} />, document.body)}
      {drafting && createPortal(
        <NewIssueDialog github={github} draft={drafting} base={current} onClose={() => setDrafting(null)} onCreated={onIssueCreated} />,
        document.body,
      )}
    </aside>
  );
}

/** Under a task Claude added: start it now and see the task list, or, once started, where it is. */
function ChatTaskButtons({ state, task = null, suggested = null, starting, onStart, onShowTasks, onShowBranch }) {
  const options = useModelOptions();
  // The model the task is built with when it has one of its own (usually Claude's suggestion from this chat).
  const model = state.canStart ? chatTaskModel(task, suggested, options) : null;
  const startTitle = model
    ? `Claude starts building this task now with ${model.text} (${model.title.charAt(0).toLowerCase()}${model.title.slice(1)}), without waiting for its turn on the list`
    : 'Claude starts building this task now, without waiting for its turn on the list';
  return (
    <>
      {state.note && <span className="msg-task-note muted small">{state.note}</span>}
      {model && <span className="msg-task-model muted small" title={model.title}>{model.text}</span>}
      <div className="msg-task-buttons">
        {state.canStart && onStart && (
          <button className="msg-build primary" onClick={onStart} disabled={starting} title={startTitle}>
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
