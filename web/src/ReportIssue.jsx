import { useEffect, useRef, useState } from 'react';
import { MarkdownField } from './MarkdownField.jsx';
import { api, projectIdFromPath } from './api.js';
import { Modal } from './Dialogs.jsx';
import { Markdown } from './Markdown.jsx';
import { GithubSignIn } from './GithubSignIn.jsx';
import { chatRequest, detailsRequest, fullIssueBody, needsPlace, withAppLog } from './reportShare.js';
import { SendKeyHint, useSendKeys } from './SendKeyHint.jsx';

// "Report an issue" (opened from Settings): tell the people who make Branch Space about a problem or an idea. The
// person writes it themselves, or tells Claude about it and Claude writes it; either way they see the finished text
// and send it to Branch Space's GitHub project themselves (see server/report.js).
//
// Before chatting with Claude, the window asks whether it is a problem or an idea. Only for a problem does it ask
// where it went wrong (a branch, and a commit on it) and whether Claude may look there: that branch's commits, what
// the commit changed and a copy of the files it changed, what Claude last said there, the computer and the version.
// Nothing is gathered unless they say yes; what Claude took from it is shown on its own before sending.

/** What Claude may look at for a problem, in the words the person sees. */
const ABOUT_COMPUTER = 'your computer’s operating system and the Branch Space version';
const SHARE_ITEMS = [
  'the recent commits on this branch and their messages',
  'what changed in the chosen commit, and the files it changed (Claude can open them)',
  'what Claude said the last time it worked on this branch',
  ABOUT_COMPUTER,
];

const NO_PLACES = { branches: [], defaultBranch: null, branch: null, commits: [] };

// `draft` ({ title, body }): an issue Claude already wrote in a project's chat; the window opens on it, ready to check
// (mode 'check': no "Tell Claude / Write it myself" tabs, and the text shown rendered, with a link to edit it).
// `onSent(issue)` hears the issue ({ url, number }) once it is on GitHub.
// `withLog`: start with "Attach the app log and version" ticked (opened from the app log window).
export function ReportIssueDialog({ onClose, branch = null, draft = null, onSent = null, withLog = false }) {
  const [status, setStatus] = useState(null); // where issues go and whether they can be sent from here
  const [mode, setMode] = useState(draft ? 'check' : 'claude'); // 'claude' | 'write' | 'check' (Claude's issue from the chat)
  const [title, setTitle] = useState(draft?.title ?? '');
  const [body, setBody] = useState(draft?.body ?? '');
  const [details, setDetails] = useState(''); // the extra information in the issue, from what was shared
  const [cause, setCause] = useState(''); // Claude's guess at what in Branch Space caused a problem
  // "Attach the app log and version": whether to, and the cleaned section the server made (see appLogSection in server/report.js).
  const [attachLog, setAttachLog] = useState(withLog);
  const [logText, setLogText] = useState(null);
  const [kind, setKind] = useState(null); // what it is about: null (not asked yet), 'problem', 'idea'
  const [places, setPlaces] = useState(null); // the branches and commits to choose from, for a problem
  const [placeBranch, setPlaceBranch] = useState(''); // where it went wrong ('' = not about one branch)
  const [placeCommit, setPlaceCommit] = useState(''); // which commit on it ('' = its latest)
  const [share, setShare] = useState(null); // whether Claude may look there: null (not asked yet), 'yes', 'no'
  const [shared, setShared] = useState(''); // what was gathered after a yes, as given to Claude
  const [shareId, setShareId] = useState(null); // the copy of the commit's files Claude may open
  const [sharedFiles, setSharedFiles] = useState([]);
  const [gathering, setGathering] = useState(false);
  const [messages, setMessages] = useState([]); // [{ role: 'user' | 'claude', text }]
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);
  // (Shift+Enter sends what is typed to Claude, as in the chat; see SendKeyHint.jsx.)
  const keys = useSendKeys(() => {
    if (input.trim() && !thinking && !waiting) talk(input.trim());
  });
  const [drafted, setDrafted] = useState(false); // Claude has written the issue into the fields
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(null); // { url, number }
  // The person pressed "Send to GitHub" while GitHub wasn't ready here: only then does the sign-in show.
  const [triedSend, setTriedSend] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null); // { message, webUrl }
  const ask = useRef(null); // the request Claude is answering, to stop it when the window closes
  const end = useRef(null);
  const signInBox = useRef(null); // the sign-in box, scrolled into view when it appears
  const shareRef = useRef(null); // the copy of the files to remove when the window closes
  const project = projectIdFromPath();

  useEffect(() => {
    api('/api/report/status').then(setStatus).catch(() => setStatus(null));
    return () => {
      ask.current?.abort();
      forget(shareRef.current);
    };
  }, []);
  useEffect(() => end.current?.scrollIntoView({ block: 'nearest' }), [messages, thinking]);
  useEffect(() => {
    if (triedSend) signInBox.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [triedSend]);
  useEffect(() => {
    if (!attachLog || logText !== null) return;
    api('/api/report/app-log').then((d) => setLogText(d.text ?? '')).catch((e) => {
      setAttachLog(false);
      setError({ message: `Branch Space couldn’t read the app log: ${e.message}` });
    });
  }, [attachLog, logText]);

  const repo = status?.repo ?? 'aikkala/branch-space';
  const canSend = status?.github?.ok;
  const ready = title.trim() && fullIssueBody(body, details, cause);
  // The extra information as sent: what Claude added, then the app log section when attached.
  const sentDetails = withAppLog(details, attachLog ? logText : null);
  const choosing = mode === 'claude' && kind === null;
  const asking = mode === 'claude' && needsPlace(kind) && share === null;
  const waiting = choosing || asking; // a question above has to be answered before chatting
  const editing = mode === 'write' || mode === 'check' || drafted; // the issue's fields are on show
  const fromClaude = mode === 'check' || (mode === 'claude' && drafted); // Claude wrote the text: shown rendered first

  /** Asks again whether issues can be sent from here; resolves with the answer. */
  async function recheck() {
    setChecking(true);
    try {
      const s = await api('/api/report/status');
      setStatus(s);
      return s;
    } catch {
      return status;
    } finally {
      setChecking(false);
    }
  }

  /** "Send to GitHub": asks once more when it can be sent, and offers the sign-in when it can't. */
  async function trySend() {
    setError(null);
    const s = canSend ? status : await recheck();
    if (s?.github?.ok) {
      setTriedSend(false);
      setConfirming(true);
    } else {
      setTriedSend(true);
    }
  }

  /** After signing in: check again and, once GitHub is ready, go straight on to "Send it now?". */
  async function signedIn() {
    const s = await recheck();
    if (s?.github?.ok) {
      setTriedSend(false);
      setConfirming(true);
    }
  }

  function forget(id) {
    if (!id) return;
    fetch('/api/report/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share: id }), keepalive: true }).catch(() => {});
  }

  async function loadPlaces(wanted) {
    if (!project) {
      setPlaces(NO_PLACES);
      return;
    }
    try {
      const data = await api('/api/report/places', { project, branch: wanted || null });
      setPlaces(data);
      setPlaceBranch(data.branch || '');
      setPlaceCommit(data.commits?.[0]?.sha || '');
    } catch (e) {
      setPlaces(NO_PLACES);
      setPlaceBranch('');
      setError({ message: `Branch Space couldn’t list the branches: ${e.message}` });
    }
  }

  function chooseKind(k) {
    setKind(k);
    setError(null);
    if (needsPlace(k) && !places) loadPlaces(branch);
  }

  function chooseBranch(name) {
    setPlaceBranch(name);
    setPlaceCommit('');
    if (name) loadPlaces(name);
  }

  /** Back to "a problem or an idea?" (only before chatting), forgetting anything shared. */
  function startOver() {
    forget(shareRef.current);
    shareRef.current = null;
    setKind(null);
    setShare(null);
    setShared('');
    setShareId(null);
    setSharedFiles([]);
  }

  async function answerShare(yes) {
    if (!yes) {
      setShare('no');
      return;
    }
    setGathering(true);
    setError(null);
    try {
      const data = await api('/api/report/details', detailsRequest({ project, branch: placeBranch, commit: placeCommit }));
      setShared(data.details || '');
      setShareId(data.share || null);
      shareRef.current = data.share || null;
      setSharedFiles(data.files || []);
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
        body: JSON.stringify({ ...chatRequest({ messages: next, writeNow, kind, share, shared, shareId }), project }),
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
        setCause(data.draft.cause || '');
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
        body: JSON.stringify({ title, body, cause, details: sentDetails }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setConfirming(false);
        // Signed out after all (or gh gone): the sign-in, rather than GitHub's words about a terminal.
        const s = await recheck();
        if (s && !s.github?.ok) {
          setTriedSend(true);
          return;
        }
        setError({ message: data.error || `${res.status} ${res.statusText}`, webUrl: data.webUrl });
        return;
      }
      setSent(data.issue);
      onSent?.(data.issue);
    } catch (e) {
      setError({ message: e.message });
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  const webUrl = `https://github.com/${repo}/issues/new?${new URLSearchParams({ title, body: fullIssueBody(body, sentDetails, cause).slice(0, 6000) })}`;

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

  const attachBox = (
    <div className="report-attach">
      <label className="check">
        <input type="checkbox" checked={attachLog} onChange={(e) => setAttachLog(e.target.checked)} />
        <span>
          Attach the app log and version
          <span className="muted small"> · the Branch Space version, your system and the app log’s latest problems, with your home folder, email addresses and tokens taken out</span>
        </span>
      </label>
      {attachLog && (logText === null ? <p className="muted small">Reading the app log…</p> : (
        <details className="report-shared">
          <summary>See what is attached</summary>
          <pre>{logText}</pre>
        </details>
      ))}
    </div>
  );

  const fields = (
    <div className="report-fields">
      {mode === 'check' && <p className="muted report-note">Claude wrote this issue in the chat. Read it through and change anything you like (the Write tab) before sending it.</p>}
      {drafted && mode === 'claude' && <p className="muted report-note">Claude wrote the issue below. Read it through and change anything you like before sending it.</p>}
      <label>
        Title
        <input className="plain" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)}
               placeholder="One short line, like “The merge button does nothing”" />
      </label>
      <MarkdownField label="What happened, or what you’d like" rows={mode === 'claude' ? 7 : 9} value={body} startPreview={fromClaude && !!body.trim()} onChange={(e) => setBody(e.target.value)}
                     placeholder="For a problem: what you did, what you expected, and what happened instead. For an idea: what you’d like and why it would help." />
      {cause && (
        <div className="report-details">
          <MarkdownField label="Claude’s guess at the cause" rows={5} value={cause} startPreview onChange={(e) => setCause(e.target.value)} />
          <p className="muted">
            Claude looked through Branch Space’s own code for what probably went wrong. It’s only a guess, to help the
            people who make Branch Space. It goes on GitHub with the issue, so check it and change or remove anything
            you’d rather not share.
          </p>
          <button type="button" onClick={() => setCause('')}>Remove the guess</button>
        </div>
      )}
      {(details || (share === 'yes' && needsPlace(kind) && drafted && mode === 'claude')) && (
        <div className="report-details">
          {details ? (
            <>
              <MarkdownField label="Extra information Branch Space added" rows={6} value={details} startPreview onChange={(e) => setDetails(e.target.value)} />
              <p className="muted">
                Claude took this from what you let it look at. It goes on GitHub with the issue,
                where anyone can read it, so check it and change or remove anything you’d rather not share.
              </p>
              <button type="button" onClick={() => setDetails('')}>Remove the extra information</button>
            </>
          ) : (
            <p className="muted">Claude didn’t add any of what you let it look at to the issue.</p>
          )}
          {shared && (
            <details className="report-shared">
              <summary>See everything Branch Space shared with Claude</summary>
              <pre>{shared}</pre>
            </details>
          )}
        </div>
      )}
      {attachBox}
    </div>
  );

  return (
    <Modal onCancel={onClose} name="settings" className="report-window">
      <div className="report">
        <h2>{mode === 'check' ? 'Check and send the issue' : 'Report an issue'}</h2>
        <p className="muted">
          Tell the people who make Branch Space about a problem or an idea. It goes to Branch Space’s page on GitHub
          (<a href={`https://github.com/${repo}/issues`} target="_blank" rel="noopener noreferrer">{repo}</a>), where anyone can read it,
          so leave out anything private.
        </p>

        {mode !== 'check' && <div className="report-modes" role="tablist">
          <button role="tab" aria-selected={mode === 'claude'} className={mode === 'claude' ? 'on' : ''} onClick={() => setMode('claude')}>
            Tell Claude about it
          </button>
          <button role="tab" aria-selected={mode === 'write'} className={mode === 'write' ? 'on' : ''} onClick={() => setMode('write')}>
            Write it myself
          </button>
        </div>}
        {mode === 'claude' && (
          <p className="muted report-intro">
            This is a short chat with Claude here: “Send to Claude” sends your message to Claude, which asks what it needs and
            then writes the issue for you to check. Nothing goes to GitHub until you have checked the issue and sent it yourself.
          </p>
        )}
        {mode === 'claude' && !drafted && attachBox}

        {mode === 'claude' && (
          <div className="report-chat">
            <div className="report-messages">
              {choosing && (
                <div className="report-ask">
                  <p><strong>What would you like to tell them about?</strong></p>
                  <div className="report-ask-buttons report-kind-buttons">
                    {/* (Short enough for one line side by side, also on a small phone; the longer words are on hover.) */}
                    <button onClick={() => chooseKind('problem')} title="Something went wrong or is confusing">Something’s wrong</button>
                    <button onClick={() => chooseKind('idea')} title="An idea or a wish for something new">An idea or a wish</button>
                  </div>
                </div>
              )}
              {asking && (
                <div className="report-ask">
                  {project && (
                    <>
                      <p><strong>Where did it go wrong?</strong></p>
                      <p className="muted">
                        Pick the branch where you noticed the problem and, if you know it, the commit where it started.
                        It may have been a while ago: that’s fine.
                      </p>
                      {!places ? <p className="muted">Looking at the branches…</p> : (
                        <div className="report-place">
                          <label>
                            Branch
                            <select value={placeBranch} disabled={gathering} onChange={(e) => chooseBranch(e.target.value)}>
                              {places.branches.map((b) => (
                                <option key={b.name} value={b.name}>{b.name}{b.name === places.defaultBranch ? ' (main line)' : ''}</option>
                              ))}
                              <option value="">It isn’t about one branch</option>
                            </select>
                          </label>
                          {placeBranch && places.branch === placeBranch && places.commits.length > 0 && (
                            <label>
                              Commit
                              <select value={placeCommit} disabled={gathering} onChange={(e) => setPlaceCommit(e.target.value)}>
                                {places.commits.map((c, i) => (
                                  <option key={c.sha} value={c.sha}>{c.subject || c.sha.slice(0, 7)} ({c.when}){i === 0 ? ' · the latest' : ''}</option>
                                ))}
                              </select>
                            </label>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  <p><strong>May Claude look {placeBranch ? 'there' : 'at a few details'}?</strong></p>
                  <p className="muted">It helps Claude describe the problem exactly. It would see:</p>
                  <ul className="muted">
                    {(placeBranch ? SHARE_ITEMS : [ABOUT_COMPUTER]).map((s) => <li key={s}>{s}</li>)}
                  </ul>
                  <p className="muted">
                    Private things like your home folder, email addresses and passwords are taken out first. Nothing is
                    gathered unless you say yes, and you’ll see what goes into the issue before it is sent.
                  </p>
                  <div className="report-ask-buttons">
                    <button className="primary" disabled={gathering || (project && !places)} onClick={() => answerShare(true)}>
                      {gathering ? 'Gathering…' : 'Yes, let Claude look'}
                    </button>
                    <button disabled={gathering} onClick={() => answerShare(false)}>No, go on without it</button>
                    <button className="link" disabled={gathering} onClick={startOver}>Back</button>
                  </div>
                </div>
              )}
              {!waiting && share === 'yes' && needsPlace(kind) && (
                <div className="muted report-note">
                  {placeBranch ? `Claude can look at what happened on ${placeBranch}` : 'Claude can see your computer’s system and the Branch Space version'}
                  {sharedFiles.length > 0 && `, including ${sharedFiles.length === 1 ? 'the file' : `the ${sharedFiles.length} files`} that commit changed`}.
                  {shared && (
                    <details className="report-shared">
                      <summary>See what was shared</summary>
                      <pre>{shared}</pre>
                    </details>
                  )}
                </div>
              )}
              {!waiting && !messages.length && (
                <div className="chat-empty">
                  <p className="muted">
                    {kind === 'idea'
                      ? 'Say in your own words what you’d like and why it would help. Claude asks what it needs to know and then writes the issue for you to check.'
                      : 'Say in your own words what went wrong or what was confusing. Claude asks what it needs to know and then writes the issue for you to check.'}
                  </p>
                  <button className="link" onClick={startOver}>Back</button>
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
            <form className="report-input" onSubmit={(e) => { e.preventDefault(); if (input.trim() && !thinking && !waiting) talk(input.trim()); }}>
              <textarea rows={2} value={input} disabled={thinking || waiting} onChange={(e) => setInput(e.target.value)}
                        onKeyDown={keys.onKeyDown}
                        placeholder={waiting ? 'Answer the question above first' : messages.length ? 'Answer Claude, or ask for changes to the issue' : kind === 'idea' ? 'What would you like?' : 'What happened?'} />
              <div className="report-input-buttons">
                <SendKeyHint />
                <button type="submit" disabled={!input.trim() || thinking || waiting} title="Send your message to Claude in this chat (nothing goes to GitHub yet)">Send to Claude</button>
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
        {(mode === 'write' || mode === 'check') && fields}

        {error && (
          <div className="report-error">
            <p>{error.message}</p>
            {error.webUrl && (
              <p className="report-web">
                <a className="button-like" href={error.webUrl} target="_blank" rel="noopener noreferrer">Open it on GitHub’s website instead</a>
              </p>
            )}
            {error.webUrl && <p className="muted">It opens with your text filled in: sign in there if asked, then press “Create”.</p>}
          </div>
        )}
        {triedSend && status && !canSend && (
          <div className="report-signin" ref={signInBox}>
            <GithubSignIn problem={status.github.problem} onCheck={signedIn} checking={checking}
                          lead={status.github.problem === 'missing'
                            ? 'To send it from here, Branch Space needs GitHub’s command-line tool (gh), and it isn’t installed on the computer Branch Space runs on.'
                            : 'To send it from here, sign in to GitHub on this computer.'} />
            <p className="report-web">
              {ready
                ? <a className="button-like" href={webUrl} target="_blank" rel="noopener noreferrer">Open it on GitHub’s website instead</a>
                : <button type="button" disabled title="Give the issue a title and a few words first">Open it on GitHub’s website instead</button>}
            </p>
            <p className="muted small">GitHub’s website opens with your text filled in: sign in there if asked, then press “Create”.</p>
          </div>
        )}
        {triedSend && !status && (
          <div className="report-error">
            <p>Branch Space couldn’t check GitHub from here.</p>
            <p className="report-web"><a className="button-like" href={webUrl} target="_blank" rel="noopener noreferrer">Open it on GitHub’s website instead</a></p>
          </div>
        )}
        {confirming && <p className="report-confirm">This puts the issue on GitHub where anyone can read it. Send it now?</p>}
      </div>
      <div className="actions keep-in-reach">
        <button onClick={confirming ? () => setConfirming(false) : onClose}>{confirming ? 'Not yet' : 'Cancel'}</button>
        {editing && (
          confirming
            ? <button className="primary" disabled={sending} onClick={send}>{sending ? 'Sending…' : 'Yes, send it'}</button>
            : <button className="primary" disabled={!ready || thinking || checking} onClick={trySend}
                      title={ready ? 'Put this issue on Branch Space’s GitHub page' : 'Give the issue a title and a few words first'}>
                Send to GitHub
              </button>
        )}
      </div>
    </Modal>
  );
}
