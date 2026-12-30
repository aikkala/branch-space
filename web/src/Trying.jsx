import { useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { waitSentence } from './updateWait.js';

// "Try this branch": running the app itself from a branch (or a PR) to try it before it is merged. One feature in two
// setups (see "trying a branch or a PR" in server/index.js):
// - the installed app, in the customised copy's project (state.myVersion: isCustomisation, canSwitch, trying), and
// - the app run with "npm run self-host", in its own project (state.update: canSwitch, canTryRefs, tried).
// While a branch or a PR is being tried, the "Trying … ▾" chip by the logo says so in both setups, with the ways back
// (TryingChip in MyVersion.jsx, worked out in tryingChip.js).

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What "Switch to this branch" does, said under the button. */
const SWITCH_NOTE = 'Your Branch Space itself restarts and runs this branch, until you go back.';

/** Before trying someone else's code: say plainly what that means, and offer a review by Claude first. */
function OthersCodeDialog({ text, review, onReview, onCancel, onTry }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <h2>Try someone else's code?</h2>
      <p>{text}</p>
      <p className="muted small">
        If it doesn't work, the app goes back to what it ran before. You can go back yourself at any time from the
        “Trying …” chip at the top of the page.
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
export function TryButton({ branch, state, running, remote = false, onTry }) {
  const update = state.update;
  const mv = state.myVersion;
  const waiting = update?.pending || update?.restarting;
  const title = running
    ? 'Wait for Claude to finish this branch first'
    : 'Restart Branch Space using the code on this branch, with the same projects open, so you can try it before it is merged. ' +
      'If Claude is working, it waits until Claude has finished. You can go back at any time from the top of the page.';

  // In the customised copy, in the installed app: switch the app itself to one of its branches (its main line is
  // "Use my version").
  if (!remote && (state.customisation?.isCustomisation || mv?.isCustomisation)) {
    const canSwitch = mv?.isCustomisation && mv.canSwitch && branch !== state.defaultBranch;
    if (!canSwitch) return null;
    // The app runs from a project folder, or the folder has uncommitted changes: the server says why it won't switch.
    const blocked = mv.blocked?.switch ?? null;
    let switching;
    if (update?.pending && update.action === 'try' && update.target === branch) {
      switching = <p className="run-from-here">Branch Space will switch to this branch when Claude has finished.</p>;
    } else if (mv.trying?.branch === branch) {
      switching = (
        <>
          <p className="run-from-here">Your Branch Space is running this branch now.</p>
          {mv.trying.newer > 0 && (
            <button className="wide" onClick={() => onTry({ branch }, branch)} disabled={waiting || running || !!blocked} title={blocked || title}>
              Switch to its latest ({plural(mv.trying.newer, 'new commit', 'new commits')})
            </button>
          )}
        </>
      );
    } else {
      switching = (
        <>
          <button className="wide" onClick={() => onTry({ branch }, branch)} disabled={waiting || running || !!blocked} title={blocked || title}>
            Switch to this branch
          </button>
          <p className="muted small try-note">{SWITCH_NOTE}</p>
        </>
      );
    }
    return <div className="try-choices">{switching}</div>;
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
