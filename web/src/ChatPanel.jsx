import { useEffect, useRef, useState } from 'react';
import { chatTaskPrompt, chatTaskTitle } from './chatTask.js';
import { Markdown } from './Markdown.jsx';
import { clampBox, moveBox, resizeBox } from './chatPlacement.js';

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

const Icon = ({ d }) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const ICON_FULL = 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4';
const ICON_SMALL = 'M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4';
const ICON_DOCK = 'M2.5 2.5h11v11h-11zM6.5 2.5v11';

/**
 * A conversation with Claude about one branch, without building anything. Each branch has its own; for a branch
 * Claude built, it continues the Claude session that built it, so Claude remembers the work.
 * The panel can be dragged by its title, resized from its edges and made to fill the window (`placement`, kept by
 * the page so it can make room for it). Claude's replies are shown as formatted text (Markdown).
 * `chats` is the server's conversations by branch; `onSend(text, branch)` etc. talk to the server.
 */
export function ChatPanel({ open, branch, chats, jobs, branches, defaultBranch, onChangeBranch, placement = { box: null, full: false }, onPlacement, onClose, onSend, onStop, onClear, onMakeTask, onShowTasks }) {
  const [text, setText] = useState('');
  const [drafting, setDrafting] = useState(null); // the reply Claude is re-wording as a task: `${branch}#${index}`
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const panelRef = useRef(null);
  const [dragging, setDragging] = useState(null); // 'move' or the edge being resized, while the pointer is down
  const [liveBox, setLiveBox] = useState(null); // where the panel is while being dragged; the page hears on release
  const area = useArea(panelRef, open);
  const { box, full } = placement;

  const chat = chats?.[branch];
  const job = jobs?.[branch];
  const messages = chat?.messages ?? [];
  const thinking = chat?.status === 'thinking';
  const building = job?.status === 'running';
  const names = branches.map((b) => b.name);
  const current = branch;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open, branch]);

  useEffect(() => setError(null), [branch]);

  // Escape leaves full screen (unless a window such as the new-task form is open on top of it).
  useEffect(() => {
    if (!open || !full) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.backdrop')) onPlacement?.({ box, full: false });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, full, box, onPlacement]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, thinking, chat?.activity, open, branch]);

  if (!open || !branch) return <aside className="chat closed" ref={panelRef} />;

  // Drag the title to move the panel, or an edge/corner (`edge`) to resize it. From its usual place, the panel
  // starts from where it is drawn now.
  const startDrag = (e, edge) => {
    if (e.button !== 0 || full || !onPlacement) return;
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
  const shown = liveBox ?? (box && !full && area ? clampBox(box, area.W, area.H) : null);
  const style = shown ? { left: shown.x, top: shown.y, width: shown.w, height: shown.h, bottom: 'auto' } : undefined;
  const where = full ? ' full' : box || liveBox ? ' floating' : '';

  // "Make a task from this": Claude re-words the reply (and what led to it) as a short task; if that fails, the
  // form is filled in with the reply and the question as they are.
  const makeTask = async (i) => {
    if (drafting) return;
    const m = messages[i];
    const key = `${current}#${i}`;
    setDrafting(key);
    setError(null);
    try {
      await onMakeTask(current, i, m.branch ?? current, { prompt: chatTaskPrompt(messages, i), title: chatTaskTitle(messages, i) });
    } catch (err) {
      setError(err.message);
    } finally {
      setDrafting(null);
    }
  };

  const send = async (e) => {
    e?.preventDefault();
    if (!text.trim() || thinking || sending || building) return;
    setSending(true);
    setError(null);
    try {
      await onSend(text.trim(), current);
      setText('');
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  const intro = building
    ? 'Claude is still working on this branch. You can chat about it once it has finished.'
    : chat?.fromBuild
      ? 'This continues the conversation in which Claude built this branch, so Claude remembers the work. Claude can look at the branch but won\'t change anything here.'
      : job && !messages.length
        ? 'Claude built this branch. Your first message continues that conversation, so Claude remembers what it did. Claude can look at the branch but won\'t change anything here.'
        : 'Talk about this branch or share ideas. Claude can look at it but won\'t change anything here.';
  const tasksHint = building ? '' : ' Ask Claude to add a task and it goes on the task list.';
  const starters = job ? BUILD_STARTERS : STARTERS;

  return (
    <aside className={`chat${where}${dragging ? ' dragging' : ''}`} ref={panelRef} style={style}>
      <div
        className="chat-head"
        onPointerDown={(e) => startDrag(e)}
        onDoubleClick={(e) => { if (!e.target.closest('button, select')) toggleFull(); }}
        title={full ? 'Double-click to make the chat smaller again' : 'Drag to move the chat; double-click to fill the window'}
      >
        <h2>Chat about {branch}</h2>
        <div className="chat-head-buttons">
          {box && !full && (
            <button className="chat-icon" onClick={() => onPlacement?.({ box: null, full: false })} title="Put the chat back in its usual place on the left" aria-label="Put the chat back in its usual place">
              <Icon d={ICON_DOCK} />
            </button>
          )}
          <button className="chat-icon" onClick={toggleFull} title={full ? 'Make the chat smaller again (Esc)' : 'Fill the window with the chat'} aria-label={full ? 'Leave full screen' : 'Full screen'}>
            <Icon d={full ? ICON_SMALL : ICON_FULL} />
          </button>
          <button className="close" onClick={onClose} aria-label="Close">×</button>
        </div>
      </div>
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
        {messages.length === 0 && !thinking && (
          <div className="chat-empty">
            <p className="muted">Not sure where to start? Try:</p>
            {starters.map((s) => (
              <button key={s} className="starter" onClick={() => { setText(s); inputRef.current?.focus(); }}>{s}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'task' ? (
            <div key={i} className={`msg task${m.error ? ' failed' : ''}`}>
              {m.error ? (
                <>Couldn't add the task <b>{m.title || 'Task'}</b>: {m.error}</>
              ) : (
                <>
                  <span className="msg-task-label">Added to the task list</span>
                  <b>{m.title}</b>
                  <details>
                    <summary>What Claude will be asked to do</summary>
                    <div className="msg-task-prompt">{m.prompt}</div>
                  </details>
                  {onShowTasks && <button className="msg-build" onClick={onShowTasks}>Show the task list</button>}
                </>
              )}
            </div>
          ) : (
            <div key={i} className={`msg ${m.role}`}>
              {m.role === 'claude' ? <Markdown text={m.text} /> : m.text}
              {m.role === 'claude' && (
                <button
                  className="msg-build"
                  disabled={!!drafting}
                  onClick={() => makeTask(i)}
                  title="Claude writes this part of the conversation up as a short task, then the new-task form opens so you can check it before it goes on the task list"
                >
                  {drafting === `${current}#${i}` ? <><span className="spinner" />Writing the task…</> : 'Make a task from this…'}
                </button>
              )}
            </div>
          ),
        )}
        {thinking && (
          <div className="msg claude pending">
            <p className="activity"><span className="spinner" />{chat.activity || 'Claude is thinking…'}</p>
            <button className="msg-build" onClick={() => onStop(current)}>Stop</button>
          </div>
        )}
        {chat?.error && !thinking && <p className="error small">{chat.error}</p>}
      </div>

      <form className="chat-input" onSubmit={send}>
        <textarea
          ref={inputRef}
          rows={3}
          value={text}
          disabled={building}
          placeholder={building ? 'Claude is still working on this branch…' : thinking ? 'Claude is replying…' : 'Ask about this branch or share an idea (Enter to send, Shift+Enter for a new line)'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
          }}
        />
        {error && <div className="error small">{error}</div>}
        <div className="chat-actions">
          <button type="button" onClick={() => onClear(current)} disabled={thinking || !messages.length} title="Forget this conversation about the branch and start a new one">
            New chat
          </button>
          <button type="submit" className="primary" disabled={thinking || sending || building || !text.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>
      {!full && RESIZE_EDGES.map((edge) => (
        <div key={edge} className={`chat-resize ${edge}`} onPointerDown={(e) => startDrag(e, edge)} aria-hidden="true" />
      ))}
    </aside>
  );
}
