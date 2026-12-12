import { useState } from 'react';
import { Markdown } from './Markdown.jsx';

/**
 * Longer text written in Markdown (a task, a PR's or issue's description, release notes): a labelled text box, with a
 * link that swaps it for how the text will look. Anything else given (textareaRef for a ref to it, className, onKeyDown, onPaste, onDrop,
 * placeholder, aria-label…) goes to the text box.
 */
export function MarkdownField({ label, value, onChange, rows, disabled = false, textareaRef, ...textareaProps }) {
  const [preview, setPreview] = useState(false);
  return (
    <>
      <label>
        {label}
        {!preview && <textarea {...textareaProps} ref={textareaRef} rows={rows} value={value} onChange={onChange} disabled={disabled} />}
      </label>
      {preview && (
        <div className="pr-preview md-preview">
          {value.trim() ? <Markdown text={value} /> : <p className="muted">Nothing written yet.</p>}
        </div>
      )}
      <div className="pr-preview-toggle">
        <button type="button" className="link" onClick={() => setPreview(!preview)}>
          {preview ? '✎ Back to writing' : '👁 Preview how it will look'}
        </button>
        <span className="muted"> You can write it with Markdown (# headings, **bold**, - lists, `code`).</span>
      </div>
    </>
  );
}
