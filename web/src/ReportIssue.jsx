import { useEffect, useRef, useState } from 'react';
import { api, projectIdFromPath } from './api.js';
import { Modal } from './Dialogs.jsx';
import { Markdown } from './Markdown.jsx';
import { chatRequest, detailsRequest, fullIssueBody } from './reportShare.js';

// "Report an issue" (opened from Settings): tell the people who make Branch Space about a problem or an idea. The
// person writes it themselves, or tells Claude about it and Claude writes it; either way they see the finished text
// and send it to Branch Space's GitHub project themselves (see server/report.js).
//
// Before chatting with Claude, the window asks once whether Branch Space may add recent information about what
// happened (errors, the last Claude job that went wrong, which project and branch were open, the computer and the
// version). Nothing is gathered unless they say yes; what Claude took from it is shown on its own before sending.

const STARTERS = [
  'Something doesn’t work the way I expected',
  'I have an idea for something new',
  'Something is confusing',
];

/** What the "recent information" covers, in the words the person sees. */
const SHARE_ITEMS = [
  'recent error messages from Branch Space',
  'the final messages of the last Claude job that went wrong',
  'which project and branch you had open',
  'your computer’s operating system and the Branch Space version',
];

export function ReportIssueDialog({ onClose, branch = null }) {
  const [status, setStatus] = useState(null); // where issues go and whether they can be sent from here
  const [mode, setMode] = useState('claude'); // 'claude' | 'write'
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [details, setDetails] = useState(''); // the extra information in the issue, from what was shared
  const [share, setShare] = useState(null); // whether recent information may be shared: null (not asked yet), 'yes', 'no'
  const [shared, setShared] = useState(''); // what was gathered after a yes, as given to Claude
  const [gathering, setGathering] = useState(false);
  const [messages, setMessages] = useState([]); // [{ role: 'user' | 'claude', text }]
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  const [drafted, setDrafted] = useState(false); // Claude has written the issue into the fields
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(null); // { url, number }
  const [error, setError] = useState(null); // { message, webUrl }
  const ask = useRef(null); // the request Claude is answering, to stop it when the window closes
  const end = useRef(null);

  useEffect(() => {
    api('/api/report/status').then(setStatus).catch((e) => setError({ message: e.message }));
    return () => ask.current?.abort();
  }, []);
  useEffect(() => end.current?.scrollIntoView({ block: 'nearest' }), [messages, thinking]);

  const repo = status?.repo ?? 'aikkala/branch-space';
  const canSend = status?.github?.ok;
  const ready = title.trim() && fullIssueBody(body, details);
  const asking = mode === 'claude' && share === null;

  async function answerShare(yes) {
    if (!yes) {
      setShare('no');
      return;
    }
    setGathering(true);
    setError(null);
    try {
      const data = await api('/api/report/details', detailsRequest({ project: projectIdFromPath(), branch }));
      setShared(data.details || '');
      setShare('yes');
    } catch (e) {
      setShare('no');
      setError({ message: `Branch Space couldn’t gather the information, so Claude will go on without it: ${e.message}` });
    } finally {
      setGathering(false);
    }
  }

  async function talk(text, { writeNow = false } = {}) {
    const next = text ? [...messages, { role: 'user', text }] : messages;
    setMessages(next);
    setInput('');
    setThinking(true);
    setError(null);
    const ctrl = new AbortController();
    ask.current = ctrl;
    try {
      const res = await fetch('/api/report/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chatRequest({ messages: next, writeNow, share, shared })),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
      const said = data.reply || (data.draft ? 'Here’s the issue. Check it below and change anything you like.' : '');
      if (said) setMessages([...next, { role: 'claude', text: said }]);
      if (data.draft) {
        setTitle(data.draft.title);
        setBody(data.draft.body);
        setDetails(data.draft.details || '');
        setDrafted(true);
        setConfirming(false);
      }
    } catch (e) {
      if (e.name !== 'AbortError') setError({ message: `Claude couldn’t answer: ${e.message}` });
    } finally {
      if (ask.current === ctrl) ask.current = null;
      setThinking(false);
    }
  }

  async function send() {
    setSending(true);
    setError(null);
    try {
      const res = await fetch('/api/report/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, details }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError({ message: data.error || `${res.status} ${res.statusText}`, webUrl: data.webUrl });
        setConfirming(false);
        return;
      }
      setSent(data.issue);
    } catch (e) {
      setError({ message: e.message });
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  const webUrl = `https://github.com/${repo}/issues/new?${new URLSearchParams({ title, body: fullIssueBody(body, details).slice(0, 6000) })}`;

  if (sent) {
    return (
      <Modal onCancel={onClose} name="settings">
        <div className="report">
          <h2>Thank you!</h2>
          <p>Your issue is on Branch Space’s GitHub page{sent.number ? ` as number ${sent.number}` : ''}. The people who make Branch Space will see it there, and you’ll get a note from GitHub when someone answers.</p>
          <p><a href={sent.url} target="_blank" rel="noopener noreferrer">See it on GitHub</a></p>
        </div>
        <div className="actions">
          <button className="primary" onClick={onClose}>Done</button>
        </div>
      </Modal>
    );
  }

  const fields = (
    <div className="report-fields">
      {drafted && mode === 'claude' && <p className="muted report-note">Claude wrote the issue below. Read it through and change anything you like before sending it.</p>}
      <label>
        Title
        <input className="plain" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)}
               placeholder="One short line, like “The merge button does nothing”" />
      </label>
      <label>
        What happened, or what you’d like
        <textarea rows={mode === 'write' ? 9 : 7} value={body} onChange={(e) => setBody(e.target.value)}
                  placeholder="For a problem: what you did, what you expected, and what happened instead. For an idea: what you’d like and why it would help." />
      </label>
      {(details || (share === 'yes' && drafted && mode === 'claude')) && (
        <div className="report-details">
          {details ? (
            <>
              <label>
                Extra information Branch Space added
                <textarea rows={6} value={details} onChange={(e) => setDetails(e.target.value)} />
              </label>
              <p className="muted">
                Claude took this from the recent information you agreed to share. It goes on GitHub with the issue,
                where anyone can read it, so check it and change or remove anything you’d rather not share.
              </p>
              <button type="button" onClick={() => setDetails('')}>Remove the extra information</button>
            </>
          ) : (
            <p className="muted">Claude didn’t add any of the recent information you shared to the issue.</p>
          )}
          {shared && (
            <details className="report-shared">
              <summary>See everything Branch Space shared with Claude</summary>
              <pre>{shared}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );

  return (
    <Modal onCancel={onClose} name="settings">
      <div className="report">
        <h2>Report an issue</h2>
        <p className="muted">
          Tell the people who make Branch Space about a problem or an idea. It goes to Branch Space’s page on GitHub
          (<a href={`https://github.com/${repo}/issues`} target="_blank" rel="noopener noreferrer">{repo}</a>), where anyone can read it,
          so leave out anything private.
        </p>

        <div className="report-modes" role="tablist">
          <button role="tab" aria-selected={mode === 'claude'} className={mode === 'claude' ? 'on' : ''} onClick={() => setMode('claude')}>
            Tell Claude about it
          </button>
          <button role="tab" aria-selected={mode === 'write'} className={mode === 'write' ? 'on' : ''} onClick={() => setMode('write')}>
            Write it myself
          </button>
        </div>

        {mode === 'claude' && (
          <div className="report-chat">
            <div className="report-messages">
              {asking && (
                <div className="report-ask">
                  <p><strong>May Branch Space add some recent information about what happened?</strong></p>
                  <p className="muted">It helps Claude describe the problem exactly. It covers:</p>
                  <ul className="muted">
                    {SHARE_ITEMS.map((s) => <li key={s}>{s}</li>)}
                  </ul>
                  <p className="muted">
                    Private things like your home folder, email addresses and passwords are taken out first. Nothing is
                    gathered unless you say yes, and you’ll see what goes into the issue before it is sent.
                  </p>
                  <div className="report-ask-buttons">
                    <button className="primary" disabled={gathering} onClick={() => answerShare(true)}>
                      {gathering ? 'Gathering…' : 'Yes, include it'}
                    </button>
                    <button disabled={gathering} onClick={() => answerShare(false)}>No, thanks</button>
                  </div>
                </div>
              )}
              {!asking && share === 'yes' && (
                <div className="muted report-note">
                  Claude can see recent information about what happened.
                  {shared && (
                    <details className="report-shared">
                      <summary>See what was shared</summary>
                      <pre>{shared}</pre>
                    </details>
                  )}
                </div>
              )}
              {!asking && !messages.length && (
                <div className="chat-empty">
                  <p className="muted">Say in your own words what went wrong or what you’d like. Claude asks what it needs to know and then writes the issue for you to check.</p>
                  {STARTERS.map((s) => (
                    <button key={s} className="starter" onClick={() => setInput(`${s}: `)}>{s}</button>
                  ))}
                </div>
              )}
              {messages.map((m, i) => (
                <div key={i} className={`msg ${m.role}`}>
                  {m.role === 'claude' ? <Markdown text={m.text} /> : m.text}
                </div>
              ))}
              {thinking && <div className="msg claude pending"><span className="muted">Claude is thinking…</span></div>}
              <div ref={end} />
            </div>
            <form className="report-input" onSubmit={(e) => { e.preventDefault(); if (input.trim() && !thinking && !asking) talk(input.trim()); }}>
              <textarea rows={2} value={input} disabled={thinking || asking} onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            if (input.trim() && !thinking && !asking) talk(input.trim());
                          }
                        }}
                        placeholder={asking ? 'Answer the question above first' : messages.length ? 'Answer Claude, or ask for changes to the issue' : 'What happened, or what would you like?'} />
              <div className="report-input-buttons">
                <button type="submit" disabled={!input.trim() || thinking || asking}>Send to Claude</button>
                {messages.length > 0 && (
                  <button type="button" disabled={thinking} onClick={() => talk(input.trim(), { writeNow: true })}
                          title="Have Claude write the issue now from what you’ve told it">
                    Write the issue now
                  </button>
                )}
              </div>
            </form>
            {drafted && fields}
          </div>
        )}
        {mode === 'write' && fields}

        {error && (
          <div className="report-error">
            <p>{error.message}</p>
            {error.webUrl && <p><a href={error.webUrl} target="_blank" rel="noopener noreferrer">Open it on GitHub’s website instead</a> (sign in there, then press “Create”).</p>}
          </div>
        )}
        {status && !canSend && (
          <div className="report-error">
            <p>{status.github.help}</p>
            <p>
              Or {ready
                ? <a href={webUrl} target="_blank" rel="noopener noreferrer">open it on GitHub’s website</a>
                : 'open it on GitHub’s website'} with your text filled in, sign in there and press “Create”.
            </p>
          </div>
        )}
        {confirming && <p className="report-confirm">This puts the issue on GitHub where anyone can read it. Send it now?</p>}
      </div>
      <div className="actions">
        <button onClick={confirming ? () => setConfirming(false) : onClose}>{confirming ? 'Not yet' : 'Cancel'}</button>
        {canSend && (mode === 'write' || drafted) && (
          confirming
            ? <button className="primary" disabled={sending} onClick={send}>{sending ? 'Sending…' : 'Yes, send it'}</button>
            : <button className="primary" disabled={!ready || thinking} onClick={() => setConfirming(true)}
                      title={ready ? 'Put this issue on Branch Space’s GitHub page' : 'Give the issue a title and a few words first'}>
                Send to GitHub
              </button>
        )}
      </div>
    </Modal>
  );
}
