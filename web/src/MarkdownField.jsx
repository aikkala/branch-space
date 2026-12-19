import { useState } from 'react';
import { Markdown } from './Markdown.jsx';

/**
 * Longer text written in Markdown (a task, a PR's or issue's description, release notes): a labelled text box, with a
 * small Write | Preview group at the right end of the label row (as on GitHub) that swaps the box for how the text
 * will look. With `startPreview` (text someone else wrote, such as Claude) it opens on Preview. `footer` (optional) is a
 * thin strip inside the frame, under the text: attach button on the left, a hint on the right, for example.
 * Anything else given (textareaRef for a ref to it, className, onKeyDown, onPaste, onDrop, placeholder,
 * aria-label…) goes to the text box.
 */
export function MarkdownField({ label, value, onChange, rows, disabled = false, textareaRef, startPreview = false, footer = null, ...textareaProps }) {
  const [preview, setPreview] = useState(startPreview);
  const tab = (isPreview, text) => (
    <button type="button" aria-pressed={preview === isPreview} className={preview === isPreview ? 'on' : ''}
            onClick={() => setPreview(isPreview)}>{text}</button>
  );
  return (
    <div className="md-field">
      <div className="md-field-head">
        <span className="md-field-label">{label}</span>
        <span className="md-tabs" role="group" title="Write it with Markdown (# headings, **bold**, - lists, `code`). Preview shows how it will look.">
          {tab(false, 'Write')}
          {tab(true, 'Preview')}
        </span>
      </div>
      <div className="md-frame">
        {preview ? (
          <div className="pr-preview md-preview">
            {value.trim() ? <Markdown text={value} /> : <p className="muted">Nothing written yet.</p>}
          </div>
        ) : (
          <textarea aria-label={typeof label === 'string' ? label : undefined} {...textareaProps} ref={textareaRef} rows={rows} value={value} onChange={onChange} disabled={disabled} />
        )}
        {footer && <div className="md-footer">{footer}</div>}
      </div>
    </div>
  );
}
