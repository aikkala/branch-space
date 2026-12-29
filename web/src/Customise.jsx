import { useEffect, useState } from 'react';
import { api, projectPage } from './api.js';
import { Modal } from './Dialogs.jsx';
import { WaitingWarning, suggestionLabel } from './Suggest.jsx';
import { discardQuestion, suggestionsSummary } from './suggestions.js';
import { customiseLabel, customisationCardState, suggestionWaiting } from './customiseCard.js';
import { BACK_TITLE, BackToOfficialDialog } from './MyVersion.jsx';

// "Customise Branch Space": change Branch Space itself, in a separate copy of its code that is opened as a normal
// project (see server/customise.js). The copy the app runs from is never touched.

export { customiseLabel, suggestionWaiting };

/**
 * Make the copy (or find the one in progress), open it as a project and go to its page. With `fresh`, the one in
 * progress is set aside (not deleted) and a new one is made.
 */
export async function openCustomisation({ newTab = false, fresh = false } = {}) {
  const res = await api('/api/launcher/customise', fresh ? { fresh: true } : {});
  const page = projectPage(res.opened.id);
  if (newTab) window.open(page, '_blank', 'noopener');
  else window.location.assign(page);
  return res;
}

/** The short explanation shown before a customisation starts. */
export function CustomiseDialog({ onCancel, onStarted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await onStarted();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Customise Branch Space?</h2>
      <p>
        You can change Branch Space itself, just like any other project: describe what you'd like, let Claude build it,
        then try it out and keep what works.
      </p>
      <p>
        Branch Space makes its own copy of its code for this, so the Branch Space you are using now doesn't change
        while you work on it.
      </p>
      <ul className="customise-rules">
        <li>Only one customisation can be in progress at a time.</li>
        <li>
          When you're done, you suggest it to the official Branch Space, and wait for it to be accepted before you
          start another one.
        </li>
        <li>Keep it to one idea: customisations that mix several unrelated changes are likely to be turned down.</li>
      </ul>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        <button className="primary" onClick={start} disabled={busy}>
          {busy ? 'Making the copy…' : 'Start customising'}
        </button>
      </div>
    </Modal>
  );
}

export const RUNNING_NOTE = 'Branch Space is running your customised version right now. Go back to the official version first, then discard it.';

/**
 * The question before the customised copy is thrown away ("Discard this customisation"). It first asks the server
 * what would be lost (changes never suggested, a suggestion still waiting) and says so. `onDiscarded(res)` runs
 * once the copy is gone.
 */
export function DiscardDialog({ onCancel, onDiscarded }) {
  const [question, setQuestion] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    api('/api/launcher/customise/discard')
      .then((facts) => {
        if (!live) return;
        if (!facts.exists) setError('There is no customised copy to discard.');
        else if (facts.running) setError(RUNNING_NOTE);
        else setQuestion(discardQuestion(facts));
      })
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, []);
  const discard = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api('/api/launcher/customise/discard', {});
      await onDiscarded?.(res);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Discard this customisation?</h2>
      {question ? <p>{question}</p> : !error && <p className="muted">Checking what is in your customised copy…</p>}
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Keep it</button>
        <button className="danger" onClick={discard} disabled={busy || !question}>
          {busy ? 'Discarding…' : 'Discard it'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * The start screen's one card about customising Branch Space (what it says and offers comes from
 * customisationCardState): starting a customisation, carrying on or discarding it, and, while the app runs your own
 * version or tries a branch of it, the way back to the official version. `customisation`: { inProgress, name, path,
 * startedAt, openId, running, … } or null (not possible); `myVersion`: the app's state (see MyVersion.jsx) or null.
 */
export function CustomiseCard({ customisation, myVersion, onChanged }) {
  const [asking, setAsking] = useState(false);
  const [warning, setWarning] = useState(false);
  const [fresh, setFresh] = useState(false); // start a new one, setting the one in progress aside
  const [discarding, setDiscarding] = useState(false);
  const [goingBack, setGoingBack] = useState(false);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const state = customisationCardState(customisation, myVersion);
  if (!state) return null;

  const carryOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await openCustomisation();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  // What each button does, its hover text and whether it can be pressed now.
  const buttons = {
    customise: {
      onClick: () => (suggestionWaiting(customisation) ? setWarning(true) : setAsking(true)),
      title: undefined,
    },
    carryOn: { onClick: carryOn, title: customisation?.path },
    openCopy: { onClick: carryOn, title: customisation?.path },
    discard: {
      onClick: () => setDiscarding(true),
      disabled: !!customisation?.running || !!myVersion?.running,
      title: customisation?.running || myVersion?.running ? RUNNING_NOTE : 'Throw away your customised copy of Branch Space and its changes.',
    },
    back: { onClick: () => setGoingBack(true), disabled: !!myVersion?.blocked?.back, title: myVersion?.blocked?.back || BACK_TITLE },
  };

  return (
    <section className={`card customise-card${state.running ? ' my-version-running' : ''}`}>
      <h2>{state.heading}</h2>
      <p className="muted">{state.text}</p>
      {customisation?.suggestion && (
        <p className={`suggestion-note suggestion-${customisation.suggestion.state}`}>
          {suggestionLabel(customisation.suggestion)}:{' '}
          <a href={customisation.suggestion.url} target="_blank" rel="noreferrer">{customisation.suggestion.title}</a>
          {suggestionWaiting(customisation) && '. Starting another customisation now isn\'t recommended.'}
          {customisation.suggestion.state === 'accepted' && customisation.inProgress && '. You can start a new customisation: open your customised copy to finish this one.'}
        </p>
      )}
      {suggestionsSummary(customisation?.suggestions ?? []) && (
        <p className={`suggestion-note suggestion-${suggestionsSummary(customisation.suggestions).state}`}>
          {suggestionsSummary(customisation.suggestions).text}
        </p>
      )}
      {message && <p className="muted">{message}</p>}
      {error && <p className="problem">{error}</p>}
      <div className="card-buttons">
        {state.buttons.map((b) => {
          const act = buttons[b.id];
          return (
            <button key={b.id} className={b.primary ? 'primary' : b.danger ? 'danger' : ''} onClick={act.onClick}
                    disabled={busy || !!act.disabled} title={act.title}>
              {busy && b.id !== 'back' && b.id !== 'discard' ? 'Opening…' : b.label}
            </button>
          );
        })}
      </div>
      {discarding && (
        <DiscardDialog
          onCancel={() => setDiscarding(false)}
          onDiscarded={(res) => {
            setDiscarding(false);
            if (res.keptAt) window.alert(`Your customised copy is no longer used, but it isn't inside Branch Space's own folder, so it was left here: ${res.keptAt}`);
            onChanged?.(res.customisation);
          }}
        />
      )}
      {goingBack && (
        <BackToOfficialDialog
          myVersion={myVersion}
          onCancel={() => setGoingBack(false)}
          onDone={(res) => {
            setGoingBack(false);
            setMessage(res.update?.restarting
              ? 'Going back to the official version: the app restarts in a moment.'
              : 'The app will go back to the official version as soon as Claude has finished.');
          }}
        />
      )}
      {asking && <CustomiseDialog onCancel={() => setAsking(false)} onStarted={() => openCustomisation({ fresh })} />}
      {warning && (
        <WaitingWarning
          suggestion={customisation.suggestion}
          inProgress={customisation.inProgress}
          onCancel={() => setWarning(false)}
          onOpen={() => openCustomisation()}
          onStartAnyway={() => {
            setWarning(false);
            setFresh(!!customisation.inProgress);
            setAsking(true);
          }}
        />
      )}
    </section>
  );
}
