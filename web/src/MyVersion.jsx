import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { waitSentence } from './updateWait.js';
import { tryingChip } from './tryingChip.js';
import { branchSuggestion } from './suggestions.js';
import { useMenuDismiss } from './TopBarFit.jsx';

// Running Branch Space from the person's customised version ("Use my version"), and going back to the official
// version (see server/myversion.js). `myVersion` comes from the server's state:
// { running, canSwitch, isCustomisation, newer, accepted, clash, backScript, trying }.
// While a branch of the customised copy is being tried ("Try this branch", see Trying.jsx), `trying` is
// { branch, from: 'mine' | 'official', merged, gone, newer }, and the "Trying … ▾" chip by the logo (TryingChip)
// offers the ways back; it does the same for the self-hosted app trying a branch or a PR (state.update.tried).
// `blocked` ({ switch, back }) says why the buttons that switch the app, or go back to the official version, don't work
// right now (the app runs from a project folder, or the folder has uncommitted changes): they are disabled, with that
// reason as their hover text.

/** The hover text of a button the server won't let work (see `blocked`): its reason, else the usual text. */
const whyBlocked = (reason, title) => reason || title;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const BACK_TITLE = "If the app is too broken for this button to work, the dialog shows a terminal command to go back.";

/** What to type in a terminal to go back when the app's own buttons don't work. */
function TerminalWayBack({ myVersion }) {
  return (
    <p className="muted small">
      If your version ever stops working so badly that this button doesn't work, you can go back from a terminal: run{' '}
      <code>branch-space --official</code>
      {myVersion?.backScript && (
        <>
          {' '}or, if even that doesn't work, <code>{myVersion.backScript}</code>
        </>
      )}
      , then start Branch Space again.
    </p>
  );
}

/** Ask the server to switch, confirming first if it wants that. Resolves with its answer, or null if cancelled. */
async function requestSwitch(url) {
  let res = await api(url, {});
  if (res.confirm) {
    if (!window.confirm(res.confirm)) return null;
    res = await api(url, { confirmed: true });
  }
  return res;
}

function UseMyVersionDialog({ myVersion, busyAll, onCancel, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const again = myVersion.running;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await requestSwitch('/api/update/my-version');
      if (res) onDone(res);
      else setBusy(false);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>{again ? 'Use the latest of your version?' : 'Use your version of Branch Space?'}</h2>
      <p>
        {again
          ? `Your customised copy has ${plural(myVersion.newer, 'new commit', 'new commits')} since the app started using it. `
          : 'From now on, Branch Space will run the version you made in this customised copy, instead of the official one. '}
        It uses what is on the main line of this copy, so only changes you have merged there are included.
      </p>
      <p>
        Branch Space will install it and restart, with the same projects open
        {busyAll > 0 ? ` (it first waits for Claude to finish the ${plural(busyAll, 'job', 'jobs')} still running)` : ''}. If
        your version can't be installed, the app stays as it is and tells you.
      </p>
      <p>
        You can go back at any time with <b>Go back to the official version</b> at the top of the page. When the official
        Branch Space gets newer, <b>Update app</b> brings in its changes and keeps yours.
      </p>
      <TerminalWayBack myVersion={myVersion} />
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        <button className="primary" onClick={go} disabled={busy}>
          {busy ? 'Starting…' : again ? 'Use the latest' : 'Use my version'}
        </button>
      </div>
    </Modal>
  );
}

export function BackToOfficialDialog({ myVersion, busyAll = 0, onCancel, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await api('/api/update/official', {}));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Go back to the official version?</h2>
      {myVersion.trying ? (
        <p>
          Branch Space stops trying {myVersion.trying.branch ?? 'the branch'} and runs the official version again. The
          branch and the rest of your customised copy are kept, so you can try it or use your version again later.
        </p>
      ) : myVersion.accepted ? (
        <p>
          Good news: your changes are now part of the official Branch Space, so you can go back to it without losing them.
        </p>
      ) : (
        <p>
          Branch Space will run the official version again. Your changes are kept in your customised copy, so you can use
          your version again later.
        </p>
      )}
      <p>
        The app restarts with the same projects open
        {busyAll > 0 ? ` (it first waits for Claude to finish the ${plural(busyAll, 'job', 'jobs')} still running)` : ''}.
      </p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        <button className="primary" onClick={go} disabled={busy}>
          {busy ? 'Switching…' : 'Go back to the official version'}
        </button>
      </div>
    </Modal>
  );
}

/** While trying a branch: go back to the person's version (the main line of their customised copy). */
function BackToMineDialog({ myVersion, busyAll, onCancel, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const t = myVersion.trying;
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await requestSwitch('/api/update/my-version');
      if (res) onDone(res);
      else setBusy(false);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Go back to your version?</h2>
      <p>
        {t?.merged
          ? `${t.branch} is merged into the main line of your customised copy now, so your version has it.`
          : `Branch Space stops trying ${t?.branch ?? 'the branch'} and runs your version again: what is on the main line of your customised copy.`}
        {' '}The branch itself is kept as it is.
      </p>
      <p>
        The app restarts with the same projects open
        {busyAll > 0 ? ` (it first waits for Claude to finish the ${plural(busyAll, 'job', 'jobs')} still running)` : ''}.
      </p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        <button className="primary" onClick={go} disabled={busy}>{busy ? 'Switching…' : 'Back to my version'}</button>
      </div>
    </Modal>
  );
}

function ClashDialog({ myVersion, onClose }) {
  return (
    <Modal onCancel={onClose}>
      <h2>The official update clashes with your changes</h2>
      <p>
        The official Branch Space has a newer version, but it changes some of the same things as your customisation, so
        the two can't be combined by themselves. The app keeps running your version as it is.
      </p>
      <p>To fix it:</p>
      <ol className="customise-rules">
        <li>Open your customised copy of Branch Space (in the project menu: <b>Continue customising Branch Space</b>).</li>
        <li>
          Ask Claude something like: <i>"Bring in the latest official Branch Space and sort out where it clashes with my
          changes."</i>
        </li>
        <li>When that's merged into the main line there, press <b>Use my latest version</b>.</li>
      </ol>
      <p className="muted small">Or go back to the official version (your changes stay in your customised copy).</p>
      {myVersion.customisationPath && <p className="muted small">Your customised copy: {myVersion.customisationPath}</p>}
      <div className="actions">
        <button className="primary" onClick={onClose}>OK</button>
      </div>
    </Modal>
  );
}

/**
 * A small tag by the app's name (shown on every page): "your version" while it runs a customised version, or, while
 * it tries a branch or a PR (of the customised copy, or of its own project when self-hosted), the "Trying … ▾" chip.
 */
export function MyVersionTag({ myVersion, update, customisation, defaultBranch, prs, busyAll, toast, showUpdate, suggest, onTry }) {
  const tried = myVersion?.trying?.branch;
  const chip = tryingChip({
    myVersion, update, customisation, defaultBranch, prs,
    triedSuggestion: tried && customisation ? branchSuggestion(customisation, tried) : null,
  });
  if (chip) {
    return <TryingChip chip={chip} myVersion={myVersion} defaultBranch={defaultBranch} busyAll={busyAll} toast={toast} showUpdate={showUpdate} suggest={suggest} onTry={onTry} />;
  }
  if (!myVersion?.running) return null;
  return (
    <span className="my-version-tag" title="Branch Space is running your customised version, not the official one.">
      your version
    </span>
  );
}

/**
 * The "Trying feature/x ▾" chip (see tryingChip.js for what it says and offers): a press opens its small menu with
 * the ways back and suggesting the branch, each confirmed in its own dialog as before. While the app waits to switch,
 * a plain tag. The name is cut short when long (in full in the hover text); on a phone it says only "Trying ▾".
 */
function TryingChip({ chip, myVersion, defaultBranch, busyAll, toast, showUpdate, suggest, onTry }) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState(null); // 'mine' | 'back'
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuDismiss(open, close, ref);
  const done = (res, text) => {
    setDialog(null);
    if (!res.update?.restarting) toast(text, 'warn');
    showUpdate(res); // the top bar says so at once, even if the app restarts straight away
  };
  const run = (id) => {
    setOpen(false);
    if (id === 'mine') setDialog('mine');
    else if (id === 'official') setDialog('back');
    else if (id === 'suggest') suggest?.suggestBranch(myVersion.trying.branch);
    else if (id === 'main') onTry({ branch: defaultBranch }, defaultBranch);
  };
  const cls = `my-version-tag trying trying-chip ${chip.state}`;
  const words = (
    <>
      <span className="tc-long">{chip.lead}<span className="tc-name">{chip.name}</span>{chip.tail}</span>
      <span className="tc-short">{chip.short}</span>
    </>
  );
  const title = `${chip.title}${chip.actions.length ? ` Click for the ways back${chip.actions.some((a) => a.id === 'suggest') ? ' and to suggest it' : ''}.` : ''}`;
  return (
    <span className="trying-chip-wrap" ref={ref}>
      {chip.actions.length ? (
        <button className={`${cls}${open ? ' active' : ''}`} onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} title={title}>
          {words}<span className="caret" aria-hidden="true">▾</span>
        </button>
      ) : (
        <span className={cls} title={title}>{words}</span>
      )}
      {open && (
        <div className="tb-menu trying-chip-menu" role="menu">
          {chip.actions.map((a) => (
            <button key={a.id} className="fit" role="menuitem" onClick={() => run(a.id)} disabled={!!a.blocked} title={a.blocked || a.title}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      {dialog === 'mine' && (
        <BackToMineDialog
          myVersion={myVersion}
          busyAll={busyAll}
          onCancel={() => setDialog(null)}
          onDone={(res) => done(res, `The app will go back to your version ${waitSentence(res.update, busyAll)}.`)}
        />
      )}
      {dialog === 'back' && (
        <BackToOfficialDialog
          myVersion={myVersion}
          busyAll={busyAll}
          onCancel={() => setDialog(null)}
          onDone={(res) => done(res, `The app will go back to the official version ${waitSentence(res.update, busyAll)}.`)}
        />
      )}
    </span>
  );
}

/** "test copy" next to the app's name when Branch Space was started with --home (a separate folder for its things). */
export function TestCopyTag({ testCopy }) {
  if (!testCopy) return null;
  return (
    <span className="my-version-tag test-copy"
          title={`A test copy of Branch Space: it keeps everything it saves in ${testCopy.home}, apart from your main Branch Space. ` +
            'The projects are still the real ones: branches Claude makes and merges here are real. ' +
            'Updating the app and switching its version are only available in your main Branch Space.'}>
      test copy
    </span>
  );
}

/**
 * The top bar's buttons: "Use my version" (in the customised project), "Go back to the official version", and what
 * to do when an official update clashes. Hidden while the app waits to restart (the update button says so then), and
 * while a branch is being tried (the "Trying … ▾" chip has the ways back then, see TryingChip).
 */
export function MyVersionButtons({ myVersion, update, busyAll, toast, showUpdate }) {
  const [dialog, setDialog] = useState(null); // 'use' | 'back' | 'clash'
  if (!myVersion || myVersion.trying) return null;
  const waiting = update?.pending || update?.restarting;
  const done = (res, text) => {
    setDialog(null);
    if (!res.update?.restarting) toast(text, 'warn');
    showUpdate(res); // the top bar says so at once, even if the app restarts straight away
  };
  const noSwitch = myVersion.blocked?.switch ?? null;
  const noBack = myVersion.blocked?.back ?? null;
  const canUse = myVersion.isCustomisation && myVersion.canSwitch && myVersion.newer > 0;
  return (
    <>
      {!waiting && myVersion.running && myVersion.clash && (
        <button className="fit my-version-clash" onClick={() => setDialog('clash')} title="The newest official version can't be combined with your changes by itself. Click to see how to fix it.">
          Official update clashes with your changes
        </button>
      )}
      {!waiting && canUse && (
        <button
          className="fit my-version"
          onClick={() => setDialog('use')}
          disabled={!!noSwitch}
          title={whyBlocked(noSwitch, 'Run Branch Space from the version in this customised copy (what is merged on its main line), with the same projects open.')}
        >
          {myVersion.running ? `Use my latest version (${plural(myVersion.newer, 'new commit', 'new commits')})` : 'Use my version'}
        </button>
      )}
      {!waiting && myVersion.running && (
        <button
          className={`fit ${myVersion.accepted ? 'my-version-accepted' : 'my-version-back'}`}
          onClick={() => setDialog('back')}
          disabled={!!noBack}
          title={whyBlocked(noBack, myVersion.accepted
            ? 'Your changes are now part of the official Branch Space. Click to switch back to the official version.'
            : 'Branch Space is running your customised version. Click to go back to the official version.')}
        >
          {myVersion.accepted ? 'Your changes are in the official version · Switch to it' : 'Running your version · Go back to the official version'}
        </button>
      )}
      {dialog === 'use' && (
        <UseMyVersionDialog
          myVersion={myVersion}
          busyAll={busyAll}
          onCancel={() => setDialog(null)}
          onDone={(res) => done(res, `The app will switch to your version ${waitSentence(res.update, busyAll)}.`)}
        />
      )}
      {dialog === 'back' && (
        <BackToOfficialDialog
          myVersion={myVersion}
          busyAll={busyAll}
          onCancel={() => setDialog(null)}
          onDone={(res) => done(res, `The app will go back to the official version ${waitSentence(res.update, busyAll)}.`)}
        />
      )}
      {dialog === 'clash' && <ClashDialog myVersion={myVersion} onClose={() => setDialog(null)} />}
    </>
  );
}

/** On the start screen: say that the app runs a customised version, with the way back. */
export function MyVersionNotice() {
  const [myVersion, setMyVersion] = useState(null);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState(null);
  useEffect(() => {
    api('/api/update/my-version')
      .then((res) => setMyVersion(res.myVersion))
      .catch(() => setMyVersion(null));
  }, []);
  if (!myVersion?.running) return null;
  return (
    <section className="card my-version-notice">
      <h2>{myVersion.trying ? `Branch Space is trying the branch ${myVersion.trying.branch ?? ''}` : 'You are running your own version of Branch Space'}</h2>
      <p className="muted">
        {myVersion.trying
          ? 'It runs the code on that branch of your customised copy. Open your customised copy to go back to your version.'
          : myVersion.accepted
          ? 'Your changes are now part of the official Branch Space, so you can switch back to it without losing them.'
          : 'Branch Space is running the version from your customised copy, not the official one.'}
      </p>
      {message && <p className="muted">{message}</p>}
      <div className="card-buttons">
        <button className={myVersion.accepted ? 'primary' : ''} onClick={() => setAsking(true)} disabled={!!myVersion.blocked?.back}
                title={myVersion.blocked?.back || BACK_TITLE}>
          {myVersion.accepted ? 'Switch to the official version' : 'Go back to the official version'}
        </button>
      </div>
      {asking && (
        <BackToOfficialDialog
          myVersion={myVersion}
          onCancel={() => setAsking(false)}
          onDone={(res) => {
            setAsking(false);
            setMessage(res.update?.restarting
              ? 'Going back to the official version: the app restarts in a moment.'
              : 'The app will go back to the official version as soon as Claude has finished.');
          }}
        />
      )}
    </section>
  );
}
