import { useState } from 'react';
import { api, attachmentUrl } from './api.js';
import { isImage } from './attachments.js';
import { taskFileChips } from './taskFiles.js';

/**
 * The files that went along with a task Claude added in the chat (on this project's list, or on another open
 * project's, which has its own copies): a small chip each, picture or name, with a tick. Unticking one takes it off
 * the task, ticking puts it back; only while the task still waits. `m`: the task message; `branch`: the chat's branch;
 * `waiting`: the task hasn't been started.
 */
export function TaskFiles({ m, branch, waiting }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const chips = taskFileChips(m, { waiting });
  if (!chips.length) return null;
  const toggle = async (file, keep) => {
    setBusy(file.id);
    setError(null);
    try {
      await api('/api/chat/task-file', { branch, taskId: m.taskId, project: m.project?.id ?? null, fileId: file.id, keep });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="task-files">
      {chips.map(({ file, on, canChange, title }) => (
        <label key={file.id} className={`task-file${on ? '' : ' off'}`} title={title}>
          <input type="checkbox" checked={on} disabled={!canChange || !!busy} onChange={(e) => toggle(file, e.target.checked)} />
          {isImage(file) ? <img src={attachmentUrl(file)} alt="" /> : <span aria-hidden="true">📄</span>}
          <span className="task-file-name">{file.name}</span>
        </label>
      ))}
      {error && <span className="error small" role="alert">{error}</span>}
    </div>
  );
}
