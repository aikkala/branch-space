import { useState } from 'react';
import { api } from './api.js';
import { Modal } from './Dialogs.jsx';

/** What the window says before sending: the issue goes on GitHub, where anyone may see it on a public project. */
export const newIssueNotice = (github) =>
  `Pressing “Send to GitHub” posts this issue on the project’s GitHub page${github ? ` (${github})` : ''}. If the project is public, anyone can see it.`;

/**
 * "New issue": write an issue for the project's own GitHub repository, with a title and a description, and send it
 * from here (with `gh`, see server/github.js). Nothing is posted until the person presses send. "Also add it as a task"
 * puts a task linked to the new issue on the list too, so the issue closes by itself once that work is merged.
 * `draft` ({ title, body }): an issue Claude drafted in the chat, to check and send. `github` is "owner/name";
 * `base` the branch a task starts from; `onCreated(result)` hears the server's { issue, task, tasks, overview }.
 */
export function NewIssueDialog({ github, draft = null, base = null, onClose, onCreated }) {
  const [title, setTitle] = useState(draft?.title ?? '');
  const [body, setBody] = useState(draft?.body ?? '');
  const [asTask, setAsTask] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(null); // { issue, task }

  const send = async (e) => {
    e?.preventDefault();
    if (!title.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      const result = await api('/api/github/issues', { title: title.trim(), body, task: asTask, base });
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
            It is on the project’s GitHub page as number {sent.issue.number}.{' '}
            <a href={sent.issue.url} target="_blank" rel="noopener noreferrer">See it on GitHub</a>
          </p>
          {sent.task && <p>It is also on the task list. Once that work is merged into the main line, the issue closes by itself.</p>}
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
            Title
            <input className="plain" value={title} maxLength={256} onChange={(e) => setTitle(e.target.value)} autoFocus={!draft}
                   placeholder="One short line, like “The sign-up page forgets my email”" />
          </label>
          <label>
            Description
            <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)}
                      placeholder="What is wrong or what you’d like, and why. For a problem: what you did, what you expected and what happened instead." />
          </label>
          <label className="new-issue-task">
            <input type="checkbox" checked={asTask} onChange={(e) => setAsTask(e.target.checked)} />
            <span>Also add it as a task, so Claude works on it (the issue then closes by itself once that work is merged)</span>
          </label>
        </div>
        <p className="report-confirm">{newIssueNotice(github)}</p>
        {error && <div className="report-error"><p>{error}</p></div>}
        <div className="actions">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!title.trim() || sending}
                  title={title.trim() ? 'Post this issue on the project’s GitHub page' : 'Give the issue a title first'}>
            {sending ? 'Sending…' : 'Send to GitHub'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
