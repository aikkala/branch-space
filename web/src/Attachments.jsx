import { useCallback, useRef, useState } from 'react';
import { attachmentUrl, uploadAttachment } from './api.js';
import { checkFiles, formatSize, isImage, pastedName } from './attachments.js';

/**
 * The files being attached to a task or chat message. `add(files)` sends them to the server straight away (so
 * sending the task or message later is quick), `put(records)` takes files already sent; `ready` are the records to send along, `busy` is true while any
 * is still on its way, `problems` says what couldn't be attached.
 */
export function useAttachments() {
  const [items, setItemsState] = useState([]); // { key, name, size, type, status: 'sending'|'ready'|'failed', attachment, error }
  const [problems, setProblems] = useState([]);
  const count = useRef(0);
  const current = useRef([]); // the same list, for counting right away (before the page redraws)
  const setItems = useCallback((change) => {
    current.current = change(current.current);
    setItemsState(current.current);
  }, []);

  const add = useCallback((fileList, { pasted = false } = {}) => {
    const files = [...(fileList ?? [])];
    if (!files.length) return;
    const { ok, problems: left } = checkFiles(files, current.current.filter((it) => it.status !== 'failed').length);
    setProblems(left);
    for (const file of ok) {
      const key = `f${count.current++}`;
      const name = pasted ? pastedName(file) : file.name;
      setItems((list) => [...list, { key, name, size: file.size, type: file.type, status: 'sending' }]);
      uploadAttachment(file, name).then(
        (attachment) => setItems((list) => list.map((it) => (it.key === key ? { ...it, status: 'ready', attachment } : it))),
        (err) => setItems((list) => list.map((it) => (it.key === key ? { ...it, status: 'failed', error: err.message } : it))),
      );
    }
  }, [setItems]);
  // Files already sent to the server (records, as in `ready`), such as those handed over from the New task form.
  const put = useCallback((attachments) => {
    const records = [...(attachments ?? [])];
    if (!records.length) return;
    const { ok, problems: left } = checkFiles(records, current.current.filter((it) => it.status !== 'failed').length);
    setProblems(left);
    setItems((list) => [...list, ...ok.map((a) => ({ key: `f${count.current++}`, name: a.name, size: a.size, type: a.type, status: 'ready', attachment: a }))]);
  }, [setItems]);
  const remove = useCallback((key) => {
    setItems((list) => list.filter((it) => it.key !== key));
    setProblems([]);
  }, [setItems]);
  const clear = useCallback(() => {
    setItems(() => []);
    setProblems([]);
  }, [setItems]);

  return {
    items,
    problems,
    add,
    put,
    remove,
    clear,
    busy: items.some((it) => it.status === 'sending'),
    ready: items.filter((it) => it.status === 'ready').map((it) => it.attachment),
    // Files pasted (a screenshot, say) or dropped onto the text box are attached too.
    onPaste: (e) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length) return;
      e.preventDefault();
      add(files, { pasted: true });
    },
    onDrop: (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      add(e.dataTransfer.files);
    },
    onDragOver: (e) => {
      if ([...(e.dataTransfer?.types ?? [])].includes('Files')) e.preventDefault();
    },
  };
}

/** The "Attach files" button: opens the computer's file picker. */
export function AttachButton({ onFiles, disabled = false, className = '', label = 'Attach' }) {
  const input = useRef(null);
  return (
    <>
      <button
        type="button"
        className={`attach-button ${className}`}
        onClick={() => input.current?.click()}
        disabled={disabled}
        aria-label="Attach files"
        title="Add pictures or files for Claude to look at. You can also paste a screenshot or drop files onto the text box."
      >
        📎<span className="wide-only"> {label}</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        style={{ display: 'none' }}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </>
  );
}

/** The files being attached, each with a small picture (for pictures), its size and a button to take it off. */
export function AttachmentList({ attach }) {
  if (!attach.items.length && !attach.problems.length) return null;
  return (
    <div className="attachments">
      {attach.items.map((it) => (
        <span key={it.key} className={`attachment ${it.status}`} title={it.error ?? it.name}>
          {it.status === 'ready' && isImage(it.attachment) && <img src={attachmentUrl(it.attachment)} alt="" />}
          {it.status === 'sending' && <span className="spinner" />}
          <span className="attachment-name">{it.name}</span>
          <span className="muted small">{it.status === 'failed' ? `couldn't attach: ${it.error}` : formatSize(it.size)}</span>
          <button type="button" className="close" onClick={() => attach.remove(it.key)} aria-label={`Take off ${it.name}`} title="Take this file off">×</button>
        </span>
      ))}
      {attach.problems.map((p) => <p key={p} className="error small">{p}</p>)}
    </div>
  );
}

/**
 * Files already attached to a task or message: pictures as small previews, the rest as links; each opens in a new
 * tab. A file kept elsewhere (such as the pictures Claude shows with a question) gives its own `url`.
 */
export function AttachedFiles({ attachments, className = '' }) {
  if (!attachments?.length) return null;
  return (
    <div className={`attached ${className}`}>
      {attachments.map((a) => {
        const url = a.url ?? attachmentUrl(a);
        const image = a.image ?? isImage(a);
        return (
          <a key={a.id} href={url} target="_blank" rel="noreferrer" className={image ? 'attached-image' : 'attached-file'} title={a.size != null ? `${a.name} (${formatSize(a.size)})` : `${a.name} (click to see it bigger)`}>
            {image ? <img src={url} alt={a.name} /> : <>📄 {a.name}</>}
          </a>
        );
      })}
    </div>
  );
}
