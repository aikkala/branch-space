import { useState } from 'react';
import { Markdown } from './Markdown.jsx';

/**
 * A description written in Markdown (a PR's, a suggestion's): a labelled text box, with a link that swaps it for how
 * the text will look on GitHub.
 */
export function MarkdownField({ label, value, onChange, rows, disabled = false, placeholder }) {
  const [preview, setPreview] = useState(false);
  return (
    <>
      <label>
        {label}
        {!preview && <textarea rows={rows} value={value} onChange={onChange} disabled={disabled} placeholder={placeholder} />}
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
