import { useEffect, useRef, useState } from 'react';

const STARTERS = [
  'What would you improve first in this project?',
  'I have an idea: … What do you think?',
  'Explain in simple terms how this app works.',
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
 * A conversation with Claude about the project, without building anything.
 * `chat` is the server's chat state; `onSend(text, branch)` etc. talk to the server.
 */
export function ChatPanel({ open, chat, branches, defaultBranch, preferredBranch, onClose, onSend, onStop, onClear, onBuild }) {
  const [text, setText] = useState('');
  const [branch, setBranch] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);

  const messages = chat?.messages ?? [];
  const thinking = chat?.status === 'thinking';
  const names = branches.map((b) => b.name);
  // Which version of the project Claude looks at: chosen here, else the last one used, else the selected branch.
  const current = [branch, chat?.branch, preferredBranch, defaultBranch].find((b) => b && names.includes(b)) ?? defaultBranch;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, thinking, chat?.activity, open]);

  if (!open) return <aside className="chat closed" />;

  const send = async (e) => {
    e?.preventDefault();
    if (!text.trim() || thinking || sending) return;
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

  return (
    <aside className="chat">
      <div className="chat-head">
        <h2>Chat with Claude</h2>
        <button className="close" onClick={onClose} aria-label="Close">×</button>
      </div>
      <p className="muted small chat-intro">
        Talk through ideas or ask for Claude's opinion. Claude can look at the project but won't change anything here.
      </p>
      <label className="chat-branch small muted">
        Looking at
        <select value={current} onChange={(e) => setBranch(e.target.value)} disabled={thinking}>
          {names.map((n) => <option key={n} value={n}>{n}{n === defaultBranch ? ' (main line)' : ''}</option>)}
        </select>
      </label>

      <div className="chat-messages" ref={listRef}>
        {messages.length === 0 && !thinking && (
          <div className="chat-empty">
            <p className="muted">Not sure where to start? Try:</p>
            {STARTERS.map((s) => (
              <button key={s} className="starter" onClick={() => { setText(s); inputRef.current?.focus(); }}>{s}</button>
            ))}
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.role === 'claude' ? <Reply text={m.text} /> : m.text}
            {m.role === 'claude' && (
              <button
                className="msg-build"
                onClick={() => onBuild(m.branch ?? current, buildPrompt(messages, i), questionFor(messages, i)?.text ?? '')}
                title="Open the new-branch form with this part of the conversation filled in, so you can edit it first"
              >
                Make a branch from this…
              </button>
            )}
          </div>
        ))}
        {thinking && (
          <div className="msg claude pending">
            <p className="activity"><span className="spinner" />{chat.activity || 'Claude is thinking…'}</p>
            <button className="msg-build" onClick={onStop}>Stop</button>
          </div>
        )}
        {chat?.error && !thinking && <p className="error small">{chat.error}</p>}
      </div>

      <form className="chat-input" onSubmit={send}>
        <textarea
          ref={inputRef}
          rows={3}
          value={text}
          placeholder={thinking ? 'Claude is replying…' : 'Ask something or share an idea (Enter to send, Shift+Enter for a new line)'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
          }}
        />
        {error && <div className="error small">{error}</div>}
        <div className="chat-actions">
          <button type="button" onClick={onClear} disabled={thinking || !messages.length} title="Forget this conversation and start a new one">
            New chat
          </button>
          <button type="submit" className="primary" disabled={thinking || sending || !text.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>
    </aside>
  );
}

/** The message of the person's that Claude's reply at `index` answers. */
export function questionFor(messages, index) {
  for (let i = index - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i];
  return null;
}

/** A task for a new branch, built from Claude's reply at `index` and the question it answered. */
export function buildPrompt(messages, index) {
  const reply = messages[index];
  const question = questionFor(messages, index);
  return [
    'Build what we discussed below.',
    '',
    question ? `I asked:\n${question.text}\n` : '',
    `You suggested:\n${reply.text}`,
  ].filter((x) => x !== '').join('\n');
}
