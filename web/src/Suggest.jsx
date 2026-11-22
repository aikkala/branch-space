import { useEffect, useState } from 'react';
import { api, projectPage } from './api.js';
import { Modal } from './Dialogs.jsx';
import { BackToOfficialDialog } from './MyVersion.jsx';
import { openCustomisation } from './Customise.jsx';

// "Suggest this to Branch Space": offer the person's customisation to the official Branch Space on GitHub, then
// follow it until it is accepted or turned down (see server/contribute.js). Nothing is sent until the person presses
// "Send suggestion" in the dialog, after ticking that it is a single feature.
//
// `customisation` comes from the server's state: { isCustomisation, suggestion } where `suggestion` is
// { number, url, title, state: 'waiting' | 'accepted' | 'turned-down', checkedAt, checkError, mine } or null.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A short, plain name for the suggestion's state. */
export const suggestionLabel = (s) =>
  s?.state === 'accepted' ? 'Your suggestion was accepted'
  : s?.state === 'turned-down' ? 'Your suggestion was turned down'
  : 'Your suggestion is waiting for review';

/** The rule, shown before sending and when starting another customisation. */
function OneFeatureRule() {
  return (
    <div className="suggest-rule">
      <b>One customisation at a time, kept to a single feature.</b> The people looking after Branch Space look at each
      suggestion on its own. Suggestions that mix several unrelated changes, or tangle them together, are likely to be
      turned down.
    </div>
  );
}

/** When GitHub can't be used on this computer: what to do instead (no error messages). */
function GithubHelp({ signedIn, onRetry, busy }) {
  return (
    <div className="suggest-help">
      <p>
        {signedIn.problem === 'missing'
          ? 'Before you can send a suggestion, this computer needs GitHub\'s helper program.'
          : 'Before you can send a suggestion, you need to sign in to GitHub on this computer.'}
      </p>
      <p className="muted">{signedIn.help}</p>
      <div className="actions">
        <button onClick={onRetry} disabled={busy}>{busy ? 'Checking…' : "I've done that, check again"}</button>
      </div>
    </div>
  );
}

/** "Suggest this to Branch Space": check, let Claude draft the text, let the person edit it, confirm, send. */
function SuggestDialog({ onCancel, onSent }) {
  const [ready, setReady] = useState(null); // what /prepare said
  const [checking, setChecking] = useState(true);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState(null);
  const [edited, setEdited] = useState(false);
  const [single, setSingle] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);

  const draft = async () => {
    setDrafting(true);
    setDraftNote(null);
    try {
      const res = await api('/api/launcher/suggestion/draft', {});
      setTitle(res.title);
      setBody(res.body);
      setEdited(false);
    } catch (err) {
      setDraftNote(`Claude couldn't write it this time (${err.message}). You can write it yourself, or try again.`);
    } finally {
      setDrafting(false);
    }
  };

  const check = async ({ andDraft = false } = {}) => {
    setChecking(true);
    setError(null);
    try {
      const res = await api('/api/launcher/suggestion/prepare', {});
      setReady(res);
      if (andDraft && res.changes.count > 0 && !res.unsent) draft();
    } catch (err) {
      setError(err.message);
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    check({ andDraft: true });
  }, []);

  const send = async (e) => {
    e?.preventDefault();
    setSending(true);
    setError(null);
    try {
      const res = await api('/api/launcher/suggestion/send', { title, body, confirmed: true });
      onSent(res.suggestion, adding);
    } catch (err) {
      setError(err.message);
      setSending(false);
    }
  };

  const busy = sending;
  const adding = !!ready?.unsent;
  const nothing = ready && ready.changes.count === 0;
  const editField = (set) => (e) => {
    set(e.target.value);
    setEdited(true);
  };

  let content;
  if (!ready) {
    content = checking ? <p className="muted">Checking your changes and GitHub…</p> : null;
  } else if (!ready.signedIn.ok) {
    content = <GithubHelp signedIn={ready.signedIn} onRetry={() => check({ andDraft: true })} busy={checking} />;
  } else if (nothing) {
    content = (
      <p>
        There is nothing to suggest yet. Ask Claude for a change in this copy and put it on the main line first; then
        come back here.
      </p>
    );
  } else if (adding) {
    content = (
      <>
        <p>
          Your suggestion <a href={ready.suggestion.url} target="_blank" rel="noreferrer">{ready.suggestion.title}</a> is
          waiting for review. You have made changes since you sent it. Add them to it, so the people reviewing it see
          the latest version?
        </p>
        <OneFeatureRule />
        <label className="check">
          <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} disabled={busy} />
          <span>The new changes are part of the same feature</span>
        </label>
      </>
    );
  } else {
    content = (
      <>
        <p className="muted">
          This sends what is on the main line of your customised copy to the official Branch Space on GitHub, as a
          suggestion. Branch Space's maintainers can then look at it, and accept it or turn it down. Your changes and the
          text below will be public on GitHub.
        </p>
        <OneFeatureRule />
        <details className="suggest-changes">
          <summary>
            What will be sent: {plural(ready.changes.count, 'change', 'changes')}
            {ready.changes.files > 0 && `, in ${plural(ready.changes.files, 'file', 'files')}`}
          </summary>
          <ul>
            {ready.changes.list.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </details>
        <div className="pr-writing">
          {drafting ? (
            <span>Claude is reading your changes and writing a title and description…</span>
          ) : draftNote ? (
            <>
              <span>{draftNote}</span>
              <button type="button" className="link" onClick={draft} disabled={busy}>Try again</button>
            </>
          ) : (
            <>
              <span>{edited ? 'You have changed the text.' : 'Claude wrote this from your changes. Read it, and change anything you like.'}</span>
              <button type="button" className="link" onClick={draft} disabled={busy}>Write it again</button>
            </>
          )}
        </div>
        <label>
          Title
          <input className="plain" value={title} onChange={editField(setTitle)} disabled={busy} placeholder={drafting ? 'Claude is writing…' : 'What does your customisation do?'} />
        </label>
        <label>
          What does it do, and why is it useful?
          <textarea rows={10} value={body} onChange={editField(setBody)} disabled={busy} />
        </label>
        <label className="check">
          <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} disabled={busy} />
          <span>This is one customisation, about a single feature</span>
        </label>
      </>
    );
  }

  const canSend = ready?.signedIn.ok && !nothing && single && !busy && (adding || (title.trim() && !drafting));
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <form onSubmit={send}>
        <h2>{adding ? 'Add your latest changes to your suggestion?' : 'Suggest this to Branch Space'}</h2>
        {content}
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={onCancel} disabled={busy}>{ready?.signedIn.ok && !nothing ? 'Not now' : 'Close'}</button>
          {ready?.signedIn.ok && !nothing && (
            <button type="submit" className="primary" disabled={!canSend} title={single ? undefined : 'Tick the box above first'}>
              {sending ? 'Sending to GitHub…' : adding ? 'Add my changes' : 'Send suggestion'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** How the suggestion stands, with what the person can do next. */
function StatusDialog({ suggestion, myVersion, busyAll, onCancel, onChanged, onSuggestMore }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [backDialog, setBackDialog] = useState(false);
  const [current, setCurrent] = useState(suggestion);
  useEffect(() => setCurrent(suggestion), [suggestion]);

  const act = async (what, fn) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const checkNow = () => act('check', async () => {
    const res = await api('/api/launcher/suggestion/check', {});
    setCurrent(res.suggestion);
    onChanged();
  });
  const finish = (action) => api('/api/launcher/suggestion/finish', { action });
  const keep = () => act('keep', async () => {
    await finish('keep');
    onChanged();
    onCancel();
  });
  const discard = () => {
    if (!window.confirm('Throw away your customised copy of Branch Space? Its changes will be deleted from this computer. (Your suggestion stays on GitHub.)')) return;
    act('discard', async () => {
      await finish('discard');
      window.location.assign(projectPage(null));
    });
  };
  const startNew = () => act('new', async () => {
    const res = await finish('new');
    if (res.keptAt) window.alert(`Your old customised copy had changes that weren't part of the suggestion, so it was kept here: ${res.keptAt}`);
    await openCustomisation();
  });

  const s = current ?? suggestion;
  const link = <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>;
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>{suggestionLabel(s)}</h2>
      {s.state === 'waiting' && (
        <>
          <p>Your suggestion {link} has been sent and is waiting for Branch Space's maintainers to look at it.</p>
          <p className="muted">
            Branch Space checks on it from time to time and tells you when it is accepted or turned down. Until then,
            starting another customisation isn't recommended.
          </p>
        </>
      )}
      {s.state === 'accepted' && (
        <>
          <p>Good news: your suggestion {link} was accepted, and is now part of the official Branch Space.</p>
          <p>You can start a new customisation now{myVersion?.running ? ', and switch back to the official version (it has your changes)' : ''}.</p>
        </>
      )}
      {s.state === 'turned-down' && (
        <>
          <p>Your suggestion {link} was turned down. You can read why on GitHub.</p>
          <p>
            You can keep your customisation (change it and suggest it again, or just keep using it) or discard it.
            {myVersion?.running && ' Branch Space is running your version right now: go back to the official version before discarding it.'}
          </p>
        </>
      )}
      <p className="muted small">
        {s.checkedAt && `Last checked ${new Date(s.checkedAt).toLocaleString()}. `}
        {s.checkError && `The last check didn't work: ${s.checkError}`}
      </p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={!!busy}>Close</button>
        <button onClick={checkNow} disabled={!!busy}>{busy === 'check' ? 'Checking…' : 'Check now'}</button>
        {s.state === 'waiting' && s.mine && onSuggestMore && (
          <button onClick={onSuggestMore} disabled={!!busy}>Add my latest changes…</button>
        )}
        {s.state === 'accepted' && myVersion?.running && (
          <button onClick={() => setBackDialog(true)} disabled={!!busy}>Switch to the official version</button>
        )}
        {s.state === 'accepted' && (
          <button className="primary" onClick={startNew} disabled={!!busy}>
            {busy === 'new' ? 'Starting…' : 'Start a new customisation'}
          </button>
        )}
        {s.state === 'turned-down' && (
          <>
            <button className="danger" onClick={discard} disabled={!!busy || myVersion?.running}>
              {busy === 'discard' ? 'Discarding…' : 'Discard it'}
            </button>
            <button className="primary" onClick={keep} disabled={!!busy}>{busy === 'keep' ? 'Keeping…' : 'Keep my customisation'}</button>
          </>
        )}
      </div>
      {backDialog && (
        <BackToOfficialDialog
          myVersion={{ ...myVersion, accepted: true }}
          busyAll={busyAll}
          onCancel={() => setBackDialog(false)}
          onDone={() => {
            setBackDialog(false);
            onChanged();
          }}
        />
      )}
    </Modal>
  );
}

/**
 * The top bar's part: "Suggest this to Branch Space" in the customised copy, and once sent, how the suggestion stands
 * (on any page while it's being followed).
 */
export function SuggestButtons({ customisation, myVersion, update, busyAll, toast, refresh }) {
  const [dialog, setDialog] = useState(null); // 'send' | 'status'
  if (!customisation || update?.pending || update?.restarting) return null;
  const s = customisation.suggestion;
  const canSuggest = customisation.isCustomisation && (!s || (s.mine && s.state === 'waiting'));
  return (
    <>
      {customisation.isCustomisation && !s && (
        <button
          className="fit suggest"
          onClick={() => setDialog('send')}
          title="Offer your customisation to the official Branch Space, so everyone can have it. You see and can change what is sent first."
        >
          Suggest this to Branch Space
        </button>
      )}
      {s && (customisation.isCustomisation || s.state !== 'waiting') && (
        <button className={`fit suggestion-${s.state}`} onClick={() => setDialog('status')} title="Click to see how your suggestion stands, and what you can do next.">
          {s.state === 'waiting' ? 'Suggestion waiting for review' : s.state === 'accepted' ? 'Suggestion accepted' : 'Suggestion turned down'}
        </button>
      )}
      {dialog === 'send' && canSuggest && (
        <SuggestDialog
          onCancel={() => setDialog(null)}
          onSent={(suggestion, added) => {
            setDialog('status');
            toast(added ? 'Your latest changes were added to your suggestion.' : 'Your suggestion was sent. It is waiting for review.', 'info');
            refresh();
          }}
        />
      )}
      {dialog === 'status' && s && (
        <StatusDialog
          suggestion={s}
          myVersion={myVersion}
          busyAll={busyAll}
          onCancel={() => setDialog(null)}
          onChanged={refresh}
          onSuggestMore={customisation.isCustomisation ? () => setDialog('send') : null}
        />
      )}
    </>
  );
}

/**
 * Shown when "Customise Branch Space" is pressed while a suggestion waits for review: starting another customisation
 * now isn't recommended. `inProgress`: the customisation is still there (it can be opened instead).
 */
export function WaitingWarning({ suggestion, inProgress, onOpen, onStartAnyway, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = (fn) => async () => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Your suggestion is still waiting</h2>
      <p>
        Your suggestion <a href={suggestion.url} target="_blank" rel="noreferrer">{suggestion.title}</a> is waiting for
        review. <b>Starting another customisation now isn't recommended</b>: wait until it has been accepted or turned
        down. Branch Space checks on it and tells you.
      </p>
      <OneFeatureRule />
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        <button onClick={run(onStartAnyway)} disabled={busy} title={inProgress ? 'Your current customised copy is set aside (not deleted), and a new one is made.' : undefined}>
          Start another one anyway
        </button>
        {inProgress && (
          <button className="primary" onClick={run(onOpen)} disabled={busy}>Open my customised copy</button>
        )}
      </div>
    </Modal>
  );
}
