import { useEffect, useRef, useState } from 'react';
import { chatTaskPrompt, chatTaskTitle } from './chatTask.js';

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

/** **bold** and `code` inside a line of Claude's reply; everything else stays plain text. */
function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <b key={i}>{part.slice(2, -2)}</b>;
    if (/^`[^`]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    return part;
  });
}

/** Headings (#) shown as bold lines; the rest keeps its line breaks. */
function Reply({ text }) {
  return text.split('\n').map((line, i) => {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    return (
      <div key={i} className={heading ? 'reply-heading' : undefined}>
        {line ? inline(heading ? heading[1] : line) : ' '}
      </div>
    );
  });
}

/**
 * A conversation with Claude about one branch, without building anything. Each branch has its own; for a branch
 * Claude built, it continues the Claude session that built it, so Claude remembers the work.
 * `chats` is the server's conversations by branch; `onSend(text, branch)` etc. talk to the server.
 */
export function ChatPanel({ open, branch, chats, jobs, branches, defaultBranch, onChangeBranch, onClose, onSend, onStop, onClear, onMakeTask, onShowTasks }) {
  const [text, setText] = useState('');
  const [drafting, setDrafting] = useState(null); // the reply Claude is re-wording as a task: `${branch}#${index}`
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);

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

  // Keep the newest message in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, thinking, chat?.activity, open, branch]);

  if (!open || !branch) return <aside className="chat closed" />;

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
    <aside className="chat">
      <div className="chat-head">
        <h2>Chat about {branch}</h2>
        <button className="close" onClick={onClose} aria-label="Close">×</button>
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
              {m.role === 'claude' ? <Reply text={m.text} /> : m.text}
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
    </aside>
  );
}
