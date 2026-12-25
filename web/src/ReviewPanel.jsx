import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { ReviewLayers, useReviewView } from './ReviewView.jsx';
import { PR_STAGES, acceptConfirmText } from './GithubPanel.jsx';
import { reviewClash, acceptHold } from './reviewClash.js';
import { reviewFix } from './reviewFix.js';
import { JOIN_WORDS } from './joinMethod.js';
import { JoinButton } from './JoinMethod.jsx';
import { usePhone } from './Window.jsx';
import { peopleReviews, claudeReviewSummary, PERSON_VERDICT } from './reviewedBy.js';

/**
 * Reviewing a PR here: the review view step by step (what was asked, what changed in the design, where to look
 * closely, the changes; see ReviewView.jsx), Claude's review of how it fits into the project, what reviewers said, and a box to post a comment, approve it, ask for changes or accept it on GitHub.
 * Nothing is posted without pressing a button and confirming.
 */

const VERDICT = {
  approve: { label: 'Looks good to go in', cls: 'ok' },
  comment: { label: 'Worth talking about first', cls: 'talk' },
  changes: { label: 'Needs changes first', cls: 'changes' },
};
const LEVEL_TEXT = { high: 'Serious', medium: 'Worth a look', low: 'Minor' };
const REVIEW_STATE = { APPROVED: 'approved it', CHANGES_REQUESTED: 'asked for changes', COMMENTED: 'commented', DISMISSED: 'review dismissed' };
const ACTIONS = {
  comment: { button: 'Post comment', confirm: 'Post this comment on GitHub? Everyone who can see the PR will see it.', done: 'Comment posted.' },
  approve: { button: 'Approve', confirm: 'Approve this PR on GitHub? Everyone will see that you approved it.', done: 'You approved the PR.' },
  changes: { button: 'Ask for changes', confirm: 'Ask for changes on GitHub? The PR is marked as needing changes until you approve it later.', done: 'You asked for changes.' },
  accept: { button: 'Accept', done: 'The PR was accepted.' },
};


const when = (at) => (at ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');

/** Claude's review of the PR, or a button to ask for one. */
function ClaudeReview({ entry, prHead, onStart, onStop, onQuote, onUseDraft, fix = null, sentAbove = false, clashFirst = false, onFix = null, onSend = null, onShowClash = null, onShowBranch, canMakePr }) {
  const thinking = entry?.status === 'thinking';
  const r = entry?.review;
  const outdated = r && entry.headSha && prHead && entry.headSha !== prHead;
  // The findings left out of "Fix these with Claude" (positions in the list); all are ticked to start with, and again
  // for each new review.
  const [left, setLeft] = useState(() => new Set());
  useEffect(() => setLeft(new Set()), [entry?.endedAt]);
  const ticking = fix?.kind === 'ready' && !!onFix && r?.concerns.length > 0;
  const ticked = (r?.concerns ?? []).map((_, i) => i).filter((i) => !left.has(i));
  const toggle = (i) => setLeft((now) => {
    const next = new Set(now);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    return next;
  });
  const fixBox = fix && (fix.kind !== 'ready' || ticking) && (
    <ReviewFixBox fix={fix} ticked={ticked} onFix={onFix ? () => onFix(ticked) : null} onSend={onSend} onReview={onStart}
                  onShowBranch={onShowBranch} canMakePr={canMakePr} sentAbove={sentAbove} clashFirst={clashFirst} onShowClash={onShowClash}
                  titles={ticked.map((i) => r.concerns[i].title)} />
  );
  return (
    <section className="rv-claude">
      {!r && !thinking && (
        <>
          <p>
            Claude reads the PR's code (and the parts of the project it touches) and tells you in plain words what it
            changes, how it fits with the way the project is built, and what looks risky. It only reads; nothing is
            posted on GitHub.
          </p>
          {entry?.status === 'failed' && <p className="error small">The last review didn't finish: {entry.error}</p>}
          <button className="primary" onClick={onStart}>✦ Ask Claude to review</button>
        </>
      )}
      {thinking && (
        <div className="rv-thinking">
          <p className="activity"><span className="spinner" />{entry.activity || 'Claude is reading the PR…'}</p>
          <button className="link" onClick={onStop}>Stop</button>
        </div>
      )}
      {r && (
        <>
          {outdated && <p className="rv-outdated small">The PR has changed since this review. <button className="link" onClick={onStart} disabled={thinking}>Review again</button></p>}
          {entry.status === 'failed' && <p className="error small">The newer review didn't finish: {entry.error}</p>}
          {fix?.kind !== 'ready' && fixBox}
          <div className={`rv-verdict ${VERDICT[r.verdict]?.cls}`}>
            <b>{VERDICT[r.verdict]?.label}</b>
            {r.verdictWhy && <span> · {r.verdictWhy}</span>}
          </div>
          {r.summary && <><h4>What it does</h4><p>{r.summary}</p></>}
          {r.fit && <><h4>How it fits the project</h4><p>{r.fit}</p></>}
          {r.parts.length > 0 && (
            <>
              <h4>Parts it changes</h4>
              <ul className="rv-parts">
                {r.parts.map((p, i) => (
                  <li key={i}>
                    <b>{p.name}</b>{p.change && <> · {p.change}</>}
                    {p.files.length > 0 && <div className="rv-files">{p.files.map((f) => <code key={f}>{f}</code>)}</div>}
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4>What to watch out for</h4>
          {r.concerns.length === 0 && <p className="muted">Claude found nothing worrying.</p>}
          <ul className="rv-concerns">
            {r.concerns.map((c, i) => (
              <li key={i} className={`level-${c.level}${ticking && left.has(i) ? ' left-out' : ''}`}>
                <div className="rv-concern-top">
                  {ticking && (
                    <label className="rv-tick-hit">
                      <input type="checkbox" className="rv-tick" checked={!left.has(i)} onChange={() => toggle(i)}
                             aria-label={`Have Claude fix “${c.title}”`}
                             title={left.has(i) ? 'Left out: Claude won\'t fix this one' : 'Claude fixes this one (untick to leave it out)'} />
                    </label>
                  )}
                  <span className={`rv-level level-${c.level}`}>{LEVEL_TEXT[c.level]}</span>
                  <b>{c.title}</b>
                  <button className="link rv-quote" onClick={() => onQuote(`**${c.title}**: ${c.detail}`)} title="Add this to your comment">
                    Add to comment
                  </button>
                </div>
                {c.detail && <p>{c.detail}</p>}
                {c.files.length > 0 && <div className="rv-files">{c.files.map((f) => <code key={f}>{f}</code>)}</div>}
              </li>
            ))}
          </ul>
          {fix?.kind === 'ready' && fixBox}
          {r.questions.length > 0 && (
            <>
              <h4>Questions to ask</h4>
              <ul className="rv-questions">
                {r.questions.map((q, i) => (
                  <li key={i}>{q} <button className="link rv-quote" onClick={() => onQuote(q)} title="Add this question to your comment box for the PR's author; nothing is posted or asked until you press Post comment">Add to comment</button></li>
                ))}
              </ul>
            </>
          )}
          <div className="row rv-claude-actions">
            {r.comment && <button onClick={() => onUseDraft(r.comment)} title="Fills the comment box below with Claude's draft so you can edit it; nothing is posted until you press Post comment">Put Claude's draft in the comment box</button>}
            <button onClick={onStart} disabled={thinking}>{thinking ? 'Reviewing…' : 'Review again'}</button>
          </div>
          {entry.endedAt && <p className="muted small">Reviewed {when(entry.endedAt)}{entry.headSha && <> · version <code>{entry.headSha.slice(0, 7)}</code></>}</p>}
        </>
      )}
    </section>
  );
}

/**
 * Having Claude fix the ticked findings of its review (see reviewFix.js for what `fix` holds): the button, then what
 * Claude is doing, then "Send the newest changes" once the fixes wait on the branch here. Like the clash box, it works
 * on the PR's branch here, or on a new branch made from the PR, and nothing is sent to GitHub by itself.
 */
function ReviewFixBox({ fix, ticked, titles = [], onShowClash = null, onFix, onSend, onReview, onShowBranch, canMakePr, sentAbove = false, clashFirst = false }) {
  const [starting, setStarting] = useState(false);
  const [sending, setSending] = useState(false);
  const [warning, setWarning] = useState(false); // "the PR has changed since the review" asked before fixing
  const [error, setError] = useState(null);
  const go = async () => {
    setStarting(true);
    setError(null);
    try {
      await onFix();
      setWarning(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setStarting(false);
    }
  };
  const showBranch = fix.branch && onShowBranch && (
    <button className="link" onClick={() => onShowBranch(fix.branch)}>Show the branch {fix.branch}</button>
  );
  const notToPr = fix.fromFork && (
    <p className="muted small">
      This PR comes from someone else's copy of the project, so the fixed version can't be sent to it from here.
      {canMakePr && ' Once it is fixed, you can make a new PR from the branch instead.'}
    </p>
  );
  if (fix.kind === 'working') {
    return (
      <div className="rv-fix working">
        <p className="activity"><span className="spinner" />Claude is fixing the findings from its review on the branch <b>{fix.branch}</b>.</p>
        {fix.activity && <p className="muted small rv-fix-activity">{fix.activity}</p>}
        <p className="muted small">
          {fix.fromFork
            ? <>When it is done, you can check the result there and make a new PR from it.</>
            : <>When it is done, check the result there and press <b>Send the newest changes</b> to update the PR.</>} {showBranch}
        </p>
        {notToPr}
      </div>
    );
  }
  if (fix.kind === 'blocked') {
    return (
      <div className="rv-fix working">
        <p>
          {fix.waiting
            ? <><b>Claude has a question about the clash first.</b> Answer it in the branch's panel; the findings can be fixed once the clash is sorted out.</>
            : <><b>Claude is sorting out the clash first.</b> The findings can be fixed once that is done.</>} {showBranch}
        </p>
        <div className="row">
          <button className="primary" disabled title="Claude is busy on the branch; wait until it is done">Fix these with Claude</button>
        </div>
      </div>
    );
  }
  if (fix.kind === 'question') {
    return (
      <div className="rv-fix working">
        <p><b>Claude has a question about the fixes.</b> Answer it in the branch's panel, and Claude carries on. {showBranch}</p>
        {notToPr}
      </div>
    );
  }
  if (fix.kind === 'fixed') {
    const send = async () => {
      setSending(true);
      try {
        await onSend(fix.branch);
      } finally {
        setSending(false);
      }
    };
    const canSend = !fix.fromFork && !!onSend;
    // The clash box above already offers the button for this same branch: one button is enough.
    const button = canSend && !sentAbove;
    return (
      <div className="rv-fix fixed">
        <p>
          <b>The findings are fixed here, but not on GitHub yet.</b> Check the result on the branch <b>{fix.branch}</b>
          {canSend ? (sentAbove ? <>, then press <b>Send the newest changes</b> in the box at the top of this window. The clash fix goes along with it.</> : ', then send it to update the PR.') : '.'} {showBranch}
        </p>
        {button && (
          <div className="row">
            <button className="primary" onClick={send} disabled={sending}
                    title="Send the fixed branch to GitHub so the PR is updated">
              {sending ? 'Sending…' : 'Send the newest changes'}
            </button>
          </div>
        )}
        {notToPr}
      </div>
    );
  }
  const last = {
    sent: <>Claude's earlier fixes were sent to the PR.</>,
    unfinished: <>Claude's last try at fixing these didn't finish. {showBranch}</>,
    unchanged: <>Claude's last try changed nothing; what it said is on the branch. {showBranch}</>,
  }[fix.last];
  const count = ticked.length;
  return (
    <div className="rv-fix">
      {last && <p className="muted small">{last}</p>}
      <p className="muted small">
        Claude can fix the ticked findings{fix.branch ? <> on your branch <b>{fix.branch}</b></> : <> on a new branch here made from the PR</>},
        checking its work the way the project usually does. You then check the result
        {fix.fromFork ? '' : <> and press <b>Send the newest changes</b></>}; nothing is sent by itself.
      </p>
      {notToPr}
      {clashFirst && (
        <p className="small rv-fix-order">
          <b>The clash comes first, but this button does not wait for it.</b> Sorting it out is a separate job (the red box
          at the top of this window); fixing these findings first works too, but is easier once the PR fits with where it goes in.
          {onShowClash && <> <button className="link" onClick={onShowClash}>Go to the clash box</button></>}
        </p>
      )}
      {warning ? (
        <div className="rv-fix-warn">
          <p>
            <b>The PR has changed since Claude reviewed it,</b> so some of these findings may already be handled. Claude
            checks each one first and leaves alone what is already fine.
          </p>
          <div className="row">
            <button className="primary" onClick={go} disabled={starting}>{starting ? 'Starting…' : 'Fix them anyway'}</button>
            <button onClick={() => { setWarning(false); onReview(); }} disabled={starting}>Review again first</button>
            <button className="link" onClick={() => setWarning(false)} disabled={starting}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
        <div className="row">
          <button className="primary" onClick={fix.outdated ? () => setWarning(true) : go} disabled={starting || !count || !onFix}
                  title={count ? `Claude fixes the ${count === 1 ? 'ticked finding' : `${count} ticked findings`} and saves the fixes on a branch here` : 'Tick at least one finding first'}>
            {starting ? 'Starting…' : 'Fix these with Claude'}
          </button>
          {!count && <span className="muted small">Tick at least one finding.</span>}
          {showBranch}
        </div>
        {count > 0 && (
          <div className="muted small rv-fix-list">
            Will fix {count} of {fix.findings}:
            <ul>{titles.map((t, i) => <li key={i}>{t}</li>)}</ul>
          </div>
        )}
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * The box near the top when the PR can't go in as it is: which files clash, and a button for Claude to sort it out
 * (on the PR's branch here, or on a new branch made from it). Nothing is sent to GitHub by itself.
 */
function ClashBox({ clash, onFix, onSend, onShowBranch, canMakePr, findingsFixed = false }) {
  const [working, setWorking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const against = clash.against ?? 'the branch it goes into';
  const fix = async () => {
    setWorking(true);
    setError(null);
    try {
      await onFix();
    } catch (err) {
      setError(err.message);
    } finally {
      setWorking(false);
    }
  };
  const showBranch = clash.branch && onShowBranch && (
    <button className="link" onClick={() => onShowBranch(clash.branch)}>Show the branch {clash.branch}</button>
  );
  const notToPr = clash.fromFork && (
    <p className="muted small">
      This PR comes from someone else's copy of the project, so the fixed version can't be sent to it from here.
      {canMakePr && ' Once it is fixed, you can make a new PR from the branch instead.'}
    </p>
  );
  if (clash.kind === 'working') {
    return (
      <div className="rv-clash working">
        <p className="activity"><span className="spinner" />Claude is sorting out the clash with {against} on the branch <b>{clash.branch}</b>.</p>
        <p className="muted small">
          {clash.fromFork
            ? <>When it is done, you can check the result there and make a new PR from it.</>
            : <>When it is done, check the result there and press <b>Send the newest changes</b> to update the PR.</>} {showBranch}
        </p>
        {notToPr}
      </div>
    );
  }
  if (clash.kind === 'fixed') {
    const send = async () => {
      setSending(true);
      try {
        await onSend();
      } finally {
        setSending(false);
      }
    };
    const canSend = !clash.fromFork && !!onSend;
    return (
      <div className="rv-clash fixed">
        <p>
          <b>The clash is sorted out here, but not on GitHub yet.</b> The branch <b>{clash.branch}</b> now fits with{' '}
          {against}. {clash.fromFork
            ? <>You can check the result there and make a new PR from it.</>
            : <>Check the result there, then {canSend ? 'send it' : <>press <b>Send the newest changes</b></>} to update the PR.</>} {showBranch}
        </p>
        {findingsFixed && <p className="muted small">Claude has also fixed the findings from its review on this branch; they go along when you send it.</p>}
        {canSend && (
          <div className="row">
            <button className="primary" onClick={send} disabled={sending}
                    title="Send the fixed branch to GitHub so the PR is updated">
              {sending ? 'Sending…' : 'Send the newest changes'}
            </button>
          </div>
        )}
        {notToPr}
      </div>
    );
  }
  return (
    <div className="rv-clash">
      <p>
        <b>This PR can't be accepted as it is.</b>{' '}
        {clash.unrelated
          ? <>It and {against} have no history in common, so they can't be put together.</>
          : <>{against} has changed since the PR was made, and both changed the same parts of
              {clash.files.length ? (clash.files.length === 1 ? ' this file:' : ' these files:') : ' some files.'}</>}
      </p>
      {clash.files.length > 0 && <ul className="files">{clash.files.map((f) => <li key={f}>{f}</li>)}</ul>}
      {!clash.unrelated && (
        <>
          <p className="muted small">
            Do this one first, before fixing anything Claude found in its review. Claude can bring the newest {against} into the PR's work and sort out the clash
            {clash.branch ? <>, on your branch <b>{clash.branch}</b></> : <>, on a new branch here made from the PR</>}. You then check
            the result{clash.fromFork ? ' and can make a new PR from it' : <> and press <b>Send the newest changes</b></>}; nothing is sent by itself.
          </p>
          {notToPr}
          <div className="row">
            <button className="primary" onClick={fix} disabled={working || !onFix}>
              {working ? 'Starting…' : 'Fix the clash with Claude'}
            </button>
            {showBranch}
          </div>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** The PR's description and everything reviewers said, oldest first. */
function Conversation({ pr, items }) {
  return (
    <section className="rv-conversation">
      <div className="rv-msg">
        <div className="rv-msg-top"><b>{pr.author ?? 'The author'}</b> <span className="muted">opened it · {when(pr.createdAt)}</span></div>
        <div className="rv-body">{pr.body?.trim() || <span className="muted">No description.</span>}</div>
      </div>
      {items.length === 0 && <p className="muted small">Nobody has commented yet.</p>}
      {items.map((c, i) => (
        <div key={i} className={`rv-msg kind-${c.kind}${c.state ? ` state-${c.state.toLowerCase()}` : ''}${c.reply ? ' reply' : ''}`}>
          <div className="rv-msg-top">
            <b>{c.author ?? 'someone'}</b>{' '}
            {c.kind === 'review' && <span className={`rv-state state-${c.state.toLowerCase()}`}>{REVIEW_STATE[c.state] ?? 'reviewed'}</span>}
            {c.kind === 'line' && <span className="muted">on <code>{c.path}</code>{c.line ? ` line ${c.line}` : ''}</span>}
            <span className="muted"> · {when(c.at)}</span>
            {c.url && <> · <a href={c.url} target="_blank" rel="noreferrer">on GitHub</a></>}
          </div>
          {c.body?.trim() && <div className="rv-body">{c.body}</div>}
        </div>
      ))}
    </section>
  );
}

/**
 * The "Reviewed by" line under the PR's title: each person's latest verdict on GitHub (clicking one opens "What
 * people said") and Claude's own review (clicking it opens "Claude's review"). Claude's entry is styled apart, as a
 * private check only this person sees, so it isn't taken for an approval. `people` are peopleReviews(); `claude` is
 * claudeReviewSummary() or null; `loaded` whether GitHub has answered yet.
 */
function ReviewedBy({ people, claude, loaded, onPeople, onClaude }) {
  if (!people.length && !claude && !loaded) return null;
  return (
    <div className="rv-by" aria-label="Reviewed by">
      <span className="rv-by-label">Reviewed by</span>
      {!people.length && !claude && <span className="muted">nobody yet</span>}
      {people.map((p) => (
        <button key={p.who} className={`rv-by-person verdict-${p.verdict}`} onClick={onPeople}
                title={`${p.who} ${PERSON_VERDICT[p.verdict]}${p.at ? ` (${when(p.at)})` : ''}. Click to see what people said.`}>
          <b>{p.who}</b> <span className="rv-by-verdict">{PERSON_VERDICT[p.verdict]}</span>
        </button>
      ))}
      {claude && (
        <button className={`rv-by-claude${claude.outdated ? ' outdated' : ''}`} onClick={onClaude}
                title={`${claude.tooltip} Click to see Claude's review.`}>
          <span className="rv-by-claude-name">✦ Claude</span>
          {claude.busy && <span className="busy-dot" />}
          <span className="rv-by-claude-words">{claude.words}</span>
          <span className="rv-by-private">only you see this</span>
        </button>
      )}
    </div>
  );
}

/**
 * On a phone a box that would eat the screen folds down to one line (`summary`) that opens it again; elsewhere the
 * box shows as it is. The content stays mounted while folded, so nothing typed or half-confirmed is lost.
 */
function Foldable({ phone, open, onToggle, summary, className = '', children }) {
  if (!phone) return children;
  return (
    <div className={`rv-fold ${open ? 'open' : 'folded'} ${className}`}>
      <button className="rv-fold-bar" aria-expanded={open} onClick={onToggle}>
        <span className="rv-fold-text">{summary}</span>
        <span className="rv-fold-act">{open ? 'Fold away' : 'Open'}</span>
      </button>
      <div className="rv-fold-body" hidden={!open}>{children}</div>
    </div>
  );
}

/** Write a comment and post it, approve, ask for changes, or accept the PR, each after an "are you sure?". */
function Reply({ draft, setDraft, ownPr, acceptOff = null, open, base, join = null, onPost, textRef }) {
  const [confirm, setConfirm] = useState(null); // the action waiting for "yes"
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  // How the PR joins the main line when accepted (see joinMethod.js): the project's usual way, or switched for this one.
  const [method, setMethod] = useState(join);
  useEffect(() => setMethod(join), [join]);
  const post = async () => {
    const action = confirm;
    setPosting(true);
    setError(null);
    try {
      await onPost(action, draft, action === 'accept' && method ? { method } : {});
      setDone(ACTIONS[action].done);
      if (action !== 'accept') setDraft(''); // accepting doesn't post the text, so keep it
      setConfirm(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setPosting(false);
    }
  };
  const ask = (action) => {
    setError(null);
    setDone(null);
    if (action === 'comment' && !draft.trim()) return setError('Write something to post first.');
    if (action === 'changes' && !draft.trim()) return setError('Say what should be changed first.');
    setConfirm(action);
  };
  const ownTitle = ownPr ? "GitHub doesn't let you review your own PR; you can comment on it" : undefined;
  return (
    <div className="rv-reply">
      <textarea ref={textRef} rows={3} value={draft} onChange={(e) => { setDraft(e.target.value); setConfirm(null); }}
                placeholder={open ? 'Write a comment for the PR… (everyone who can see the PR on GitHub can read it)' : 'This PR is closed; you can still comment on it.'} />
      {confirm ? (
        <div className="rv-confirm">
          <span>
            {confirm === 'accept' ? acceptConfirmText(base) : ACTIONS[confirm].confirm}
            {confirm === 'accept' && draft.trim() && ' The text in the box is not posted; post it as a comment first if you want it seen.'}
          </span>
          {confirm === 'accept' ? (
            <JoinButton method={method} onChange={setMethod} onClick={post} disabled={posting} variant="warning"
                        label={posting ? 'Accepting…' : method ? `Yes, accept it · ${JOIN_WORDS[method].short}` : 'Yes, accept it'} />
          ) : (
            <button className={confirm === 'changes' ? 'danger' : 'primary'} onClick={post} disabled={posting}>
              {posting ? 'Posting…' : `Yes, ${ACTIONS[confirm].button.toLowerCase()}`}
            </button>
          )}
          <button onClick={() => setConfirm(null)} disabled={posting}>Cancel</button>
        </div>
      ) : (
        <div className="row rv-reply-actions">
          <button className="primary" onClick={() => ask('comment')}>{ACTIONS.comment.button}</button>
          {open && <button onClick={() => ask('approve')} disabled={ownPr} title={ownTitle ?? 'Say on GitHub that you are happy for it to go in (the text above is added, if any)'}>✓ Approve</button>}
          {open && <button onClick={() => ask('changes')} disabled={ownPr} title={ownTitle ?? 'Say on GitHub that it needs changes before it goes in (uses the text above)'}>Ask for changes</button>}
          {open && (
            <button className="warning" onClick={() => ask('accept')} disabled={!!acceptOff}
                    title={acceptOff ?? `Put this PR's changes into ${base ? `“${base}”` : 'the branch it was made for'} on GitHub now. Asks first; it can't easily be undone.`}>
              Accept
            </button>
          )}
          {done && <span className="rv-done small">{done}</span>}
        </div>
      )}
      {!confirm && open && (
        <p className="muted small rv-reply-explain">
          <b>Approve</b> only says “I'm happy with this”; nothing goes in yet. <b>Accept</b> puts the PR's changes into{' '}
          {base ? <>“{base}”</> : 'the branch it was made for'} on GitHub for real.
        </p>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * The review window for PR `number`. `liveReview` is Claude's review entry from the live state (it updates while
 * Claude works); `hint` is what is already known about the PR ({ title, branch, base }) to show while loading.
 * `initialTab` opens it on another tab than "Step by step" ('review' for Claude's review, 'talk' for what people said).
 * `onTry(pr)` tries the PR in the app (when the app can, see Trying.jsx); `triedPr` is the PR the app is trying.
 * `here` is the branch here the PR is followed on, if any ({ branch, record, vsBase, head, running }, see
 * reviewClash.js), `lineClash` whether its dashed line is drawn as clashing, and `onFixClash({ number, branch })`
 * lets Claude sort out a clash (resolves to the branch it works on). `onFixReview({ number, findings })` has Claude
 * fix the ticked findings of its review (their positions in the list; resolves to the branch it works on).
 */
export function ReviewPanel({ number, hint, initialTab = null, liveReview, joinFor = null, onClose, onShowBranch, findBranch, onPosted, onAccepting = null, onCodeSpace, onTry, triedPr, here, lineClash, onFixClash, onFixReview, onSend, canMakePr = true, parked = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tab, setTab] = useState(initialTab ?? 'steps');
  const [draft, setDraft] = useState('');
  const textRef = useRef(null);
  const clashRef = useRef(null);
  // On a phone the clash box and the comment box fold away so the tabs get the screen; the clash box starts folded,
  // the comment box too (it opens by itself when something is added to the comment).
  const phone = usePhone();
  const [clashOpen, setClashOpen] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);

  const load = useCallback(() => {
    setError(null);
    return api(`/api/prs/${number}/review`).then(setData).catch((err) => setError(err.message));
  }, [number]);
  useEffect(() => {
    load();
  }, [load]);
  // When the dashed line starts or stops clashing, GitHub's word on the PR has changed: ask for the PR again, so the
  // panel doesn't keep an older "it clashes" (or "it fits").
  const lastLineClash = useRef(lineClash);
  useEffect(() => {
    if (lastLineClash.current === lineClash) return;
    lastLineClash.current = lineClash;
    load();
  }, [lineClash, load]);

  const pr = data?.pr ?? { number, title: hint?.title ?? '', branch: hint?.branch, base: hint?.base };
  // The review view loads as soon as the PR's branches are known (it downloads the PR's code from GitHub).
  const viewUrl = pr.base || hint?.base
    ? `/api/prs/${number}/review-view?base=${encodeURIComponent(pr.base ?? hint.base)}${pr.branch ? `&branch=${encodeURIComponent(pr.branch)}` : ''}`
    : null;
  const review = useReviewView(viewUrl);
  // Does the PR's code (as it is on GitHub) clash with where it goes in? Asked again when the PR or the branch here moves.
  const [check, setCheck] = useState(null);
  const clashBase = pr.base ?? hint?.base ?? null;
  const clashBranch = pr.branch ?? hint?.branch ?? null;
  useEffect(() => {
    if (!clashBase) return;
    let stale = false;
    api(`/api/prs/${number}/clash?base=${encodeURIComponent(clashBase)}${clashBranch ? `&branch=${encodeURIComponent(clashBranch)}` : ''}`)
      .then((c) => !stale && setCheck(c))
      .catch(() => !stale && setCheck(null));
    return () => {
      stale = true;
    };
  }, [number, clashBase, clashBranch, pr.headSha, here?.head, here?.running]);
  const clash = reviewClash({ pr, check, here, lineClash });
  const entry = liveReview ?? data?.claude ?? null;
  const fix = reviewFix({ pr, entry, here });
  const conversation = data?.conversation ?? [];
  const people = peopleReviews(conversation, { author: pr.author });
  const claudeSays = claudeReviewSummary({ entry, prHead: pr.headSha, here, pr });
  const stage = PR_STAGES.find((s) => s.key === pr.stage);
  const branchHere = findBranch?.(pr.branch);
  // Code Space shows the PR's code with what it adds, changes and takes out coloured in, aimed at `target` (a spot
  // or a workflow from the review, see ReviewLayers).
  const toCodeSpace = onCodeSpace && (pr.base || hint?.base)
    ? (target = {}) => onCodeSpace({ number, title: pr.title, base: pr.base ?? hint.base, branch: pr.branch ?? hint?.branch ?? null }, target)
    : null;

  const addToDraft = (text) => {
    setDraft((d) => (d.trim() ? `${d.trimEnd()}\n\n${text}` : text));
    setReplyOpen(true);
    setTimeout(() => textRef.current?.focus(), 0);
  };
  const start = () => api(`/api/prs/${number}/review`, {}).then((r) => setData((d) => (d ? { ...d, claude: r.claude } : d))).catch((err) => setError(err.message));
  const stop = () => api(`/api/prs/${number}/review/stop`, {}).catch(() => {});
  const postReview = async (action, body, { method = null } = {}) => {
    // (Accepting goes through `onAccepting`, so the PR's line shows it going into the main line from the press on.)
    const accept = () => api(`/api/prs/${number}/accept`, method ? { method } : {});
    const r = action === 'accept'
      ? await (onAccepting
        ? onAccepting({ number: Number(number), branch: pr.branch ?? hint?.branch ?? null, base: pr.base ?? hint?.base ?? null, title: pr.title ?? hint?.title ?? null }, accept)
        : accept())
      : await api(`/api/prs/${number}/post`, { action, body });
    if (r.pr) setData((d) => ({ ...d, pr: r.pr, conversation: r.conversation, viewer: r.viewer ?? d?.viewer }));
    onPosted?.(r);
  };

  return (
    <Modal onCancel={onClose} className="rv-panel" label={`Review PR #${number}`} flexBody parked={parked}>
        <h2>
          Review <span className="muted">#{number}</span> {pr.title}
        </h2>
        <p className="muted small rv-meta">
          {pr.author && <>by {pr.author} · </>}
          {pr.branch && <>{pr.fromFork ? 'from a copy of the project' : <>branch <code>{pr.branch}</code></>}{pr.base && <> → {pr.base}</>} · </>}
          {pr.additions != null && <><span className="plus">+{pr.additions}</span> <span className="minus">−{pr.deletions}</span> in {pr.changedFiles} file{pr.changedFiles === 1 ? '' : 's'} · </>}
          {data && pr.state !== 'open' ? <b>{pr.state === 'merged' ? 'Accepted' : 'Closed'}</b> : stage && <><i className={`gh-dot stage-pr-${stage.key}`} /> {stage.label}</>}
          {pr.url && <> · <a href={pr.url} target="_blank" rel="noreferrer">Open on GitHub</a></>}
          {branchHere && <> · <button className="link" onClick={() => onShowBranch(branchHere)}>Show branch</button></>}
          {toCodeSpace && <> · <button className="link" onClick={() => toCodeSpace()} title="See the PR's code as a space, with what it adds, changes and takes out coloured in">Show in Code Space</button></>}
          {onTry && triedPr === number && <> · <b>The app is trying it now</b></>}
          {onTry && triedPr !== number && (!data || pr.state === 'open') && (
            <> · <button className="link" onClick={() => onTry({ number })}
                         title="Run Branch Space itself from this PR's code, to try it before it is accepted. The app restarts with the same projects open (once Claude has finished); you can go back at any time.">
              Try it in the app
            </button></>
          )}
        </p>
        <ReviewedBy people={people} claude={claudeSays} loaded={!!data} onPeople={() => setTab('talk')} onClaude={() => setTab('review')} />
        {error && <p className="error small">{error}</p>}
        {clash && <span ref={clashRef} />}
        {clash && (
          <Foldable phone={phone} open={clashOpen} onToggle={() => setClashOpen((o) => !o)} className="clash"
                    summary={clash.kind === 'working' ? 'Claude is sorting out a clash…' : clash.kind === 'fixed' ? 'The clash is sorted out here, not sent yet' : 'This PR clashes with where it goes in'}>
            <ClashBox clash={clash} findingsFixed={fix?.kind === 'fixed' && fix.branch === clash.branch} onShowBranch={onShowBranch} canMakePr={canMakePr}
                      onSend={onSend && clash.branch ? async () => { await onSend(clash.branch); load(); } : null}
                      onFix={onFixClash ? () => onFixClash({ number, branch: clash.branch }) : null} />
          </Foldable>
        )}

        <div className="rv-tabs" role="tablist" data-tour-stack>
          <button role="tab" className={tab === 'steps' ? 'on' : ''} onClick={() => setTab('steps')}
                  title="What was asked, what changed in the design, where to look closely, and the changes themselves">Step by step</button>
          <button role="tab" className={tab === 'review' ? 'on' : ''} onClick={() => setTab('review')}>Claude's review</button>
          <button role="tab" className={tab === 'talk' ? 'on' : ''} onClick={() => setTab('talk')}>
            What people said{conversation.length ? ` (${conversation.length})` : ''}
          </button>
        </div>

        <div className="rv-scroll">
          {tab === 'review' && (
            <ClaudeReview entry={entry} prHead={pr.headSha} onStart={start} onStop={stop} onQuote={addToDraft}
                          onUseDraft={(text) => { setDraft(text); setReplyOpen(true); setTimeout(() => textRef.current?.focus(), 0); }}
                          fix={data ? fix : null} sentAbove={clash?.kind === 'fixed' && !!fix && clash.branch === fix.branch}
                          clashFirst={clash?.kind === 'clash' && !clash.unrelated}
                          onShowClash={() => { setClashOpen(true); setTimeout(() => clashRef.current?.scrollIntoView({ block: 'nearest' }), 0); }} onFix={onFixReview ? (findings) => onFixReview({ number, findings }) : null}
                          onSend={onSend ? async (branch) => { await onSend(branch); load(); } : null}
                          onShowBranch={onShowBranch} canMakePr={canMakePr} />
          )}
          {tab === 'steps' && (
            <section>
              {review.loading && !review.view && <p className="activity"><span className="spinner" />Downloading the PR and looking at its changes…</p>}
              {review.error && <p className="error small">{review.error} <button className="link" onClick={review.reload}>Try again</button></p>}
              {review.view && (
                <ReviewLayers view={review.view} kind="pr" onReload={review.reload} onComment={(ref) => addToDraft(`About ${ref}: `)} onCodeSpace={toCodeSpace} />
              )}
            </section>
          )}
          {tab === 'talk' && (data ? <Conversation pr={pr} items={conversation} /> : <p className="muted">Asking GitHub…</p>)}
        </div>

        <Foldable phone={phone} open={replyOpen} onToggle={() => setReplyOpen((o) => !o)} className="reply"
                  summary={draft.trim() ? 'Your comment (written, not posted yet)' : 'Comment, approve or accept'}>
          <Reply draft={draft} setDraft={setDraft} acceptOff={acceptHold(clash)} ownPr={!!data?.viewer && data.viewer === pr.author} open={!data || pr.state === 'open'}
                 base={pr.base} join={joinFor?.({ branch: pr.branch ?? hint?.branch, base: pr.base ?? hint?.base }) ?? null} onPost={postReview} textRef={textRef} />
        </Foldable>
    </Modal>
  );
}
