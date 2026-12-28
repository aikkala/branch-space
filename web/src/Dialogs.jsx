import { useEffect, useRef, useState } from 'react';
import { ContinueWithModel, ModelPick, useModelOptions } from './ModelPick.jsx';
import { useModelOutcomes } from './ModelOutcomes.jsx';
import { issuesText, parseIssueNumbers, taskIssues } from './taskIssues.js';
import { describeModel, effective, modelChoice, sameModel, taskModelTag } from './taskModel.js';
import { DepPicker } from './DepPicker.jsx';
import { ChooseRunDeps } from './RunDeps.jsx';
import { api } from './api.js';
import { AttachButton, AttachedFiles, AttachmentList, useAttachments } from './Attachments.jsx';
import { fellBackWords, followUpStart, taskStartBranch, taskStartNote } from './taskStart.js';
import { canEditTask, canPlanAndBuild, canPutBackToContinue, canSendTask, resetText, suggestedTarget } from './taskActions.js';
import { Window, useWindow } from './Window.jsx';
import { MarkdownField } from './MarkdownField.jsx';
import { Markdown } from './Markdown.jsx';
import { JOIN_WORDS, joinButtonText } from './joinMethod.js';
import { JoinButton } from './JoinMethod.jsx';
import { isSendKey } from './sendKey.js';
import { SendKeyHint } from './SendKeyHint.jsx';
import { planProgress } from './planProgress.js';
import { ErrorOrSignIn } from './GithubSignIn.jsx';
import { SplitButton } from './SplitButton.jsx';
import { anotherModelHint, continueChoice, continueMain, stoppedByLimit, usageStopText } from './usageStop.js';
import { draftFailedWords } from './prDraft.js';
import { openSignIn, signedOutText, stoppedBySignIn } from './signInNotice.js';

const EXAMPLES = [
  'Add a dark mode toggle to the settings page',
  'Fix: the signup form accepts an empty email address',
  'Write tests for the price calculation module',
];

export function slugify(text, existing) {
  const words = text
    .toLowerCase()
    .replace(/^fix:?\s*/, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !['a', 'an', 'the', 'to', 'of', 'for', 'and', 'in', 'on'].includes(w))
    .slice(0, 5);
  const prefix = /^\s*fix\b/i.test(text) ? 'fix' : 'feature';
  const base = `${prefix}/${words.join('-') || 'new-branch'}`;
  let name = base;
  for (let i = 2; existing.has(name); i++) name = `${base}-${i}`;
  return name;
}

/**
 * A dialog window over a dimmed page. Escape, its "×" or a click on the dimmed part cancels it. The window can be
 * moved, resized, made to fill the page and folded away into a tab (see Window.jsx); while folded, the page can be used and Escape leaves it alone.
 * `className` adds to the window's classes, `backdropClassName` to the dimmed part's; `name` lets `showWindow(name)`
 * bring it back; `escapeFirst` takes Escape before other windows (for a dialog opened on top of another one).
 * `parked`: hidden for now but kept as it is (scrolled to the same place), such as a review while Code Space is shown.
 */
export function Modal({ children, onCancel, className = '', backdropClassName = '', name, label, flexBody = false, escapeFirst = false, parked = false }) {
  const win = useWindow({ name });
  const { full, setFull } = win;
  const minimised = win.minimised || parked;
  useEffect(() => {
    if (minimised) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (escapeFirst) e.stopPropagation();
      if (full) setFull(false); // first Escape leaves full screen, the next one closes
      else onCancel();
    };
    window.addEventListener('keydown', onKey, escapeFirst);
    return () => window.removeEventListener('keydown', onKey, escapeFirst);
  }, [onCancel, minimised, full, setFull, escapeFirst]);
  return (
    <div className={`backdrop${backdropClassName ? ` ${backdropClassName}` : ''}${minimised ? ' minimised' : ''}`}
         onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
      <Window className={`modal${className ? ` ${className}` : ''}`} role="dialog" aria-label={label} win={win} flexBody={flexBody}
              onClose={(e) => { e?.stopPropagation(); onCancel(); }}>
        {children}
      </Window>
    </div>
  );
}

/**
 * `older` (optional, when starting from a commit): { name, newer } — the branch that has newer work on top of that
 * commit. The dialog then says so and offers to start from that branch's newest version instead.
 * `onKeepWorking` (optional, given when opened from "Continue work on this branch", see keepWorking.js): the dialog
 * then asks what Claude should do next on the branch `from` itself, and Claude adds the work there instead of making
 * a new branch.
 * `fixes` (optional): the release (e.g. v1.4) the new branch starts from to fix it ("Fix this release").
 */
export function NewBranchDialog({ from: initialFrom, label: initialLabel, older = null, existing, initialPrompt = '', initialName = '', usesOthers = false, onCancel, onSubmit, onKeepWorking = null, fixes = null }) {
  const [deps, setDeps] = useState(null);
  // Which branch of each other project installed in the environment Claude's commands use, for this work only.
  const [runDeps, setRunDeps] = useState(null);
  // The model and reasoning level for this work only (null: Settings → "Building branches").
  const [model, setModel] = useState(null);
  const [start, setStart] = useState({ from: initialFrom, label: initialLabel, older });
  const { from, label } = start;
  const [prompt, setPrompt] = useState(initialPrompt);
  const [name, setName] = useState(initialName);
  const [nameTouched, setNameTouched] = useState(!!initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const ref = useRef(null);

  useEffect(() => ref.current?.focus(), []);
  const effectiveName = nameTouched ? name : slugify(prompt, existing);
  // Opened from "Continue work on this branch": Claude adds the work to the branch `from` itself.
  const here = !!onKeepWorking;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (here) await onKeepWorking({ branch: from, prompt, deps, model, runDeps });
      else await onSubmit({ from, name: effectiveName, prompt, deps, model, runDeps });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal onCancel={onCancel} name="new-branch">
      <form onSubmit={submit}>
        <h2>{fixes ? `Fix release ${fixes}` : initialPrompt ? 'Build this idea' : here ? `Continue work on ${from}` : 'New branch'}</h2>
        {fixes && (
          <p className="small">
            Claude starts from {fixes} exactly as it was released, without the work that came after it, so the fix can
            go out as a small update (like {fixes}.1) to the people who use {fixes}.
          </p>
        )}
        <p className="muted">
          {here ? <>Claude adds to <b>{from}</b> itself</> : <>Starting from {label}</>}
          {initialPrompt && ' · Claude wrote this task; change anything you like'}
        </p>
        {start.older && (
          <p className="warning small">
            This is an older point: <b>{start.older.name}</b> has {start.older.newer === 1 ? '1 newer commit' : `${start.older.newer} newer commits`} after
            it, which Claude won't see.{' '}
            <button type="button" className="link" onClick={() => setStart({ from: start.older.name, label: `branch ${start.older.name}`, older: null })}>
              Start from the newest {start.older.name} instead
            </button>
          </p>
        )}
        <MarkdownField
          label={here ? 'What should Claude do on this branch now?' : fixes ? `What is wrong in ${fixes}?` : 'What should this branch do?'}
          textareaRef={ref}
          rows={7}
          value={prompt}
          placeholder={EXAMPLES.join('\n')}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (!isSendKey(e)) return;
            e.preventDefault();
            if (!busy && prompt.trim() && (here || effectiveName.trim())) submit(e);
          }}
          footer={<SendKeyHint does="starts it" />}
        />
        {!here && (
          <label>
            Branch name
            <input
              value={effectiveName}
              onChange={(e) => {
                setNameTouched(true);
                setName(e.target.value);
              }}
            />
          </label>
        )}
        {usesOthers && <DepPicker onChange={setDeps} branch={(here ? from : effectiveName.trim()) || null} disabled={busy} />}
        <ChooseRunDeps branch={start.older ? null : from} what="task" choice={runDeps} onChoice={setRunDeps} disabled={busy} />
        <ModelPick value={model} onChange={setModel} disabled={busy} />
        {error && <div className="error">{error}</div>}
        <div className="actions keep-in-reach">
          <button type="button" onClick={onCancel}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !prompt.trim() || (!here && !effectiveName.trim())}>
            {busy ? 'Starting…' : here ? `Let Claude work on ${from}` : 'Let Claude build it'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * "Clear merged branches": pick which of the branches whose work is already in the main line to remove, here and
 * on GitHub. Branches here are ticked to start with; ones on GitHub (GitHub) are not, because removing them
 * there changes the project for everyone.
 * `merged`: { defaultBranch, local: [{ name, reason }], remote: [{ name, reason }], skipped: [{ name, why }] }.
 */
export function ClearMergedDialog({ merged, remoteLabel, remoteRefills, onCancel, onClear }) {
  const [local, setLocal] = useState(() => new Set(merged.local.map((b) => b.name)));
  const [remote, setRemote] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const main = merged.defaultBranch;
  const toggle = (set, setSet, name) => {
    const next = new Set(set);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSet(next);
  };
  const count = local.size + remote.size;
  // A branch here comes back at the next "Get latest" while its copy is still on GitHub.
  const comesBack = remoteRefills ? [...local].filter((n) => merged.remote.some((r) => r.branch === n && !remote.has(r.name))) : [];
  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      await onClear({ local: [...local], remote: [...remote] });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const why = (b) => (b.reason === 'pr-accepted' ? 'its PR was accepted' : b.reason === 'combined' ? `it was squashed into ${main}` : `all of it is in ${main}`);
  const list = (items, set, setSet) => (
    <div className="clear-list">
      {items.map((b) => (
        <label key={b.name} className="check">
          <input type="checkbox" checked={set.has(b.name)} onChange={() => toggle(set, setSet, b.name)} disabled={busy} />
          <span><b>{b.name}</b> <span className="muted small">· {why(b)}</span></span>
        </label>
      ))}
    </div>
  );
  const all = (items, set, setSet) => {
    const every = items.every((b) => set.has(b.name));
    return (
      <button type="button" className="link small" onClick={() => setSet(new Set(every ? [] : items.map((b) => b.name)))} disabled={busy}>
        {every ? 'Untick all' : 'Tick all'}
      </button>
    );
  };
  return (
    <Modal onCancel={onCancel}>
      <h2>Clear merged branches</h2>
      <p className="muted">
        These branches have nothing that isn't in <b>{main}</b> already, so removing them loses no work. Their notes
        and Claude's ideas for them go too.
      </p>
      {merged.local.length > 0 && (
        <>
          <h3 className="clear-heading">Here ({merged.local.length}) {all(merged.local, local, setLocal)}</h3>
          {list(merged.local, local, setLocal)}
        </>
      )}
      {merged.remote.length > 0 && (
        <>
          <h3 className="clear-heading">On {remoteLabel} ({merged.remote.length}) {all(merged.remote, remote, setRemote)}</h3>
          <p className="warning small">
            Ticked ones are removed from {remoteLabel} itself, for everyone who works on the project.
          </p>
          {list(merged.remote, remote, setRemote)}
        </>
      )}
      {merged.skipped.length > 0 && (
        <p className="muted small">
          Left alone: {merged.skipped.map((s) => `${s.name} (${s.why})`).join('; ')}.
        </p>
      )}
      {comesBack.length > 0 && (
        <p className="warning small">
          {comesBack.join(', ')} will come back the next time the latest version is downloaded, because {comesBack.length === 1 ? 'its copy is' : 'their copies are'} still
          on {remoteLabel}. Tick {comesBack.length === 1 ? 'it' : 'them'} under “On {remoteLabel}” too to remove {comesBack.length === 1 ? 'it' : 'them'} for good.
        </p>
      )}
      <p className="muted small">
        Their Console tabs and the files their commands made are kept. To remove those too, remove a branch on its own.
        You can undo this for a short while from the message that appears afterwards.
      </p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="danger" onClick={clear} disabled={busy || count === 0}>
          {busy ? 'Removing…' : count === 1 ? 'Remove 1 branch' : `Remove ${count} branches`}
        </button>
      </div>
    </Modal>
  );
}

/**
 * Asked right after "Continue this task" started Claude on a new branch: the old, unfinished attempt is no longer
 * needed (the new branch starts from all of its work), so offer to remove it. Keeping it is the safe default.
 */
export function RemoveOldAttemptDialog({ oldBranch, newBranch, onKeep, onRemove }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemove();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal onCancel={onKeep}>
      <h2>Remove the old attempt?</h2>
      <p>
        Claude is carrying on with the task on <b>{newBranch}</b>, which starts from everything on <b>{oldBranch}</b>.
      </p>
      <p>
        Do you want to remove <b>{oldBranch}</b>? Its work is kept on <b>{newBranch}</b>, so nothing is lost; only the
        unfinished attempt and Claude's notes about it disappear from the picture.
      </p>
      <p className="muted small">You can undo this for a short while from the message that appears afterwards.</p>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onKeep} disabled={busy}>Keep it</button>
        <button className="danger" onClick={remove} disabled={busy}>{busy ? 'Removing…' : `Remove ${oldBranch}`}</button>
      </div>
    </Modal>
  );
}

/**
 * Asked before every merge made by dragging, so a slip of the mouse doesn't merge anything. `preview` is what the
 * server says the merge would do ({ commits, changed }); `warnings` are plain-language notes about easy-to-miss things.
 * `unfinished` (from unfinishedWork()): Claude's job on `source` failed or was interrupted, so the question becomes
 * "Merge unfinished work?" and the merge button says so. `running` ({ title, text, commands }): something still runs in
 * a console of `target` (a server, say): the person is asked to merge anyway or wait until it finishes (not blocked,
 * since a server may run for a long time).
 */
export function MergeConfirmDialog({ source, target, preview, warnings = [], unfinished = null, running = null, join = null, finish = null, onCancel, onMerge }) {
  const [busy, setBusy] = useState(false);
  // How it joins the main line (see joinMethod.js): the project's usual way, switched just for this merge if wanted.
  const [method, setMethod] = useState(join);
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  const changed = preview?.changed ?? [];
  const merge = async () => {
    setBusy(true);
    await onMerge(method ? { method } : {});
  };
  return (
    <Modal onCancel={onCancel}>
      <h2>{unfinished ? 'Merge unfinished work?' : running ? 'Merge while something runs?' : 'Merge these branches?'}</h2>
      {running && (
        <div className="merge-running" role="alert">
          <p><b>{running.text}</b></p>
          <ul className="files neutral">{running.commands.map((c, i) => <li key={i}><code>{c}</code></li>)}</ul>
          <p className="muted small">
            Merging won't stop {running.commands.length === 1 ? 'it' : 'them'}, but a running program may keep using the old
            code until it is restarted. Each of {target}'s consoles will note the merge.
          </p>
        </div>
      )}
      {unfinished && (
        <>
          <p className="unfinished-warning">
            <b>{source}</b> is marked unfinished. {unfinished.long} Look at it in the side panel first, or let Claude
            finish it, if you aren't sure.
          </p>
          {finish && (
            <div className="unfinished-finish">
              <button onClick={finish.run} title={`${finish.title}. Nothing is merged.`}>{finish.label}</button>
            </div>
          )}
        </>
      )}
      <p>
        This brings the changes from <b>{source}</b> into <b>{target}</b>
        {preview?.commits ? ` (${preview.commits === 1 ? '1 commit' : `${preview.commits} commits`}` : ''}
        {preview?.commits && changed.length ? `, ${changed.length === 1 ? '1 file' : `${changed.length} files`})` : preview?.commits ? ')' : ''}.
        {' '}<b>{source}</b> itself stays as it is.
      </p>
      {changed.length > 0 && (
        <ul className="files neutral">
          {changed.slice(0, 8).map((f) => <li key={f}>{f}</li>)}
          {changed.length > 8 && <li className="muted">…and {changed.length - 8} more</li>}
        </ul>
      )}
      {warnings.map((w) => <p key={w} className="warning small">{w}</p>)}
      <p className="muted small">Nothing is sent anywhere. You can undo it for a short while from the message that appears afterwards.</p>
      <div className="actions">
        <button ref={ref} onClick={onCancel} title={running ? 'Merge later, once it has finished' : undefined}>{running ? 'Wait' : 'Cancel'}</button>
        <JoinButton method={method} onChange={setMethod} onClick={merge} disabled={busy} variant={unfinished ? 'danger' : 'primary'}
                    label={busy ? (method === 'squash' ? 'Squashing…' : 'Merging…') : joinButtonText('Merge', target, method, { anyway: !!(unfinished || running) })} />
      </div>
    </Modal>
  );
}

/**
 * Merging `source` into `target` is refused because they clash. `unresolved`: they don't clash with each other,
 * but `source` still has clashes from earlier that were never fully sorted out (for example Claude stopped half
 * way), and merging it would carry them into `target`. `unrelated`: the two share no history, so git can't merge them.
 */
export function ConflictDialog({ source, target, files, unresolved = false, unrelated = false, unfinished = null, onCancel, onResolve }) {
  if (unrelated) {
    return (
      <Modal onCancel={onCancel}>
        <h2>These branches can't be merged</h2>
        <p>
          <b>{source}</b> and <b>{target}</b> have no history in common: one was started from scratch rather than
          branched off the other, so git won't merge them.
        </p>
        <p className="muted">
          To combine them, bring the work over by hand (for example ask Claude, on a new branch made from <b>{target}</b>,
          to copy over the changes from <b>{source}</b>).
        </p>
        <div className="actions">
          <button className="primary" onClick={onCancel}>OK</button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal onCancel={onCancel}>
      <h2>{unresolved ? "This branch can't be merged yet" : 'These branches clash'}</h2>
      {unresolved ? (
        <p>
          <b>{source}</b> still has clashes from earlier that were never fully sorted out, in {files.length === 1 ? 'this file' : 'these files'}:
        </p>
      ) : (
        <p>
          <b>{source}</b> and <b>{target}</b> both changed the same parts of {files.length === 1 ? 'this file' : 'these files'}:
        </p>
      )}
      <ul className="files">
        {files.map((f) => <li key={f}>{f}</li>)}
      </ul>
      <p className="muted">
        Merging is blocked until that is fixed. Claude can do the merge on a new branch made from <b>{target}</b> and
        sort out the clashes there. When it is done, drag that branch onto <b>{target}</b>.
      </p>
      {unfinished && <p className="unfinished-warning"><b>{source}</b> is marked unfinished. {unfinished.long}</p>}
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={onResolve}>Resolve with Claude</button>
      </div>
    </Modal>
  );
}

/** How many of Claude's plan steps each list shows before "…and N more". */
const PLAN_LIST_MAX = 6;

/**
 * Work Claude didn't finish, said plainly before anything else in a merge window, to help decide whether it should go
 * in at all: why it is unfinished, then what is done and what isn't, from the plan Claude kept while it worked (see
 * planProgress.js; called "to-dos" here, as the merge button's "steps" are the branch's commits), or, without a plan,
 * where to look instead. `unfinished` from unfinishedWork(), `job` the branch's job. `finish` ({ label, title, run }, see
 * finishAction in App.jsx): letting Claude finish it, the safest choice, as the window's main button.
 */
export function UnfinishedSummary({ unfinished, job, finish = null }) {
  const p = planProgress(job);
  const done = p ? p.steps.filter((s) => s.done) : [];
  const left = p ? p.steps.filter((s) => !s.done) : [];
  const list = (steps, mark) => (
    <ul className="plan-steps unfinished-steps">
      {steps.slice(0, PLAN_LIST_MAX).map((st, i) => <li key={i} className={mark === '✓' ? 'done' : ''}><span className="plan-mark">{mark}</span>{st.text}</li>)}
      {steps.length > PLAN_LIST_MAX && <li className="muted">…and {steps.length - PLAN_LIST_MAX} more</li>}
    </ul>
  );
  return (
    <div className="unfinished-summary">
      <p className="unfinished-warning">{unfinished.long}</p>
      {p ? (
        <>
          <p className="small"><b>Done</b> · {p.done} of {p.total} to-dos on Claude's plan</p>
          {done.length > 0 ? list(done, '✓') : <p className="muted small">None of them yet.</p>}
          <p className="small"><b>Not done yet</b></p>
          {left.length > 0 ? list(left, '○') : <p className="muted small">Nothing: every to-do was ticked off, but Claude didn't get to finish.</p>}
        </>
      ) : (
        <p className="muted small">
          Claude didn't write down a plan, so what is done can't be listed here. Look at the branch's changes and Claude's
          last words in its panel first.
        </p>
      )}
      {finish ? (
        <div className="unfinished-finish">
          <button className="primary" onClick={finish.run} title={`${finish.title}. Nothing is merged.`}>{finish.label}</button>
          <span className="muted small">Safest: let Claude finish it first.</span>
        </div>
      ) : (
        <p className="muted small">
          Not ready? Cancel, and use the Continue button in the branch's panel so Claude finishes it.
        </p>
      )}
    </div>
  );
}

/**
 * Asked before merging a branch into the main line here when the project is on GitHub (see mergeAdvice.js).
 * `advice.kind`: 'create' (no PR yet), 'open' (a PR is waiting) or 'accepted' (the PR was accepted already).
 * `unfinished` (from unfinishedWork(), with the branch's `job`): Claude didn't finish it. That comes first, plainly,
 * with what is done and what isn't (UnfinishedSummary) and letting Claude finish it (`finish`, the main button); only
 * then the question of a PR or merging here, where no button is the main one. "Stop suggesting a PR" turns off only
 * this question about GitHub (see mergeHereOk), never the question about unfinished work.
 */
function mergeHereTitle(kind, target, method) {
  const why = kind === 'create'
    ? `Merges into local ${target} without a PR. origin/${target} doesn't get the commits until you push them, and a PR merged on GitHub later makes a different merge commit for the same change, so ${target} and origin/${target} diverge and the fast-forward (git merge --ff-only) Branch Space uses to catch up fails.`
    : `The PR's merge commit on GitHub and the one made here differ in history though not in files, so local ${target} and origin/${target} diverge and the fast-forward (git merge --ff-only) Branch Space uses to catch up fails until you merge or reset ${target} by hand.`;
  return method ? `${why}\n\n${JOIN_WORDS[method].hint}` : why;
}

export function MergeHereDialog({ source, target, advice, join = null, unfinished = null, job = null, finish = null, onCancel, onCreatePr, onMergeHere }) {
  const [dontAsk, setDontAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState(join); // how it joins the main line, if it is merged here (see joinMethod.js)
  const { kind, pr } = advice;
  const prLink = pr && <a href={pr.url} target="_blank" rel="noreferrer">PR #{pr.number}</a>;
  const mergeHere = async () => {
    setBusy(true);
    await onMergeHere({ dontAsk, ...(method ? { method } : {}) });
  };
  const question = kind === 'create' ? 'Create a PR instead?' : 'Merge on GitHub instead?';
  return (
    <Modal onCancel={onCancel} className={unfinished ? 'merge-unfinished' : undefined}>
      <h2>{unfinished ? <>Claude didn't finish <span className="branch-name-inline">{source}</span></> : question}</h2>
      {unfinished && <UnfinishedSummary unfinished={unfinished} job={job} finish={finish} />}
      {unfinished && <h3 className="merge-here-question">If it should go in anyway: {question[0].toLowerCase()}{question.slice(1)}</h3>}
      {kind === 'create' && (
        <p>
          This project usually takes in changes on GitHub. Instead of merging <b>{source}</b> into <b>{target}</b> here,
          you can send it to GitHub as a PR and accept it there.
        </p>
      )}
      {kind === 'open' && (
        <p>
          <b>{source}</b> is already waiting on GitHub as {prLink}. Accept it there: Branch Space notices, and
          brings <b>{target}</b> here up to date by itself.
        </p>
      )}
      {kind === 'accepted' && (
        <p>
          {prLink} for <b>{source}</b> was already accepted on GitHub. <b>{target}</b> here catches up with GitHub by
          itself, so there is no need to merge it here too.
        </p>
      )}
      <p className="muted small">
        {kind === 'create' ? (
          <>
            Merging here skips the PR: local <code>{target}</code> gets commits <code>origin/{target}</code> doesn't have yet.
            Send them with "Send {target} to GitHub" in the top bar. If you also merge a PR for this branch on GitHub
            later, <code>{target}</code> diverges from <code>origin/{target}</code>.
          </>
        ) : (
          <>
            Merging here too makes a second merge commit for the same change. Local <code>{target}</code> then diverges
            from <code>origin/{target}</code>, and Branch Space can no longer fast-forward it from GitHub; you'd have to
            merge or reset <code>{target}</code> yourself.
          </>
        )}
      </p>
      <label className="check" title={`Turns off only this question about GitHub, in this project.${unfinished ? " Merging work Claude didn't finish is still asked about every time." : ''}`}>
        <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
        <span>{kind === 'create' ? 'Stop suggesting a PR' : 'Stop pointing to GitHub'} when I merge into {target} here (this project)</span>
      </label>
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <JoinButton method={method} onChange={setMethod} onClick={mergeHere} disabled={busy}
                    title={mergeHereTitle(kind, target, method)}
                    label={busy ? (method === 'squash' ? 'Squashing…' : 'Merging…') : `${method === 'squash' ? 'Squash' : 'Merge'} here anyway`} />
        {kind === 'create' && <button className={unfinished ? '' : 'primary'} onClick={onCreatePr}>⇪ Create a PR…</button>}
        {kind === 'open' && (
          <button className={unfinished ? '' : 'primary'} onClick={() => { window.open(pr.url, '_blank', 'noreferrer'); onCancel(); }}>Open the PR on GitHub</button>
        )}
      </div>
    </Modal>
  );
}

/**
 * Propose a branch's changes on GitHub as a PR. Optionally run the app from that branch until the PR is accepted.
 * `canRunApp`: the app can switch to the branch (started with npm run self-host).
 * `onWrite()`: resolves to { title, body } written by Claude from the branch's changes. Asked as soon as the dialog
 * opens; until it answers (or if it fails) the fields hold `initialTitle` / `initialBody`. Claude's text replaces
 * them only while the person hasn't edited them yet; otherwise it is offered with "Use Claude's version". `fromTask`: the
 * first draft holds Claude's task (see prDraft.js), so a failed write says the draft below comes from it.
 */
export function CreatePrDialog({ branch, defaultBranch, initialTitle, initialBody, fromTask = true, canRunApp, runningFrom, onCancel, onSubmit, onWrite }) {
  const [title, setTitle] = useState(initialTitle);
  const [body, setBody] = useState(initialBody);
  const [runApp, setRunApp] = useState(canRunApp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Claude writing the text: { status: 'writing' | 'done' | 'failed', title, body, error, used }
  const [written, setWritten] = useState(onWrite ? { status: 'writing' } : null);
  const edited = useRef(false);
  const attempt = useRef(0);
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);

  const write = async () => {
    if (!onWrite) return;
    const mine = ++attempt.current;
    setWritten({ status: 'writing' });
    try {
      const text = await onWrite();
      if (mine !== attempt.current) return; // closed, or asked again meanwhile
      const use = !edited.current;
      if (use) {
        setTitle(text.title);
        setBody(text.body);
      }
      setWritten({ status: 'done', ...text, used: use });
    } catch (err) {
      if (mine === attempt.current) setWritten({ status: 'failed', error: err.message });
    }
  };
  useEffect(() => {
    write();
    return () => {
      attempt.current++; // ignore an answer that comes after the dialog closed
    };
  }, []);

  const useWritten = () => {
    setTitle(written.title);
    setBody(written.body);
    edited.current = false;
    setWritten({ ...written, used: true });
  };
  const edit = (set) => (e) => {
    edited.current = true;
    set(e.target.value);
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ title, body, runApp: canRunApp && runApp });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const writingNote = written && (
    <div className={`pr-writing ${written.status}`}>
      {written.status === 'writing' && (
        <>
          <span className="spinner" />
          <span>Claude is reading the changes on <b>{branch}</b> and writing a title and description… You can wait, or start writing your own.</span>
        </>
      )}
      {written.status === 'done' && written.used && (
        <>
          <span>✎ Written by Claude from the changes on this branch. Check it and change anything you like before sending.</span>
          <button type="button" className="link" onClick={write} disabled={busy}>Write again</button>
        </>
      )}
      {written.status === 'done' && !written.used && (
        <>
          <span>Claude has written a title and description too. Yours are kept.</span>
          <button type="button" className="link" onClick={useWritten} disabled={busy}>Use Claude's version</button>
        </>
      )}
      {written.status === 'failed' && (
        <>
          <span>{draftFailedWords(written.error, fromTask)}</span>
          <button type="button" className="link" onClick={write} disabled={busy}>Try again</button>
        </>
      )}
    </div>
  );

  return (
    <Modal onCancel={busy ? () => {} : onCancel}>
      <form onSubmit={submit}>
        <h2>Create a PR</h2>
        <p className="muted">
          This sends <b>{branch}</b> to the project on GitHub and asks for it to be added to <b>{defaultBranch}</b>
          {' '}(a "pull request", or PR). The people looking after the project can then look at it and accept it.
        </p>
        {writingNote}
        <label>
          Title
          <input ref={ref} className="plain" value={title} onChange={edit(setTitle)} />
        </label>
        <MarkdownField label="What does it change, and why?" rows={12} value={body} onChange={edit(setBody)} />
        {canRunApp && (
          <label className="check">
            <input type="checkbox" checked={runApp} onChange={(e) => setRunApp(e.target.checked)} />
            <span>
              {runningFrom === branch ? 'Keep trying this branch in the app' : 'Try this branch in the app'} until the PR is
              accepted, then go back to <b>{defaultBranch}</b> by itself
            </span>
          </label>
        )}
        <ErrorOrSignIn error={error} onCheck={() => setError(null)} lead="GitHub doesn’t know who you are yet on this computer, so the PR wasn’t created." />
        <div className="actions">
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !title.trim()}>
            {busy ? 'Sending to GitHub…' : 'Create PR'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

// What "Talk it over first" does, on hover.
const TALK_TITLE = 'Not sure yet? Discuss it with Claude in the chat first. Nothing gets built. What you wrote goes into the chat, unsent, so you can add what you are unsure about.';

// What "Plan and build" does, on hover.
const PLAN_BUILD_TITLE = 'Build it, but only after Claude first picks the model and reasoning level this task needs (a quick question to a small, fast model), then builds it. Your own choice of model, if any, is replaced.';

/**
 * Where Claude builds a task, as a labelled row: "Branch  [ New branch from | Continue ]  [ main (main line) ▾ ]".
 * "Continue" is building right on the branch (`onBase`: committing there, no new branch). `blockFor(branch)`: why that
 * can't be picked for a branch (the main line, merged, Claude working there; see onBaseBlock), or null; "Continue" is
 * then greyed out with that as its hover text, and picking such a branch switches back to "New branch from".
 * `onChange({ base, onBase })`.
 */
export function TaskFrom({ base, onBase = false, choices, defaultBranch, blockFor = null, onChange, disabled = false }) {
  const blocked = blockFor?.(base) ?? null;
  const pickBranch = (b) => onChange({ base: b, onBase: onBase && !blockFor?.(b) });
  const baseName = `${base}${base === defaultBranch ? ' (main line)' : ''}`;
  const ways = [
    { on: false, label: 'New branch from', off: false, title: 'Claude makes a new branch for it from the branch picked here and works there.' },
    { on: true, label: 'Continue', off: !!blocked && !onBase,
      title: blocked ? `Continuing isn't available: ${blocked}.` : `Claude commits on ${base} itself, on top of its work so far, instead of making a new branch.` },
  ];
  return (
    <div className="task-from">
      <span className="task-from-label" id="task-from-label">Branch</span>
      <div className="task-from-toggle" role="radiogroup" aria-labelledby="task-from-label">
        {ways.map((w) => (
          <button key={w.label} type="button" role="radio" aria-checked={onBase === w.on} className={onBase === w.on ? 'on' : ''}
                  disabled={disabled || w.off} title={w.title} onClick={() => onBase !== w.on && onChange({ base, onBase: w.on })}>
            {w.label}
          </button>
        ))}
      </div>
      <select className="plain-select task-from-branch" value={base} disabled={disabled} onChange={(e) => pickBranch(e.target.value)} aria-label="Branch"
              title={`${baseName}: ${onBase ? 'the branch Claude continues' : 'when it is built, Claude makes a new branch for it from this one and works there'}`}>
        {choices.map((b) => <option key={b} value={b} title={b}>{b}{b === defaultBranch ? ' (main line)' : ''}</option>)}
      </select>
    </div>
  );
}

/**
 * Put a new task on the task list. `branches`: names it can start from.
 * `issue`: { number, url, title } when the task is made from a GitHub issue (its text is in `initialPrompt`).
 */
/**
 * The "New task" form. `focus`: the part of the code it was started from in Code Space ("New task here"):
 * { id, kind, name, path, label }; it can be taken off. When the branch it starts from has a Code Space map, the
 * form offers to give Claude the map's summary (on by default; a person can opt out). "Talk it over first" hands the text and files so far to the chat about the branch it
 * would start from (`onTalk({ prompt, base, focus, attachments })`), unsent; the form stays open with an error if
 * that fails.
 */
export function NewTaskDialog({ branches, defaultBranch, initialBase, initialPrompt = '', issue = null, usesOthers = false, focus: initialFocus = null, onBaseBlock = null, onCancel, onSubmit, onTalk = null }) {
  const [deps, setDeps] = useState(null);
  // Which branch of each other project installed in the environment Claude's commands use, for this task only.
  const [runDeps, setRunDeps] = useState(null);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [base, setBase] = useState(taskStartBranch({ picked: initialBase, branches, defaultBranch }));
  // Built right on `base` instead of on a new branch from it; never picked by default.
  const [onBase, setOnBase] = useState(false);
  // (Checked again as the branch's state changes: "right on" goes off once the branch can't be continued.)
  const onBaseOk = onBase && !onBaseBlock?.(base);
  const startNote = taskStartNote(base, defaultBranch, onBaseOk);
  const [focus, setFocus] = useState(initialFocus);
  // The model and reasoning level for this task only (null: Settings, until planning suggests one).
  const [model, setModel] = useState(null);
  const [hasMap, setHasMap] = useState(false);
  const [useMap, setUseMap] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const attach = useAttachments();
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), []);
  useEffect(() => {
    let stale = false;
    api(`/api/codespace/has-map?ref=${encodeURIComponent(base)}`)
      .then((r) => !stale && setHasMap(!!r.hasMap))
      .catch(() => !stale && setHasMap(false));
    return () => { stale = true; };
  }, [base]);

  // "Add and build" → "Plan and build": Claude picks the model and reasoning level first; only while the person picked
  // none here and Settings lets Claude choose them.
  const options = useModelOptions();
  const planBuild = model == null && canPlanAndBuild({ status: 'waiting' }, options);
  // `buildNow`: build it at once; `plan`: Claude picks the model first.
  const submit = async (e, buildNow = false, plan = false, draft = false) => {
    e.preventDefault();
    if (!prompt.trim() || attach.busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ prompt, base, onBase: onBaseOk, buildNow, plan, draft, deps, runDeps, focus, useMap: hasMap ? useMap : true, attachments: attach.ready, model });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  // "Talk it over first": the draft goes to the chat instead (the window closes once it is there).
  const talk = async () => {
    if (!prompt.trim() || attach.busy || busy) return;
    setBusy('talk');
    setError(null);
    try {
      await onTalk({ prompt, base, focus, attachments: attach.ready });
    } catch (err) {
      setError(`Couldn't move this to the chat: ${err.message}`);
      setBusy(false);
    }
  };

  return (
    <Modal onCancel={onCancel} name="new-task" className="new-task-window">
      <form onSubmit={submit}>
        <h2>{issue ? 'New task from an issue' : focus ? 'New task here' : 'New task'}</h2>
        {focus && (
          <p className="task-focus">
            <span className="muted">About</span> <b>{focus.label ?? focus.name}</b>
            {focus.path && focus.kind !== 'file' && <span className="muted small"> in {focus.path}</span>}
            <button type="button" className="link small" onClick={() => setFocus(null)} title="Don't tie this task to that part of the code">take off</button>
          </p>
        )}
        {issue && (
          <p className="issue-source" title="The issue's text and comments are below, so Claude knows what is asked. Change or add to it if you like.">
            From issue{' '}
            {issue.url
              ? <a href={issue.url} target="_blank" rel="noreferrer">#{issue.number} {issue.title}</a>
              : <>#{issue.number} {issue.title}</>}
          </p>
        )}
        <TaskFrom base={base} onBase={onBaseOk} choices={branches} defaultBranch={defaultBranch} blockFor={onBaseBlock} disabled={!!busy}
                  onChange={(next) => { setBase(next.base); setOnBase(next.onBase); }} />
        {startNote && <p className="muted small task-start-note">{startNote}</p>}
        <MarkdownField
          label="What should be done?"
          textareaRef={ref}
          rows={issue ? 12 : 6}
          value={prompt}
          placeholder={EXAMPLES.join('\n')}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (isSendKey(e)) submit(e); }}
          onPaste={attach.onPaste}
          onDrop={attach.onDrop}
          onDragOver={attach.onDragOver}
          footer={(
            <>
              <AttachButton onFiles={attach.add} disabled={busy} label="Attach files" />
              <SendKeyHint does="adds it" />
            </>
          )}
        />
        <AttachmentList attach={attach} />
        <div className="task-options">
          {usesOthers && <DepPicker onChange={setDeps} disabled={busy} />}
          <ChooseRunDeps branch={base} what="task" choice={runDeps} onChoice={setRunDeps} disabled={busy} />
          {hasMap && (
            <label className="check" title="So Claude needn't look around the project as much.">
              <input type="checkbox" checked={useMap} onChange={(e) => setUseMap(e.target.checked)} />
              <span>Give Claude the Code Space summary{focus ? ' and of this part of it' : ''}</span>
            </label>
          )}
          <ModelPick value={model} onChange={setModel} disabled={busy}
                     note="Claude may suggest a model when it plans the tasks. A smaller one is quicker and uses less usage." />
        </div>
        {error && <div className="error">{error}</div>}
        {/* Footer: quiet links on the left (talk it over, keep as a draft); Cancel, "Add and build" (building now folded
            into one button with a small menu) and "Add to the list" on the right. */}
        <div className="actions new-task-actions keep-in-reach">
          <span className="new-task-later muted small">
            Not ready?
            {onTalk && (
              <button type="button" className="link" onClick={talk} disabled={busy || attach.busy || !prompt.trim()} title={TALK_TITLE}>{busy === 'talk' ? 'Opening the chat…' : 'Talk it over first'}</button>
            )}
            {onTalk && <span aria-hidden="true">·</span>}
            <button type="button" className="link" onClick={(e) => submit(e, false, false, true)} disabled={busy || attach.busy || !prompt.trim()} title="Keep what you wrote as a draft, not built. It stays out of “Plan tasks” and autopilot until you add it to the list.">Save as draft</button>
          </span>
          <span className="new-task-main">
            <button type="button" onClick={onCancel}>Cancel</button>
            <AddAndBuild planBuild={planBuild} disabled={!!busy || attach.busy || !prompt.trim()}
                         onBuild={(e) => submit(e, true)} onPlanBuild={(e) => submit(e, true, true)} />
            <button type="submit" className="primary" disabled={busy || attach.busy || !prompt.trim()} title={attach.busy ? 'Waiting for the attached files to be sent' : 'Put it on the task list as waiting: it is built later, when you start it or autopilot gets to it. Nothing is built now.'}>
              {busy && busy !== 'talk' ? 'Adding…' : attach.busy ? 'Attaching…' : 'Add to the list'}
            </button>
          </span>
        </div>
      </form>
    </Modal>
  );
}

/**
 * "Add and build" in the New task window: adds the task and has Claude build it at once. When "Plan and build" can be
 * offered (`planBuild`), a click opens a small menu of the two ways: "Build now" with the model chosen above
 * (`onBuild`), or "Plan and build", where Claude first picks the model (`onPlanBuild`); otherwise it builds straight
 * away. Each gets the click event.
 */
export function AddAndBuild({ planBuild, disabled = false, onBuild, onPlanBuild }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !ref.current?.contains(e.target) && setOpen(false);
    // Escape closes the menu only, not the window under it (listened to first, before the window's own).
    const key = (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  if (!planBuild) {
    return <button type="button" onClick={onBuild} disabled={disabled} title="Add it to the task list and have Claude start building it right now, with the model above">Add and build</button>;
  }
  const pick = (run) => (e) => {
    setOpen(false);
    run(e);
  };
  return (
    <span className="choice-button" ref={ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}
              title="Add it to the task list and have Claude start building it right now (choose how in the menu)">
        Add and build <span className="choice-arrow" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="choice-menu" role="menu">
          <button type="button" role="menuitem" className="menu-action" onClick={pick(onBuild)} autoFocus>
            Build now
            <span className="menu-hint">With the model above, or the one in Settings.</span>
          </button>
          <button type="button" role="menuitem" className="menu-action" onClick={pick(onPlanBuild)} title={PLAN_BUILD_TITLE}>
            ✦ Plan and build
            <span className="menu-hint">Claude first picks the model and reasoning level this task needs, then builds it.</span>
          </button>
        </div>
      )}
    </span>
  );
}

/**
 * Clicked a task on the list: build it now, change it ("Edit", laid out like the New task window: the branch it starts
 * from, its title, its description and its model, `onEdit({ prompt, title, base, issues })` and `onModel(choice)`), or
 * remove it (on a row of its own, under the buttons that build it). Only a task that hasn't started yet can be changed. For a task that
 * didn't finish (e.g. stopped by a usage limit): continue it on its branch from where Claude stopped (`onContinue`,
 * null when its work can't be continued), start it over, or remove it. For a task Claude stopped to ask about: the question in short, with a button to
 * answer it in its branch's chat (`onOpenChat`), or remove it. `dependsOn`: the task it was planned to build on, if any.
 * `editing`: open straight in edit mode (the list's "Edit" button). `heldBy`: autopilot's state when autopilot itself
 * carries this waiting task on after the usage limit (see autopilotHolds): its button is then "Carry on now".
 */
/**
 * "Meant for another project?": send the task to another open project (`targets`: [{ id, name }]), folded away
 * until needed. `onSend(id)` sends it.
 */
function SendElsewhere({ targets, busy, onSend }) {
  const [to, setTo] = useState(targets[0]?.id ?? '');
  if (!targets.length) return null;
  return (
    <details className="send-elsewhere small">
      <summary>Meant for another project?</summary>
      <p className="muted">
        If this task was added here by mistake, send it to the project it is for. It goes on that project's task list,
        starting from its main line, with its attached files, and comes off this list.
      </p>
      <p className="send-elsewhere-row">
        <select className="plain-select" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Project to send it to">
          {targets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button onClick={() => onSend(to)} disabled={!!busy || !to}>{busy === 'send' ? 'Sending…' : `Send it to ${targets.find((p) => p.id === to)?.name ?? 'that project'}`}</button>
      </p>
    </details>
  );
}

// "Advanced" in the Edit task window: the GitHub issues the task fixes, one chip each with × to unlink, an "Add issue"
// picker for the open issues not linked yet, or (with no list, or after "Other number…") a box for a number that isn't listed.
const OTHER = 'other';
function IssueLinks({ numbers, known, disabled, initiallyOpen, onChange }) {
  const [typed, setTyped] = useState('');
  const titleOf = (n) => known.find((i) => i.number === n)?.title;
  const free = known.filter((i) => !numbers.includes(i.number));
  const add = (n) => { if (Number.isInteger(n) && n > 0 && !numbers.includes(n)) onChange([...numbers, n]); };
  // With a list to pick from, only the dropdown shows; "Other number…" swaps it for the number box (and × / Escape swap back).
  const [other, setOther] = useState(false);
  const numberRef = useRef(null);
  const showList = free.length > 0 && !other;
  const backToList = () => { setOther(false); setTyped(''); };
  const addTyped = () => { onChange([...numbers, ...parseIssueNumbers(typed).filter((n) => !numbers.includes(n))]); setTyped(''); setOther(false); };
  useEffect(() => { if (other) numberRef.current?.focus(); }, [other]);
  return (
    <details className="issue-links" open={initiallyOpen || undefined}>
      <summary>Advanced{numbers.length > 0 && ` · ${numbers.length} issue${numbers.length === 1 ? '' : 's'}`}</summary>
      <div className="issue-links-card" title="The issue closes by itself when the work is merged and sent to GitHub.">
        <span className="issue-links-head">GitHub issues it fixes</span>
        {numbers.length > 0 && (
          <div className="issue-chips">
            {numbers.map((n) => (
              <span key={n} className="issue-chip" title={titleOf(n) ? `#${n} ${titleOf(n)}` : `#${n}`}>
                <span className="issue-chip-text">#{n}{titleOf(n) ? ` ${titleOf(n)}` : ''}</span>
                <button type="button" className="issue-chip-x" aria-label={`Unlink issue #${n}`} title={`Unlink issue #${n}`} disabled={disabled}
                        onClick={() => onChange(numbers.filter((x) => x !== n))}>×</button>
              </span>
            ))}
          </div>
        )}
        <div className="issue-add">
          {showList ? (
            <select value="" aria-label="Add issue" disabled={disabled}
                    onChange={(e) => { if (e.target.value === OTHER) setOther(true); else add(Number(e.target.value)); }}>
              <option value="">Add issue…</option>
              {free.map((i) => <option key={i.number} value={i.number}>#{i.number} {i.title}</option>)}
              <option value={OTHER} title="For an issue not in the list, such as a closed one">Other number…</option>
            </select>
          ) : (
            <>
              <input ref={numberRef} type="text" inputMode="numeric" value={typed} placeholder="Issue number" aria-label="Issue number to add" disabled={disabled}
                     title={free.length > 0 ? 'For an issue not in the list, such as a closed one' : undefined}
                     onChange={(e) => setTyped(e.target.value)}
                     onKeyDown={(e) => {
                       if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); addTyped(); }
                       else if (e.key === 'Escape' && free.length > 0) { e.preventDefault(); e.stopPropagation(); backToList(); }
                     }} />
              <button type="button" disabled={disabled || !parseIssueNumbers(typed).length} onClick={addTyped}>Add</button>
              {free.length > 0 && (
                <button type="button" className="issue-chip-x" aria-label="Back to the list of issues" title="Back to the list of issues" disabled={disabled} onClick={backToList}>×</button>
              )}
            </>
          )}
        </div>
      </div>
    </details>
  );
}

// Where a follow-up Claude suggested starts, on hover (see Tasks.baseFor).
const FOLLOW_UP_TITLE = 'It starts on top of the earlier task\'s work: from its branch, from the main line once that branch is merged, or, while autopilot gathers work, from the gathering branch once the work is in it. Pick another branch above to start somewhere else.';

export function TaskDialog({ task, dependsOn, hasBranch, branches = [], defaultBranch, editing: startEditing = false, knownIssues = [], sendTargets = [], onSend = null, onBaseBlock = null, onCancel, onBuild, onPlanBuild = null, onAccept = null, onRemove, onRetry, onEdit, onModel = null, onContinue = null, onContinueLater = null, job = null, account = null, limitedModel = null, heldBy = null, onShowBranch, onOpenChat }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  // "Plan and build": Claude picks the model and reasoning level first (not when Settings has Claude choose none).
  const modelOptions = useModelOptions();
  const planBuild = !!onPlanBuild && canPlanAndBuild(task, modelOptions);
  const run = (what, fn) => async () => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.message);
      setBusy(null);
    }
  };
  const failed = task.status === 'failed';
  const skipped = task.status === 'skipped';
  const waiting = task.status === 'waiting';
  // Waiting again after the usage limit stopped it: "Build it now" carries on from where Claude stopped.
  const resuming = waiting && !!task.resumeFrom;
  // …unless autopilot holds it: then autopilot carries it on, and the button does what "Carry on now" does.
  const heldUntil = resuming && heldBy?.pausedUntil ? new Date(heldBy.pausedUntil) : null;
  const held = resuming && !!heldBy;
  // Claude stopped part-way: failed, or put back on the list by the usage limit (and not carried on by autopilot).
  // Both are "This task didn't finish", with the ways to carry on in one split button (see ContinueTaskButton).
  const stopped = failed || (resuming && !held);
  const [pickingModel, setPickingModel] = useState(false);
  const canEdit = canEditTask(task);
  // A skipped task can be made clearer before it goes back on the list; a waiting one after "Edit". Once Claude has
  // started on a task it can't be changed any more.
  const [prompt, setPrompt] = useState(task.prompt);
  const [title, setTitle] = useState(task.title ?? '');
  // Its model while editing (as New task has it): saved with the rest; null for the Settings one.
  const [model, setModel] = useState(modelChoice(task.model));
  // A follow-up Claude suggested starts from its earlier task's branch once that is done (see followUpStart).
  const { followUp, startBase } = followUpStart(task, dependsOn);
  const [base, setBase] = useState(startBase);
  // Built right on its branch (continues it) rather than on a new branch from it.
  const [onBase, setOnBase] = useState(!!task.onBase);
  const [issueText, setIssueText] = useState(issuesText(task));
  const [editing, setEditing] = useState(startEditing && canEdit);
  const editRef = useRef(null);
  // The task's files while editing: those it has (each with an × to take it off) and any added, saved with the rest.
  const attach = useAttachments();
  const { clear: clearAttached, put: putAttached } = attach;
  useEffect(() => {
    clearAttached();
    if (editing) putAttached(task.attachments);
    // Filled in when editing starts; later changes to the task while editing don't undo the person's picks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, clearAttached, putAttached]);
  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  const stopEditing = () => {
    setEditing(false);
    setPrompt(task.prompt);
    setTitle(task.title ?? '');
    setModel(modelChoice(task.model));
    setBase(startBase);
    setOnBase(!!task.onBase);
    setIssueText(issuesText(task));
    setError(null);
  };
  const issueNumbers = parseIssueNumbers(issueText);
  const issuesChanged = issueNumbers.join(',') !== taskIssues(task).map((i) => i.number).join(',');
  const modeChanged = onBase !== !!task.onBase;
  const attachedIds = (list) => (list ?? []).map((a) => a.id).join(',');
  const attachmentsChanged = attach.busy || attachedIds(attach.ready) !== attachedIds(task.attachments);
  const titleChanged = !!title.trim() && title.trim() !== task.title;
  const modelChanged = !sameModel(model, modelChoice(task.model));
  const baseChanged = base !== startBase;
  const unchanged = prompt.trim() === task.prompt && !titleChanged && !modelChanged && !baseChanged && !modeChanged && !issuesChanged && !attachmentsChanged;
  // The branch to send with a change: a follow-up's pick always goes along, as it replaces "after its earlier task".
  const sentBase = baseChanged || (followUp && modeChanged) ? base : undefined;
  const save = run('save', async () => {
    await onEdit({ prompt, title: titleChanged ? title.trim() : undefined, base: sentBase, onBase: modeChanged ? onBase : undefined, issues: issuesChanged ? issueNumbers : undefined, attachments: attachmentsChanged ? attach.ready : undefined });
    if (modelChanged && onModel) await onModel(model);
    setBusy(null);
    setEditing(false);
  });
  // "Branch [New branch from | Continue] [branch]", for the edit view and Claude's suggestions.
  const where = (
    <TaskFrom base={base} onBase={onBase} choices={branches.includes(startBase) ? branches : [startBase, ...branches]} defaultBranch={defaultBranch}
              blockFor={onBaseBlock} disabled={!!busy} onChange={(next) => { setBase(next.base); setOnBase(next.onBase); }} />
  );
  // Where it would be built, in words (a draft, or a task waiting to be built).
  const whereWords = task.onBase
    ? <>Claude builds it right on <b>{task.base}</b>, committing there (it continues that branch; no new branch).</>
    : <>Claude makes a new branch from <b>{task.base}</b>{task.base === defaultBranch ? ' (the main line)' : ''} and builds it there.</>;
  const depReady = dependsOn?.status === 'done' && dependsOn.branch;
  // Added to the wrong project by mistake: it can go to another open one (Claude may have said which).
  const sendable = !!onSend && canSendTask(task) && sendTargets.length > 0;
  const suggested = sendable ? suggestedTarget(task, sendTargets) : null;
  const send = (to) => run('send', () => onSend(to))();
  if (task.status === 'question') {
    return (
      <Modal onCancel={onCancel}>
        <h2>Claude has a question</h2>
        <p className="muted small">About the task “{task.title}”{task.id != null && <> <span className="task-id">#{task.id}</span></>}{hasBranch && <>, on <b>{task.branch}</b></>}:</p>
        <div className="question-box">
          <p className="question-text">{task.question || 'Claude stopped to ask you something.'}</p>
          <p className="muted small">
            {hasBranch
              ? 'Answer it in the branch\'s chat, where you can also ask Claude about it first. The work so far is kept.'
              : 'Its branch isn\'t there any more, so this work can\'t carry on. You can remove the task.'}
          </p>
          {hasBranch && onOpenChat && <button className="primary" onClick={onOpenChat} autoFocus>Answer in the chat</button>}
        </div>
        <details className="earlier-questions">
          <summary>What the task asks for</summary>
          <blockquote className="task-prompt"><Markdown text={task.prompt} /></blockquote>
          <AttachedFiles attachments={task.attachments} />
        </details>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button className="danger" onClick={run('remove', onRemove)} disabled={!!busy} title="Take it off the list (its branch, with the work so far, stays)">
            {busy === 'remove' ? 'Removing…' : 'Remove task'}
          </button>
          <span className="spacer" />
          {hasBranch && <button onClick={onShowBranch}>Show its branch</button>}
          <button onClick={onCancel}>Close</button>
        </div>
      </Modal>
    );
  }

  // Claude noticed this while working on another task: the person adds it to the list (or changes it first), or not.
  // A draft the person saved to finish later: add it to the list (or change it first), or remove it.
  if (task.status === 'draft' && !editing) {
    return (
      <Modal onCancel={onCancel}>
        <TaskHead ask="Draft task" task={task} />
        <p className="muted small">
          You saved this to finish later. It is not planned or built, not even by autopilot, until you add it to the list
          (or pick it when you start autopilot).
        </p>
        <blockquote className="task-prompt"><Markdown text={task.prompt} /></blockquote>
        <AttachedFiles attachments={task.attachments} />
        <p className="muted small">{whereWords}</p>
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button className="danger" onClick={run('remove', onRemove)} disabled={!!busy} title="Take the draft off the list">
            {busy === 'remove' ? 'Removing…' : 'Remove draft'}
          </button>
          <span className="spacer" />
          <button onClick={() => setEditing(true)} disabled={!!busy} title="Change what the task asks for, or the branch it starts from">Edit</button>
          {onAccept && (
            <button className="primary" onClick={run('accept', onAccept)} disabled={!!busy} autoFocus title="Put it with the waiting tasks, so it can be planned and built (also by autopilot)">
              {busy === 'accept' ? 'Adding…' : 'Add to the list'}
            </button>
          )}
        </div>
      </Modal>
    );
  }

  if (task.status === 'suggested' && !editing) {
    return (
      <Modal onCancel={onCancel}>
        <TaskHead ask="Claude suggests this task" task={task} />
        <p className="muted small">
          {task.suggestedBy?.followUp
            ? <>Claude suggests this as a follow-up to its work{task.suggestedBy.branch ? <> on <b>{task.suggestedBy.branch}</b></> : ''}.</>
            : <>Claude noticed this{task.suggestedBy?.branch ? <> while working on <b>{task.suggestedBy.branch}</b></> : ' while working on another task'}.</>}{' '}
          It is not built, not even by autopilot, until you add it to the list.
        </p>
        <blockquote className="task-prompt"><Markdown text={task.prompt} /></blockquote>
        <AttachedFiles attachments={task.attachments} />
        {where}
        {followUp && !baseChanged && !onBase && (
          <p className="muted small task-start-note" title={FOLLOW_UP_TITLE}>
            {startBase !== task.base
              ? <>New branch from <b>{startBase}</b> (builds on task #{dependsOn.id})</>
              : <>Builds on task #{dependsOn.id} “{dependsOn.title}” once it is finished</>}
          </p>
        )}
        {error && <div className="error">{error}</div>}
        <div className="actions">
          <button className="danger" onClick={run('remove', onRemove)} disabled={!!busy} title="Take Claude's suggestion off the list">
            {busy === 'remove' ? 'Removing…' : 'No thanks'}
          </button>
          <span className="spacer" />
          <button onClick={() => setEditing(true)} disabled={!!busy} title="Change what the task asks for, or the branch it starts from">Edit</button>
          {onAccept && (
            <button className="primary" disabled={!!busy} autoFocus title="Put it with the waiting tasks, so it can be built (also by autopilot), where picked above"
                    onClick={run('accept', async () => {
                      // The branch or way of building picked above goes with it.
                      if (baseChanged || modeChanged) await onEdit({ base: sentBase, onBase: modeChanged ? onBase : undefined });
                      await onAccept();
                    })}>
              {busy === 'accept' ? 'Adding…' : 'Add to the list'}
            </button>
          )}
        </div>
      </Modal>
    );
  }

  if (editing && canEdit) {
    return (
      <Modal onCancel={onCancel}>
        <form onSubmit={(e) => { e.preventDefault(); if (!unchanged && !attach.busy && prompt.trim()) save(); }}>
          <h2>Edit this task{task.id != null && <> <span className="task-id">#{task.id}</span></>}</h2>
          {/* In the order of the New task window: where Claude builds it, what it asks for, then its options. */}
          {where}
          {onBase && taskStartNote(base, defaultBranch, true) && <p className="muted small task-start-note">{taskStartNote(base, defaultBranch, true)}</p>}
          <label>
            Title
            <input className="plain task-title-edit" value={title} maxLength={120} disabled={!!busy} onChange={(e) => setTitle(e.target.value)}
                   title="The task's name in the list. Changing what it asks for doesn't change it then." />
          </label>
          <MarkdownField
            label="What should be done?"
            textareaRef={editRef}
            className="task-prompt-edit"
            rows={8}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }}
            onPaste={attach.onPaste}
            onDrop={attach.onDrop}
            onDragOver={attach.onDragOver}
            footer={(
              <>
                <AttachButton onFiles={attach.add} disabled={!!busy} label="Attach files" />
                <SendKeyHint does="saves" />
              </>
            )}
          />
          <AttachmentList attach={attach} />
          {onModel && (
            <div className="task-options">
              <ModelPick value={model} onChange={setModel} disabled={!!busy}
                         note="Claude's suggestions when planning won't change a model you pick here. A smaller one is quicker and uses less usage." />
            </div>
          )}
          <IssueLinks numbers={issueNumbers} known={knownIssues} disabled={!!busy} initiallyOpen={taskIssues(task).length > 0}
                      onChange={(next) => setIssueText(next.join(', '))} />
          {error && <div className="error">{error}</div>}
          <div className="actions keep-in-reach">
            <span className="spacer" />
            <button type="button" onClick={stopEditing} disabled={!!busy}>Cancel</button>
            <button type="submit" className="primary" disabled={!!busy || unchanged || attach.busy || !prompt.trim()} title={attach.busy ? 'Waiting for the attached files to be sent' : 'Put it on the task list as waiting: it is built later, when you start it or autopilot gets to it. Nothing is built now.'}>
              {busy === 'save' ? 'Saving…' : attach.busy ? 'Attaching…' : 'Save changes'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  // Where the work so far is, as a link to its branch in the picture (no separate "Show its branch" button).
  const workBranch = failed ? task.branch : task.resumeFrom;
  const branchLink = hasBranch && workBranch && (
    <button type="button" className="link branch-link" onClick={onShowBranch} title="Show this branch in the picture, with its panel">{workBranch}</button>
  );
  // A failed task goes back on the list to start over; one the usage limit put back is on it already.
  const retryTitle = task.onBase
    ? `Runs the task again right on ${task.base}, on top of what is there now (it continued that branch)`
    : 'Starts the task over, fresh, on a new branch, when its turn comes; the work on its old branch stays there until you remove that branch';
  return (
    <Modal onCancel={onCancel} className="task-details">
      <TaskHead ask={skipped ? 'Claude skipped this task' : stopped ? 'This task didn\'t finish' : resuming ? 'Continue this task?' : 'Build this task?'} task={task} />
      {skipped && (
        <>
          <p className="skip-note">{task.note || 'Claude looked at the project and decided not to build it.'}</p>
          {suggested && (
            <p className="send-suggested">
              Claude thinks this task is meant for <b>{suggested.name}</b>.{' '}
              <button className="primary" onClick={() => send(suggested.id)} disabled={!!busy} autoFocus>
                {busy === 'send' ? 'Sending…' : `Send it to ${suggested.name}`}
              </button>
            </p>
          )}
          {!suggested && task.belongsIn && (
            <p className="muted small">Claude thinks it is meant for <b>{task.belongsIn}</b>. Open that project, then send the task there from here.</p>
          )}
          <p className="muted small">
            Nothing was changed. If you still want it, you can make the description clearer below and put it back in
            the list, or remove it.
          </p>
          <MarkdownField className="task-prompt-edit" value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="What the task should do" />
        </>
      )}
      {!skipped && <p className="muted">
        {stopped
          ? <>
              {stoppedByLimit(job) ? `${usageStopText(job)}.` : stoppedBySignIn(job) ? `${signedOutText(job)}.` : task.note || 'Claude stopped before finishing.'}
              {branchLink && <> {task.onBase && failed ? 'Its branch:' : 'What it did so far is on'} {branchLink}.</>}
            </>
          : resuming
            ? <>
                {task.note || 'Claude stopped before finishing.'} Autopilot carries on the work on <b>{task.resumeFrom}</b> by itself
                {heldUntil ? <> at <b>{resetText(heldUntil)}</b>, when Claude's usage limit resets. Switched to another Claude account? Carry on now: if the limit is still used up, autopilot just pauses again.</> : heldBy?.signedOut ? ' once Claude is signed in again.' : ' as soon as it has room for it.'}
              </>
          : depReady && !task.onBase
            ? <>Claude makes a new branch from <b>{dependsOn.branch}</b> (the task “{dependsOn.title}”) and builds it there.</>
            : whereWords}
      </p>}
      {task.fellBack && <p className="muted small">{fellBackWords(task)}.</p>}
      {!failed && !skipped && !resuming && dependsOn && !depReady && !task.onBase && (
        <p className="warning small">
          It was planned to build on “{dependsOn.title}”, which isn't finished yet. Building it now starts from <b>{task.base}</b> instead.
        </p>
      )}
      {!skipped && <blockquote className="task-prompt"><Markdown text={task.prompt} /></blockquote>}
      {task.attachments?.length > 0 && (
        <div className="task-attached">
          <span className="muted small">Attached for Claude to look at:</span>
          <AttachedFiles attachments={task.attachments} />
        </div>
      )}
      {!failed && !skipped && task.deps?.length > 0 && (
        <p className="muted small">
          Works with{' '}
          {task.deps.map((d, i) => (
            <span key={d.path}>
              {i > 0 && ', '}
              <b>{d.path.split(/[\\/]/).filter(Boolean).pop()}</b>: {d.create ? `a new branch from ${d.from}` : d.branch}
            </span>
          ))}
          {' '}(in its own copy, made when Claude starts).
        </p>
      )}
      {!failed && !skipped && task.why && <p className="muted small">Why it is at this place in the list: {task.why}</p>}
      {task.sentFrom && <p className="muted small">Sent here from <b>{task.sentFrom}</b>.</p>}
      {onModel && !pickingModel && <TaskModel task={task} onModel={(choice) => run('model', async () => { await onModel(choice); setBusy(null); })()} busy={!!busy} />}
      {sendable && !suggested && <SendElsewhere targets={sendTargets} busy={busy} onSend={send} />}
      {stopped && onContinue && pickingModel && (
        <ContinueWithModel current={task.model ?? null} limited={limitedModel} disabled={!!busy} onClose={() => setPickingModel(false)}
                           warning={continueMain(job, account).kind === 'later' && !limitedModel ? anotherModelHint(job, continueChoice(job, account)) : null}
                           onContinue={(model) => onContinue(model)} />
      )}
      {error && <div className="error">{error}</div>}
      <div className="actions task-actions" data-tour-stack>
        <button className="danger" onClick={run('remove', onRemove)} disabled={!!busy}
                title={hasBranch ? 'Take it off the list; its branch, with the work so far, stays' : 'Take it off the list'}>
          {busy === 'remove' ? 'Removing…' : 'Remove task'}
        </button>
        <span className="spacer" />
        <span className="task-actions-main" data-tour-stack>
        <button onClick={onCancel} title="Close this window; nothing changes">Cancel</button>
        {canEdit && (
          <button onClick={() => setEditing(true)} disabled={!!busy} title="Change what the task asks for, or the branch it starts from">Edit</button>
        )}
        {failed || skipped ? (
          <>
            <button className={failed && onContinue ? '' : 'primary'} onClick={run('retry', () => onRetry(skipped ? prompt : undefined))} disabled={!!busy || (skipped && !prompt.trim())} title={failed ? retryTitle : 'Put it back on the list, with the description above, for Claude to build when its turn comes'}>{busy === 'retry' ? '…' : 'Put back in the list'}</button>
            {hasBranch && canPutBackToContinue(task) && (
              <button onClick={run('carry', () => onRetry(undefined, { carryOn: true }))} disabled={!!busy}
                      title={`Puts it back on the list to carry on from the work on ${task.branch} (not start over), when autopilot gets to it or you build it; it goes before the other waiting tasks`}>
                {busy === 'carry' ? '…' : 'Put back to continue'}
              </button>
            )}
            {failed && onContinue && (
              <ContinueTaskButton job={job} account={account} busy={busy} picking={pickingModel} autoFocus
                                  onContinue={run('continue', () => onContinue())} onLater={(at) => run('continue', () => onContinueLater(workBranch, at))()}
                                  onPickModel={() => setPickingModel(true)} canLater={!!onContinueLater} />
            )}
          </>
        ) : stopped ? (
          <ContinueTaskButton job={job} account={account} busy={busy} picking={pickingModel} autoFocus
                              onContinue={run('build', onBuild)} onLater={(at) => run('continue', () => onContinueLater(workBranch, at))()}
                              onPickModel={onContinue ? () => setPickingModel(true) : null} canLater={!!onContinueLater} />
        ) : (
          <>
            {planBuild ? (
              // Nothing of its own to go on: Claude picks the model first (as autopilot would); the direct build, with
              // the Settings model, is in the menu.
              <SplitButton primary autoFocus disabled={!!busy} menuLabel="Other ways to build"
                           label={busy === 'plan' ? 'Claude is picking a model…' : '✦ Plan and build'}
                           title={PLAN_BUILD_TITLE}
                           onClick={run('plan', onPlanBuild)}
                           items={[{ key: 'build', label: busy === 'build' ? 'Starting…' : `Build now with ${describeModel(effective(null, modelOptions), modelOptions)}`,
                                     title: 'Build it right now with the Settings model, without Claude picking a model for it first', onClick: run('build', onBuild) }]} />
            ) : (
              <SplitButton primary disabled={!!busy} menuLabel="Other ways to build"
                           label={busy === 'build' ? 'Starting…' : held ? 'Carry on now' : 'Build it now'}
                           title={held ? 'Autopilot carries on now instead of waiting (if the limit hasn\'t reset yet, it pauses again)' : 'Build it right now with the model shown above, without Claude picking a model first'}
                           onClick={run('build', onBuild)} items={[]} />
            )}
          </>
        )}
        </span>
      </div>
    </Modal>
  );
}

/**
 * A task window's heading: what it asks (`ask`, such as "Build this task?") over the task's title and number.
 */
function TaskHead({ ask, task }) {
  return (
    <h2 className="task-head">
      <span className="task-head-ask">{ask}</span>
      <span className="task-head-title">{task.title}{task.id != null && <> <span className="task-id">#{task.id}</span></>}</span>
    </h2>
  );
}

/**
 * "↻ Continue this task ▾" in a task's window, for a task Claude didn't finish: the split button whose main part is the
 * way to carry on that fits (see continueMain in usageStop.js: at the reset time when the usage limit stopped it and
 * the account is still used up, else now), with the other ways in its menu: "Continue now", and "With another model…"
 * (`onPickModel`, null when it can't), which opens the model picker above the window's buttons.
 */
export function ContinueTaskButton({ job, account, busy, picking = false, onContinue, onLater, onPickModel = null, canLater = true, autoFocus = false }) {
  const main = continueMain(job, account);
  const later = main.kind === 'later' && canLater;
  if (main.kind === 'signin') {
    return <button type="button" className="primary" disabled={!!busy} autoFocus={autoFocus} title={main.title} onClick={() => openSignIn(account)}>{main.label}</button>;
  }
  const items = [];
  if (later) items.push({ key: 'now', label: '↻ Continue now', hint: 'Only if you raised your limit just now; otherwise Claude stops again at once.', onClick: onContinue });
  if (onPickModel) items.push({ key: 'model', label: 'With another model…', hint: anotherModelHint(job, continueChoice(job, account)), onClick: onPickModel });
  const label = busy === 'continue' || busy === 'build' ? 'Starting…' : later ? main.label : '↻ Continue this task';
  return (
    <SplitButton primary={!picking} disabled={!!busy} autoFocus={autoFocus} label={label} items={items} menuLabel="Other ways to carry on"
                 title={later ? main.title : 'Claude carries on with the work on its branch, from where it stopped; the work so far is kept'}
                 onClick={later ? () => onLater(main.at) : onContinue} />
  );
}

/**
 * A task's model in its details: what Claude builds it with and why (the person's choice, Claude's suggestion, or
 * Settings), with "change" to pick another (`onModel({ model, effort })`, kept as the person's choice) and, for the
 * person's own choice, "use Settings" (`onModel(null)`). While "Plan and build" has Claude picking a model it says so,
 * and afterwards a short note when Claude couldn't pick one or kept the Settings model.
 */
function TaskModel({ task, onModel, busy }) {
  const options = useModelOptions();
  const outcomes = useModelOutcomes();
  const [open, setOpen] = useState(false);
  const tag = taskModelTag(task, options, outcomes);
  const mine = task.model?.by === 'person';
  const asking = tag.own === 'asking';
  const ask = task.modelAsk;
  if (open) {
    return (
      <div className="task-model-pick">
        <ModelPick open value={task.model} disabled={busy} onChange={(v) => onModel(v ?? { model: '', effort: '' })}
                   note="Used the next time Claude works on this task. Claude's suggestions when planning won't change it." />
        <button type="button" className="link small" onClick={() => setOpen(false)}>done</button>
      </div>
    );
  }
  return (
    <>
      <p className="muted small task-model-line">
        Model: <b>{tag.text}</b>
        {asking ? ' · Claude is picking a model and reasoning level for this task'
          : tag.own === 'plan' ? <> · suggested by Claude{task.model.why ? `: ${task.model.why}` : ''}</>
            : tag.own === 'chat' ? <> · suggested in the chat{task.model.why ? `: ${task.model.why}` : ''}</>
            : tag.own === 'person' ? ' · your choice' : mine ? ' · your choice (as in Settings)' : ' · as in Settings'}
        {!asking && <>
          {' '}
          <button type="button" className="link" onClick={() => setOpen(true)} disabled={busy} title="Pick the Claude model and reasoning level for this task">change</button>
          {mine && <>{' · '}<button type="button" className="link" onClick={() => onModel(null)} disabled={busy} title="Use the model in Settings again">use Settings</button></>}
        </>}
      </p>
      {!asking && ask?.status === 'failed' && <p className="error small task-model-note" title={ask.detail || undefined}>{ask.error}</p>}
      {!asking && ask?.status === 'kept' && !task.model && <p className="muted small task-model-note">Claude suggests keeping the Settings model{ask.why ? `: ${ask.why}` : '.'}</p>}
    </>
  );
}

/**
 * "Roll back?": put `branch` back the way it was at an earlier commit `sha`. Loads what that would undo from the
 * server first. Two ways, chosen here:
 * - 'move': take the newer changes off the branch (not possible once some were sent to GitHub: the next download
 *   would bring them back);
 * - 'restore': keep them in the history and add one new commit that puts the files back.
 * `onRollback({ mode, expectHead })` does it; it throws with a message to show when the server refuses.
 */
export function RollbackDialog({ branch, sha, subject, defaultBranch, sharedLabel = 'the shared copy', onCancel, onRollback }) {
  const [preview, setPreview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [mode, setMode] = useState('move');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    let stale = false;
    api(`/api/rollback-preview?branch=${encodeURIComponent(branch)}&sha=${encodeURIComponent(sha)}`)
      .then((p) => {
        if (stale) return;
        setPreview(p);
        if (p.shared > 0) setMode('restore');
      })
      .catch((err) => !stale && setLoadError(err.message));
    return () => {
      stale = true;
    };
  }, [branch, sha]);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRollback({ mode, expectHead: preview.head });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const n = preview?.count ?? 0;
  const commitsWord = (k) => (k === 1 ? '1 commit' : `${k} commits`);
  const changed = preview?.changed ?? [];
  return (
    <Modal onCancel={onCancel}>
      <h2>Roll {branch} back?</h2>
      <p>
        This puts <b>{branch}</b> back the way it was at commit <code>{sha.slice(0, 7)}</code>
        {subject ? <> — “{subject}”</> : null}.
      </p>
      {loadError && <div className="error">{loadError}</div>}
      {!preview && !loadError && <p className="muted">Working out what would change…</p>}
      {preview && (
        <>
          <p>
            It undoes the {n === 1 ? 'commit' : `${n} commits`} made after it
            {changed.length ? `, which changed ${changed.length === 1 ? '1 file' : `${changed.length} files`}` : ''}:
          </p>
          <ul className="commits rollback-commits">
            {preview.commits.slice(0, 8).map((c) => (
              <li key={c.sha}><code>{c.sha.slice(0, 7)}</code> {c.subject} <span className="muted">· {c.author}, {c.when}</span></li>
            ))}
            {n > 8 && <li className="muted">…and {n - 8} more</li>}
          </ul>

          {preview.shared > 0 ? (
            <p className="warning small">
              {preview.shared === n ? (n === 1 ? 'It has' : 'They have') : `${commitsWord(preview.shared)} of them have`} already
              been sent to {sharedLabel}, so {preview.shared === 1 && n === 1 ? 'it' : 'they'} can't simply be taken off. Instead, a
              new commit is added on top that puts the files back as they were. Nothing is sent anywhere; you can send it as
              usual afterwards.
            </p>
          ) : (
            <div className="rollback-modes">
              <label className="check">
                <input type="radio" name="rollback-mode" checked={mode === 'move'} onChange={() => setMode('move')} />
                <span>
                  <b>Take {n === 1 ? 'it' : 'them'} off {branch}.</b>{' '}
                  <span className="muted">{branch} ends at this commit again. Other branches that have the same work keep it.</span>
                </span>
              </label>
              <label className="check">
                <input type="radio" name="rollback-mode" checked={mode === 'restore'} onChange={() => setMode('restore')} />
                <span>
                  <b>Keep {n === 1 ? 'it' : 'them'} in the history,</b>{' '}
                  <span className="muted">and add a new commit that puts the files back as they were. Choose this if others may already have this work.</span>
                </span>
              </label>
            </div>
          )}

          {branch === defaultBranch && (
            <p className="muted small">
              {branch} is the main line: any branch made from it after this commit still has the undone work, and merging such a branch
              in later brings it back.
            </p>
          )}
          {preview.folder && (
            <p className="muted small">
              {branch} is open in the folder {preview.folder}; its files there change to match. Unsaved changes there are
              kept — if they are in files this would change, nothing happens and you are told.
            </p>
          )}
          <p className="muted small">Nothing is sent anywhere. You can undo this for a short while from the message that appears afterwards.</p>
        </>
      )}
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button onClick={onCancel}>Cancel</button>
        <button className="danger" onClick={go} disabled={busy || !preview}>
          {busy ? 'Rolling back…' : `Roll ${branch} back`}
        </button>
      </div>
    </Modal>
  );
}
