import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { NewIssueDialog } from './NewIssue.jsx';
import { JOIN_WORDS } from './joinMethod.js';
import { JoinButton } from './JoinMethod.jsx';
import { failedOverview, githubStaleNote, keepGoodOverview } from './githubKeep.js';

/** What each PR is waiting for, in the order they are shown (closest to being accepted first). */
export const PR_STAGES = [
  { key: 'ready', label: 'Approved, ready to accept', short: 'Ready' },
  { key: 'review', label: 'Waiting for someone to review it', short: 'Waiting for review' },
  { key: 'changes', label: 'A reviewer asked for changes', short: 'Changes asked for' },
  { key: 'failing', label: "GitHub's automatic checks failed", short: 'Checks failed' },
  { key: 'conflict', label: 'Clashes with the branch it should go into', short: 'Clashes' },
  { key: 'draft', label: 'Still being written (draft)', short: 'Draft' },
];
export const ISSUE_STAGES = [
  { key: 'unassigned', label: 'Nobody is working on it yet', short: 'Nobody on it' },
  { key: 'assigned', label: 'Someone is working on it', short: 'Someone on it' },
];

/** The "are you sure?" for accepting a PR whose changes go into `base`. */
export const acceptConfirmText = (base) =>
  `Accept this PR on GitHub? Its changes go into ${base ? `“${base}”` : 'the branch it was made for'} straight away, and that can't easily be undone.`;

const CHECKS_TEXT = { passing: 'checks passed', pending: 'checks running', failing: 'checks failed' };
const TASK_TEXT = { waiting: 'On the task list', building: 'Claude is working on it', done: 'Task done', failed: "Task didn't finish", skipped: 'Claude skipped the task', question: 'Claude has a question' };

/**
 * The task made from issue `number`, if any: one still waiting or being built first, else the latest one.
 * `tasks` is the task list's tasks.
 */
export function taskForIssue(tasks, number) {
  // A task combined from several tasks keeps the issues of the others in alsoIssues.
  const mine = (tasks ?? []).filter((t) => t.issue?.number === number || (t.alsoIssues ?? []).some((i) => i?.number === number));
  return mine.find((t) => t.status === 'waiting' || t.status === 'building') ?? mine[mine.length - 1] ?? null;
}
const DAY = 24 * 60 * 60 * 1000;

/** "today", "3 days", "5 weeks", "4 months"… */
export function ageText(ms) {
  const days = Math.floor(ms / DAY);
  if (days < 1) return 'today';
  if (days < 14) return `${days} day${days === 1 ? '' : 's'}`;
  if (days < 60) return `${Math.floor(days / 7)} weeks`;
  if (days < 730) return `${Math.floor(days / 30)} months`;
  return `${Math.floor(days / 365)} years`;
}

const sinceText = (at, now) => {
  const s = Math.round((now - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
};

/**
 * What is open on GitHub for this project, kept fresh every two minutes while `enabled`.
 * Resolves to { data, loading, refresh, set }; data is the server's { github, prs, issues, fetchedAt, goodAt, failedAt?,
 * error? }, and `set(data)` puts in an answer the server gave some other way (for example right after making an issue).
 * A failed refresh keeps the last lists GitHub gave (see githubKeep.js), so PRs don't vanish over one bad answer.
 */
export function useGithubOverview(enabled) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback((fresh) => {
    setLoading(true);
    return api(`/api/github${fresh ? '?fresh=1' : ''}`)
      .then((next) => setData((d) => keepGoodOverview(d, next)))
      .catch((err) => setData((d) => failedOverview(d, err.message, Date.now())))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    load(false);
    const t = setInterval(() => load(false), 120_000);
    return () => clearInterval(t);
  }, [enabled, load]);
  // GitHub works out whether a PR clashes lazily and often first says 'UNKNOWN': ask again shortly (a few times).
  const unknownTries = useRef(0);
  const unknown = !data?.error && (data?.prs ?? []).some((p) => !p.fromFork && p.mergeable === 'UNKNOWN');
  useEffect(() => {
    if (!enabled || !unknown) {
      unknownTries.current = 0;
      return undefined;
    }
    if (unknownTries.current >= 6) return undefined;
    const t = setTimeout(() => {
      unknownTries.current += 1;
      load(false);
    }, 20_000);
    return () => clearTimeout(t);
  }, [enabled, unknown, data, load]);
  const set = useCallback((next) => setData((d) => keepGoodOverview(d, next)), []);
  return { data, loading, refresh: () => load(true), set };
}

/** One bar split into a segment per stage (width = how many), with a legend underneath that names every stage. */
function StageBar({ items, stages, kind }) {
  const counts = stages.map((s) => ({ ...s, n: items.filter((i) => i.stage === s.key).length })).filter((s) => s.n);
  if (!items.length) return null;
  return (
    <div className="gh-summary">
      <div className="gh-bar" role="img" aria-label={counts.map((s) => `${s.n} ${s.short}`).join(', ')}>
        {counts.map((s) => (
          <span key={s.key} className={`gh-seg stage-${kind}-${s.key}`} style={{ flexGrow: s.n }} title={`${s.n} · ${s.label}`} />
        ))}
      </div>
      <div className="gh-legend">
        {counts.map((s) => (
          <span key={s.key} title={s.label}>
            <i className={`stage-${kind}-${s.key}`} />
            <b>{s.n}</b> {s.short}
          </span>
        ))}
      </div>
    </div>
  );
}

/** A PR or an issue: title, who and how long, and a bar showing how long it has been waiting next to the others. */
function Item({ item, kind, stage, now, oldest, branchHere, onShowBranch, task, onTaskFromIssue, onShowTask, onReview, onAccept, onTry, triedPr, join = null, claude = null }) {
  const [making, setMaking] = useState(false);
  const [error, setError] = useState(null);
  const [confirmAccept, setConfirmAccept] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // How it joins the main line (see joinMethod.js): the project's usual way, or switched just for this PR.
  const [method, setMethod] = useState(join);
  useEffect(() => setMethod(join), [join]);
  const accept = async () => {
    setAccepting(true);
    setError(null);
    try {
      await onAccept(item, method ? { method } : {});
      setAccepted(true);
      setConfirmAccept(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setAccepting(false);
    }
  };
  const makeTask = async () => {
    setMaking(true);
    setError(null);
    try {
      await onTaskFromIssue(item.number);
    } catch (err) {
      setError(err.message);
      setMaking(false);
    }
  };
  const active = task && (task.status === 'waiting' || task.status === 'building');
  const age = item.createdAt ? now - Date.parse(item.createdAt) : null;
  const share = age != null && oldest > 0 ? Math.max(0.02, Math.min(1, age / oldest)) : 0;
  return (
    <li className="gh-item">
      <div className="gh-item-top">
        <i className={`gh-dot stage-${kind}-${item.stage}`} title={stage?.label} />
        <a href={item.url} target="_blank" rel="noreferrer" className="gh-title" title="Open it on GitHub">
          <span className="muted">#{item.number}</span> {item.title}
        </a>
      </div>
      <div className="gh-meta">
        {item.author && <span>by {item.author}</span>}
        {kind === 'pr' && item.branch && (
          <span>
            {item.fromFork ? 'from a copy of the project' : <>branch <code>{item.branch}</code></>}
            {item.base && <> → {item.base}</>}
          </span>
        )}
        {kind === 'pr' && item.checks && <span className={`gh-checks ${item.checks}`}>{CHECKS_TEXT[item.checks]}</span>}
        {kind === 'pr' && claude && <ClaudeMark claude={claude} onOpen={onReview ? () => onReview(item, 'review') : null} />}
        {kind === 'issue' && item.assignees?.length > 0 && <span>{item.assignees.join(', ')} on it</span>}
        {item.comments > 0 && <span>{item.comments} comment{item.comments === 1 ? '' : 's'}</span>}
        {item.labels.map((l) => <span key={l.name} className="gh-label">{l.name}</span>)}
      </div>
      {age != null && (
        <div className="gh-age" title={`Opened ${new Date(item.createdAt).toLocaleDateString()}`}>
          <span className="gh-age-track"><span className={`gh-age-fill stage-${kind}-${item.stage}`} style={{ width: `${share * 100}%` }} /></span>
          <span className="gh-age-text">waiting {ageText(age)}</span>
          {branchHere && <button className="link" onClick={() => onShowBranch(branchHere)} title="Show this branch in the picture">Show branch</button>}
        </div>
      )}
      {kind === 'pr' && (onReview || onAccept || onTry) && (
        <div className="gh-actions">
          {onReview && (
            <button className="gh-make-task" onClick={() => onReview(item)}
                    title="Look at what this PR changes, have Claude review how it fits the project, and comment, approve, ask for changes or accept it">
              Review
            </button>
          )}
          {onTry && triedPr === item.number && <span className="gh-done">The app is trying it now.</span>}
          {onTry && triedPr !== item.number && !confirmAccept && (
            <button className="gh-make-task" onClick={() => onTry(item)}
                    title="Run Branch Space itself from this PR's code, to try it before it is accepted. The app restarts with the same projects open (once Claude has finished); you can go back at any time.">
              Try it
            </button>
          )}
          {onAccept && !accepted && !confirmAccept && (
            <button className="gh-make-task warning" onClick={() => { setError(null); setConfirmAccept(true); }}
                    title={`Put this PR's changes into ${item.base ? `“${item.base}”` : 'the branch it was made for'} on GitHub now. Asks first; it can't easily be undone.`}>
              Accept
            </button>
          )}
          {accepted && <span className="gh-done">Accepted.</span>}
          {confirmAccept && (
            <div className="gh-confirm">
              <span>{acceptConfirmText(item.base)}</span>
              <JoinButton method={method} onChange={setMethod} onClick={accept} disabled={accepting} variant="warning"
                          label={accepting ? 'Accepting…' : method ? `Yes, accept it · ${JOIN_WORDS[method].short}` : 'Yes, accept it'} />
              <button onClick={() => setConfirmAccept(false)} disabled={accepting}>Cancel</button>
            </div>
          )}
          {error && <span className="error small">{error}</span>}
        </div>
      )}
      {kind === 'issue' && onTaskFromIssue && (
        <div className="gh-actions">
          {task && (
            <button className={`link gh-task-status ${task.status}`} onClick={() => onShowTask(task)} title="Show this task">
              {TASK_TEXT[task.status] ?? 'On the task list'}
            </button>
          )}
          {!active && (
            <button className="gh-make-task" onClick={makeTask} disabled={making}
                    title="Put this issue on the task list, so Claude can build a fix on its own branch">
              {making ? 'Reading the issue…' : task ? '＋ Make another task' : '＋ Make a task'}
            </button>
          )}
          {error && <span className="error small">{error}</span>}
        </div>
      )}
    </li>
  );
}

/**
 * Claude's own review of a PR, as one short word ("Claude: 3") styled apart from people's verdicts, faded when it was
 * of an older version, with the pulsing dot while Claude reviews or fixes. Clicking it opens Claude's review.
 */
export function ClaudeMark({ claude, onOpen }) {
  const cls = `claude-chip${claude.outdated ? ' outdated' : ''}`;
  const inside = <>{claude.busy && <span className="busy-dot" />}{claude.short}</>;
  return onOpen
    ? <button className={cls} onClick={onOpen} title={`${claude.tooltip} Click to see Claude's review.`}>{inside}</button>
    : <span className={cls} title={claude.tooltip}>{inside}</span>;
}

function Column({ title, items, stages, kind, now, oldest, findBranch, onShowBranch, empty, tasks, onTaskFromIssue, onShowTask, onReview, onAccept, joinFor, onTry, triedPr, claudeMark }) {
  return (
    <section className="gh-col">
      <h3>{title} <span className="gh-count">{items.length}</span></h3>
      <StageBar items={items} stages={stages} kind={kind} />
      {items.length === 0 && <p className="muted small">{empty}</p>}
      <div className="gh-list">
        {stages.map((s) => {
          const group = items.filter((i) => i.stage === s.key);
          if (!group.length) return null;
          return (
            <div key={s.key}>
              <h4><i className={`gh-dot stage-${kind}-${s.key}`} />{s.label}</h4>
              <ul>
                {group.map((item) => (
                  <Item key={item.number} item={item} kind={kind} stage={s} now={now} oldest={oldest}
                        branchHere={kind === 'pr' ? findBranch(item.branch) : null} onShowBranch={onShowBranch}
                        task={kind === 'issue' ? taskForIssue(tasks, item.number) : null}
                        onTaskFromIssue={onTaskFromIssue} onShowTask={onShowTask} onReview={onReview} onAccept={onAccept}
                        onTry={onTry} triedPr={triedPr} join={kind === 'pr' && joinFor ? joinFor(item) : null}
                        claude={kind === 'pr' && claudeMark ? claudeMark(item) : null} />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Everything waiting on GitHub: open PRs (grouped by what each is waiting for) and open issues, each with a bar
 * showing how long it has been open compared with the others. Nothing is changed on GitHub without asking first.
 * `findBranch(name)` gives the graph's name for a PR's branch (or null); `onShowBranch(name)` selects it.
 * `onTaskFromIssue(number)` starts a new task from an issue (rejects with a reason it couldn't);
 * `tasks` is the task list, so issues that already have a task say so; `onShowTask(task)` shows one.
 * `onReview(pr, tab)` opens the review view for a PR (on Claude's review when `tab` is 'review');
 * `claudeMark(pr)` is what Claude's review of a PR says (claudeReviewSummary, or null), shown as a small mark; `onAccept(pr)` accepts it on GitHub (after the "are you sure?" here;
 * rejects with a reason GitHub said no). `onTry(pr)` tries the PR in the app (see Trying.jsx), when the app can;
 * `triedPr` is the number of the PR the app is trying. "New issue" opens a window to write an issue and send it to the
 * project's GitHub page (only when the project is on GitHub); `onIssueCreated(result)` hears about one made there.
 */
export function GithubPanel({ overview, onClose, findBranch, onShowBranch, tasks = [], onTaskFromIssue, onShowTask, onReview, onAccept, joinFor = null, onTry, triedPr, onIssueCreated, claudeMark = null }) {
  const { data, loading, refresh } = overview;
  const [writing, setWriting] = useState(false); // the "New issue" window is open
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const prs = data?.prs ?? [];
  const issues = data?.issues ?? [];
  // The latest refresh failed and this is GitHub's earlier answer: said quietly, in hover text.
  const stale = githubStaleNote(data);
  // One time scale for both lists, so bars can be compared across them.
  const oldest = Math.max(0, ...[...prs, ...issues].map((i) => (i.createdAt ? now - Date.parse(i.createdAt) : 0)));

  return (
    <>
    <Modal onCancel={onClose} className="gh-panel" label="PRs and issues on GitHub" name="github" flexBody>
        <h2>Waiting on GitHub</h2>
        <p className="muted small gh-sub">
          {data?.github ? (
            <>
              Open proposals (PRs) and issues for{' '}
              <a href={`https://github.com/${data.github}`} target="_blank" rel="noreferrer">{data.github}</a>
              {data.fetchedAt && <> · <span className={stale ? 'gh-stale' : undefined} title={stale || undefined}>checked {sinceText(stale ? data.goodAt : data.fetchedAt, now)}</span></>}
              {' · '}
              <button className="link" onClick={refresh} disabled={loading}>{loading ? 'Checking…' : 'Check now'}</button>
              {' · '}
              <button className="gh-make-task gh-new-issue" onClick={() => setWriting(true)} title="Write a new issue and post it on the project’s GitHub page">＋ New issue</button>
            </>
          ) : data ? (
            "This project isn't on GitHub, so there are no PRs or issues to show."
          ) : (
            'Asking GitHub…'
          )}
        </p>
        {data?.error && (stale
          ? <p className="muted small gh-stale" title={stale}>Couldn't ask GitHub just now, so this is its answer from {sinceText(data.goodAt, now)}: {data.error}</p>
          : <p className="error small">Couldn't ask GitHub: {data.error}</p>)}
        {data?.github && (
          <>
            <p className="muted small">
              The bar under each one shows how long it has been open, compared with the oldest one here.
              Press “Review” on a PR to see what it changes and comment on it, “Accept” to put its changes in, or “Make a task” on an issue to have Claude work on it.
            </p>
            <div className="gh-cols">
              <Column title="PRs" items={prs} stages={PR_STAGES} kind="pr" now={now} oldest={oldest}
                      findBranch={findBranch} onShowBranch={onShowBranch} empty="No open PRs." onReview={onReview} onAccept={onAccept} claudeMark={claudeMark}
                      onTry={onTry} triedPr={triedPr} joinFor={joinFor} />
              <Column title="Issues" items={issues} stages={ISSUE_STAGES} kind="issue" now={now} oldest={oldest}
                      findBranch={findBranch} onShowBranch={onShowBranch} empty="No open issues."
                      tasks={tasks} onTaskFromIssue={onTaskFromIssue} onShowTask={onShowTask} />
            </div>
          </>
        )}
    </Modal>
    {writing && data?.github && (
      <NewIssueDialog github={data.github} onClose={() => setWriting(false)} onCreated={(result) => {
        if (result.overview) overview.set?.(result.overview);
        onIssueCreated?.(result);
      }} />
    )}
    </>
  );
}
