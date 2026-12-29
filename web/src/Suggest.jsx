import { useEffect, useState } from 'react';
import { api, projectPage } from './api.js';
import { Modal } from './Dialogs.jsx';
import { MarkdownField } from './MarkdownField.jsx';
import { BackToOfficialDialog } from './MyVersion.jsx';
import { DiscardDialog, RUNNING_NOTE, openCustomisation } from './Customise.jsx';
import { branchSuggestion, canAddChanges, hasNewChanges, suggestOutcome, includedText, suggestionLabel, suggestionsSummary } from './suggestions.js';
import { GithubSignIn } from './GithubSignIn.jsx';

// "Suggest this to Branch Space": offer a branch of the person's customised copy (or the whole of its main line) to
// the official Branch Space on GitHub, then follow each suggestion until it is accepted or turned down (see
// server/contribute.js). Nothing is sent until the person presses "Send suggestion" in the dialog, after ticking that
// it is a single feature.
//
// `customisation` comes from the server's state: { isCustomisation, suggestion, suggestions } where `suggestions` are
// all the suggestions followed ({ number, url, title, branch, state: 'waiting' | 'accepted' | 'turned-down',
// checkedAt, checkError, sentSha, mine, included }) and `suggestion` the whole main line's, or null.

export { suggestionLabel };

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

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

/** When GitHub can't be used on this computer: the sign-in (or how to install gh), no error messages. */
function GithubHelp({ signedIn, onRetry, busy }) {
  return (
    <div className="suggest-help">
      <GithubSignIn problem={signedIn.problem === 'missing' ? 'missing' : 'signed-out'} onCheck={onRetry} checking={busy}
                    lead={signedIn.problem === 'missing'
                      ? 'Before you can send a suggestion, this computer needs GitHub’s command-line tool (gh).'
                      : 'Before you can send a suggestion, sign in to GitHub on this computer.'} />
    </div>
  );
}

/**
 * "Suggest this to Branch Space": check, let Claude draft the text, let the person edit it, confirm, send. For
 * `branch`, or without one, the whole main line of the customised copy.
 */
function SuggestDialog({ branch = null, onCancel, onSent }) {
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
      const res = await api('/api/launcher/suggestion/draft', { branch });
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
      const res = await api('/api/launcher/suggestion/prepare', { branch });
      setReady(res);
      if (andDraft && res.changes.count > 0 && suggestOutcome(res) === 'new') draft();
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
      const res = await api('/api/launcher/suggestion/send', { branch, title, body, confirmed: true });
      onSent(res.suggestion, adding);
    } catch (err) {
      setError(err.message);
      setSending(false);
    }
  };

  const busy = sending;
  const outcome = suggestOutcome(ready);
  const adding = outcome === 'add';
  const nothingNew = outcome === 'nothing-new' && !!ready?.signedIn.ok;
  const nothing = ready && ready.changes.count === 0;
  const editField = (set) => (e) => {
    set(e.target.value);
    setEdited(true);
  };

  const clash = !!ready?.clash;
  const clashHelp = 'Your version clashes with the latest official Branch Space. Ask Claude in your customised copy to bring in the latest official Branch Space and sort out the clashes, merge that into the main line, then try again.';
  const officialNote = clash ? (
    <div className="error">
      Your version clashes with the latest official Branch Space. Ask Claude in your customised copy to bring in the latest official Branch Space, sort out the clashes and merge that into the main line; then try again.
    </div>
  ) : ready?.behind > 0 ? (
    <p className="muted small">Official Branch Space has {plural(ready.behind, 'newer commit', 'newer commits')}; they don't clash with yours.</p>
  ) : null;

  let content;
  if (!ready) {
    content = checking ? <p className="muted">Checking your changes and GitHub…</p> : null;
  } else if (!ready.signedIn.ok) {
    content = <GithubHelp signedIn={ready.signedIn} onRetry={() => check({ andDraft: true })} busy={checking} />;
  } else if (nothingNew) {
    content = (
      <p>
        Nothing new since you sent <a href={ready.suggestion.url} target="_blank" rel="noreferrer">{ready.suggestion.title}</a>.
        It is waiting for review{branch ? `, and ${branch} has no changes since` : ''}.
      </p>
    );
  } else if (nothing) {
    content = branch ? (
      <p>There is nothing to suggest on {branch} yet: it has no changes that the official Branch Space doesn't have.</p>
    ) : (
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
          waiting for review. You have made changes {branch ? `on ${branch} ` : ''}since you sent it. Add them to it, so
          the people reviewing it see the latest version?
        </p>
        {officialNote}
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
          {branch ? (
            <>
              This sends the changes on the branch <b>{branch}</b> to the official Branch Space on GitHub, as a
              suggestion of its own: only what this branch changes, not the rest of your customised copy.
            </>
          ) : (
            'This sends what is on the main line of your customised copy to the official Branch Space on GitHub, as a suggestion.'
          )}{' '}
          Branch Space's maintainers can then look at it, and accept it or turn it down. Your changes and the text below
          will be public on GitHub.
        </p>
        {officialNote}
        <OneFeatureRule />
        <details className="suggest-changes">
          <summary>
            What will be sent: {plural(ready.changes.count, 'commit', 'commits')}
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
          <input className="plain" value={title} onChange={editField(setTitle)} disabled={busy} placeholder={drafting ? 'Claude is writing…' : branch ? 'What does this branch do?' : 'What does your customisation do?'} />
        </label>
        <MarkdownField label="What does it do, and why is it useful?" rows={10} value={body} onChange={editField(setBody)} disabled={busy} />
        <label className="check">
          <input type="checkbox" checked={single} onChange={(e) => setSingle(e.target.checked)} disabled={busy} />
          <span>{branch ? 'This branch is about a single feature' : 'This is one customisation, about a single feature'}</span>
        </label>
      </>
    );
  }

  const canSend = ready?.signedIn.ok && !nothing && !nothingNew && !clash && single && !busy && (adding || (title.trim() && !drafting));
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <form onSubmit={send}>
        <h2>
          {adding ? 'Add your latest changes to your suggestion?' : nothingNew ? 'Nothing new to add' : branch ? `Suggest ${branch} to Branch Space` : 'Suggest all of your version to Branch Space'}
        </h2>
        {content}
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button type="button" onClick={onCancel} disabled={busy}>{ready?.signedIn.ok && !nothing && !nothingNew ? 'Not now' : 'Close'}</button>
          {ready?.signedIn.ok && !nothing && !nothingNew && (
            <button type="submit" className="primary" disabled={!canSend} title={clash ? clashHelp : single ? undefined : 'Tick the box above first'}>
              {sending ? 'Sending to GitHub…' : adding ? 'Add my changes' : 'Send suggestion'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/**
 * How a suggestion stands, with what the person can do next. For the whole main line: finish the customisation once
 * it is answered (keep, discard, start anew). For a branch: add new changes, suggest it again, or stop following it.
 */
function StatusDialog({ suggestion, tip, myVersion, testCopy, busyAll, onCancel, onChanged, onSuggestMore }) {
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
  const s = current ?? suggestion;
  const checkNow = () => act('check', async () => {
    const res = await api('/api/launcher/suggestion/check', { number: s.number });
    setCurrent((was) => ({ ...was, ...res.suggestion }));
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
  const stopFollowing = () => act('forget', async () => {
    await api('/api/launcher/suggestion/forget', { number: s.number });
    onChanged();
    onCancel();
  });

  const link = <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a>;
  const of = s.branch ? <> of the branch <b>{s.branch}</b></> : null;
  const included = includedText(s);
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>{suggestionLabel(s)}</h2>
      {s.state === 'waiting' && (
        <>
          <p>Your suggestion {link}{of} has been sent and is waiting for Branch Space's maintainers to look at it.</p>
          <p className="muted">
            Branch Space checks on it from time to time and tells you when it is accepted or turned down.
            {!s.branch && ' Until then, starting another customisation isn\'t recommended.'}
          </p>
        </>
      )}
      {s.state === 'accepted' && (
        <>
          <p>Good news: your suggestion {link}{of} was accepted, and is now part of the official Branch Space.</p>
          {included && <p className={s.included === 'running' ? 'suggestion-note suggestion-accepted' : undefined}>{included}</p>}
          {!s.branch && !testCopy && (
            <p>You can start a new customisation now{myVersion?.running ? ', and switch back to the official version (it has your changes)' : ''}.</p>
          )}
        </>
      )}
      {s.state === 'turned-down' && (
        <>
          <p>Your suggestion {link}{of} was turned down. You can read why on GitHub.</p>
          {s.branch ? (
            <p>You can change the branch and suggest it again, or just keep using it yourself.</p>
          ) : (
            <p>
              You can keep your customisation (change it and suggest it again, or just keep using it) or discard it.
              {myVersion?.running && ' Branch Space is running your version right now: go back to the official version before discarding it.'}
            </p>
          )}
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
        {canAddChanges(s, tip) && onSuggestMore && (
          <button onClick={onSuggestMore} disabled={!!busy}>Add my latest changes…</button>
        )}
        {s.branch && s.state !== 'waiting' && (
          <button onClick={stopFollowing} disabled={!!busy} title="Stop showing this suggestion. It stays on GitHub.">
            {busy === 'forget' ? 'Stopping…' : 'Stop following it'}
          </button>
        )}
        {s.branch && s.state === 'turned-down' && s.mine && onSuggestMore && (
          <button className="primary" onClick={onSuggestMore} disabled={!!busy}>Suggest it again…</button>
        )}
        {!s.branch && s.state === 'accepted' && myVersion?.running && (
          <button onClick={() => setBackDialog(true)} disabled={!!busy || !!myVersion.blocked?.back} title={myVersion.blocked?.back || undefined}>
            Switch to the official version
          </button>
        )}
        {!s.branch && s.state === 'accepted' && !testCopy && (
          <button className="primary" onClick={startNew} disabled={!!busy}>
            {busy === 'new' ? 'Starting…' : 'Start a new customisation'}
          </button>
        )}
        {!s.branch && s.state === 'turned-down' && (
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

const stateWords = { waiting: 'Waiting for review', accepted: 'Accepted', 'turned-down': 'Turned down' };

/** Every suggestion followed, each with its branch and how it stands; click one for more. */
function SuggestionsDialog({ suggestions, onOpen, onCancel }) {
  return (
    <Modal onCancel={onCancel}>
      <h2>Your suggestions to Branch Space</h2>
      <ul className="suggestion-list">
        {suggestions.map((r) => (
          <li key={r.number}>
            <button className="link" onClick={() => onOpen(r)}>{r.title}</button>
            <span className="muted small"> · {r.branch ? `from ${r.branch}` : 'all of your version'}</span>
            <span className={`suggestion-note suggestion-${r.state}`}> · {stateWords[r.state] ?? r.state}</span>
            {r.state === 'accepted' && r.included === 'running' && <span className="suggestion-note suggestion-accepted"> · in your Branch Space now</span>}
            {r.state === 'accepted' && r.included === 'update' && <span className="muted small"> · comes with the next update</span>}
          </li>
        ))}
      </ul>
      <div className="actions">
        <button onClick={onCancel}>Close</button>
      </div>
    </Modal>
  );
}

/**
 * The suggestion windows, usable from anywhere on the page (the side panel, the top bar): `suggestBranch(branch)`
 * opens the "Suggest" window for a branch (or with null, for the whole main line), `showSuggestion(record)` how one
 * stands, `showAll()` the list. Render `dialog` somewhere.
 */
export function useSuggest({ customisation, mainSha, branches, myVersion, testCopy, busyAll, toast, refresh }) {
  const [open, setOpen] = useState(null); // { kind: 'send', branch } | { kind: 'status', number, record } | { kind: 'list' } | { kind: 'discard' }
  const list = customisation?.suggestions ?? (customisation?.suggestion ? [customisation.suggestion] : []);
  const close = () => setOpen(null);
  const suggestBranch = (branch = null) => setOpen({ kind: 'send', branch });
  const showSuggestion = (record) => setOpen({ kind: 'status', number: record.number, record });
  const showAll = () => setOpen({ kind: 'list' });
  const discardCustomisation = () => setOpen({ kind: 'discard' });

  let dialog = null;
  if (open?.kind === 'send') {
    dialog = (
      <SuggestDialog
        branch={open.branch}
        onCancel={close}
        onSent={(suggestion, added) => {
          setOpen({ kind: 'status', number: suggestion.number, record: { ...suggestion, mine: true } });
          toast(added ? 'Your latest changes were added to your suggestion.' : 'Your suggestion was sent. It is waiting for review.', 'info');
          refresh();
        }}
      />
    );
  } else if (open?.kind === 'status') {
    const record = list.find((r) => r.number === open.number) ?? open.record;
    dialog = (
      <StatusDialog
        suggestion={record}
        tip={record.branch ? branches?.find((b) => b.name === record.branch)?.sha : mainSha}
        myVersion={myVersion}
        testCopy={testCopy}
        busyAll={busyAll}
        onCancel={close}
        onChanged={refresh}
        onSuggestMore={customisation?.isCustomisation || record.branch ? () => suggestBranch(record.branch ?? null) : null}
      />
    );
  } else if (open?.kind === 'list') {
    dialog = <SuggestionsDialog suggestions={list} onOpen={showSuggestion} onCancel={close} />;
  } else if (open?.kind === 'discard') {
    // The copy (this very project) is gone afterwards: back to the start screen.
    dialog = <DiscardDialog onCancel={close} onDiscarded={() => window.location.assign(projectPage(null))} />;
  }
  return { suggestBranch, showSuggestion, showAll, discardCustomisation, dialog };
}

/**
 * The top bar's part: "Suggest all of my version" in the customised copy, how that suggestion stands once sent, a
 * summary of the branches' suggestions, while a branch is being tried, the way to suggest it, and in the copy,
 * "Discard this customisation".
 */
export function SuggestButtons({ customisation, myVersion, update, suggest }) {
  if (!customisation || update?.pending || update?.restarting) return null;
  const s = customisation.suggestion;
  const summary = suggestionsSummary(customisation.suggestions ?? []);
  const branchOnes = (customisation.suggestions ?? []).filter((r) => r.branch);
  const tried = myVersion?.trying?.branch && !myVersion.trying.gone ? myVersion.trying.branch : null;
  const triedSuggestion = tried ? branchSuggestion(customisation, tried) : null;
  return (
    <>
      {tried && !triedSuggestion && (
        <button
          className="fit suggest"
          onClick={() => suggest.suggestBranch(tried)}
          title={`Offer the changes on ${tried} to the official Branch Space, so everyone can have them. You see and can change what is sent first.`}
        >
          Suggest {tried} to Branch Space
        </button>
      )}
      {customisation.isCustomisation && !s && (
        <button
          className="fit suggest"
          onClick={() => suggest.suggestBranch(null)}
          title="Offer everything on the main line of your customised copy to the official Branch Space, as one suggestion. To suggest one feature, use its branch's “Suggest this to Branch Space” instead."
        >
          Suggest all of my version
        </button>
      )}
      {s && (customisation.isCustomisation || s.state !== 'waiting') && (
        <button className={`fit suggestion-${s.state}`} onClick={() => suggest.showSuggestion(s)} title="Click to see how the suggestion of your whole version stands, and what you can do next.">
          {s.state === 'waiting' ? 'Suggestion waiting for review' : s.state === 'accepted' ? 'Suggestion accepted' : 'Suggestion turned down'}
        </button>
      )}
      {summary && (customisation.isCustomisation || tried || branchOnes.some((r) => r.state !== 'waiting')) && (
        <button
          className={`fit suggestion-${summary.state}`}
          onClick={() => (branchOnes.length === 1 ? suggest.showSuggestion(branchOnes[0]) : suggest.showAll())}
          title={summary.title}
        >
          {summary.text}
        </button>
      )}
      {customisation.isCustomisation && (
        <button
          className="fit danger"
          onClick={() => suggest.discardCustomisation()}
          disabled={!!(myVersion?.running || myVersion?.trying)}
          title={myVersion?.running || myVersion?.trying ? RUNNING_NOTE : 'Throw away this customised copy of Branch Space and its changes, and go back to the start screen.'}
        >
          Discard this customisation
        </button>
      )}
    </>
  );
}

/**
 * The side panel's part for a branch of the customised copy: "Suggest this to Branch Space", or how its suggestion
 * stands, with the new changes to add to it.
 */
export function SuggestBranch({ branch, state, running, suggest }) {
  const c = state.customisation;
  if (!c?.isCustomisation || !suggest || branch === state.defaultBranch) return null;
  const record = branchSuggestion(c, branch);
  const sha = state.branches.find((b) => b.name === branch)?.sha;
  if (!record) {
    return (
      <button
        className="wide"
        onClick={() => suggest.suggestBranch(branch)}
        disabled={running}
        title={running
          ? 'Wait for Claude to finish this branch first'
          : 'Offer this branch\'s changes to the official Branch Space, as a suggestion of its own. You see and can change what is sent first. Trying the branch first is a good idea.'}
      >
        Suggest this to Branch Space
      </button>
    );
  }
  return (
    <div className="branch-suggestion">
      <p className={`suggestion-note suggestion-${record.state}`}>
        {suggestionLabel(record)}:{' '}
        <button className="link" onClick={() => suggest.showSuggestion(record)}>{record.title}</button>
        {record.state === 'accepted' && record.included === 'running' && '. It is in your Branch Space now.'}
      </p>
      {hasNewChanges(record, sha) && (
        <button className="wide" onClick={() => suggest.suggestBranch(branch)} disabled={running}
                title="This branch has changes made after it was suggested. Add them to the suggestion, so the reviewers see the latest version.">
          Add the new changes to the suggestion
        </button>
      )}
      {record.state === 'turned-down' && (
        <button className="wide" onClick={() => suggest.suggestBranch(branch)} disabled={running}>Suggest it again</button>
      )}
    </div>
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
