import { useEffect, useState } from 'react';
import { MarkdownField } from './MarkdownField.jsx';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';
import { firstTarget, newIssueNotice, targetLabel } from './newIssue.js';

/**
 * "New issue": write an issue and send it from here (with `gh`, see server/github.js) to the GitHub repository of
 * this project or of another open one, chosen in the window: this project at first, or the one Claude's draft names.
 * Only open projects on GitHub can be chosen, and the notice above the send button names the chosen one and its
 * repository. Nothing is posted until the person presses send. "Also add it as a task" puts a task linked to the new
 * issue on the chosen project's list too, so the issue closes by itself once that work is merged.
 * `draft` ({ title, body, project?, wanted? }): an issue Claude drafted in the chat, to check and send (`project`
 * { id, name }: the other open project it is for; `wanted`: the name of one that wasn't open). `github` is this
 * project's "owner/name" (used if the list of projects can't be read); `base` the branch a task here starts from;
 * `onCreated(result)` hears the server's { issue, task, project, tasks, overview }.
 */
export function NewIssueDialog({ github = null, draft = null, base = null, onClose, onCreated }) {
  const [title, setTitle] = useState(draft?.title ?? '');
  const [body, setBody] = useState(draft?.body ?? '');
  const [asTask, setAsTask] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null); // { issue, task, project }
  const [targets, setTargets] = useState(null); // the open projects on GitHub it can go to
  const [to, setTo] = useState(''); // the id of the one chosen
  const [missing, setMissing] = useState(null); // the project Claude's draft was for, when it can't be chosen

  useEffect(() => {
    let live = true;
    api('/api/github/issue-targets')
      .then((r) => r.targets ?? [])
      .catch(() => (github ? [{ id: 'here', name: 'this project', github, current: true }] : []))
      .then((list) => {
        if (!live) return;
        const first = firstTarget(list, draft);
        setTargets(list);
        setTo(first.id ?? '');
        setMissing(first.missing);
      });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // (`to` is '' while nothing is chosen.)
  const target = targets?.find((t) => t.id === to) ?? null;
  const ready = !!title.trim() && !!target && !sending;

  const send = async (e) => {
    e?.preventDefault();
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      const result = await api('/api/github/issues', { title: title.trim(), body, task: asTask, base, ...(target.current ? {} : { to: target.id }) });
      setSent(result);
      onCreated?.(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <Modal onCancel={onClose} name="new-issue" label="New issue">
        <div className="report">
          <h2>Issue sent</h2>
          <p>
            It is on {sent.project?.current === false ? `${sent.project.name}’s` : 'the project’s'} GitHub page as number {sent.issue.number}.{' '}
            <a href={sent.issue.url} target="_blank" rel="noopener noreferrer">See it on GitHub</a>
          </p>
          {sent.task && (
            <p>
              It is also on {sent.project?.current === false ? `${sent.project.name}’s` : 'the'} task list. Once that work is
              merged into the main line, the issue closes by itself.
            </p>
          )}
          {sent.taskError && <p className="report-error">The task couldn’t be added: {sent.taskError}</p>}
        </div>
        <div className="actions">
          <button className="primary" onClick={onClose}>Done</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onCancel={onClose} name="new-issue" label="New issue">
      <form className="report new-issue" onSubmit={send}>
        <h2>New issue</h2>
        {draft && <p className="muted report-note">Claude drafted this issue in the chat. Read it through and change anything you like before sending it.</p>}
        <div className="report-fields">
          <label>
            Which project’s GitHub page
            {targets === null ? (
              <span className="muted small">Finding the open projects on GitHub…</span>
            ) : targets.length ? (
              <select className="plain-select" value={to} onChange={(e) => setTo(e.target.value)}>
                {!target && <option value="">Choose a project…</option>}
                {targets.map((t) => <option key={t.id} value={t.id}>{targetLabel(t)}</option>)}
              </select>
            ) : (
              <span className="report-error">None of the open projects is on GitHub, so the issue has nowhere to go.</span>
            )}
          </label>
          {missing && (
            <p className="muted small new-issue-missing">
              Claude drafted this for {missing}, but that project isn’t open in Branch Space or isn’t on GitHub. Open it
              first, or choose another project here.
            </p>
          )}
          <label>
            Title
            <input className="plain" value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} autoFocus={!draft}
                   placeholder="One short line, like “The sign-up page forgets my email”" />
          </label>
          <MarkdownField label="Description" rows={8} value={body} onChange={(e) => setBody(e.target.value)}
                         placeholder="What is wrong or what you’d like, and why. For a problem: what you did, what you expected and what happened instead." />
          <label className="new-issue-task">
            <input type="checkbox" checked={asTask} onChange={(e) => setAsTask(e.target.checked)} />
            <span>
              Also add it as a task{target && !target.current ? ` on ${target.name}’s task list` : ''}, so Claude works on it
              (the issue then closes by itself once that work is merged)
            </span>
          </label>
        </div>
        <p className="report-confirm">{newIssueNotice(target)}</p>
        {error && <div className="report-error"><p>{error}</p></div>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready}
                  title={!target ? 'Choose which project’s GitHub page it goes on first' : title.trim() ? `Post this issue on ${target.current ? 'this project’s' : `${target.name}’s`} GitHub page (${target.github})` : 'Give the issue a title first'}>
            {sending ? 'Sending…' : 'Send to GitHub'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
