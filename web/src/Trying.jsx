import { useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { waitSentence } from './updateWait.js';
import { TestCopyChoice } from './TestCopy.jsx';
import { REAL_PROJECTS_NOTE, SWITCH_NOTE } from './testCopy.js';

// "Try this branch": running the app itself from a branch (or a PR) to try it before it is merged. One feature in two
// setups (see "trying a branch or a PR" in server/index.js):
// - the installed app, in the customised copy's project (state.myVersion: isCustomisation, canSwitch, trying), and
// - the app run with "npm run self-host", in its own project (state.update: canSwitch, canTryRefs, tried).
// The top bar for the installed app is in MyVersion.jsx; the self-host one is TryingButton here.

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Before trying someone else's code: say plainly what that means, and offer a review by Claude first. */
function OthersCodeDialog({ text, review, onReview, onCancel, onTry }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Try someone else's code?</h2>
      <p>{text}</p>
      <p className="muted small">
        If it doesn't work, the app goes back to what it ran before. You can go back yourself at any time with the
        button at the top of the page.
      </p>
      <div className="actions">
        <button onClick={onCancel} disabled={busy}>Not now</button>
        {review != null && onReview && (
          <button onClick={() => onReview(review)} disabled={busy} title="Have Claude read the PR and tell you what it does and what looks risky (it only reads)">
            Have Claude review it first
          </button>
        )}
        <button className="warning" disabled={busy} onClick={async () => { setBusy(true); await onTry(); }}>
          {busy ? 'Starting…' : 'I trust it: try it'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Trying a branch or a PR from anywhere on the page: `tryIt(body, label)` asks the server (body { branch } or
 * { pr }), shows the warning about someone else's code or the server's "are you sure?" first, then says when the app
 * will switch. Render `dialog` somewhere. `onReview(number)` opens a PR's review.
 */
export function useTry({ toast, showUpdate, busyAll, onReview }) {
  const [warning, setWarning] = useState(null); // { body, label, text, review }
  const send = async (body, label) => {
    try {
      let res = await api('/api/try', body);
      if (res.warning) {
        setWarning({ body, label, text: res.warning, review: res.review ?? null });
        return;
      }
      if (res.confirm) {
        if (!window.confirm(res.confirm)) return;
        res = await api('/api/try', { ...body, confirmed: true });
      }
      if (res.update && !res.update.restarting) {
        toast(`The app will switch to ${label} ${waitSentence(res.update, busyAll)}.`, 'warn');
      }
      showUpdate(res); // "Switching…" / "Restarting…" at once, even if the app restarts straight away
    } catch (err) {
      toast(`Couldn't try ${label}: ${err.message}`, 'error');
    }
  };
  const dialog = warning && (
    <OthersCodeDialog
      text={warning.text}
      review={warning.review}
      onReview={onReview && ((n) => { setWarning(null); onReview(n); })}
      onCancel={() => setWarning(null)}
      onTry={async () => {
        const { body, label } = warning;
        setWarning(null);
        await send({ ...body, trusted: true }, label);
      }}
    />
  );
  return { tryIt: send, dialog };
}

/**
 * The side panel's "Try this branch" (for a branch here, or one only on GitHub such as "origin/feature-x"), or what
 * is going on with it. Nothing when this copy of the app can't try it.
 */
export function TryButton({ branch, state, running, remote = false, onTry, testCopy = null }) {
  const update = state.update;
  const mv = state.myVersion;
  const waiting = update?.pending || update?.restarting;
  const title = running
    ? 'Wait for Claude to finish this branch first'
    : 'Restart Branch Space using the code on this branch, with the same projects open, so you can try it before it is merged. ' +
      'If Claude is working, it waits until Claude has finished. You can go back at any time from the top of the page.';

  // In the customised copy: try one of its branches in a separate test copy (see TestCopy.jsx), or, in the installed
  // app, switch the app itself to it (its main line is "Use my version").
  if (!remote && (state.customisation?.isCustomisation || mv?.isCustomisation)) {
    const canSwitch = mv?.isCustomisation && mv.canSwitch && branch !== state.defaultBranch;
    let switching = null;
    if (!canSwitch) {
      /* only a test copy here */
    } else if (update?.pending && update.action === 'try' && update.target === branch) {
      switching = <p className="run-from-here">Branch Space will switch to this branch when Claude has finished.</p>;
    } else if (mv.trying?.branch === branch) {
      switching = (
        <>
          <p className="run-from-here">Your Branch Space is running this branch now.</p>
          {mv.trying.newer > 0 && (
            <button className="wide" onClick={() => onTry({ branch }, branch)} disabled={waiting || running} title={title}>
              Switch to its latest ({plural(mv.trying.newer, 'new change', 'new changes')})
            </button>
          )}
        </>
      );
    } else {
      switching = (
        <>
          <button className="wide" onClick={() => onTry({ branch }, branch)} disabled={waiting || running} title={title}>
            Switch to this branch
          </button>
          <p className="muted small try-note">{SWITCH_NOTE}</p>
        </>
      );
    }
    if (!testCopy && !switching) return null;
    return (
      <div className="try-choices">
        {testCopy && <TestCopyChoice branch={branch} state={state} running={running} actions={testCopy} />}
        {switching}
        {testCopy && <p className="small try-note try-warning">{REAL_PROJECTS_NOTE}</p>}
      </div>
    );
  }

  // Started with "npm run self-host": the app's own project.
  if (!update?.canSwitch) return null;
  if (remote && !update.canTryRefs) return null;
  const isDefault = branch === state.defaultBranch;
  if (update.tried?.branch === branch) return isDefault ? null : <p className="run-from-here">The app is trying this branch now.</p>;
  if (update.pending && update.targetLabel === branch) {
    return <p className="run-from-here">The app will switch to this branch when Claude has finished.</p>;
  }
  return (
    <button className="wide" onClick={() => onTry({ branch }, branch)} disabled={waiting || running} title={isDefault ? `Run the app from ${branch} again` : title}>
      {isDefault ? `Back to ${branch}` : remote ? 'Download and try this branch' : 'Try this branch'}
    </button>
  );
}

/** What the top bar says about what the self-hosted app tries, as { text, title, done }; null when it runs main. */
export function triedText(update, { defaultBranch, prs = {} }) {
  const t = update?.tried;
  if (!update?.canSwitch || !t || (t.kind === 'branch' && t.branch === defaultBranch)) return null;
  const back = `Back to ${defaultBranch}`;
  if (t.kind === 'pr' && t.prState === 'merged') {
    return { text: `${t.label} was accepted · ${back}`, done: true, title: `The PR the app is trying has been accepted into ${t.base ?? defaultBranch}. Click to go back to ${defaultBranch}, which has it now.` };
  }
  if (t.kind === 'pr' && t.prState === 'closed') {
    return { text: `${t.label} was closed · ${back}`, done: true, title: `The PR the app is trying was closed without being accepted. Click to go back to ${defaultBranch}.` };
  }
  if (t.kind === 'branch' && t.merged) {
    return { text: `${t.label} is in ${defaultBranch} now · ${back}`, done: true, title: `Everything on ${t.label} is in ${defaultBranch} now. Click to go back to ${defaultBranch}.` };
  }
  const following = t.kind === 'branch' && prs[t.branch]?.state === 'open' && prs[t.branch].runApp;
  return {
    text: `Trying ${t.label}${following ? ' until its PR is accepted' : ''} · ${back}`,
    done: false,
    title: `The app itself is running from ${t.kind === 'pr' ? `the code of ${t.label}` : `the branch ${t.label}`}, not ${defaultBranch}. Click to go back to ${defaultBranch}.`,
  };
}

/** The self-hosted app's top-bar button while it tries a branch or a PR ("Trying feature/x · Back to main"). */
export function TryingButton({ update, defaultBranch, prs, onTry }) {
  const t = triedText(update, { defaultBranch, prs });
  if (!t || update.pending || update.restarting) return null;
  return (
    <button className={`fit run-from${t.done ? ' tried-done' : ''}`} onClick={() => onTry({ branch: defaultBranch }, defaultBranch)} title={t.title}>
      {t.text}
    </button>
  );
}
